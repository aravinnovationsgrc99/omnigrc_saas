import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import * as request from 'supertest';
import { PrismaClient as ConsentAdminPrismaClient } from '@prisma/consent-client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConsentPrismaService } from '../src/consent/consent-prisma.service';
import { ConsentIntegrationsService } from '../src/consent/consent-integrations.service';
import { clearConsentRateLimitBucketsForTesting } from '../src/consent/consent-api-key.guard';
import { signSubjectToken } from '../src/consent/consent-crypto.util';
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

describe('Consent Management Phase B — Standalone (no-API) Mode (e2e on real Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let consentPrisma: ConsentPrismaService;
  let consentAdminPrisma: ConsentAdminPrismaClient;
  let integrationsService: ConsentIntegrationsService;
  let jwt: JwtService;

  const ts = Date.now();
  const orgAId = `cmp-pb-org-a-${ts}`;
  const orgBId = `cmp-pb-org-b-${ts}`;

  let orgAAdminId: string;
  let orgAAnalystId: string;
  let orgAAdminToken: string;
  let orgAAnalystToken: string;
  let orgAAuditorToken: string;
  let orgBAdminToken: string;

  let purposeId: string;
  let noticeId: string;
  let manualIntegrationId: string;
  let createdExportId: string;
  let createdExportToken: string;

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
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(PrismaService);
    consentPrisma = app.get(ConsentPrismaService);
    integrationsService = app.get(ConsentIntegrationsService);
    jwt = app.get(JwtService);

    await TenantContext.run({ isSystemContext: true }, async () => {
      for (const [id, name] of [
        [orgAId, `CMP Phase B Org A ${ts}`],
        [orgBId, `CMP Phase B Org B ${ts}`],
      ] as const) {
        await prisma.organization.create({
          data: { id, name, onboardingCompleted: true },
        });
        const lic = generateDevSignedLicenseArtifact({
          licenseId: `lic-pb-${id}`,
          licenseFormatVersion: '2.0',
          organizationId: id,
          deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
          entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
        });
        await prisma.systemLicenseState.create({
          data: {
            organizationId: id,
            deploymentId: lic.payload.deploymentId,
            signedArtifactJson: lic as any,
            verifiedAt: new Date(),
            everLicensedCapabilities: ['CONSENT_MANAGEMENT'],
          },
        });
      }

      const adminA = await prisma.user.create({
        data: {
          email: `pb-admin-a-${ts}@example.com`,
          name: 'PB Admin A',
          passwordHash: 'hash',
          role: Role.ADMIN,
          organizationId: orgAId,
          emailNotifications: true,
        },
      });
      const analystA = await prisma.user.create({
        data: {
          email: `pb-analyst-a-${ts}@example.com`,
          name: 'PB Analyst A',
          passwordHash: 'hash',
          role: Role.ANALYST,
          organizationId: orgAId,
          emailNotifications: true,
        },
      });
      const auditorA = await prisma.user.create({
        data: {
          email: `pb-auditor-a-${ts}@example.com`,
          name: 'PB Auditor A',
          passwordHash: 'hash',
          role: Role.EXTERNAL_AUDITOR,
          organizationId: orgAId,
        },
      });
      const adminB = await prisma.user.create({
        data: {
          email: `pb-admin-b-${ts}@example.com`,
          name: 'PB Admin B',
          passwordHash: 'hash',
          role: Role.ADMIN,
          organizationId: orgBId,
        },
      });

      orgAAdminId = adminA.id;
      orgAAnalystId = analystA.id;

      const signJwt = (u: { id: string; email: string; role: string; organizationId: string }) =>
        jwt.sign({ sub: u.id, email: u.email, role: u.role, organizationId: u.organizationId });

      orgAAdminToken = signJwt(adminA);
      orgAAnalystToken = signJwt(analystA);
      orgAAuditorToken = signJwt(auditorA);
      orgBAdminToken = signJwt(adminB);
    });

    // Seed active purpose + notice in Org A
    const pRes = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        code: 'MARKETING_PB',
        name: 'Marketing Outreach',
        legalBasis: 'CONSENT',
        retentionDays: 365,
        status: 'ACTIVE',
      })
      .expect(201);
    purposeId = pRes.body.id;

    const nRes = await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        title: 'Phase B Privacy Notice',
        purposeIds: [purposeId],
        language: 'en',
        text: 'Notice text for Phase B standalone testing.',
        version: 1,
        status: 'ACTIVE',
      })
      .expect(201);
    noticeId = nRes.body.id;
  });

  afterAll(async () => {
    try {
      await consentAdminPrisma.consentExport.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.consentAcknowledgement.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.consentDelivery.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.consentOutboxEvent.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.consentIntegration.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.consentEvent.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.consentState.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.consentTokenNonce.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.subject.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.notice.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.purpose.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentAdminPrisma.consentAuditOutbox.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
    } catch {
      // ignore cleanup errors on append-only tables if restricted
    }
    try {
      await TenantContext.run({ isSystemContext: true }, async () => {
        await prisma.notification.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
        await prisma.complianceTask.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
        await prisma.risk.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
        await prisma.evidence.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
        await prisma.auditLogEntry.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
        await prisma.systemLicenseState.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
        await prisma.user.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
        await prisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
      });
    } catch {
      // ignore
    }
    await consentAdminPrisma.$disconnect();
    await app.close();
  });

  it('0. verifies omnigrc_app and omnigrc_consent_app roles have no superuser or BYPASSRLS', async () => {
    const roles = await prisma.$queryRawUnsafe<
      Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
    >(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('omnigrc_app', 'omnigrc_consent_app') ORDER BY rolname`,
    );
    expect(roles.length).toBeGreaterThanOrEqual(2);
    for (const r of roles) {
      expect(r.rolsuper).toBe(false);
      expect(r.rolbypassrls).toBe(false);
    }
  });

  it('B2. rejects PII columns, enforces max rows, supports dry-run & idempotent ADMIN-only subject import', async () => {
    // Template download
    const tpl = await request(app.getHttpServer())
      .get('/consent/subjects/import/template')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(tpl.text).toContain('externalRef,language,isMinor,guardianRef');

    // PII rejection
    const piiRes = await request(app.getHttpServer())
      .post('/consent/subjects/import')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ csv: 'externalRef,email,phone\nS1,a@b.com,12345', dryRun: true })
      .expect(400);
    expect(String(piiRes.body.message)).toMatch(/personal data columns/i);

    // RBAC: ANALYST & EXTERNAL_AUDITOR denied
    await request(app.getHttpServer())
      .post('/consent/subjects/import')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .send({ csv: 'externalRef,language,isMinor,guardianRef\nS1,en,false,', dryRun: true })
      .expect(403);
    await request(app.getHttpServer())
      .post('/consent/subjects/import')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .send({ csv: 'externalRef,language,isMinor,guardianRef\nS1,en,false,', dryRun: true })
      .expect(403);

    // Max rows cap
    const prevMax = process.env.CONSENT_IMPORT_MAX_ROWS;
    process.env.CONSENT_IMPORT_MAX_ROWS = '2';
    try {
      await request(app.getHttpServer())
        .post('/consent/subjects/import')
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .send({
          csv: 'externalRef,language,isMinor,guardianRef\nS1,en,false,\nS2,en,false,\nS3,en,false,',
          dryRun: true,
        })
        .expect(400);
    } finally {
      if (prevMax === undefined) delete process.env.CONSENT_IMPORT_MAX_ROWS;
      else process.env.CONSENT_IMPORT_MAX_ROWS = prevMax;
    }

    // Dry-run preview with 1 valid + 1 invalid row
    const dryRes = await request(app.getHttpServer())
      .post('/consent/subjects/import')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        csv: 'externalRef,language,isMinor,guardianRef\nPB-S1,en,false,\nPB-S1,en,false,\nPB-BAD,en,maybe,',
        dryRun: true,
      })
      .expect(201);
    expect(dryRes.body.dryRun).toBe(true);
    expect(dryRes.body.wouldCreate).toBe(1);
    expect(dryRes.body.errorRows).toBe(2);

    // Commit valid CSV twice (idempotent upsert)
    const goodCsv = 'externalRef,language,isMinor,guardianRef\nPB-PARENT,en,false,\nPB-CHILD,en,true,PB-PARENT';
    const commit1 = await request(app.getHttpServer())
      .post('/consent/subjects/import')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ csv: goodCsv, dryRun: false })
      .expect(201);
    expect(commit1.body.createdCount).toBe(2);

    const commit2 = await request(app.getHttpServer())
      .post('/consent/subjects/import')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ csv: goodCsv, dryRun: false })
      .expect(201);
    expect(commit2.body.createdCount).toBe(0);
    expect(commit2.body.updatedCount).toBe(2);

    // Metadata-only audit log
    const audit = await TenantContext.run({ organizationId: orgAId }, () =>
      prisma.auditLogEntry.findFirst({
        where: { organizationId: orgAId, action: 'CONSENT_SUBJECTS_IMPORTED' },
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit?.metadata)).not.toContain('PB-PARENT');
  });

  it('B3. generates preference links (JSON & CSV) and enforces expired, revoked, wrong subject, and replay checks', async () => {
    const genRes = await request(app.getHttpServer())
      .post('/consent/links/generate')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ subjectRefs: ['PB-PARENT', 'PB-LINK-2'], ttlSeconds: 3600, format: 'json' })
      .expect(201);
    expect(genRes.body.links).toHaveLength(2);
    expect(genRes.body.note).toMatch(/no SMS or email/i);

    const linkToken = genRes.body.links[0].token;

    // CSV format
    const csvRes = await request(app.getHttpServer())
      .post('/consent/links/generate')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ subjectRefs: ['PB-PARENT'], format: 'csv' })
      .expect(201);
    expect(csvRes.text).toContain('externalRef,link,expiresAt');
    expect(csvRes.text).toContain('PB-PARENT');

    // Valid token reads preferences
    await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(linkToken)}`)
      .expect(200);

    // Wrong subject rejected
    await request(app.getHttpServer())
      .post('/v1/consent/preferences/submit')
      .send({
        token: linkToken,
        subjectRef: 'WRONG-SUBJECT',
        purposes: [{ code: 'MARKETING_PB', action: 'GRANT' }],
      })
      .expect(403);

    // Single-use replay rejected
    const singleUseRes = await request(app.getHttpServer())
      .post('/consent/links/generate')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ subjectRefs: ['PB-LINK-2'], ttlSeconds: 3600, singleUse: true })
      .expect(201);
    const singleToken = singleUseRes.body.links[0].token;

    await request(app.getHttpServer())
      .post('/v1/consent/preferences/submit')
      .send({
        token: singleToken,
        purposes: [{ code: 'MARKETING_PB', action: 'GRANT' }],
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/v1/consent/preferences/submit')
      .send({
        token: singleToken,
        purposes: [{ code: 'MARKETING_PB', action: 'WITHDRAW' }],
      })
      .expect(401);

    // Expired token rejected (sign with iat/exp in past)
    const expiredTokenPayload = Buffer.from(
      JSON.stringify({
        exp: Math.floor(Date.now() / 1000) - 10,
        iat: Math.floor(Date.now() / 1000) - 60,
        nonce: crypto.randomBytes(16).toString('hex'),
        tenant: orgAId,
        subjectRef: 'PB-PARENT',
        scope: 'PREFERENCES',
      }),
    ).toString('base64url');
    const expiredSig = crypto
      .createHmac('sha256', process.env.CONSENT_SUBJECT_TOKEN_SECRET!)
      .update(expiredTokenPayload, 'utf8')
      .digest('base64url');
    await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(`${expiredTokenPayload}.${expiredSig}`)}`)
      .expect(401);

    // Revoke subject links (ANALYST denied, ADMIN allowed)
    await request(app.getHttpServer())
      .post('/consent/subjects/PB-PARENT/revoke-links')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post('/consent/subjects/PB-PARENT/revoke-links')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(201);

    await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(linkToken)}`)
      .expect(401);
  });

  it('B4. records staff-assisted consent with scanned form evidence and denies EXTERNAL_AUDITOR', async () => {
    // Auditor denied
    await request(app.getHttpServer())
      .post('/consent/staff-capture')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .send({
        subjectExternalRef: 'PB-STAFF-1',
        channel: 'IN_PERSON',
        purposes: [{ code: 'MARKETING_PB', action: 'GRANT' }],
        confirmedNoticeShown: true,
      })
      .expect(403);

    // Confirmation checkbox required
    await request(app.getHttpServer())
      .post('/consent/staff-capture')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .send({
        subjectExternalRef: 'PB-STAFF-1',
        channel: 'PAPER',
        purposes: [{ code: 'MARKETING_PB', action: 'GRANT' }],
        confirmedNoticeShown: false,
      })
      .expect(400);

    // Invalid channel rejected
    await request(app.getHttpServer())
      .post('/consent/staff-capture')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .send({
        subjectExternalRef: 'PB-STAFF-1',
        channel: 'SMS_BOT',
        purposes: [{ code: 'MARKETING_PB', action: 'GRANT' }],
        confirmedNoticeShown: true,
      })
      .expect(400);

    // Valid multipart upload with scanned proof form
    const res = await request(app.getHttpServer())
      .post('/consent/staff-capture')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .field('subjectExternalRef', 'PB-STAFF-1')
      .field('channel', 'PAPER')
      .field('language', 'en')
      .field('noticeId', noticeId)
      .field('confirmedNoticeShown', 'true')
      .field('purposes', JSON.stringify([{ code: 'MARKETING_PB', action: 'GRANT' }]))
      .attach('file', Buffer.from('Signed paper consent proof content', 'utf8'), {
        filename: 'signed-consent-form.txt',
        contentType: 'text/plain',
      })
      .expect(201);

    expect(res.body.actorType).toBe('STAFF');
    expect(res.body.actorUserId).toBe(orgAAnalystId);
    expect(res.body.evidence?.id).toBeTruthy();
    expect(res.body.evidence?.checksum).toBeTruthy();
    expect(res.body.recorded[0].proofEvidenceId).toBe(res.body.evidence.id);
    expect(res.body.recorded[0].proofEvidenceHash).toBe(res.body.evidence.checksum);

    // Verify hash chain integrity
    const verifyRes = await request(app.getHttpServer())
      .get('/consent/subjects/PB-STAFF-1/verify')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .expect(200);
    expect(verifyRes.body.valid).toBe(true);
  });

  it('B5. imports legacy consent events with batchId and binds occurredAt + recordedAt in hash chain', async () => {
    // Reject ANALYST
    await request(app.getHttpServer())
      .post('/consent/events/import')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .send({
        csv: 'externalRef,purposeCode,action,occurredAt,sourceLabel\nPB-LEG-1,MARKETING_PB,GRANT,2026-01-10T00:00:00Z,Binder1',
        dryRun: true,
      })
      .expect(403);

    // Dry run rejects unknown purpose & future date
    const badDry = await request(app.getHttpServer())
      .post('/consent/events/import')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        csv: 'externalRef,purposeCode,action,occurredAt,sourceLabel\nPB-LEG-1,NO_SUCH_PURPOSE,GRANT,2026-01-10T00:00:00Z,Binder1\nPB-LEG-2,MARKETING_PB,GRANT,2099-01-01T00:00:00Z,Binder1',
        dryRun: true,
      })
      .expect(201);
    expect(badDry.body.errorRows).toBe(2);

    // Valid import
    const commit = await request(app.getHttpServer())
      .post('/consent/events/import')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        csv: 'externalRef,purposeCode,action,occurredAt,sourceLabel\nPB-LEG-1,MARKETING_PB,GRANT,2026-01-10T10:00:00Z,LegacyBinder',
        dryRun: false,
      })
      .expect(201);
    expect(commit.body.batchId).toMatch(/^imp_/);
    expect(commit.body.importedCount).toBe(1);

    const stateRes = await request(app.getHttpServer())
      .get('/consent/subjects/PB-LEG-1/state')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(stateRes.body.events[0].source).toBe('IMPORTED');
    expect(stateRes.body.events[0].batchId).toBe(commit.body.batchId);
    expect(stateRes.body.chainVerification.valid).toBe(true);

    // Verify changing recordedAt directly breaks hash chain check (proves recordedAt is bound in hash)
    const evId = stateRes.body.events[0].id;
    const origRecordedAt = stateRes.body.events[0].recordedAt;
    await consentAdminPrisma.$executeRawUnsafe(
      `UPDATE consent.consent_events SET "recordedAt" = "recordedAt" + interval '10 seconds' WHERE id = $1`,
      evId,
    );
    const tampered = await request(app.getHttpServer())
      .get('/consent/subjects/PB-LEG-1/verify')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(tampered.body.valid).toBe(false);

    // Restore original recordedAt
    await consentAdminPrisma.$executeRawUnsafe(
      `UPDATE consent.consent_events SET "recordedAt" = $2::timestamp WHERE id = $1`,
      evId,
      origRecordedAt,
    );
  });

  it('B6. creates MANUAL integration deliveries (PENDING_ACTION), sends in-app notification without email, enforces ordering, SLA breach, and cross-tenant isolation', async () => {
    const intRes = await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        name: 'Legacy CRM Manual Queue',
        type: 'MANUAL',
        assigneeUserId: orgAAnalystId,
        notifyEmail: false,
        subscribedPurposes: ['MARKETING_PB'],
        slaHours: 1,
        status: 'ACTIVE',
      })
      .expect(201);
    manualIntegrationId = intRes.body.integration.id;
    expect(intRes.body.integration.type).toBe('MANUAL');
    expect(intRes.body.integration.endpointUrl).toBeNull();

    // Two withdrawals for the same subject -> seq 1 & seq 2
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: 'PB-MANUAL-1',
        purposeCode: 'MARKETING_PB',
        action: 'WITHDRAW',
        channel: 'WEB',
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: 'PB-MANUAL-1',
        purposeCode: 'MARKETING_PB',
        action: 'EXPIRE',
        channel: 'SYSTEM',
      })
      .expect(201);

    // In-app notification created, email NOT sent (notifyEmail: false)
    const notifs = await TenantContext.run({ organizationId: orgAId }, () =>
      prisma.notification.findMany({
        where: { organizationId: orgAId, userId: orgAAnalystId, entityType: 'CONSENT_DELIVERY' },
      }),
    );
    expect(notifs.length).toBeGreaterThanOrEqual(2);
    expect(notifs.every((n) => n.emailSentAt === null)).toBe(true);

    // My actions filter for analyst
    const myDel = await request(app.getHttpServer())
      .get('/consent/deliveries?filter=my_actions')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .expect(200);
    const items = myDel.body.items.filter((d: any) => d.integrationId === manualIntegrationId);
    expect(items).toHaveLength(2);
    const seq1 = items.find((d: any) => d.subjectSeq === 1);
    const seq2 = items.find((d: any) => d.subjectSeq === 2);
    expect(seq1.status).toBe('PENDING_ACTION');

    // Cross-tenant isolation: Org B cannot act on Org A's delivery
    await request(app.getHttpServer())
      .post(`/consent/deliveries/${seq1.id}/action`)
      .set('Authorization', `Bearer ${orgBAdminToken}`)
      .send({ status: 'APPLIED', reason: 'cross-tenant probe' })
      .expect(404);

    // Ordering enforced: seq 2 cannot be completed before seq 1
    await request(app.getHttpServer())
      .post(`/consent/deliveries/${seq2.id}/action`)
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .send({ status: 'APPLIED', reason: 'out of order' })
      .expect(409);

    // SLA breach evaluation on seq 1 at 2.5x SLA creates 1 task and 1 risk (idempotent on rerun)
    const futureNow = new Date(Date.now() + 3 * 3600_000);
    const sla1 = await integrationsService.evaluateSlaBreaches(orgAId, futureNow);
    expect(sla1.tasksCreated).toBe(1);
    expect(sla1.risksCreated).toBe(1);
    const sla2 = await integrationsService.evaluateSlaBreaches(orgAId, futureNow);
    expect(sla2.tasksCreated).toBe(0);
    expect(sla2.risksCreated).toBe(0);

    // Complete seq 1 then seq 2
    const act1 = await request(app.getHttpServer())
      .post(`/consent/deliveries/${seq1.id}/action`)
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .send({ status: 'APPLIED', reason: 'Removed from legacy CRM export.' })
      .expect(201);
    expect(act1.body.status).toBe('ACKNOWLEDGED');

    const act2 = await request(app.getHttpServer())
      .post(`/consent/deliveries/${seq2.id}/action`)
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .send({ status: 'NOT_APPLICABLE', reason: 'Already removed.' })
      .expect(201);
    expect(act2.body.status).toBe('ACKNOWLEDGED');
  });

  it('B7. creates audited do-not-process and changes-since exports with SHA-256 and expiring download links (ADMIN/ANALYST only)', async () => {
    // EXTERNAL_AUDITOR denied
    await request(app.getHttpServer())
      .get('/consent/exports')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post('/consent/exports')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .send({ exportType: 'DO_NOT_PROCESS', format: 'CSV', purposeCode: 'MARKETING_PB' })
      .expect(403);

    // Do-not-process CSV
    const expRes = await request(app.getHttpServer())
      .post('/consent/exports')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .send({ exportType: 'DO_NOT_PROCESS', format: 'CSV', purposeCode: 'MARKETING_PB' })
      .expect(201);
    expect(expRes.body.export.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(expRes.body.export.rowCount).toBeGreaterThanOrEqual(1);
    createdExportId = expRes.body.export.id;
    createdExportToken = expRes.body.downloadToken;

    // Valid download returns CSV + X-Content-SHA256
    const dlRes = await request(app.getHttpServer())
      .get(`/consent/exports/${createdExportId}/download?token=${encodeURIComponent(createdExportToken)}`)
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .expect(200);
    expect(dlRes.headers['x-content-sha256']).toBe(expRes.body.export.sha256);
    expect(dlRes.text).toContain('externalRef,state,since');
    expect(dlRes.text).toContain('PB-MANUAL-1');

    // Tampered token rejected
    await request(app.getHttpServer())
      .get(`/consent/exports/${createdExportId}/download?token=bad.sig`)
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .expect(403);

    // Changes-since JSON
    const chgRes = await request(app.getHttpServer())
      .post('/consent/exports')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ exportType: 'CHANGES_SINCE', format: 'JSON', cursor: 0 })
      .expect(201);
    expect(chgRes.body.export.rowCount).toBeGreaterThanOrEqual(1);

    // Audit entry written
    const audit = await TenantContext.run({ organizationId: orgAId }, () =>
      prisma.auditLogEntry.findFirst({
        where: { organizationId: orgAId, action: 'CONSENT_EXPORT_CREATED', entityId: createdExportId },
      }),
    );
    expect(audit).toBeTruthy();

    // Expire the export row and verify 410 Gone
    await consentAdminPrisma.$executeRawUnsafe(
      `UPDATE consent.consent_exports SET "expiresAt" = NOW() - interval '1 minute' WHERE id = $1`,
      createdExportId,
    );
    await request(app.getHttpServer())
      .get(`/consent/exports/${createdExportId}/download`)
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .expect(410);
  });
});
