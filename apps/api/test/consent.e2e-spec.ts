import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConsentPrismaService } from '../src/consent/consent-prisma.service';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { TenantContext } from '../src/tenant/tenant.context';

describe('Consent Management Module Core (e2e on real Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let consentPrisma: ConsentPrismaService;
  let jwt: JwtService;

  const ts = Date.now();
  const orgAId = `consent-e2e-org-a-${ts}`;
  const orgBId = `consent-e2e-org-b-${ts}`;
  const orgCId = `consent-e2e-org-c-${ts}`;

  let orgAAdminToken: string;
  let orgAAuditorToken: string;
  let orgBAdminToken: string;
  let orgCAdminToken: string;

  let purposeId: string;
  let noticeId: string;
  const subjectRef = `E2E-SUBJ-${ts}`;
  let firstEventId: string;

  beforeAll(async () => {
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
        data: { organizationId: orgAId, deploymentId: licA.payload.deploymentId, signedArtifactJson: licA as any, verifiedAt: new Date() },
      });
      await prisma.systemLicenseState.create({
        data: { organizationId: orgBId, deploymentId: licB.payload.deploymentId, signedArtifactJson: licB as any, verifiedAt: new Date() },
      });
      await prisma.systemLicenseState.create({
        data: { organizationId: orgCId, deploymentId: licC.payload.deploymentId, signedArtifactJson: licC as any, verifiedAt: new Date() },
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
      orgAAuditorToken = await makeUser(`u-a-aud-${ts}`, `a-aud-${ts}@test.local`, orgAId, Role.EXTERNAL_AUDITOR);
      orgBAdminToken = await makeUser(`u-b-adm-${ts}`, `b-adm-${ts}@test.local`, orgBId, Role.ADMIN);
      orgCAdminToken = await makeUser(`u-c-adm-${ts}`, `c-adm-${ts}@test.local`, orgCId, Role.ADMIN);
    });
  });

  afterAll(async () => {
    if (consentPrisma && prisma) {
      await TenantContext.run({ isSystemContext: true }, async () => {
        for (const orgId of [orgAId, orgBId, orgCId]) {
          await consentPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_states WHERE "organizationId" = $1`, orgId);
          await consentPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_events WHERE "organizationId" = $1`, orgId);
          await consentPrisma.$executeRawUnsafe(`DELETE FROM consent.subjects WHERE "organizationId" = $1`, orgId);
          await consentPrisma.$executeRawUnsafe(`DELETE FROM consent.notices WHERE "organizationId" = $1`, orgId);
          await consentPrisma.$executeRawUnsafe(`DELETE FROM consent.purposes WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM audit_log_entries WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM organization_memberships WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM users WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM system_license_state WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM organizations WHERE id = $1`, orgId);
        }
      });
    }
    if (app) {
      await app.close();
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

    const nRes = await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        title: 'Test Notice v1',
        purposeIds: [purposeId],
        language: 'en',
        text: 'We ask your consent for marketing emails.',
        status: 'ACTIVE',
      })
      .expect(201);
    noticeId = nRes.body.id;

    // GRANT with idempotency key
    const gRes = await request(app.getHttpServer())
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
    expect(gRes.body.deduplicated).toBe(false);
    expect(gRes.body.state.status).toBe('GRANT');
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

  it('5. append-only ConsentEvent blocks ORM update/delete and verifyChain detects SQL tampering', async () => {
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

    // Simulate direct SQL tampering in DB -> verifyChain catches hash mismatch
    await TenantContext.run({ isSystemContext: true }, async () => {
      await consentPrisma.$executeRawUnsafe(
        `UPDATE consent.consent_events SET action = 'DENY' WHERE id = $1`,
        firstEventId,
      );
    });

    const verifyRes = await request(app.getHttpServer())
      .get(`/consent/subjects/${encodeURIComponent(subjectRef)}/verify`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);

    expect(verifyRes.body.valid).toBe(false);
    expect(verifyRes.body.brokenAtEventId).toBe(firstEventId);
    expect(verifyRes.body.reason).toContain('hash mismatch');
  });
});
