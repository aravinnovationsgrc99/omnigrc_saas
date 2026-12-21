import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import * as request from 'supertest';
import { PrismaClient as ConsentAdminPrismaClient } from '@prisma/consent-client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConsentPrismaService } from '../src/consent/consent-prisma.service';
import { ConsentService } from '../src/consent/consent.service';
import { AuditLogsService } from '../src/audit-logs/audit-logs.service';
import {
  clearConsentRateLimitBucketsForTesting,
} from '../src/consent/consent-api-key.guard';
import {
  hmacTenantValue,
  signSubjectToken,
} from '../src/consent/consent-crypto.util';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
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

describe('Consent Management Module Phase 1 + Phase 2 (e2e on real Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let consentPrisma: ConsentPrismaService;
  let consentAdminPrisma: ConsentAdminPrismaClient;
  let consentService: ConsentService;
  let auditLogsService: AuditLogsService;
  let jwt: JwtService;

  const ts = Date.now();
  const orgAId = `consent-e2e-org-a-${ts}`;
  const orgBId = `consent-e2e-org-b-${ts}`;
  const orgCId = `consent-e2e-org-c-${ts}`;

  let orgAAdminToken: string;
  let orgAAnalystToken: string;
  let orgAAuditorToken: string;
  let orgBAdminToken: string;
  let orgCAdminToken: string;

  let purposeId: string;
  let contractPurposeId: string;
  let noticeId: string;
  const noticeVersion = 1;
  const subjectRef = `E2E-SUBJ-${ts}`;
  let firstEventId: string;

  let publishableKeyId: string;
  let publishablePlaintext: string;
  let secretKeyId: string;
  let secretPlaintext: string;
  let orgBPublishablePlaintext: string;

  beforeAll(async () => {
    clearConsentRateLimitBucketsForTesting();
    process.env.SCHEDULER_ENABLED = 'false';
    process.env.CONSENT_SUBJECT_TOKEN_SECRET =
      process.env.CONSENT_SUBJECT_TOKEN_SECRET || 'e2e-test-consent-subject-token-secret-2026';

    consentAdminPrisma = new ConsentAdminPrismaClient({
      datasources: { db: { url: resolveAdminConsentUrl() } },
    });
    await consentAdminPrisma.$connect();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    consentPrisma = app.get(ConsentPrismaService);
    consentService = app.get(ConsentService);
    auditLogsService = app.get(AuditLogsService);
    jwt = app.get(JwtService);

    await TenantContext.run({ isSystemContext: true }, async () => {
      for (const [id, name] of [
        [orgAId, `Consent Test Org A ${ts}`],
        [orgBId, `Consent Test Org B ${ts}`],
        [orgCId, `Consent Test Org C Unlicensed ${ts}`],
      ] as const) {
        await prisma.organization.create({
          data: { id, name, onboardingCompleted: true },
        });
      }

      const licA = generateDevSignedLicenseArtifact({
        licenseId: `lic-a-${ts}`,
        licenseFormatVersion: '2.0',
        organizationId: orgAId,
        deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
        entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
      });
      const licB = generateDevSignedLicenseArtifact({
        licenseId: `lic-b-${ts}`,
        licenseFormatVersion: '2.0',
        organizationId: orgBId,
        deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
        entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
      });
      const licC = generateDevSignedLicenseArtifact({
        licenseId: `lic-c-${ts}`,
        licenseFormatVersion: '2.0',
        organizationId: orgCId,
        deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
        entitlements: [{ code: 'service:GRC_CORE_ASSETS', name: 'Assets', enabled: true }],
      });

      await prisma.systemLicenseState.create({
        data: {
          organizationId: orgAId,
          deploymentId: licA.payload.deploymentId,
          signedArtifactJson: licA as any,
          verifiedAt: new Date(),
        },
      });
      await prisma.systemLicenseState.create({
        data: {
          organizationId: orgBId,
          deploymentId: licB.payload.deploymentId,
          signedArtifactJson: licB as any,
          verifiedAt: new Date(),
        },
      });
      await prisma.systemLicenseState.create({
        data: {
          organizationId: orgCId,
          deploymentId: licC.payload.deploymentId,
          signedArtifactJson: licC as any,
          verifiedAt: new Date(),
        },
      });

      const makeUser = async (id: string, email: string, orgId: string, role: Role) => {
        await prisma.user.create({
          data: {
            id,
            email,
            name: email,
            passwordHash: 'not-used-jwt-signed',
            organizationId: orgId,
            role,
          },
        });
        await prisma.organizationMembership.create({
          data: { userId: id, organizationId: orgId, role, status: 'ACTIVE' },
        });
        return jwt.sign({ sub: id, email, organizationId: orgId, role });
      };

      orgAAdminToken = await makeUser(`u-a-adm-${ts}`, `a-adm-${ts}@test.local`, orgAId, Role.ADMIN);
      orgAAnalystToken = await makeUser(
        `u-a-ana-${ts}`,
        `a-ana-${ts}@test.local`,
        orgAId,
        Role.ANALYST,
      );
      orgAAuditorToken = await makeUser(
        `u-a-aud-${ts}`,
        `a-aud-${ts}@test.local`,
        orgAId,
        Role.EXTERNAL_AUDITOR,
      );
      orgBAdminToken = await makeUser(`u-b-adm-${ts}`, `b-adm-${ts}@test.local`, orgBId, Role.ADMIN);
      orgCAdminToken = await makeUser(`u-c-adm-${ts}`, `c-adm-${ts}@test.local`, orgCId, Role.ADMIN);
    });
  });

  afterAll(async () => {
    if (consentAdminPrisma && prisma) {
      await TenantContext.run({ isSystemContext: true }, async () => {
        for (const orgId of [orgAId, orgBId, orgCId]) {
          await consentAdminPrisma.$executeRawUnsafe(
            `DELETE FROM consent.consent_token_nonces WHERE "organizationId" = $1`,
            orgId,
          );
          await consentAdminPrisma.$executeRawUnsafe(
            `DELETE FROM consent.consent_api_keys WHERE "organizationId" = $1`,
            orgId,
          );
          await consentAdminPrisma.$executeRawUnsafe(
            `DELETE FROM consent.consent_audit_outbox WHERE "organizationId" = $1`,
            orgId,
          );
          await consentAdminPrisma.$executeRawUnsafe(
            `DELETE FROM consent.consent_states WHERE "organizationId" = $1`,
            orgId,
          );
          await consentAdminPrisma.$executeRawUnsafe(
            `DELETE FROM consent.consent_events WHERE "organizationId" = $1`,
            orgId,
          );
          await consentAdminPrisma.$executeRawUnsafe(
            `DELETE FROM consent.subjects WHERE "organizationId" = $1`,
            orgId,
          );
          await consentAdminPrisma.$executeRawUnsafe(
            `DELETE FROM consent.notices WHERE "organizationId" = $1`,
            orgId,
          );
          await consentAdminPrisma.$executeRawUnsafe(
            `DELETE FROM consent.purposes WHERE "organizationId" = $1`,
            orgId,
          );
          await prisma.$executeRawUnsafe(
            `DELETE FROM audit_log_entries WHERE "organizationId" = $1`,
            orgId,
          );
          await prisma.$executeRawUnsafe(
            `DELETE FROM organization_memberships WHERE "organizationId" = $1`,
            orgId,
          );
          await prisma.$executeRawUnsafe(
            `DELETE FROM users WHERE "organizationId" = $1`,
            orgId,
          );
          await prisma.$executeRawUnsafe(
            `DELETE FROM system_license_state WHERE "organizationId" = $1`,
            orgId,
          );
          await prisma.$executeRawUnsafe(`DELETE FROM organizations WHERE id = $1`, orgId);
        }
      });
      await consentAdminPrisma.$disconnect();
    }
    if (app) {
      await app.close();
    }
  });

  it('0. runtime ConsentPrismaService connects as restricted role without SUPERUSER/BYPASSRLS', async () => {
    const roleRows: Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }> =
      await TenantContext.run({ isSystemContext: true }, async () => {
        return await consentPrisma.$queryRawUnsafe(
          `SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`,
        );
      });
    expect(roleRows).toHaveLength(1);
    if (process.env.CONSENT_DATABASE_URL?.includes('omnigrc_consent_app')) {
      expect(roleRows[0].current_user).toBe('omnigrc_consent_app');
      expect(roleRows[0].rolsuper).toBe(false);
      expect(roleRows[0].rolbypassrls).toBe(false);
    }
  });

  it('1. module returns 403 CAPABILITY_DISABLED when CONSENT_MANAGEMENT is unlicensed', async () => {
    const res = await request(app.getHttpServer())
      .get('/consent/purposes')
      .set('Authorization', `Bearer ${orgCAdminToken}`)
      .expect(403);

    expect(res.body.code).toBe('CAPABILITY_DISABLED');
    expect(res.body.capability).toBe('CONSENT_MANAGEMENT');

    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgCAdminToken}`)
      .send({ subjectExternalRef: subjectRef, purposeCode: 'ANY', action: 'GRANT', channel: 'WEB' })
      .expect(403);
  });

  it('2. CRUD purposes & notices, record GRANT -> idempotent replay -> WITHDRAW updates ConsentState, export CSV & metadata-only audit log', async () => {
    const pRes = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        code: 'MARKETING_TEST',
        name: 'Marketing Outreach Test',
        legalBasis: 'CONSENT',
        dataCategories: ['email'],
        retentionDays: 180,
        required: false,
      })
      .expect(201);
    purposeId = pRes.body.id;
    expect(pRes.body.code).toBe('MARKETING_TEST');

    const cRes = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        code: 'CARE_CONTRACT',
        name: 'Core Treatment Delivery',
        legalBasis: 'CONTRACT',
        dataCategories: ['clinical_records'],
        retentionDays: 3650,
        required: true,
      })
      .expect(201);
    contractPurposeId = cRes.body.id;

    const nRes = await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        title: 'Test Notice v1',
        purposeIds: [purposeId, contractPurposeId],
        language: 'en',
        text: 'We ask your consent for marketing emails.',
        status: 'ACTIVE',
      })
      .expect(201);
    noticeId = nRes.body.id;

    // GRANT with idempotency key & raw identifier + proofText (HMAC hashed at rest)
    const gRes = await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: subjectRef,
        purposeId,
        noticeId,
        action: 'GRANT',
        channel: 'WEB',
        identifierHashes: ['email:patient.alpha@example.test'],
        proofText: 'Patient clicked I Agree on Notice v1',
        idempotencyKey: `idem-grant-${ts}`,
      })
      .expect(201);
    expect(gRes.body.deduplicated).toBe(false);
    expect(gRes.body.state.status).toBe('GRANT');
    expect(gRes.body.event.seq).toBe(1);
    firstEventId = gRes.body.event.id;

    // Replay with same idempotencyKey -> deduplicated without new chain event
    const replayRes = await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: subjectRef,
        purposeId,
        noticeId,
        action: 'GRANT',
        channel: 'WEB',
        idempotencyKey: `idem-grant-${ts}`,
      })
      .expect(201);
    expect(replayRes.body.deduplicated).toBe(true);
    expect(replayRes.body.event.id).toBe(firstEventId);

    // WITHDRAW updates ConsentState cleanly and chains onto firstEventId.hash
    const wRes = await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: subjectRef,
        purposeId,
        noticeId,
        action: 'WITHDRAW',
        channel: 'WEB',
        idempotencyKey: `idem-withdraw-${ts}`,
      })
      .expect(201);
    expect(wRes.body.state.status).toBe('WITHDRAW');
    expect(wRes.body.event.seq).toBe(2);
    expect(wRes.body.event.prevHash).toBe(gRes.body.event.hash);

    // Inspect subject state
    const stateRes = await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(subjectRef)}/state`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(stateRes.body.states).toHaveLength(1);
    expect(stateRes.body.states[0].status).toBe('WITHDRAW');
    expect(stateRes.body.events).toHaveLength(2);
    expect(stateRes.body.chainVerification.valid).toBe(true);
    // Raw identifier email must never appear in identifierHashes
    expect(JSON.stringify(stateRes.body.subject.identifierHashes)).not.toContain('patient.alpha@example.test');
    expect(stateRes.body.subject.identifierHashes[0]).toMatch(/^email:[a-f0-9]{64}$/);

    // Export CSV
    const exportRes = await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(subjectRef)}/export`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(exportRes.headers['content-type']).toContain('text/csv');
    expect(exportRes.text).toContain('WITHDRAW');

    // AuditLogEntry contains metadata only (no notice body / PII)
    const logs = await TenantContext.run({ isSystemContext: true }, async () => {
      return await prisma.auditLogEntry.findMany({ where: { organizationId: orgAId } });
    });
    expect(logs.some((l) => l.action === 'CONSENT_PURPOSE_CREATED')).toBe(true);
    expect(logs.some((l) => l.action === 'CONSENT_EVENT_RECORDED')).toBe(true);
    expect(JSON.stringify(logs)).not.toContain('We ask your consent for marketing emails.');
    expect(JSON.stringify(logs)).not.toContain('patient.alpha@example.test');
  });

  it('3. EXTERNAL_AUDITOR can read/export but cannot write (403)', async () => {
    await request(app.getHttpServer())
      .get('/consent/purposes')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(subjectRef)}/state`)
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .send({ code: 'AUDITOR_BLOCK', name: 'Blocked', legalBasis: 'CONSENT' })
      .expect(403);

    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .send({ subjectExternalRef: subjectRef, purposeId, action: 'GRANT', channel: 'WEB' })
      .expect(403);
  });

  it('4. cross-tenant isolation: Org B cannot read or mutate Org A consent data', async () => {
    const bPurposes = await request(app.getHttpServer())
      .get('/consent/purposes')
      .set('Authorization', `Bearer ${orgBAdminToken}`)
      .expect(200);
    expect(bPurposes.body).toEqual([]);

    const bSubjects = await request(app.getHttpServer())
      .get('/consent/subjects')
      .set('Authorization', `Bearer ${orgBAdminToken}`)
      .expect(200);
    expect(bSubjects.body).toEqual([]);

    await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(subjectRef)}/state`)
      .set('Authorization', `Bearer ${orgBAdminToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .patch(`/consent/purposes/${purposeId}`)
      .set('Authorization', `Bearer ${orgBAdminToken}`)
      .send({ name: 'Hijacked' })
      .expect(404);
  });

  it('5. per-tenant HMAC-SHA256: same input matches per tenant and differs across tenants', () => {
    const a1 = hmacTenantValue(orgAId, 'patient@example.com');
    const a2 = hmacTenantValue(orgAId, 'patient@example.com');
    const b1 = hmacTenantValue(orgBId, 'patient@example.com');
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b1);
    expect(a1).toMatch(/^[a-f0-9]{64}$/);
  });

  it('6. concurrency & unique (subjectId, seq): 20 parallel writes produce seq 1..20 with zero gaps', async () => {
    const concurrentRef = `CONCURRENT-${ts}`;
    const promises = Array.from({ length: 20 }, (_, i) =>
      request(app.getHttpServer())
        .post('/consent/events')
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .send({
          subjectExternalRef: concurrentRef,
          purposeId,
          noticeId,
          action: i % 2 === 0 ? 'GRANT' : 'WITHDRAW',
          channel: 'API',
          idempotencyKey: `conc-${ts}-${i}`,
        }),
    );

    const responses = await Promise.all(promises);
    for (const r of responses) {
      expect(r.status).toBe(201);
    }

    const stateRes = await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(concurrentRef)}/state`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);

    expect(stateRes.body.events).toHaveLength(20);
    const seqs = stateRes.body.events.map((e: any) => e.seq);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(stateRes.body.chainVerification.valid).toBe(true);
  });

  it('7. transactional AuditOutbox: main-DB failure does not roll back consent and retryAuditOutbox delivers entry', async () => {
    const outboxRef = `OUTBOX-SUBJ-${ts}`;
    const logSpy = jest
      .spyOn(auditLogsService, 'log')
      .mockRejectedValueOnce(new Error('Simulated main DB outage'));

    const res = await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: outboxRef,
        purposeId,
        noticeId,
        action: 'GRANT',
        channel: 'WEB',
        idempotencyKey: `outbox-grant-${ts}`,
      })
      .expect(201);
    logSpy.mockRestore();

    expect(res.body.state.status).toBe('GRANT');

    const statusBefore = await request(app.getHttpServer())
      .get('/consent/outbox/status')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(statusBefore.body.pending).toBeGreaterThanOrEqual(1);

    const retryRes = await request(app.getHttpServer())
      .post('/consent/outbox/retry')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(201);
    expect(retryRes.body.delivered).toBeGreaterThanOrEqual(1);

    const statusAfter = await request(app.getHttpServer())
      .get('/consent/outbox/status')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(statusAfter.body.pending).toBe(0);

    const logs = await TenantContext.run({ isSystemContext: true }, async () => {
      return await prisma.auditLogEntry.findMany({
        where: { organizationId: orgAId, action: 'CONSENT_EVENT_RECORDED', entityId: res.body.event.id },
      });
    });
    expect(logs).toHaveLength(1);
  });

  it('8. API keys CRUD, rotation, revocation, hashed storage, and metadata audit logs', async () => {
    const pubCreate = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        name: 'Patient Portal Banner',
        type: 'PUBLISHABLE',
        allowedOrigins: ['https://portal.example.test', 'http://127.0.0.1:4100'],
        rateLimitPerMin: 120,
      })
      .expect(201);
    expect(pubCreate.body.plaintextKey).toMatch(/^cmp_pk_live_/);
    publishableKeyId = pubCreate.body.apiKey.id;
    publishablePlaintext = pubCreate.body.plaintextKey;

    const secCreate = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        name: 'EHR Backend Check',
        type: 'SECRET',
        allowedOrigins: [],
        rateLimitPerMin: 5000,
      })
      .expect(201);
    expect(secCreate.body.plaintextKey).toMatch(/^cmp_sk_live_/);
    secretKeyId = secCreate.body.apiKey.id;
    secretPlaintext = secCreate.body.plaintextKey;

    // DB stores only keyHash, never plaintext
    const listRes = await request(app.getHttpServer())
      .get('/consent/api-keys')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(JSON.stringify(listRes.body)).not.toContain(publishablePlaintext);
    expect(JSON.stringify(listRes.body)).not.toContain(secretPlaintext);

    // Org B publishable key for cross-tenant tests
    const orgBKeyRes = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${orgBAdminToken}`)
      .send({
        name: 'Org B Portal Key',
        type: 'PUBLISHABLE',
        allowedOrigins: ['https://orgb.example.test'],
      })
      .expect(201);
    orgBPublishablePlaintext = orgBKeyRes.body.plaintextKey;

    // Rotate & test old revoked key fails 401
    const rotTarget = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ name: 'Disposable Sec Key', type: 'SECRET' })
      .expect(201);
    const rotRes = await request(app.getHttpServer())
      .post(`/consent/api-keys/${rotTarget.body.apiKey.id}/rotate`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(201);
    expect(rotRes.body.plaintextKey).toMatch(/^cmp_sk_live_/);

    await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', rotTarget.body.plaintextKey)
      .send({ subjectRef, purposeCode: 'MARKETING_TEST' })
      .expect(401);

    await request(app.getHttpServer())
      .post(`/consent/api-keys/${rotRes.body.apiKey.id}/revoke`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(201);

    await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', rotRes.body.plaintextKey)
      .send({ subjectRef, purposeCode: 'MARKETING_TEST' })
      .expect(401);
  });

  it('8b. API key create, rotate, and revoke are restricted to ADMIN only (ANALYST and EXTERNAL_AUDITOR receive 403)', async () => {
    for (const [label, tok] of [
      ['ANALYST', orgAAnalystToken],
      ['EXTERNAL_AUDITOR', orgAAuditorToken],
    ] as const) {
      await request(app.getHttpServer())
        .get('/consent/api-keys')
        .set('Authorization', `Bearer ${tok}`)
        .expect(200);

      const createRes = await request(app.getHttpServer())
        .post('/consent/api-keys')
        .set('Authorization', `Bearer ${tok}`)
        .send({ name: `${label} Should Fail`, type: 'PUBLISHABLE', allowedOrigins: ['https://x.test'] });
      expect(createRes.status).toBe(403);

      const rotateRes = await request(app.getHttpServer())
        .post(`/consent/api-keys/${publishableKeyId}/rotate`)
        .set('Authorization', `Bearer ${tok}`);
      expect(rotateRes.status).toBe(403);

      const revokeRes = await request(app.getHttpServer())
        .post(`/consent/api-keys/${publishableKeyId}/revoke`)
        .set('Authorization', `Bearer ${tok}`);
      expect(revokeRes.status).toBe(403);
    }

    // Confirm existing publishable key was NOT rotated or revoked
    const listRes = await request(app.getHttpServer())
      .get('/consent/api-keys')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    const activeKey = (listRes.body || []).find((k: any) => k.id === publishableKeyId);
    expect(activeKey).toBeDefined();
    expect(activeKey.status).toBe('ACTIVE');
  });

  it('9. Check API single + bulk (NOT_REQUIRED + default deny) & 1,000 sequential checks p95 benchmark', async () => {
    // Unknown subject -> default deny
    const missRes = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretPlaintext)
      .send({ subjectRef: `NO-SUCH-${ts}`, purposeCode: 'MARKETING_TEST' })
      .expect(201);
    expect(missRes.body.allowed).toBe(false);
    expect(missRes.body.state).toBe('NONE');

    // Withdrawn subject -> deny
    const withdrawnRes = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretPlaintext)
      .send({ subjectRef, purposeCode: 'MARKETING_TEST' })
      .expect(201);
    expect(withdrawnRes.body.allowed).toBe(false);
    expect(withdrawnRes.body.state).toBe('WITHDRAW');

    // CONTRACT legalBasis -> NOT_REQUIRED + allowed: true
    const contractRes = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretPlaintext)
      .send({ subjectRef, purposeCode: 'CARE_CONTRACT' })
      .expect(201);
    expect(contractRes.body.allowed).toBe(true);
    expect(contractRes.body.state).toBe('NOT_REQUIRED');
    expect(contractRes.body.legalBasis).toBe('CONTRACT');

    // Bulk check up to 100
    const bulkRes = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretPlaintext)
      .send({
        checks: [
          { subjectRef, purposeCode: 'MARKETING_TEST' },
          { subjectRef, purposeCode: 'CARE_CONTRACT' },
        ],
      })
      .expect(201);
    expect(bulkRes.body.results).toHaveLength(2);
    expect(bulkRes.body.results[0].allowed).toBe(false);
    expect(bulkRes.body.results[1].state).toBe('NOT_REQUIRED');

    // >100 bulk returns 400
    await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretPlaintext)
      .send({
        checks: Array.from({ length: 101 }, () => ({ subjectRef, purposeCode: 'MARKETING_TEST' })),
      })
      .expect(400);

    // 1,000 sequential checks latency benchmark
    const latenciesMs: number[] = [];
    for (let i = 0; i < 1000; i++) {
      const start = process.hrtime.bigint();
      const r = await request(app.getHttpServer())
        .post('/v1/consent/check')
        .set('X-API-Key', secretPlaintext)
        .send({ subjectRef, purposeCode: 'MARKETING_TEST' });
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
      expect(r.status).toBe(201);
      latenciesMs.push(elapsedMs);
    }
    latenciesMs.sort((a, b) => a - b);
    const p50 = latenciesMs[Math.floor(latenciesMs.length * 0.5)];
    const p95 = latenciesMs[Math.floor(latenciesMs.length * 0.95)];
    const p99 = latenciesMs[Math.floor(latenciesMs.length * 0.99)];
    console.log(
      `CHECK_API_BENCHMARK_1000: p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms p99=${p99.toFixed(2)}ms max=${latenciesMs[latenciesMs.length - 1].toFixed(2)}ms`,
    );
    expect(p95).toBeLessThan(150);
  });

  it('10. Capture API: subjectToken mint + capture + active notice validation + idempotency + replay/expiry rejection', async () => {
    const capRef = `CAPTURE-SUBJ-${ts}`;
    const tokRes = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('X-API-Key', secretPlaintext)
      .send({ subjectRef: capRef, ttlSeconds: 300, scope: 'CAPTURE' })
      .expect(201);
    expect(tokRes.body.token).toBeTruthy();

    // Unknown purpose rejected 400
    await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', publishablePlaintext)
      .set('Origin', 'https://portal.example.test')
      .send({
        subjectToken: tokRes.body.token,
        purposes: [{ code: 'UNKNOWN_PURPOSE', action: 'GRANT' }],
        noticeVersion,
        channel: 'SDK_BANNER',
      })
      .expect(400);

    // Wrong / inactive noticeVersion rejected 422
    await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', publishablePlaintext)
      .set('Origin', 'https://portal.example.test')
      .send({
        subjectToken: tokRes.body.token,
        purposes: [{ code: 'MARKETING_TEST', action: 'GRANT' }],
        noticeVersion: 999,
        channel: 'SDK_BANNER',
      })
      .expect(422);

    // Valid capture GRANT
    const capRes = await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', publishablePlaintext)
      .set('Origin', 'https://portal.example.test')
      .send({
        subjectToken: tokRes.body.token,
        purposes: [{ code: 'MARKETING_TEST', action: 'GRANT' }],
        noticeVersion,
        channel: 'SDK_BANNER',
        idempotencyKey: `cap-idem-${ts}`,
      })
      .expect(201);
    expect(capRes.headers['access-control-allow-origin']).toBe('https://portal.example.test');
    expect(capRes.body.recorded[0].status).toBe('GRANT');

    // Replaying exact same subjectToken rejected 401
    await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', publishablePlaintext)
      .set('Origin', 'https://portal.example.test')
      .send({
        subjectToken: tokRes.body.token,
        purposes: [{ code: 'MARKETING_TEST', action: 'GRANT' }],
        noticeVersion,
        channel: 'SDK_BANNER',
      })
      .expect(401);

    // Fresh token + same idempotencyKey deduplicates cleanly
    const tokRes2 = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('X-API-Key', secretPlaintext)
      .send({ subjectRef: capRef, ttlSeconds: 300, scope: 'CAPTURE' })
      .expect(201);

    const idemRes = await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', publishablePlaintext)
      .set('Origin', 'https://portal.example.test')
      .send({
        subjectToken: tokRes2.body.token,
        purposes: [{ code: 'MARKETING_TEST', action: 'GRANT' }],
        noticeVersion,
        channel: 'SDK_BANNER',
        idempotencyKey: `cap-idem-${ts}`,
      })
      .expect(201);
    expect(idemRes.body.recorded[0].deduplicated).toBe(true);

    // Expired token rejected 401 (signed payload with past exp)
    const expPayload = Buffer.from(
      JSON.stringify({
        exp: Math.floor(Date.now() / 1000) - 60,
        iat: Math.floor(Date.now() / 1000) - 120,
        nonce: crypto.randomBytes(16).toString('hex'),
        tenant: orgAId,
        subjectRef: capRef,
        scope: 'CAPTURE',
      }),
      'utf8',
    ).toString('base64url');
    const expSig = crypto
      .createHmac('sha256', process.env.CONSENT_SUBJECT_TOKEN_SECRET!)
      .update(expPayload, 'utf8')
      .digest('base64url');
    const expiredTok = `${expPayload}.${expSig}`;
    await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', publishablePlaintext)
      .set('Origin', 'https://portal.example.test')
      .send({
        subjectToken: expiredTok,
        purposes: [{ code: 'MARKETING_TEST', action: 'GRANT' }],
        noticeVersion,
        channel: 'SDK_BANNER',
      })
      .expect(401);

    // Check API now returns allowed: true
    const checkAfter = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretPlaintext)
      .send({ subjectRef: capRef, purposeCode: 'MARKETING_TEST' })
      .expect(201);
    expect(checkAfter.body.allowed).toBe(true);

    // Hosted Preference Centre load & single-click Withdraw All
    const prefTok = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('X-API-Key', secretPlaintext)
      .send({ subjectRef: capRef, ttlSeconds: 600, scope: 'PREFERENCES' })
      .expect(201);

    const prefGet = await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(prefTok.body.token)}`)
      .expect(200);
    expect(prefGet.body.subjectRef).toBe(capRef);
    expect(prefGet.body.purposes.length).toBeGreaterThanOrEqual(1);
    expect(prefGet.body.events.length).toBeGreaterThanOrEqual(1);

    const withdrawAllRes = await request(app.getHttpServer())
      .post('/v1/consent/preferences/submit')
      .send({ token: prefTok.body.token, withdrawAll: true })
      .expect(201);
    expect(withdrawAllRes.body.recorded.some((r: any) => r.code === 'MARKETING_TEST' && r.status === 'WITHDRAW')).toBe(
      true,
    );

    const checkWithdrawn = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretPlaintext)
      .send({ subjectRef: capRef, purposeCode: 'MARKETING_TEST' })
      .expect(201);
    expect(checkWithdrawn.body.allowed).toBe(false);
    expect(checkWithdrawn.body.state).toBe('WITHDRAW');
  });

  it('11. Security checks: CORS allow-list, publishable key restrictions, cross-tenant key rejection, per-key 429 rate limit', async () => {
    // CORS preflight allow-listed vs unallowed origin
    const preOk = await request(app.getHttpServer())
      .options('/v1/consent/capture')
      .set('Origin', 'https://portal.example.test')
      .expect(204);
    expect(preOk.headers['access-control-allow-origin']).toBe('https://portal.example.test');

    const preBad = await request(app.getHttpServer())
      .options('/v1/consent/capture')
      .set('Origin', 'https://evil.attacker.test')
      .expect(403);
    expect(preBad.headers['access-control-allow-origin']).toBeUndefined();

    // Non-allowlisted Origin on POST rejected 403
    const postBad = await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', publishablePlaintext)
      .set('Origin', 'https://evil.attacker.test')
      .send({
        subjectToken: 'invalid',
        purposes: [{ code: 'MARKETING_TEST', action: 'GRANT' }],
        noticeVersion,
        channel: 'SDK_BANNER',
      })
      .expect(403);
    expect(postBad.headers['access-control-allow-origin']).toBeUndefined();

    // Publishable key cannot call check, subject-token, or export (403)
    await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', publishablePlaintext)
      .send({ subjectRef, purposeCode: 'MARKETING_TEST' })
      .expect(403);

    await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('X-API-Key', publishablePlaintext)
      .send({ subjectRef })
      .expect(403);

    await request(app.getHttpServer())
      .get(`/v1/consent/subjects/${encodeURIComponent(subjectRef)}/export`)
      .set('X-API-Key', publishablePlaintext)
      .expect(403);

    // Cross-tenant token (minted for Org A) rejected when sent with Org B publishable key
    const orgATok = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('X-API-Key', secretPlaintext)
      .send({ subjectRef })
      .expect(201);

    await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', orgBPublishablePlaintext)
      .set('Origin', 'https://orgb.example.test')
      .send({
        subjectToken: orgATok.body.token,
        purposes: [{ code: 'MARKETING_TEST', action: 'GRANT' }],
        noticeVersion,
        channel: 'SDK_BANNER',
      })
      .expect(403);

    // Per-key rate limit returns 429
    const tightKeyRes = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        name: 'Tight Rate Limit Key',
        type: 'PUBLISHABLE',
        allowedOrigins: ['https://portal.example.test'],
        rateLimitPerMin: 3,
      })
      .expect(201);

    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer())
        .get('/v1/consent/notices/active')
        .set('X-API-Key', tightKeyRes.body.plaintextKey)
        .set('Origin', 'https://portal.example.test')
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/v1/consent/notices/active')
      .set('X-API-Key', tightKeyRes.body.plaintextKey)
      .set('Origin', 'https://portal.example.test')
      .expect(429);

    // HTTP RequestContextMiddleware log redaction check (no subjectRef or query token in HTTP logs)
    const { RequestContextMiddleware } = await import(
      '../src/common/middleware/request-context.middleware'
    );
    const mw = new RequestContextMiddleware();
    const loggedLines: string[] = [];
    jest.spyOn((mw as any).logger, 'log').mockImplementation((msg: any) => loggedLines.push(String(msg)));
    let finishCb: (() => void) | undefined;
    mw.use(
      {
        headers: {},
        method: 'GET',
        originalUrl: `/consent/subjects/${encodeURIComponent('PATIENT-PII-9988')}/state?token=secret-tok-123`,
      } as any,
      {
        statusCode: 200,
        setHeader: jest.fn(),
        on: (ev: string, cb: () => void) => {
          if (ev === 'finish') finishCb = cb;
        },
      } as any,
      jest.fn(),
    );
    finishCb?.();
    expect(loggedLines[0]).toContain('/consent/subjects/[redacted]/state');
    expect(loggedLines[0]).not.toContain('PATIENT-PII-9988');
    expect(loggedLines[0]).not.toContain('secret-tok-123');
  });

  it('12. daily chain-head checkpoint + append-only DB role enforcement + tamper & checkpoint mismatch detection', async () => {
    const cpRes = await request(app.getHttpServer())
      .post('/consent/checkpoint')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(201);
    expect(Array.isArray(cpRes.body)).toBe(true);
    expect(cpRes.body[0].organizationId).toBe(orgAId);
    expect(cpRes.body[0].eventCount).toBeGreaterThanOrEqual(2);
    expect(cpRes.body[0].headHash).toMatch(/^[a-f0-9]{64}$/);

    // Before tamper, verifyChain passes against checkpoint
    const validRes = await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(subjectRef)}/verify`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(validRes.body.valid).toBe(true);

    // Prisma ORM blocks ConsentEvent updates/deletes
    await TenantContext.run({ organizationId: orgAId }, async () => {
      await expect(
        consentPrisma.consentEvent.update({
          where: { id: firstEventId },
          data: { action: 'DENY' },
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        consentPrisma.consentEvent.delete({ where: { id: firstEventId } }),
      ).rejects.toThrow(BadRequestException);
    });

    // When running under omnigrc_consent_app, raw SQL UPDATE on consent_events must ALSO fail at DB level
    if (process.env.CONSENT_DATABASE_URL?.includes('omnigrc_consent_app')) {
      await expect(
        TenantContext.run({ isSystemContext: true }, async () => {
          await consentPrisma.$executeRawUnsafe(
            `UPDATE consent.consent_events SET action = 'DENY' WHERE id = $1`,
            firstEventId,
          );
        }),
      ).rejects.toThrow(/permission denied/i);
    }

    // Superuser tampering test: simulate DB compromise altering historical event -> hash mismatch detected
    await consentAdminPrisma.$executeRawUnsafe(
      `UPDATE consent.consent_events SET action = 'DENY' WHERE id = $1`,
      firstEventId,
    );

    const verifyHashErr = await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(subjectRef)}/verify`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(verifyHashErr.body.valid).toBe(false);
    expect(verifyHashErr.body.brokenAtEventId).toBe(firstEventId);
    expect(verifyHashErr.body.reason).toContain('hash mismatch');

    // Checkpoint mismatch check on another subject: alter checkpoint metadata in main DB to simulate chain rewrite
    const rewriteSubjectRef = `CONCURRENT-${ts}`;
    const rewriteState = await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(rewriteSubjectRef)}/state`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    const rewriteSubjectId = rewriteState.body.subject.id;

    await TenantContext.run({ isSystemContext: true }, async () => {
      const cpEntry = await prisma.auditLogEntry.findFirst({
        where: { organizationId: orgAId, action: 'CONSENT_CHAIN_CHECKPOINT' },
        orderBy: { createdAt: 'desc' },
      });
      expect(cpEntry).toBeTruthy();
      const meta = JSON.parse(JSON.stringify(cpEntry!.metadata));
      meta.subjectHeads[rewriteSubjectId].hash = '0'.repeat(64);
      await prisma.auditLogEntry.update({
        where: { id: cpEntry!.id },
        data: { metadata: meta },
      });
    });

    const verifyCpErr = await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(rewriteSubjectRef)}/verify`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(verifyCpErr.body.valid).toBe(false);
    expect(verifyCpErr.body.reason).toContain('Checkpoint mismatch');
  });
});
