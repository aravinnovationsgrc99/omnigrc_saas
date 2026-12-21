import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import * as crypto from 'crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConsentPrismaService } from '../src/consent/consent-prisma.service';
import { parseTrustProxyHops } from '../src/common/proxy-config';
import { hashApiKey, signSubjectToken } from '../src/consent/consent-crypto.util';
import {
  clearConsentRateLimitBucketsForTesting,
  clearSubjectTokenRateLimitBucketsForTesting,
} from '../src/consent/consent-api-key.guard';
import { generateDevSignedLicenseArtifact, Role } from '@omnigrc/shared';
import { PrismaClient as ConsentAdminPrismaClient } from '@prisma/consent-client';
import { TenantContext } from '../src/tenant/tenant.context';
import { registerTestSystemContext } from '../src/test-utils/tenant-test.helper';

describe('Rate Limiting / Throttle & Proxy Client IP (e2e)', () => {
  registerTestSystemContext();
  let app: INestApplication;
  let prisma: PrismaService;
  let consentPrisma: ConsentPrismaService;
  let accessToken: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    (app as any).set('trust proxy', parseTrustProxyHops('1'));
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    consentPrisma = app.get(ConsentPrismaService);
    const jwt = app.get(JwtService);
    const rows = await prisma.$queryRaw<
      Array<{ userId: string; email: string; organizationId: string; role: string }>
    >`SELECT om."userId", u.email, om."organizationId", om.role::text AS role
      FROM organization_memberships om
      JOIN users u ON u.id = om."userId"
      WHERE om.status = 'ACTIVE'
      LIMIT 1`;
    const membership = rows[0];
    if (!membership) {
      throw new Error('No active organization membership found in database for throttle e2e test.');
    }

    accessToken = jwt.sign({
      sub: membership.userId,
      email: membership.email,
      organizationId: membership.organizationId,
      role: membership.role,
    });
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('allows 50 rapid GET /frameworks requests without returning 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 50; i++) {
      const res = await request(app.getHttpServer())
        .get('/frameworks')
        .set('Authorization', `Bearer ${accessToken}`);
      statuses.push(res.status);
    }

    expect(statuses.every((s) => s !== 429)).toBe(true);
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it('gives two different client IPs via trusted proxy separate /auth/login throttle buckets', async () => {
    const ipA = '198.51.100.11';
    const ipB = '198.51.100.22';
    const statusesA: number[] = [];
    for (let i = 1; i <= 11; i++) {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .set('X-Forwarded-For', ipA)
        .send({ email: 'bucket-a@omnigrc-test.com', password: 'WrongPassword123!' });
      statusesA.push(res.status);
    }
    expect(statusesA.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statusesA[10]).toBe(429);

    const statusesB: number[] = [];
    for (let i = 1; i <= 11; i++) {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .set('X-Forwarded-For', ipB)
        .send({ email: 'bucket-b@omnigrc-test.com', password: 'WrongPassword123!' });
      statusesB.push(res.status);
    }
    expect(statusesB.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statusesB[10]).toBe(429);
  });

  it('ignores leftmost spoofed X-Forwarded-For entries when TRUST_PROXY_HOPS=1 and ignores all when TRUST_PROXY_HOPS is disabled', async () => {
    const realProxyClient = '203.0.113.77';
    const spoofedStatuses: number[] = [];
    for (let i = 1; i <= 11; i++) {
      // Attacker changes the leftmost X-Forwarded-For value on every request, while the trusted proxy appends realProxyClient
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .set('X-Forwarded-For', `10.0.0.${i}, ${realProxyClient}`)
        .send({ email: 'spoof@omnigrc-test.com', password: 'WrongPassword123!' });
      spoofedStatuses.push(res.status);
    }
    expect(spoofedStatuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(spoofedStatuses[10]).toBe(429);

    // Direct API with TRUST_PROXY_HOPS=0/false ignores X-Forwarded-For completely
    const directMod: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const directApp = directMod.createNestApplication();
    (directApp as any).set('trust proxy', parseTrustProxyHops('0'));
    await directApp.init();
    try {
      const directStatuses: number[] = [];
      for (let i = 1; i <= 11; i++) {
        const res = await request(directApp.getHttpServer())
          .post('/auth/login')
          .set('X-Forwarded-For', `198.51.100.${100 + i}`)
          .send({ email: 'direct-spoof@omnigrc-test.com', password: 'WrongPassword123!' });
        directStatuses.push(res.status);
      }
      expect(directStatuses.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(directStatuses[10]).toBe(429);
    } finally {
      await directApp.close();
    }
  });

  it('consent per-key rate limits remain keyed by API key and unaffected by X-Forwarded-For changes', async () => {
    clearConsentRateLimitBucketsForTesting();
    const orgId = `throttle-consent-org-${Date.now()}`;
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
    const rawKey = `cmp_sk_live_${crypto.randomBytes(16).toString('hex')}`;
    const lic = generateDevSignedLicenseArtifact({
      licenseId: `lic-throttle-${Date.now()}`,
      licenseFormatVersion: '2.0',
      organizationId: orgId,
      deploymentId: depId,
      entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
    });

    await prisma.organization.create({ data: { id: orgId, name: 'Throttle Consent Org' } });
    await prisma.systemLicenseState.create({
      data: {
        organizationId: orgId,
        deploymentId: depId,
        signedArtifactJson: lic as any,
        everLicensedCapabilities: ['CONSENT_MANAGEMENT'],
        verifiedAt: new Date(),
      },
    });
    const keyRow = await TenantContext.run({ organizationId: orgId }, () =>
      consentPrisma.consentApiKey.create({
        data: {
          organizationId: orgId,
          name: 'Throttle Per-Key Test',
          type: 'SECRET',
          prefix: rawKey.slice(0, 16),
          keyHash: hashApiKey(rawKey),
          allowedOrigins: [],
          rateLimitPerMin: 5,
          status: 'ACTIVE',
        },
      }),
    );

    try {
      const checkStatuses: number[] = [];
      for (let i = 1; i <= 6; i++) {
        const res = await request(app.getHttpServer())
          .post('/v1/consent/check')
          .set('X-API-Key', rawKey)
          .set('X-Forwarded-For', `203.0.113.${150 + i}`)
          .send({ subjectRef: `SUB-${i}`, purposeCode: 'MARKETING' });
        checkStatuses.push(res.status);
      }
      expect(checkStatuses.slice(0, 5).every((s) => s === 200 || s === 201)).toBe(true);
      expect(checkStatuses[5]).toBe(429);
    } finally {
      await TenantContext.run({ organizationId: orgId }, () =>
        consentPrisma.consentApiKey.deleteMany({ where: { id: keyRow.id } }),
      );
      await prisma.systemLicenseState.deleteMany({ where: { organizationId: orgId } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
    }
  });

  it('enforces per-token and per-IP rate limits with 429 and Retry-After on subjectToken endpoints including trusted proxy', async () => {
    const prevPerToken = process.env.CONSENT_TOKEN_RATE_LIMIT_PER_TOKEN_PER_MIN;
    const prevPerIp = process.env.CONSENT_TOKEN_RATE_LIMIT_PER_IP_PER_MIN;
    const prevWindow = process.env.CONSENT_TOKEN_RATE_LIMIT_WINDOW_MS;
    process.env.CONSENT_TOKEN_RATE_LIMIT_PER_TOKEN_PER_MIN = '2';
    process.env.CONSENT_TOKEN_RATE_LIMIT_PER_IP_PER_MIN = '3';
    process.env.CONSENT_TOKEN_RATE_LIMIT_WINDOW_MS = '60000';
    clearSubjectTokenRateLimitBucketsForTesting();

    const ts = Date.now();
    const orgId = `throttle-tok-org-${ts}`;
    const adminId = `throttle-tok-adm-${ts}`;
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
    const adminConsentUrl = (process.env.DIRECT_URL || 'postgresql://postgres:postgrespassword@localhost:5432/omnigrc?schema=consent')
      .replace(/schema=[^&]+/, 'schema=consent');
    const consentAdmin = new ConsentAdminPrismaClient({
      datasources: { db: { url: adminConsentUrl } },
    });
    await consentAdmin.$connect();

    const lic = generateDevSignedLicenseArtifact({
      licenseId: `lic-tok-${ts}`,
      licenseFormatVersion: '2.0',
      organizationId: orgId,
      deploymentId: depId,
      entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
    });

    await prisma.organization.create({ data: { id: orgId, name: 'Throttle Token Org' } });
    await prisma.user.create({
      data: {
        id: adminId,
        email: `tok-adm-${ts}@test.local`,
        name: 'Token Admin',
        passwordHash: 'not-used',
        organizationId: orgId,
        role: Role.ADMIN,
      },
    });
    await prisma.systemLicenseState.create({
      data: {
        organizationId: orgId,
        deploymentId: depId,
        signedArtifactJson: lic as any,
        everLicensedCapabilities: ['CONSENT_MANAGEMENT'],
        verifiedAt: new Date(),
      },
    });
    await TenantContext.run({ organizationId: orgId }, async () => {
      const p = await consentPrisma.purpose.create({
        data: {
          organizationId: orgId,
          code: 'CARE_UPDATES',
          name: 'Care Updates',
          legalBasis: 'CONSENT',
          dataCategories: ['contact'],
          status: 'ACTIVE',
        },
      });
      await consentPrisma.notice.create({
        data: {
          organizationId: orgId,
          title: 'Test Notice',
          purposeIds: [p.id],
          language: 'en',
          text: 'Test consent notice text.',
          version: 1,
          status: 'ACTIVE',
          publishedAt: new Date(),
        },
      });
    });

    try {
      // 1) Per-token limit on GET /v1/consent/preferences (even when client IP changes)
      const tokRead = signSubjectToken({ organizationId: orgId, subjectRef: 'TOK-READ-1', scope: 'PREFERENCES' }).token;
      const r1 = await request(app.getHttpServer())
        .get('/v1/consent/preferences')
        .set('X-Forwarded-For', '198.51.100.10')
        .query({ token: tokRead });
      const r2 = await request(app.getHttpServer())
        .get('/v1/consent/preferences')
        .set('X-Forwarded-For', '198.51.100.11')
        .query({ token: tokRead });
      const r3 = await request(app.getHttpServer())
        .get('/v1/consent/preferences')
        .set('X-Forwarded-For', '198.51.100.12')
        .query({ token: tokRead });
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(429);
      expect(Number(r3.headers['retry-after'])).toBeGreaterThanOrEqual(1);

      // 2) Per-token limit on POST /v1/consent/preferences/submit
      clearSubjectTokenRateLimitBucketsForTesting();
      const tokSub = signSubjectToken({ organizationId: orgId, subjectRef: 'TOK-SUB-1', scope: 'PREFERENCES' }).token;
      const s1 = await request(app.getHttpServer())
        .post('/v1/consent/preferences/submit')
        .set('X-Forwarded-For', '198.51.100.20')
        .send({ token: tokSub, purposes: [{ code: 'CARE_UPDATES', action: 'GRANT' }] });
      const s2 = await request(app.getHttpServer())
        .post('/v1/consent/preferences/submit')
        .set('X-Forwarded-For', '198.51.100.21')
        .send({ token: tokSub, purposes: [{ code: 'CARE_UPDATES', action: 'WITHDRAW' }] });
      const s3 = await request(app.getHttpServer())
        .post('/v1/consent/preferences/submit')
        .set('X-Forwarded-For', '198.51.100.22')
        .send({ token: tokSub, purposes: [{ code: 'CARE_UPDATES', action: 'GRANT' }] });
      expect(s1.status).toBe(201);
      expect(s2.status).not.toBe(429);
      expect(s3.status).toBe(429);
      expect(Number(s3.headers['retry-after'])).toBeGreaterThanOrEqual(1);

      // 3) Per-token limit on POST /v1/consent/preferences/dsr
      clearSubjectTokenRateLimitBucketsForTesting();
      const tokDsr = signSubjectToken({ organizationId: orgId, subjectRef: 'TOK-DSR-1', scope: 'PREFERENCES' }).token;
      const d1 = await request(app.getHttpServer())
        .post('/v1/consent/preferences/dsr')
        .set('X-Forwarded-For', '198.51.100.30')
        .send({ token: tokDsr, type: 'ACCESS', details: 'first' });
      const d2 = await request(app.getHttpServer())
        .post('/v1/consent/preferences/dsr')
        .set('X-Forwarded-For', '198.51.100.31')
        .send({ token: tokDsr, type: 'ACCESS', details: 'second' });
      const d3 = await request(app.getHttpServer())
        .post('/v1/consent/preferences/dsr')
        .set('X-Forwarded-For', '198.51.100.32')
        .send({ token: tokDsr, type: 'ACCESS', details: 'third' });
      expect(d1.status).toBe(201);
      expect(d2.status).toBe(201);
      expect(d3.status).toBe(429);
      expect(Number(d3.headers['retry-after'])).toBeGreaterThanOrEqual(1);

      // 4) Per-IP limit through trusted proxy (TRUST_PROXY_HOPS=1): spoofed leftmost XFF ignored; different trusted IP unaffected
      clearSubjectTokenRateLimitBucketsForTesting();
      const proxyIpStatuses: number[] = [];
      let proxyRetryAfter = 0;
      for (let i = 1; i <= 4; i++) {
        const freshTok = signSubjectToken({
          organizationId: orgId,
          subjectRef: `TOK-IP-${i}`,
          scope: 'PREFERENCES',
        }).token;
        const resp = await request(app.getHttpServer())
          .get('/v1/consent/preferences')
          .set('X-Forwarded-For', `10.0.0.${i}, 203.0.113.44`)
          .query({ token: freshTok });
        proxyIpStatuses.push(resp.status);
        if (resp.status === 429) {
          proxyRetryAfter = Number(resp.headers['retry-after']);
        }
      }
      expect(proxyIpStatuses).toEqual([200, 200, 200, 429]);
      expect(proxyRetryAfter).toBeGreaterThanOrEqual(1);

      const otherClientTok = signSubjectToken({
        organizationId: orgId,
        subjectRef: 'TOK-IP-OTHER',
        scope: 'PREFERENCES',
      }).token;
      const otherClientRes = await request(app.getHttpServer())
        .get('/v1/consent/preferences')
        .set('X-Forwarded-For', '203.0.113.45')
        .query({ token: otherClientTok });
      expect(otherClientRes.status).toBe(200);

      // 5) Forged/invalid token spam still triggers per-IP 429 before verification
      const badStatuses: number[] = [];
      let badRetryAfter = 0;
      for (let i = 1; i <= 4; i++) {
        const resp = await request(app.getHttpServer())
          .get('/v1/consent/preferences')
          .set('X-Forwarded-For', '203.0.113.46')
          .query({ token: `invalid.token.${i}` });
        badStatuses.push(resp.status);
        if (resp.status === 429) badRetryAfter = Number(resp.headers['retry-after']);
      }
      expect(badStatuses).toEqual([401, 401, 401, 429]);
      expect(badRetryAfter).toBeGreaterThanOrEqual(1);
    } finally {
      if (prevPerToken === undefined) delete process.env.CONSENT_TOKEN_RATE_LIMIT_PER_TOKEN_PER_MIN;
      else process.env.CONSENT_TOKEN_RATE_LIMIT_PER_TOKEN_PER_MIN = prevPerToken;
      if (prevPerIp === undefined) delete process.env.CONSENT_TOKEN_RATE_LIMIT_PER_IP_PER_MIN;
      else process.env.CONSENT_TOKEN_RATE_LIMIT_PER_IP_PER_MIN = prevPerIp;
      if (prevWindow === undefined) delete process.env.CONSENT_TOKEN_RATE_LIMIT_WINDOW_MS;
      else process.env.CONSENT_TOKEN_RATE_LIMIT_WINDOW_MS = prevWindow;
      clearSubjectTokenRateLimitBucketsForTesting();

      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.consent_acknowledgements WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.consent_deliveries WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.consent_outbox_events WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.consent_audit_outbox WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.consent_token_nonces WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.consent_dsr_requests WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.consent_states WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.consent_events WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.notices WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.purposes WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$executeRawUnsafe(`DELETE FROM consent.subjects WHERE "organizationId" = $1`, orgId);
      await consentAdmin.$disconnect();
      await prisma.auditLogEntry.deleteMany({ where: { organizationId: orgId } });
      await prisma.complianceTask.deleteMany({ where: { organizationId: orgId } });
      await prisma.systemLicenseState.deleteMany({ where: { organizationId: orgId } });
      await prisma.user.deleteMany({ where: { organizationId: orgId } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
    }
  });
});
