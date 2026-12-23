import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import { PrismaClient as ConsentAdminPrismaClient } from '@prisma/consent-client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConsentService } from '../src/consent/consent.service';
import { clearConsentRateLimitBucketsForTesting } from '../src/consent/consent-api-key.guard';
import { signSubjectToken } from '../src/consent/consent-crypto.util';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { TenantContext } from '../src/tenant/tenant.context';

function resolveAdminConsentUrl(): string {
  const base =
    process.env.CONSENT_ADMIN_DATABASE_URL ||
    process.env.DIRECT_URL ||
    'postgresql://postgres:postgrespassword@localhost:5432/omnigrc?schema=consent';
  if (base.includes('schema=')) return base.replace(/schema=[^&]+/, 'schema=consent');
  return base.includes('?') ? `${base}&schema=consent` : `${base}?schema=consent`;
}

describe('Consent Management Phase D — Expiry, Re-Consent, DSR, Notice Approval (e2e on real Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let consentAdminPrisma: ConsentAdminPrismaClient;
  let consentService: ConsentService;
  let jwt: JwtService;

  const ts = Date.now();
  const orgId = `cmp-pd-org-${ts}`;
  let admin1Id: string;
  let admin1Token: string;
  let admin2Token: string;
  let secretKey: string;
  let purposeId: string;
  let expiryPurposeId: string;
  let manualIntId: string;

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
    consentService = app.get(ConsentService);
    jwt = app.get(JwtService);

    await TenantContext.run({ isSystemContext: true }, async () => {
      await prisma.organization.create({
        data: { id: orgId, name: `CMP Phase D Org ${ts}`, onboardingCompleted: true },
      });
      const lic = generateDevSignedLicenseArtifact({
        licenseId: `lic-pd-${ts}`,
        licenseFormatVersion: '2.0',
        organizationId: orgId,
        deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
        entitlements: [
          { code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true },
          { code: 'service:APPROVAL_ENGINE', name: 'Approvals', enabled: true },
        ],
      });
      await prisma.systemLicenseState.create({
        data: {
          organizationId: orgId,
          deploymentId: lic.payload.deploymentId,
          signedArtifactJson: lic as any,
          verifiedAt: new Date(),
          everLicensedCapabilities: ['CONSENT_MANAGEMENT', 'APPROVAL_ENGINE'],
        },
      });
      const a1 = await prisma.user.create({
        data: {
          email: `pd-admin1-${ts}@example.com`,
          name: 'PD Admin One',
          passwordHash: 'hash',
          role: Role.ADMIN,
          organizationId: orgId,
        },
      });
      const a2 = await prisma.user.create({
        data: {
          email: `pd-admin2-${ts}@example.com`,
          name: 'PD Admin Two',
          passwordHash: 'hash',
          role: Role.ADMIN,
          organizationId: orgId,
        },
      });
      admin1Id = a1.id;
      admin1Token = jwt.sign({ sub: a1.id, email: a1.email, role: a1.role, organizationId: orgId });
      admin2Token = jwt.sign({ sub: a2.id, email: a2.email, role: a2.role, organizationId: orgId });
    });

    const skRes = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ name: 'PD Secret Key', type: 'SECRET' })
      .expect(201);
    secretKey = skRes.body.plaintextKey;

    const pRes = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        code: 'PD_MARKETING',
        name: 'PD Marketing',
        legalBasis: 'CONSENT',
        retentionDays: 365,
        status: 'ACTIVE',
      })
      .expect(201);
    purposeId = pRes.body.id;

    const epRes = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        code: 'PD_EXPIRY',
        name: 'PD Expiry Test',
        legalBasis: 'CONSENT',
        retentionDays: 365,
        consentValidityDays: 30,
        status: 'ACTIVE',
      })
      .expect(201);
    expiryPurposeId = epRes.body.id;
    expect(epRes.body.consentValidityDays).toBe(30);

    await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        title: 'PD Notice v1',
        purposeIds: [purposeId, expiryPurposeId],
        language: 'en',
        text: 'Initial notice v1',
        version: 1,
        status: 'ACTIVE',
      })
      .expect(201);

    const miRes = await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        name: 'PD Manual Expiry Queue',
        type: 'MANUAL',
        assigneeUserId: admin1Id,
        subscribedPurposes: ['PD_EXPIRY'],
        slaHours: 24,
        status: 'ACTIVE',
      })
      .expect(201);
    manualIntId = miRes.body.integration.id;
  });

  afterAll(async () => {
    try {
      await consentAdminPrisma.consentExport.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentAcknowledgement.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentDelivery.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentOutboxEvent.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentIntegration.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentDsrRequest.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentOrgSettings.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentEvent.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentState.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentApiKey.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.subject.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.notice.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.purpose.deleteMany({ where: { organizationId: orgId } });
      await consentAdminPrisma.consentAuditOutbox.deleteMany({ where: { organizationId: orgId } });
    } catch {}
    try {
      await TenantContext.run({ isSystemContext: true }, async () => {
        await prisma.approvalDecision.deleteMany({ where: { organizationId: orgId } });
        await prisma.approvalInstanceStep.deleteMany({ where: { approvalInstance: { organizationId: orgId } } });
        await prisma.approvalInstance.deleteMany({ where: { organizationId: orgId } });
        await prisma.notification.deleteMany({ where: { organizationId: orgId } });
        await prisma.complianceTask.deleteMany({ where: { organizationId: orgId } });
        await prisma.auditLogEntry.deleteMany({ where: { organizationId: orgId } });
        await prisma.systemLicenseState.deleteMany({ where: { organizationId: orgId } });
        await prisma.user.deleteMany({ where: { organizationId: orgId } });
        await prisma.organization.deleteMany({ where: { id: orgId } });
      });
    } catch {}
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

  it('D1. expires lapsed grants via job, emits consent.expired to outbox & MANUAL queue, returns EXPIRED, and is idempotent on rerun', async () => {
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        subjectExternalRef: 'PD-EXP-1',
        purposeId: expiryPurposeId,
        action: 'GRANT',
        channel: 'WEB',
        noticeVersion: 1,
      })
      .expect(201);

    // Backdate state updatedAt past consentValidityDays (30d)
    await consentAdminPrisma.$executeRawUnsafe(
      `UPDATE consent.consent_states SET "updatedAt" = NOW() - interval '35 days' WHERE "organizationId" = $1 AND "purposeId" = $2`,
      orgId,
      expiryPurposeId,
    );

    const run1 = await consentService.expireLapsedConsents(orgId);
    expect(run1.expiredCount).toBe(1);

    // Idempotent second run
    const run2 = await consentService.expireLapsedConsents(orgId);
    expect(run2.expiredCount).toBe(0);

    // Check API returns EXPIRED, allowed: false
    const chk = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretKey)
      .send({ subjectRef: 'PD-EXP-1', purposeCode: 'PD_EXPIRY' })
      .expect(201);
    expect(chk.body.allowed).toBe(false);
    expect(chk.body.state).toBe('EXPIRED');
    expect(chk.body.reason).toBe('CONSENT_EXPIRED');

    // Outbox & MANUAL delivery created
    const delCount = await consentAdminPrisma.consentDelivery.count({
      where: { organizationId: orgId, integrationId: manualIntId, eventType: 'consent.expired', status: 'PENDING_ACTION' },
    });
    expect(delCount).toBe(1);
  });

  it('D2. handles non-material vs material notices, grace period, REQUIRES_RECONSENT check, export, and preference banner', async () => {
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        subjectExternalRef: 'PD-REC-1',
        purposeId,
        action: 'GRANT',
        channel: 'WEB',
        noticeVersion: 1,
      })
      .expect(201);

    // Non-material notice v2 keeps grant allowed: true
    await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        title: 'PD Notice v2 (typo fix)',
        purposeIds: [purposeId],
        language: 'en',
        text: 'Minor wording fix',
        version: 2,
        status: 'ACTIVE',
        materialChange: false,
      })
      .expect(201);

    const chkV2 = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretKey)
      .send({ subjectRef: 'PD-REC-1', purposeCode: 'PD_MARKETING' })
      .expect(201);
    expect(chkV2.body.allowed).toBe(true);
    expect(chkV2.body.state).toBe('GRANT');

    // Material notice v3 with 7-day grace period -> allowed inside grace
    const n3 = await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        title: 'PD Notice v3 (material with grace)',
        purposeIds: [purposeId],
        language: 'en',
        text: 'Material change v3',
        version: 3,
        status: 'ACTIVE',
        materialChange: true,
        reconsentGraceDays: 7,
      })
      .expect(201);
    expect(n3.body.affectedReconsentCount).toBe(1);

    const chkGrace = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretKey)
      .send({ subjectRef: 'PD-REC-1', purposeCode: 'PD_MARKETING' })
      .expect(201);
    expect(chkGrace.body.allowed).toBe(true);
    expect(chkGrace.body.reconsentRequired).toBe(true);

    // Preference centre shows banner
    const tok = signSubjectToken({ organizationId: orgId, subjectRef: 'PD-REC-1', scope: 'PREFERENCES' });
    const prefRes = await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(tok.token)}`)
      .expect(200);
    expect(prefRes.body.reconsentRequiredCount).toBe(1);
    expect(prefRes.body.reconsentBanner).toBeTruthy();

    // Expire grace period -> check flips to REQUIRES_RECONSENT / NOTICE_CHANGED
    await consentAdminPrisma.$executeRawUnsafe(
      `UPDATE consent.consent_states SET "reconsentDueAt" = NOW() - interval '1 hour' WHERE "organizationId" = $1 AND "purposeId" = $2`,
      orgId,
      purposeId,
    );
    const chkAfter = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretKey)
      .send({ subjectRef: 'PD-REC-1', purposeCode: 'PD_MARKETING' })
      .expect(201);
    expect(chkAfter.body.allowed).toBe(false);
    expect(chkAfter.body.state).toBe('REQUIRES_RECONSENT');
    expect(chkAfter.body.reason).toBe('NOTICE_CHANGED');

    // Needs re-consent export & metrics count
    const mRes = await request(app.getHttpServer())
      .get('/consent/metrics')
      .set('Authorization', `Bearer ${admin1Token}`)
      .expect(200);
    expect(mRes.body.reconsentRequiredCount).toBeGreaterThanOrEqual(1);

    const expRes = await request(app.getHttpServer())
      .post('/consent/exports')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ exportType: 'NEEDS_RECONSENT', format: 'CSV', purposeCode: 'PD_MARKETING' })
      .expect(201);
    const dlRes = await request(app.getHttpServer())
      .get(`/consent/exports/${expRes.body.export.id}/download`)
      .set('Authorization', `Bearer ${admin1Token}`)
      .expect(200);
    expect(dlRes.text).toContain('PD-REC-1');

    // Re-grant under v3 clears re-consent
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        subjectExternalRef: 'PD-REC-1',
        purposeId,
        action: 'GRANT',
        channel: 'PREFERENCE_CENTRE',
        noticeVersion: 3,
      })
      .expect(201);
    const chkCleared = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretKey)
      .send({ subjectRef: 'PD-REC-1', purposeCode: 'PD_MARKETING' })
      .expect(201);
    expect(chkCleared.body.allowed).toBe(true);
    expect(chkCleared.body.state).toBe('GRANT');
  });

  it('D3. supports NOMINATION, per-type due days, full DSR status flow, verification, ACCESS summary export, and linked withdrawal/erasure events', async () => {
    // Shipped default templates are empty (no legal wording)
    const initialSettings = await request(app.getHttpServer())
      .get('/consent/settings')
      .set('Authorization', `Bearer ${admin1Token}`)
      .expect(200);
    expect(initialSettings.body.dsrResponseTemplates).toEqual({});

    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({
        dsrDueDaysByType: { NOMINATION: 14, WITHDRAWAL: 5 },
        dsrResponseTemplates: { ACCESS: 'Org custom response note' },
      })
      .expect(200);

    // NOMINATION DSR starts RECEIVED with 14-day due date
    const nom = await request(app.getHttpServer())
      .post('/consent/dsr')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ type: 'NOMINATION', subjectRef: 'PD-REC-1', details: 'Nominate representative' })
      .expect(201);
    expect(nom.body.status).toBe('RECEIVED');
    const daysOut = Math.round((new Date(nom.body.dueAt).getTime() - Date.now()) / 86_400_000);
    expect(daysOut).toBeGreaterThanOrEqual(13);
    expect(daysOut).toBeLessThanOrEqual(15);

    // Transition VERIFYING with STAFF_VERIFIED -> IN_PROGRESS -> RESPONDED -> CLOSED
    const ver = await request(app.getHttpServer())
      .patch(`/consent/dsr/${nom.body.id}`)
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ status: 'VERIFYING', verificationMethod: 'STAFF_VERIFIED' })
      .expect(200);
    expect(ver.body.verificationMethod).toBe('STAFF_VERIFIED');
    expect(ver.body.verifiedByUserId).toBe(admin1Id);
    expect(ver.body.verifiedAt).toBeTruthy();

    await request(app.getHttpServer())
      .patch(`/consent/dsr/${nom.body.id}`)
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ status: 'CLOSED' })
      .expect(400); // resolutionNote required

    const closed = await request(app.getHttpServer())
      .patch(`/consent/dsr/${nom.body.id}`)
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ status: 'CLOSED', resolutionNote: 'Verified and closed.' })
      .expect(200);
    expect(closed.body.status).toBe('CLOSED');

    // ACCESS DSR produces per-subject CSV & JSON summary export
    const acc = await request(app.getHttpServer())
      .post('/consent/dsr')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ type: 'ACCESS', subjectRef: 'PD-REC-1' })
      .expect(201);
    const accCsv = await request(app.getHttpServer())
      .post(`/consent/dsr/${acc.body.id}/access-export`)
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ format: 'CSV' })
      .expect(201);
    expect(accCsv.body.export.exportType).toBe('DSR_ACCESS_SUMMARY');
    const accJson = await request(app.getHttpServer())
      .post(`/consent/dsr/${acc.body.id}/access-export`)
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ format: 'JSON' })
      .expect(201);
    expect(accJson.body.export.format).toBe('JSON');

    // WITHDRAWAL DSR links consent events it produced
    const wDsr = await request(app.getHttpServer())
      .post('/consent/dsr')
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ type: 'WITHDRAWAL', subjectRef: 'PD-REC-1' })
      .expect(201);
    const wClosed = await request(app.getHttpServer())
      .patch(`/consent/dsr/${wDsr.body.id}`)
      .set('Authorization', `Bearer ${admin1Token}`)
      .send({ status: 'CLOSED', resolutionNote: 'Withdrawn all active grants.' })
      .expect(200);
    expect(wClosed.body.linkedEventIds.length).toBeGreaterThanOrEqual(1);
  });

  it('D4. gates notice publishing through Approval Center when CONSENT_NOTICE_APPROVAL is on and blocks self-approval', async () => {
    process.env.CONSENT_NOTICE_APPROVAL = 'true';
    try {
      // Direct ACTIVE create blocked
      await request(app.getHttpServer())
        .post('/consent/notices')
        .set('Authorization', `Bearer ${admin1Token}`)
        .send({
          title: 'PD Direct Active Blocked',
          purposeIds: [purposeId],
          language: 'en',
          text: 'Should be blocked',
          version: 10,
          status: 'ACTIVE',
        })
        .expect(400);

      // Create DRAFT
      const draft = await request(app.getHttpServer())
        .post('/consent/notices')
        .set('Authorization', `Bearer ${admin1Token}`)
        .send({
          title: 'PD Approved Notice v10',
          purposeIds: [purposeId],
          language: 'en',
          text: 'Requires two-person approval',
          version: 10,
          status: 'DRAFT',
          materialChange: true,
        })
        .expect(201);

      // Direct publish blocked before approval
      await request(app.getHttpServer())
        .post(`/consent/notices/${draft.body.id}/publish`)
        .set('Authorization', `Bearer ${admin1Token}`)
        .expect(400);

      // Request approval via Approval Center
      const reqRes = await request(app.getHttpServer())
        .post(`/consent/notices/${draft.body.id}/request-approval`)
        .set('Authorization', `Bearer ${admin1Token}`)
        .expect(201);
      expect(reqRes.body.approvalInstance.resourceType).toBe('CONSENT_NOTICE');
      expect(reqRes.body.notice.approvalStatus).toBe('PENDING');

      // Self-approval blocked (403)
      await request(app.getHttpServer())
        .post(`/consent/notices/${draft.body.id}/decision`)
        .set('Authorization', `Bearer ${admin1Token}`)
        .send({ action: 'APPROVE', comment: 'Trying to self-approve' })
        .expect(403);

      // Different approver approves
      const appRes = await request(app.getHttpServer())
        .post(`/consent/notices/${draft.body.id}/decision`)
        .set('Authorization', `Bearer ${admin2Token}`)
        .send({ action: 'APPROVE', comment: 'Reviewed and approved' })
        .expect(201);
      expect(appRes.body.notice.approvalStatus).toBe('APPROVED');

      // Now publish succeeds
      const pubRes = await request(app.getHttpServer())
        .post(`/consent/notices/${draft.body.id}/publish`)
        .set('Authorization', `Bearer ${admin1Token}`)
        .expect(201);
      expect(pubRes.body.status).toBe('ACTIVE');
    } finally {
      delete process.env.CONSENT_NOTICE_APPROVAL;
    }
  });
});
