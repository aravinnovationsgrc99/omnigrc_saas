import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ConsentPrismaClient } from '@prisma/consent-client';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';
import { MfaService, clearMfaRateLimitBucketsForTesting } from '../src/auth/mfa.service';
import { EffectiveServiceStateResolver } from '../src/service-control/effective-service-state-resolver.service';
import { LicenseVerificationService } from '../src/license-verification/license-verification.service';
import { hashApiKey } from '../src/consent/consent-crypto.util';

process.env.SCHEDULER_ENABLED = 'false';

function consentDbUrl(): string {
  const b =
    process.env.DIRECT_URL ||
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgrespassword@localhost:5432/omnigrc';
  return b.includes('schema=') ? b.replace(/schema=[^&]+/, 'schema=consent') : `${b}?schema=consent`;
}

describe('CMP Closeout — Licence Key, MFA Limited-Scope Session & DATA_GOVERNANCE-only API Guards', () => {
  jest.setTimeout(90000);

  let app: INestApplication;
  let prisma: PrismaClient;
  let consentPrisma: ConsentPrismaClient;
  let mfaService: MfaService;
  let stateResolver: EffectiveServiceStateResolver;

  const ts = Date.now();
  const orgMfaId = `co-mfa-${ts}`;
  const orgDataOnlyId = `co-data-${ts}`;
  const orgConsentOnlyId = `co-consent-${ts}`;
  const password = `CoStrong!${ts}`;

  let dataOnlyKey = '';
  let consentOnlyKey = '';

  async function seedOrg(orgId: string, name: string, caps: string[], opts?: { requireMfa?: boolean }) {
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
    await prisma.organization.create({
      data: {
        id: orgId,
        name,
        onboardingCompleted: true,
        requireMfaForPrivileged: Boolean(opts?.requireMfa),
      },
    });
    const lic = generateDevSignedLicenseArtifact({
      licenseId: `lic-${orgId}`,
      licenseFormatVersion: '2.0',
      organizationId: orgId,
      deploymentId: depId,
      entitlements: caps.map((c) => ({ code: `service:${c}`, name: c, enabled: true })),
    });
    await prisma.systemLicenseState.create({
      data: {
        organizationId: orgId,
        deploymentId: depId,
        signedArtifactJson: lic as any,
        verifiedAt: new Date(),
        everLicensedCapabilities: caps,
      },
    });
    stateResolver.clearStateCache(orgId);
  }

  async function seedApiKey(orgId: string, prefix: string): Promise<string> {
    const raw = `cmp_sk_${prefix}_${crypto.randomBytes(12).toString('hex')}`;
    await consentPrisma.consentApiKey.create({
      data: {
        organizationId: orgId,
        name: `closeout-${prefix}`,
        type: 'SECRET',
        prefix: raw.slice(0, 12),
        keyHash: hashApiKey(raw),
        status: 'ACTIVE',
        scopes: ['data:write', 'consent:read', 'consent:write'],
        allowedOrigins: [],
        rateLimitPerMin: 120,
      },
    });
    return raw;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = new PrismaClient();
    consentPrisma = new ConsentPrismaClient({ datasources: { db: { url: consentDbUrl() } } });
    mfaService = app.get(MfaService);
    stateResolver = app.get(EffectiveServiceStateResolver);

    await seedOrg(
      orgMfaId,
      `Closeout MFA Org ${ts}`,
      ['CONSENT_MANAGEMENT', 'DATA_GOVERNANCE', 'APPROVAL_ENGINE'],
      { requireMfa: true },
    );
    await seedOrg(orgDataOnlyId, `Closeout DataOnly ${ts}`, ['DATA_GOVERNANCE']);
    await seedOrg(orgConsentOnlyId, `Closeout ConsentOnly ${ts}`, ['CONSENT_MANAGEMENT']);

    dataOnlyKey = await seedApiKey(orgDataOnlyId, 'dataonly');
    consentOnlyKey = await seedApiKey(orgConsentOnlyId, 'consentonly');
  });

  afterAll(async () => {
    await consentPrisma.consentApiKey
      .deleteMany({ where: { organizationId: { in: [orgDataOnlyId, orgConsentOnlyId] } } })
      .catch(() => {});
    await prisma.user
      .deleteMany({ where: { organizationId: { in: [orgMfaId, orgDataOnlyId, orgConsentOnlyId] } } })
      .catch(() => {});
    await prisma.systemLicenseState
      .deleteMany({ where: { organizationId: { in: [orgMfaId, orgDataOnlyId, orgConsentOnlyId] } } })
      .catch(() => {});
    await prisma.organization
      .deleteMany({ where: { id: { in: [orgMfaId, orgDataOnlyId, orgConsentOnlyId] } } })
      .catch(() => {});
    await consentPrisma.$disconnect().catch(() => {});
    await prisma.$disconnect().catch(() => {});
    await app.close().catch(() => {});
  });

  it('Closeout #1: dev-signed licence rejected when production public key is set', () => {
    const prodPair = crypto.generateKeyPairSync('ed25519', {
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const prevEnv = process.env.NODE_ENV;
    const prevKey = process.env.LICENSE_VERIFICATION_PUBLIC_KEY;
    try {
      const devArtifact = generateDevSignedLicenseArtifact({
        organizationId: orgDataOnlyId,
        keyId: 'arav-license-v1-2026',
      });
      process.env.NODE_ENV = 'production';
      process.env.LICENSE_VERIFICATION_PUBLIC_KEY = prodPair.publicKey;
      const svc = new LicenseVerificationService(prisma as any, {
        reconcileEntitlementsFromLicense: async () => undefined,
      } as any);
      expect(() => svc.verifyArtifact(devArtifact)).toThrow(/signature verification failed/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevKey === undefined) delete process.env.LICENSE_VERIFICATION_PUBLIC_KEY;
      else process.env.LICENSE_VERIFICATION_PUBLIC_KEY = prevKey;
    }
  });

  it('Closeout #5: requireMfaForPrivileged enforces limited-scope session for unenrolled ADMIN/PRIVACY_OFFICER, exempts OIDC SSO users, and unlocks after enrolment', async () => {
    clearMfaRateLimitBucketsForTesting();
    const hash = await bcrypt.hash(password, 10);
    const adminEmail = `co-admin-${ts}@co.test`;
    const dpoEmail = `co-dpo-${ts}@co.test`;
    const ssoEmail = `co-sso-${ts}@co.test`;

    await prisma.user.createMany({
      data: [
        {
          organizationId: orgMfaId,
          email: adminEmail,
          name: 'CO Admin',
          passwordHash: hash,
          role: Role.ADMIN,
          isBreakGlassAdmin: true,
        },
        {
          organizationId: orgMfaId,
          email: dpoEmail,
          name: 'CO DPO',
          passwordHash: hash,
          role: Role.PRIVACY_OFFICER,
        },
        {
          organizationId: orgMfaId,
          email: ssoEmail,
          name: 'CO SSO Admin',
          passwordHash: hash,
          role: Role.ADMIN,
          authSource: 'OIDC',
        },
      ],
    });

    // Break-glass / local ADMIN without MFA gets limited-scope session
    const adminLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: adminEmail, password })
      .expect(200);
    expect(adminLogin.body.user.mfaEnrolmentRequired).toBe(true);
    const adminTok = adminLogin.body.tokens.accessToken;

    const blocked = await request(app.getHttpServer())
      .get('/consent/purposes')
      .set('Authorization', `Bearer ${adminTok}`)
      .expect(403);
    expect(blocked.body.code).toBe('MFA_ENROLMENT_REQUIRED');

    // Allowed limited-scope routes
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${adminTok}`)
      .expect(200);
    const startRes = await request(app.getHttpServer())
      .post('/auth/mfa/enrol/start')
      .set('Authorization', `Bearer ${adminTok}`)
      .expect(200);
    expect(startRes.body.secret).toBeTruthy();

    // PRIVACY_OFFICER also receives limited-scope session
    const dpoLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: dpoEmail, password })
      .expect(200);
    expect(dpoLogin.body.user.mfaEnrolmentRequired).toBe(true);
    const dpoBlocked = await request(app.getHttpServer())
      .get('/consent/purposes')
      .set('Authorization', `Bearer ${dpoLogin.body.tokens.accessToken}`)
      .expect(403);
    expect(dpoBlocked.body.code).toBe('MFA_ENROLMENT_REQUIRED');

    // Enrol ADMIN MFA using valid TOTP code -> full access immediately unlocked
    const validTotp = mfaService.generateTotpCodeForWindow(
      startRes.body.secret,
      Math.floor(Date.now() / 30000),
    );
    await request(app.getHttpServer())
      .post('/auth/mfa/enrol/confirm')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ code: validTotp })
      .expect(200);

    const meAfter = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${adminTok}`)
      .expect(200);
    expect(meAfter.body.user.mfaEnrolmentRequired).toBe(false);
    expect(meAfter.body.user.mfaEnabled).toBe(true);

    await request(app.getHttpServer())
      .get('/consent/purposes')
      .set('Authorization', `Bearer ${adminTok}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Authorization', `Bearer ${dpoLogin.body.tokens.accessToken}`)
      .expect(200);

    // SSO (authSource='OIDC') user is exempt from local TOTP enrolment requirement
    const ssoLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: ssoEmail, password })
      .expect(200);
    expect(ssoLogin.body.user.mfaEnrolmentRequired).toBe(false);
    await request(app.getHttpServer())
      .get('/consent/purposes')
      .set('Authorization', `Bearer ${ssoLogin.body.tokens.accessToken}`)
      .expect(200);
  });

  it('Closeout #6: /v1/data/* enforces DATA_GOVERNANCE (allows DATA_GOVERNANCE-only org, denies CONSENT_MANAGEMENT-only org)', async () => {
    const batchPayload = {
      dryRun: true,
      elements: [
        {
          externalId: `co-el-${ts}`,
          name: 'Closeout Sample Element',
          category: 'OTHER',
          sensitivity: 'INTERNAL',
        },
      ],
    };
    const findingPayload = {
      type: 'UNLABELLED_REPOSITORY',
      systemRef: 'sys-closeout-1',
      detail: 'Unlabelled test bucket',
      evidenceHash: crypto.createHash('sha256').update(`co-${ts}`).digest('hex'),
    };

    // DATA_GOVERNANCE-only org: ALLOWED
    await request(app.getHttpServer())
      .post('/v1/data/elements/batch')
      .set('X-API-Key', dataOnlyKey)
      .send(batchPayload)
      .expect(201);
    await request(app.getHttpServer())
      .post('/v1/data/findings')
      .set('X-API-Key', dataOnlyKey)
      .send(findingPayload)
      .expect(201);

    // CONSENT_MANAGEMENT-only org: DENIED
    const batchDeny = await request(app.getHttpServer())
      .post('/v1/data/elements/batch')
      .set('X-API-Key', consentOnlyKey)
      .send(batchPayload)
      .expect(403);
    expect(String(batchDeny.body.message || '')).toMatch(/DATA_GOVERNANCE/i);

    const findingDeny = await request(app.getHttpServer())
      .post('/v1/data/findings')
      .set('X-API-Key', consentOnlyKey)
      .send(findingPayload)
      .expect(403);
    expect(String(findingDeny.body.message || '')).toMatch(/DATA_GOVERNANCE/i);
  });
});
