import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { spawnSync } from 'child_process';
import * as path from 'path';
import * as request from 'supertest';
import { PrismaClient as ConsentAdminPrismaClient } from '@prisma/consent-client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConsentPrismaService } from '../src/consent/consent-prisma.service';
import { ConsentIntegrationsService } from '../src/consent/consent-integrations.service';
import { ConsentService } from '../src/consent/consent.service';
import {
  SsrfSafeHttpClientService,
  SsrfSecurityException,
} from '../src/regulatory-intelligence/security/ssrf-safe-http-client.service';
import {
  getRequiredConsentHmacKey,
  getRequiredConsentSecretEncKey,
  verifySubjectToken,
} from '../src/consent/consent-crypto.util';
import { clearConsentRateLimitBucketsForTesting } from '../src/consent/consent-api-key.guard';
import { EvidenceScannerService } from '../src/evidence/evidence-scanner.service';
import { LicenseVerificationService } from '../src/license-verification/license-verification.service';
import { Role, EvidenceScanStatus, LicenseStatus, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import * as bcrypt from 'bcrypt';
import { TenantContext } from '../src/tenant/tenant.context';

function resolveAdminConsentUrl(): string {
  const base =
    process.env.CONSENT_ADMIN_DATABASE_URL ||
    process.env.DIRECT_URL ||
    'postgresql://postgres:postgrespassword@localhost:5432/omnigrc?schema=consent';
  if (base.includes('schema=')) {
    return base.replace(/schema=[^&]+/, 'schema=consent');
  }
  return base.includes('?') ? `${base}&schema=consent` : `${base}?schema=consent`;
}

describe('Consent Management Phase 4+5: Integration, Minors, DSR, Packs, Standalone (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let consentPrisma: ConsentPrismaService;
  let consentAdminPrisma: ConsentAdminPrismaClient;
  let integrationsService: ConsentIntegrationsService;
  let consentService: ConsentService;
  let ssrfHttpClient: SsrfSafeHttpClientService;
  let licenseVerificationService: LicenseVerificationService;
  let jwt: JwtService;

  const ts = Date.now();
  const orgFullId = `cmp-p4-full-${ts}`;
  const orgStandaloneId = `cmp-p4-standalone-${ts}`;

  let fullAdminToken: string;
  let fullUserId: string;
  let fullSecretKey: string;
  let fullPubKey: string;
  let controlId: string;

  let standaloneAdminToken: string;
  let purposeId: string;
  let noticeId: string;
  let noticeVersion: number;

  beforeAll(async () => {
    clearConsentRateLimitBucketsForTesting();
    process.env.SCHEDULER_ENABLED = 'false';
    process.env.ENFORCE_LICENSE_IN_DEV = 'true';
    process.env.CONSENT_SUBJECT_TOKEN_SECRET =
      process.env.CONSENT_SUBJECT_TOKEN_SECRET || 'p4-consent-subject-secret-2026-local';

    consentAdminPrisma = new ConsentAdminPrismaClient({
      datasources: { db: { url: resolveAdminConsentUrl() } },
    });
    await consentAdminPrisma.$connect();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EvidenceScannerService)
      .useValue({
        scanFile: jest.fn().mockResolvedValue(EvidenceScanStatus.CLEAN),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();

    prisma = moduleFixture.get(PrismaService);
    consentPrisma = moduleFixture.get(ConsentPrismaService);
    integrationsService = moduleFixture.get(ConsentIntegrationsService);
    consentService = moduleFixture.get(ConsentService);
    ssrfHttpClient = moduleFixture.get(SsrfSafeHttpClientService);
    licenseVerificationService = moduleFixture.get(LicenseVerificationService);
    jwt = moduleFixture.get(JwtService);

    await TenantContext.run({ isSystemContext: true }, async () => {
      await prisma.organization.createMany({
        data: [
          {
            id: orgFullId,
            name: 'Meridian Consent Full E2E',
            onboardingCompleted: true,
          },
          {
            id: orgStandaloneId,
            name: 'Standalone Consent Corp E2E',
            onboardingCompleted: true,
          },
        ],
      });

      const fullUser = await prisma.user.create({
        data: {
          email: `p4-admin-${ts}@test.local`,
          name: 'Priya Consent Admin',
          passwordHash: 'hash',
          role: Role.ADMIN,
          organizationId: orgFullId,
        },
      });
      fullUserId = fullUser.id;

      const standaloneUser = await prisma.user.create({
        data: {
          email: `p4-standalone-${ts}@test.local`,
          name: 'Standalone Consent Admin',
          passwordHash: 'hash',
          role: Role.ADMIN,
          organizationId: orgStandaloneId,
        },
      });

      const deploymentId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
      const fullLicense = generateDevSignedLicenseArtifact({
        licenseId: `lic-${orgFullId}`,
        licenseFormatVersion: '2.0',
        organizationId: orgFullId,
        deploymentId,
        entitlements: [
          { code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true },
          { code: 'service:GRC_CORE_CONTROLS', name: 'Controls', enabled: true },
          { code: 'service:GRC_CORE_RISKS', name: 'Risks', enabled: true },
          { code: 'service:EVIDENCE_VAULT', name: 'Evidence', enabled: true },
          { code: 'service:INCIDENT_MGMT', name: 'Incidents', enabled: true },
          { code: 'service:GRC_CORE_TASKS', name: 'Tasks', enabled: true },
        ],
      });

      const standaloneLicense = generateDevSignedLicenseArtifact({
        licenseId: `lic-${orgStandaloneId}`,
        licenseFormatVersion: '2.0',
        organizationId: orgStandaloneId,
        deploymentId,
        entitlements: [
          { code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true },
          { code: 'service:GRC_CORE_ASSETS', name: 'Assets', enabled: false },
        ],
      });

      await prisma.systemLicenseState.createMany({
        data: [
          {
            organizationId: orgFullId,
            deploymentId: fullLicense.payload.deploymentId,
            signedArtifactJson: fullLicense as any,
            verifiedAt: new Date(),
          },
          {
            organizationId: orgStandaloneId,
            deploymentId: standaloneLicense.payload.deploymentId,
            signedArtifactJson: standaloneLicense as any,
            verifiedAt: new Date(),
          },
        ],
      });

      const ctrl = await prisma.control.create({
        data: {
          organizationId: orgFullId,
          createdById: fullUser.id,
          name: `CMP-CTRL-${ts}: Patient Consent Governance & Withdrawal Ledger`,
          description: 'Verifies valid subject and guardian consent prior to data processing.',
        },
      });
      controlId = ctrl.id;

      fullAdminToken = jwt.sign({
        sub: fullUser.id,
        email: fullUser.email,
        role: fullUser.role,
        organizationId: orgFullId,
      });
      standaloneAdminToken = jwt.sign({
        sub: standaloneUser.id,
        email: standaloneUser.email,
        role: standaloneUser.role,
        organizationId: orgStandaloneId,
      });
    });

    // Provision purpose, active notice & API keys for orgFullId
    const pRes = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({
        code: 'CLINICAL_PORTAL',
        name: 'Clinical Portal Updates',
        legalBasis: 'CONSENT',
        retentionDays: 365,
        status: 'ACTIVE',
      })
      .expect(201);
    purposeId = pRes.body.id;

    const nRes = await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({
        title: 'Hospital Portal Consent Notice',
        language: 'en',
        text: 'Consent required for portal communications. Guardian consent required for minors.',
        purposeIds: [purposeId],
        status: 'ACTIVE',
      })
      .expect(201);
    noticeId = nRes.body.id;
    noticeVersion = nRes.body.version;

    const skRes = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({ name: 'Server Key', type: 'SECRET' })
      .expect(201);
    fullSecretKey = skRes.body.plaintextKey;

    const pkRes = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({
        name: 'Browser Key',
        type: 'PUBLISHABLE',
        allowedOrigins: ['http://localhost:4100'],
      })
      .expect(201);
    fullPubKey = pkRes.body.plaintextKey;
  }, 60000);

  afterAll(async () => {
    try {
      await consentAdminPrisma.$executeRawUnsafe(
        `DELETE FROM consent.consent_events WHERE "organizationId" IN ($1, $2)`,
        orgFullId,
        orgStandaloneId,
      );
      await consentAdminPrisma.$executeRawUnsafe(
        `DELETE FROM consent.consent_dsr_requests WHERE "organizationId" IN ($1, $2)`,
        orgFullId,
        orgStandaloneId,
      );
      await consentAdminPrisma.$executeRawUnsafe(
        `DELETE FROM consent.consent_org_settings WHERE "organizationId" IN ($1, $2)`,
        orgFullId,
        orgStandaloneId,
      );
      await consentAdminPrisma.$executeRawUnsafe(
        `DELETE FROM consent.subjects WHERE "organizationId" IN ($1, $2)`,
        orgFullId,
        orgStandaloneId,
      );
      await consentAdminPrisma.$executeRawUnsafe(
        `DELETE FROM consent.purposes WHERE "organizationId" IN ($1, $2)`,
        orgFullId,
        orgStandaloneId,
      );
      await consentAdminPrisma.$executeRawUnsafe(
        `DELETE FROM consent.notices WHERE "organizationId" IN ($1, $2)`,
        orgFullId,
        orgStandaloneId,
      );
      await consentAdminPrisma.$executeRawUnsafe(
        `DELETE FROM consent.consent_integrations WHERE "organizationId" IN ($1, $2)`,
        orgFullId,
        orgStandaloneId,
      );
      await consentAdminPrisma.$executeRawUnsafe(
        `DELETE FROM consent.consent_api_keys WHERE "organizationId" IN ($1, $2)`,
        orgFullId,
        orgStandaloneId,
      );
      await consentAdminPrisma.$executeRawUnsafe(
        `DELETE FROM consent.consent_audit_outbox WHERE "organizationId" IN ($1, $2)`,
        orgFullId,
        orgStandaloneId,
      );

      await TenantContext.run({ isSystemContext: true }, async () => {
        await prisma.control.deleteMany({
          where: { organizationId: { in: [orgFullId, orgStandaloneId] } },
        });
        await prisma.evidence.deleteMany({
          where: { organizationId: { in: [orgFullId, orgStandaloneId] } },
        });
        await prisma.incident.deleteMany({
          where: { organizationId: { in: [orgFullId, orgStandaloneId] } },
        });
        await prisma.risk.deleteMany({
          where: { organizationId: { in: [orgFullId, orgStandaloneId] } },
        });
        await prisma.complianceTask.deleteMany({
          where: { organizationId: { in: [orgFullId, orgStandaloneId] } },
        });
        await prisma.auditLogEntry.deleteMany({
          where: { organizationId: { in: [orgFullId, orgStandaloneId] } },
        });
        await prisma.systemLicenseState.deleteMany({
          where: { organizationId: { in: [orgFullId, orgStandaloneId] } },
        });
        await prisma.user.deleteMany({
          where: { organizationId: { in: [orgFullId, orgStandaloneId] } },
        });
        await prisma.organization.deleteMany({
          where: { id: { in: [orgFullId, orgStandaloneId] } },
        });
      });
    } finally {
      await consentAdminPrisma?.$disconnect();
      if (app) {
        await app.close();
      }
    }
  });

  // ── A.1 + A.3: HARDENING ───────────────────────────────────────────────
  it('A.1/A.3: ignores CONSENT_DEMO_WEBHOOK_ALLOWLIST under NODE_ENV=production & fails if CONSENT_SECRET_ENC_KEY missing/reused', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAllowlist = process.env.CONSENT_DEMO_WEBHOOK_ALLOWLIST;
    try {
      process.env.NODE_ENV = 'production';
      process.env.CONSENT_DEMO_WEBHOOK_ALLOWLIST = '127.0.0.1:4200,localhost:4200';
      await expect(
        ssrfHttpClient.validateWebhookEndpoint('http://127.0.0.1:4200/hook', {
          allowLocalDemo: true,
        }),
      ).rejects.toThrow(SsrfSecurityException);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevAllowlist === undefined) delete process.env.CONSENT_DEMO_WEBHOOK_ALLOWLIST;
      else process.env.CONSENT_DEMO_WEBHOOK_ALLOWLIST = prevAllowlist;
    }

    const prevEnc = process.env.CONSENT_SECRET_ENC_KEY;
    const prevHmac = process.env.CONSENT_HMAC_KEY;
    try {
      delete process.env.CONSENT_SECRET_ENC_KEY;
      expect(() => getRequiredConsentSecretEncKey()).toThrow(/CONSENT_SECRET_ENC_KEY/);
      expect(() => integrationsService.onModuleInit()).toThrow(/CONSENT_SECRET_ENC_KEY/);

      process.env.CONSENT_SECRET_ENC_KEY = 'not-a-valid-64-hex-key';
      expect(() => getRequiredConsentSecretEncKey()).toThrow(/64 hex characters/);

      process.env.CONSENT_SECRET_ENC_KEY = process.env.CONSENT_HMAC_KEY;
      expect(() => getRequiredConsentSecretEncKey()).toThrow(/separate from CONSENT_HMAC_KEY/);

      process.env.CONSENT_SECRET_ENC_KEY = prevEnc;
      delete process.env.CONSENT_HMAC_KEY;
      expect(() => getRequiredConsentHmacKey()).toThrow(/CONSENT_HMAC_KEY/);
      process.env.CONSENT_HMAC_KEY = 'short-non-hex';
      expect(() => getRequiredConsentHmacKey()).toThrow(/64 hex characters/);
    } finally {
      process.env.CONSENT_SECRET_ENC_KEY = prevEnc;
      process.env.CONSENT_HMAC_KEY = prevHmac;
    }

    // Spawn dist bootstrap without CONSENT_SECRET_ENC_KEY and without CONSENT_HMAC_KEY from clean cwd
    const distMain = path.resolve(__dirname, '../dist/src/main.js');
    const cleanEnv = { ...process.env, CONSENT_SECRET_ENC_KEY: '' };
    const proc = spawnSync(process.execPath, [distMain], {
      cwd: '/tmp',
      env: cleanEnv,
      encoding: 'utf8',
      timeout: 8000,
    });
    expect(proc.status).not.toBe(0);
    expect(proc.stderr + proc.stdout).toContain('CONSENT_SECRET_ENC_KEY');

    const badHmacEnv = { ...process.env, CONSENT_HMAC_KEY: 'invalid-non-hex' };
    const procHmac = spawnSync(process.execPath, [distMain], {
      cwd: '/tmp',
      env: badHmacEnv,
      encoding: 'utf8',
      timeout: 8000,
    });
    expect(procHmac.status).not.toBe(0);
    expect(procHmac.stderr + procHmac.stdout).toContain('CONSENT_HMAC_KEY');
  });

  // ── A.2: SCHEDULER LOCK + SLA IDEMPOTENCY ──────────────────────────────
  it('A.2: SLA evaluation is safe across two runs and respects SCHEDULER_ENABLED=false', async () => {
    // Verify cron wrappers return immediately when SCHEDULER_ENABLED=false
    process.env.SCHEDULER_ENABLED = 'false';
    const spyDispatch = jest.spyOn(integrationsService, 'dispatchPendingDeliveries');
    const spySla = jest.spyOn(integrationsService, 'evaluateSlaBreaches');
    await integrationsService.scheduledDispatch();
    await integrationsService.scheduledSlaEvaluation();
    expect(spyDispatch).not.toHaveBeenCalled();
    expect(spySla).not.toHaveBeenCalled();
    spyDispatch.mockRestore();
    spySla.mockRestore();

    // Create PULL integration + record WITHDRAW + backdate occurredAt/slaDueAt > 2x SLA
    const intRes = await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({
        name: 'Phase4 SLA Pull Consumer',
        type: 'PULL',
        subscribedPurposes: ['CLINICAL_PORTAL'],
        subscribedEvents: ['consent.withdrawn'],
        slaHours: 1,
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({
        subjectExternalRef: 'SLA-SUBJ-401',
        purposeId,
        action: 'WITHDRAW',
        channel: 'WEB',
      })
      .expect(201);

    const delivery = await consentAdminPrisma.consentDelivery.findFirst({
      where: { organizationId: orgFullId, integrationId: intRes.body.integration.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(delivery).toBeTruthy();

    const oldDate = new Date(Date.now() - 4 * 3600_000);
    await consentAdminPrisma.consentOutboxEvent.update({
      where: { id: delivery!.outboxEventId },
      data: { occurredAt: oldDate },
    });
    await consentAdminPrisma.consentDelivery.update({
      where: { id: delivery!.id },
      data: { slaDueAt: new Date(oldDate.getTime() + 3600_000) },
    });

    const run1 = await integrationsService.evaluateSlaBreaches(orgFullId);
    const run2 = await integrationsService.evaluateSlaBreaches(orgFullId);

    expect(run1.tasksCreated).toBe(1);
    expect(run1.risksCreated).toBe(1);
    expect(run2.tasksCreated).toBe(0);
    expect(run2.risksCreated).toBe(0);
  });

  // ── D: MINORS & GUARDIANS ──────────────────────────────────────────────
  it('D: enforces guardian consent for minors, shows managedByGuardian in Preference Centre, and flips Check API on guardian withdraw', async () => {
    const minorRef = 'MINOR-PAT-401';
    const guardianRef = 'GUARDIAN-PARENT-401';

    // 1. Direct non-guardian grant on a minor is denied by Check API
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({
        subjectExternalRef: minorRef,
        isMinor: true,
        purposeId,
        action: 'GRANT',
        channel: 'PORTAL',
      })
      .expect(201);

    const nonGuardianCheck = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', fullSecretKey)
      .send({ subjectRef: minorRef, purposeCode: 'CLINICAL_PORTAL' })
      .expect(201);

    expect(nonGuardianCheck.body.allowed).toBe(false);
    expect(nonGuardianCheck.body.reason).toBe('GUARDIAN_CONSENT_REQUIRED');
    expect(nonGuardianCheck.body.managedByGuardian).toBe(true);

    // 2. Mint guardian-asserted subject token & capture consent
    const tokenRes = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('X-API-Key', fullSecretKey)
      .send({
        subjectRef: minorRef,
        guardianRef,
        scope: 'CAPTURE',
      })
      .expect(201);

    const decoded = verifySubjectToken(tokenRes.body.token, orgFullId);
    expect(decoded.guardianRef).toBe(guardianRef);

    const capRes = await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', fullPubKey)
      .set('Origin', 'http://localhost:4100')
      .send({
        subjectToken: tokenRes.body.token,
        purposes: [{ code: 'CLINICAL_PORTAL', action: 'GRANT' }],
        noticeVersion,
        channel: 'PORTAL',
        isMinor: true,
        guardianVerificationMethod: 'AADHAAR_OTP_CLIENT',
      })
      .expect(201);

    expect(capRes.body.recorded[0].actorType).toBe('GUARDIAN');

    const grantedCheck = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', fullSecretKey)
      .send({ subjectRef: minorRef, purposeCode: 'CLINICAL_PORTAL' })
      .expect(201);

    expect(grantedCheck.body.allowed).toBe(true);
    expect(grantedCheck.body.managedByGuardian).toBe(true);
    expect(grantedCheck.body.actorType).toBe('GUARDIAN');

    // 3. Preference Centre shows managedByGuardian + client verification disclaimer, and guardian withdraws
    const prefTokenRes = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('X-API-Key', fullSecretKey)
      .send({ subjectRef: minorRef, guardianRef, scope: 'PREFERENCES' })
      .expect(201);

    const prefRes = await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(prefTokenRes.body.token)}`)
      .expect(200);

    expect(prefRes.body.managedByGuardian).toBe(true);
    expect(prefRes.body.guardianRef).toBe(guardianRef);
    expect(prefRes.body.guardianVerificationDisclaimer).toContain('integrating client system');

    await request(app.getHttpServer())
      .post('/v1/consent/preferences/submit')
      .send({
        token: prefTokenRes.body.token,
        purposes: [{ code: 'CLINICAL_PORTAL', action: 'WITHDRAW' }],
      })
      .expect(201);

    const withdrawnCheck = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', fullSecretKey)
      .send({ subjectRef: minorRef, purposeCode: 'CLINICAL_PORTAL' })
      .expect(201);

    expect(withdrawnCheck.body.allowed).toBe(false);
    expect(withdrawnCheck.body.state).toBe('WITHDRAW');
    expect(withdrawnCheck.body.reason).toBe('CONSENT_WITHDRAWN');
  });

  // ── B & C: METRICS, ATTACH EVIDENCE, VIOLATION INCIDENT ───────────────
  it('B & C: returns consent metrics, attaches scanned CSV snapshot as control evidence, and reports PII-free violation incident', async () => {
    const metricsRes = await request(app.getHttpServer())
      .get('/consent/metrics')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .expect(200);

    expect(metricsRes.body.activeSubjects).toBeGreaterThanOrEqual(2);
    expect(metricsRes.body.withdrawalsLast30Days).toBeGreaterThanOrEqual(2);
    expect(metricsRes.body.chainVerificationStatus).toBe('VERIFIED');
    expect(Array.isArray(metricsRes.body.grantRatePerPurpose)).toBe(true);

    const attachRes = await request(app.getHttpServer())
      .post(`/consent/controls/${controlId}/attach-evidence`)
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .expect(201);

    expect(attachRes.body.evidence.status).toBe('ACTIVE');
    expect(attachRes.body.evidence.mimeType).toBe('text/csv');

    const ctrlEvidence = await request(app.getHttpServer())
      .get(`/controls/${controlId}/evidence`)
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .expect(200);

    expect(ctrlEvidence.body.items.some((i: any) => i.evidenceId === attachRes.body.evidence.id)).toBe(
      true,
    );

    const incRes = await request(app.getHttpServer())
      .post('/consent/violation-incident')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({
        subjectRef: 'MINOR-PAT-401',
        purposeCode: 'CLINICAL_PORTAL',
        severity: 'HIGH',
        description: 'Campaign mailer triggered despite withdrawn consent state.',
      })
      .expect(201);

    expect(incRes.body.incident.category).toBe('PRIVACY_CONSENT_VIOLATION');
    expect(incRes.body.incident.title).toContain('CLINICAL_PORTAL');
    expect(incRes.body.incident.title).toContain('MINOR-PAT-401');
    expect(incRes.body.consentRecordPath).toContain('view=consent');
  });

  // ── E: DSR QUEUE & ERASURE PSEUDONYMISATION ────────────────────────────
  it('E: creates DSR via publishable key/Preference Centre, requires resolutionNote to close, and pseudonymises on ERASURE while preserving ledger', async () => {
    const subjRef = 'ERASURE-SUBJ-401';
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({
        subjectExternalRef: subjRef,
        identifierHashes: ['email:erasure.test@example.local'],
        purposeId,
        action: 'GRANT',
        channel: 'WEB',
      })
      .expect(201);

    // Update retention settings
    const settingsRes = await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({ dsrDefaultDueDays: 30, postErasureRetentionDays: 1825 })
      .expect(200);
    expect(settingsRes.body.postErasureRetentionDays).toBe(1825);

    // Create ERASURE DSR via publishable key
    const dsrRes = await request(app.getHttpServer())
      .post('/v1/consent/dsr')
      .set('X-API-Key', fullPubKey)
      .set('Origin', 'http://localhost:4100')
      .send({
        type: 'ERASURE',
        subjectRef: subjRef,
        details: 'Please erase my identifiers under DPDP Sec 12.',
      })
      .expect(201);

    // J0.1: No matching inventory systems -> enters NEEDS_SYSTEM_SELECTION instead of auto fanning out to every asset
    expect(dsrRes.body.status).toBe('NEEDS_SYSTEM_SELECTION');
    expect(dsrRes.body.complianceTaskId).toBeTruthy();

    // Closing without note rejected (400)
    await request(app.getHttpServer())
      .patch(`/consent/dsr/${dsrRes.body.id}`)
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({ status: 'COMPLETED' })
      .expect(400);

    // Close with note -> pseudonymises subject identifiers while keeping ConsentEvent ledger intact
    const closeRes = await request(app.getHttpServer())
      .patch(`/consent/dsr/${dsrRes.body.id}`)
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({
        status: 'COMPLETED',
        resolutionNote: 'Identifiers pseudonymised; event ledger retained per counsel policy.',
      })
      .expect(200);

    expect(closeRes.body.status).toBe('COMPLETED');
    expect(closeRes.body.pseudonymised).toBe(true);

    const stateAfter = await request(app.getHttpServer())
      .get(`/consent/subjects/${subjRef}/state`)
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .expect(200);

    expect(stateAfter.body.subject.erasedAt).toBeTruthy();
    expect(stateAfter.body.subject.identifierHashes[0]).toMatch(/^erased:/);
    expect(stateAfter.body.events.length).toBeGreaterThanOrEqual(1);
    expect(stateAfter.body.chainVerification.valid).toBe(true);
  });

  // ── F: TEMPLATE PACKS (IDEMPOTENT DRAFT CREATION) ─────────────────────
  it('F: lists template packs and applies healthcare pack idempotently as DRAFT only', async () => {
    const packsRes = await request(app.getHttpServer())
      .get('/consent/templates')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .expect(200);

    expect(packsRes.body.map((p: any) => p.code)).toEqual(['healthcare', 'finance', 'generic']);

    const apply1 = await request(app.getHttpServer())
      .post('/consent/templates/healthcare/apply')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .expect(201);

    expect(apply1.body.purposesCreated).toBe(5);
    expect(apply1.body.noticesCreated).toBe(1);
    expect(apply1.body.statusCreated).toBe('DRAFT');

    // Second apply is strictly idempotent
    const apply2 = await request(app.getHttpServer())
      .post('/consent/templates/healthcare/apply')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .expect(201);

    expect(apply2.body.purposesCreated).toBe(0);
    expect(apply2.body.purposesSkipped).toBe(5);
    expect(apply2.body.noticesCreated).toBe(0);
    expect(apply2.body.noticesSkipped).toBe(1);
  });

  // ── G.1: STANDALONE CONSENT-ONLY LICENCE & NEVER-LICENSED 403 ENFORCEMENT ──
  it('G.1: consent-only licence allows Consent + Core, returns 403 for EVERY never-licensed module, and keeps historical read only where previously licensed', async () => {
    await request(app.getHttpServer())
      .get('/consent/metrics')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get('/audit-log')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .expect(200);

    const blockedGetPaths = [
      '/evidence/vault',
      '/evidence/vault/legacy',
      '/vendors',
      '/vulnerabilities',
      '/api/v1/evidence/00000000-0000-0000-0000-000000000000/analyses',
      '/regulatory/sources',
      '/directory/config',
      '/controls',
      '/risks',
      '/assets',
      '/frameworks',
      '/policies',
      '/integrations/connectors',
      '/intelligence/questions',
      '/reports/executive-posture',
      '/incidents',
      '/business-audits/summary',
      '/compliance-tasks',
    ];

    const statuses: Record<string, number> = {};
    for (const p of blockedGetPaths) {
      const res = await request(app.getHttpServer())
        .get(p)
        .set('Authorization', `Bearer ${standaloneAdminToken}`);
      statuses[`GET ${p}`] = res.status;
    }

    for (const mp of ['/evidence/upload', '/vendors', '/vulnerabilities']) {
      const res = await request(app.getHttpServer())
        .post(mp)
        .set('Authorization', `Bearer ${standaloneAdminToken}`)
        .send({});
      statuses[`POST ${mp}`] = res.status;
    }

    console.log('CONSENT_ONLY_403_TABLE:', JSON.stringify(statuses));
    const non403 = Object.entries(statuses).filter(([, s]) => s !== 403);
    expect(non403).toEqual([]);

    // Historical read verification on orgFullId: EVIDENCE_VAULT was previously licensed; revoke it and verify GET=200, POST=403
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
    const revokedEvidenceLicense = generateDevSignedLicenseArtifact({
      licenseId: `lic-revoked-ev-${orgFullId}`,
      licenseFormatVersion: '2.0',
      sequence: 50,
      organizationId: orgFullId,
      deploymentId: depId,
      entitlements: [
        { code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true },
        { code: 'service:EVIDENCE_VAULT', name: 'Evidence', enabled: false },
      ],
    });
    await TenantContext.run({ isSystemContext: true }, async () => {
      // Backfill orgFullId's previous grants before saving revoked artifact (simulate license upgrade/revocation)
      await prisma.systemLicenseState.update({
        where: { organizationId: orgFullId },
        data: { everLicensedCapabilities: ['CONSENT_MANAGEMENT', 'EVIDENCE_VAULT', 'GRC_CORE_CONTROLS'] },
      });
      await licenseVerificationService.saveVerifiedStateForOrganization(orgFullId, depId, revokedEvidenceLicense);
    });

    await request(app.getHttpServer())
      .get('/evidence/vault')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/evidence/upload')
      .set('Authorization', `Bearer ${fullAdminToken}`)
      .send({})
      .expect(403);
  });

  // ── G.2: CONSENT LICENSE GRACE PERIOD & 503 AFTER EXPIRY ───────────────
  it('G.2: supports configurable grace period (runtime continues, admin writes 403) and returns 503 SERVICE_UNAVAILABLE after grace', async () => {
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
    process.env.CONSENT_LICENSE_GRACE_DAYS = '30';

    // Ensure standalone org has active purpose, notice, and API keys while license is ACTIVE
    const saPurp = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .send({
        code: 'GRACE_TEST_PURPOSE',
        name: 'Grace Verification Purpose',
        legalBasis: 'CONSENT',
        status: 'ACTIVE',
      })
      .expect(201);

    const saNotice = await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .send({
        title: 'Grace Test Notice',
        language: 'en',
        text: 'Grace period test notice.',
        purposeIds: [saPurp.body.id],
        status: 'ACTIVE',
      })
      .expect(201);

    const saSk = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .send({ name: 'Grace Secret Key', type: 'SECRET' })
      .expect(201);

    const saPk = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .send({
        name: 'Grace Pub Key',
        type: 'PUBLISHABLE',
        allowedOrigins: ['http://localhost:4100'],
      })
      .expect(201);

    // Activate standalone license via saveVerifiedStateForOrganization so everLicensedCapabilities includes CONSENT_MANAGEMENT
    const activeLic = generateDevSignedLicenseArtifact({
      licenseId: `lic-sa-active-${ts}`,
      licenseFormatVersion: '2.0',
      sequence: 100,
      organizationId: orgStandaloneId,
      deploymentId: depId,
      entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
    });
    await TenantContext.run({ isSystemContext: true }, () =>
      licenseVerificationService.saveVerifiedStateForOrganization(orgStandaloneId, depId, activeLic),
    );

    const subjRef = `grace-subj-${ts}`;
    const mintActive = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('Authorization', `Bearer ${saSk.body.plaintextKey}`)
      .send({ subjectRef: subjRef, scope: 'PREFERENCES' })
      .expect(201);

    // Case 1: INSIDE GRACE (expired 5 days ago < 30 days)
    const fiveDaysAgo = new Date(Date.now() - 5 * 86400000);
    const inGraceLic = generateDevSignedLicenseArtifact({
      licenseId: `lic-sa-ingrace-${ts}`,
      licenseFormatVersion: '2.0',
      sequence: 101,
      organizationId: orgStandaloneId,
      deploymentId: depId,
      startsAt: new Date(Date.now() - 60 * 86400000).toISOString(),
      expiresAt: fiveDaysAgo.toISOString(),
      status: LicenseStatus.EXPIRED,
      entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
    });
    await TenantContext.run({ isSystemContext: true }, () =>
      licenseVerificationService.saveVerifiedStateForOrganization(orgStandaloneId, depId, inGraceLic),
    );

    const graceStatus = await request(app.getHttpServer())
      .get('/consent/license-status')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .expect(200);
    expect(graceStatus.body.state).toBe('IN_GRACE');

    // Admin UI writes & new API keys blocked with 403 during grace
    await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .send({ name: 'Blocked Grace Key', type: 'SECRET' })
      .expect(403);

    await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .send({ code: 'BLOCKED_IN_GRACE', name: 'Blocked', legalBasis: 'CONSENT' })
      .expect(403);

    // Runtime capture, withdraw, check, and changes KEEP WORKING during grace
    await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('Authorization', `Bearer ${saPk.body.plaintextKey}`)
      .set('Origin', 'http://localhost:4100')
      .send({
        subjectToken: mintActive.body.token,
        purposes: [{ code: 'GRACE_TEST_PURPOSE', action: 'GRANT' }],
        noticeVersion: saNotice.body.version,
        channel: 'WEB',
      })
      .expect(201);

    const checkInGrace = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('Authorization', `Bearer ${saSk.body.plaintextKey}`)
      .send({ subjectRef: subjRef, purposeCode: 'GRACE_TEST_PURPOSE' })
      .expect(201);
    expect(checkInGrace.body.allowed).toBe(true);

    const mintWithdraw = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('Authorization', `Bearer ${saSk.body.plaintextKey}`)
      .send({ subjectRef: subjRef, scope: 'PREFERENCES' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/v1/consent/preferences/submit')
      .send({
        token: mintWithdraw.body.token,
        withdrawAll: true,
      })
      .expect(201);

    const checkWithdrawnInGrace = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('Authorization', `Bearer ${saSk.body.plaintextKey}`)
      .send({ subjectRef: subjRef, purposeCode: 'GRACE_TEST_PURPOSE' })
      .expect(201);
    expect(checkWithdrawnInGrace.body.allowed).toBe(false);

    await request(app.getHttpServer())
      .get('/v1/consent/changes')
      .set('Authorization', `Bearer ${saSk.body.plaintextKey}`)
      .expect(200);

    // Case 2: AFTER GRACE (expired 45 days ago > 30 days)
    const fortyFiveDaysAgo = new Date(Date.now() - 45 * 86400000);
    const expiredGraceLic = generateDevSignedLicenseArtifact({
      licenseId: `lic-sa-expired-${ts}`,
      licenseFormatVersion: '2.0',
      sequence: 102,
      organizationId: orgStandaloneId,
      deploymentId: depId,
      startsAt: new Date(Date.now() - 90 * 86400000).toISOString(),
      expiresAt: fortyFiveDaysAgo.toISOString(),
      status: LicenseStatus.EXPIRED,
      entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
    });
    await TenantContext.run({ isSystemContext: true }, async () => {
      await prisma.systemLicenseState.update({
        where: { organizationId: orgStandaloneId },
        data: { consentLapsedAt: fortyFiveDaysAgo },
      });
      await licenseVerificationService.saveVerifiedStateForOrganization(orgStandaloneId, depId, expiredGraceLic);
    });

    const postGraceStatus = await request(app.getHttpServer())
      .get('/consent/license-status')
      .set('Authorization', `Bearer ${standaloneAdminToken}`)
      .expect(200);
    expect(postGraceStatus.body.state).toBe('GRACE_EXPIRED');

    const checkAfterGrace = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('Authorization', `Bearer ${saSk.body.plaintextKey}`)
      .send({ subjectRef: subjRef, purposeCode: 'GRACE_TEST_PURPOSE' })
      .expect(503);
    expect(checkAfterGrace.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(checkAfterGrace.body.allowed).not.toBe(true);

    const mintBlocked = await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('Authorization', `Bearer ${saPk.body.plaintextKey}`)
      .set('Origin', 'http://localhost:4100')
      .send({
        subjectToken: mintActive.body.token,
        purposes: [{ code: 'GRACE_TEST_PURPOSE', action: 'GRANT' }],
        noticeVersion: saNotice.body.version,
        channel: 'WEB',
      })
      .expect(503);
    expect(mintBlocked.body.code).toBe('SERVICE_UNAVAILABLE');

    // Verify ADMIN and EXTERNAL_AUDITOR login, read/export consent records, DSR requests, and audit log (read only),
    // while writes and key creation remain blocked (403).
    const testPwd = 'PostGracePass!2026';
    const pwHash = await bcrypt.hash(testPwd, 10);
    const adminEmail = `p4-standalone-${ts}@test.local`;
    const auditorEmail = `p4-auditor-${ts}@test.local`;
    await TenantContext.run({ isSystemContext: true }, async () => {
      await prisma.user.updateMany({
        where: { organizationId: orgStandaloneId, email: adminEmail },
        data: { passwordHash: pwHash },
      });
      await prisma.user.create({
        data: {
          organizationId: orgStandaloneId,
          email: auditorEmail,
          name: 'Standalone External Auditor',
          passwordHash: pwHash,
          role: Role.EXTERNAL_AUDITOR,
        },
      });
    });

    for (const [roleLabel, email] of [
      ['ADMIN', adminEmail],
      ['EXTERNAL_AUDITOR', auditorEmail],
    ] as const) {
      const loginRes = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email, password: testPwd })
        .expect(200);
      expect(loginRes.body.organization.isReadOnly).toBe(true);
      expect(loginRes.body.organization.consentLicenseState.state).toBe('GRACE_EXPIRED');
      const roleTok = loginRes.body.tokens.accessToken;

      await request(app.getHttpServer())
        .get('/consent/subjects')
        .set('Authorization', `Bearer ${roleTok}`)
        .expect(200);

      await request(app.getHttpServer())
        .get(`/consent/subjects/${subjRef}/state`)
        .set('Authorization', `Bearer ${roleTok}`)
        .expect(200);

      const exportRes = await request(app.getHttpServer())
        .get(`/consent/subjects/${subjRef}/export`)
        .set('Authorization', `Bearer ${roleTok}`)
        .expect(200);
      expect(exportRes.text).toContain('GRACE_TEST_PURPOSE');

      await request(app.getHttpServer())
        .get('/consent/dsr')
        .set('Authorization', `Bearer ${roleTok}`)
        .expect(200);

      await request(app.getHttpServer())
        .get('/audit-log')
        .set('Authorization', `Bearer ${roleTok}`)
        .expect(200);

      // Writes and key creation stay 403
      await request(app.getHttpServer())
        .post('/consent/api-keys')
        .set('Authorization', `Bearer ${roleTok}`)
        .send({ name: `Blocked ${roleLabel}`, type: 'SECRET' })
        .expect(403);

      await request(app.getHttpServer())
        .post('/consent/purposes')
        .set('Authorization', `Bearer ${roleTok}`)
        .send({ code: `BLK_${roleLabel}`, name: 'Blocked', legalBasis: 'CONSENT' })
        .expect(403);

      await request(app.getHttpServer())
        .post('/consent/dsr')
        .set('Authorization', `Bearer ${roleTok}`)
        .send({ type: 'ACCESS', subjectRef: subjRef })
        .expect(403);
    }
  });
});
