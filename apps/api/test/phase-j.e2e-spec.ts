import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ConsentPrismaClient } from '@prisma/consent-client';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';
import { AccessGovernanceService } from '../src/access-governance/access-governance.service';
import { EffectiveServiceStateResolver } from '../src/service-control/effective-service-state-resolver.service';

process.env.SCHEDULER_ENABLED = 'false';

function consentDbUrl(): string {
  const b =
    process.env.DIRECT_URL ||
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgrespassword@localhost:5432/omnigrc';
  return b.includes('schema=') ? b.replace(/schema=[^&]+/, 'schema=consent') : `${b}?schema=consent`;
}

describe('CMP Phase J — Discovery API, DSR Fixes & Access Governance E2E', () => {
  jest.setTimeout(90000);

  let app: INestApplication;
  let prisma: PrismaClient;
  let consentPrisma: ConsentPrismaClient;
  let accessService: AccessGovernanceService;
  let stateResolver: EffectiveServiceStateResolver;

  const ts = Date.now();
  const orgAId = `pj-org-a-${ts}`;
  const orgBId = `pj-org-b-${ts}`;
  const password = `PjStrong!${ts}`;

  let adminAToken = '';
  let analystAToken = '';
  let auditorAToken = '';
  let adminBToken = '';
  let adminAId = '';
  let analystAId = '';
  let auditorAId = '';
  let adminBId = '';

  let dataWriteKey = '';
  let noScopeSecretKey = '';
  let publishableKey = '';

  async function seedOrgWithLicense(orgId: string, name: string, caps: string[]) {
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
    await prisma.organization.create({
      data: { id: orgId, name, onboardingCompleted: true },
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

  async function login(email: string) {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return (res.body.tokens?.accessToken || res.body.accessToken) as string;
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
    accessService = app.get(AccessGovernanceService);
    stateResolver = app.get(EffectiveServiceStateResolver);

    const caps = [
      'CONSENT_MANAGEMENT',
      'DATA_GOVERNANCE',
      'ACCESS_GOVERNANCE',
      'APPROVAL_ENGINE',
      'GRC_CORE_TASKS',
      'GRC_CORE_RISKS',
    ];
    await seedOrgWithLicense(orgAId, `PJ Org A ${ts}`, caps);
    await seedOrgWithLicense(orgBId, `PJ Org B ${ts}`, caps);

    const hash = await bcrypt.hash(password, 10);
    const uAdminA = await prisma.user.create({
      data: { organizationId: orgAId, email: `admin-a-${ts}@pj.test`, name: 'PJ Admin A', passwordHash: hash, role: Role.ADMIN },
    });
    const uAnalystA = await prisma.user.create({
      data: { organizationId: orgAId, email: `analyst-a-${ts}@pj.test`, name: 'PJ Analyst A', passwordHash: hash, role: Role.ANALYST },
    });
    const uAuditorA = await prisma.user.create({
      data: { organizationId: orgAId, email: `auditor-a-${ts}@pj.test`, name: 'PJ Auditor A', passwordHash: hash, role: Role.EXTERNAL_AUDITOR },
    });
    const uAdminB = await prisma.user.create({
      data: { organizationId: orgBId, email: `admin-b-${ts}@pj.test`, name: 'PJ Admin B', passwordHash: hash, role: Role.ADMIN },
    });
    adminAId = uAdminA.id;
    analystAId = uAnalystA.id;
    auditorAId = uAuditorA.id;
    adminBId = uAdminB.id;

    adminAToken = await login(`admin-a-${ts}@pj.test`);
    analystAToken = await login(`analyst-a-${ts}@pj.test`);
    auditorAToken = await login(`auditor-a-${ts}@pj.test`);
    adminBToken = await login(`admin-b-${ts}@pj.test`);

    // Create consent keys (one with data:write, one without, one publishable)
    const k1 = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ name: 'Scanner Key', type: 'SECRET', scopes: ['data:write'], rateLimitPerMin: 200 })
      .expect(201);
    dataWriteKey = k1.body.plaintextKey;

    const k2 = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ name: 'NoScope Key', type: 'SECRET', scopes: [], rateLimitPerMin: 200 })
      .expect(201);
    noScopeSecretKey = k2.body.plaintextKey;

    const k3 = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ name: 'Pub Key', type: 'PUBLISHABLE', allowedOrigins: ['http://localhost:3000'] })
      .expect(201);
    publishableKey = k3.body.plaintextKey;

    // Create a PULL integration subscribed to all Phase J outbound events
    await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        name: 'Phase J Event Consumer',
        type: 'PULL',
        slaHours: 24,
        subscribedEvents: ['access.granted', 'access.revoked', 'access.expired', 'retention.action_required'],
      })
      .expect(201);
  });

  afterAll(async () => {
    try {
      await consentPrisma.dsrPurposeSystemPreference.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentDsrSystemAction.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentDsrRequest.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentDelivery.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentOutboxEvent.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentIntegration.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentApiKey.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentState.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentEvent.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.purpose.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.subject.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    } catch {
      // ignore cleanup error
    }
    await prisma.$disconnect();
    await consentPrisma.$disconnect();
    await app.close();
  });

  it('J0: Minimal RegisteredSystem works without GRC_CORE_ASSETS; DSR enters NEEDS_SYSTEM_SELECTION, remembers choice, and enforces cap warning', async () => {
    // Seed 3 registered systems
    const s1 = await request(app.getHttpServer())
      .post('/data-inventory/systems')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ name: 'Core EHR', owner: 'EHR Owner', type: 'APPLICATION', environment: 'PRODUCTION' })
      .expect(201);
    const s2 = await request(app.getHttpServer())
      .post('/data-inventory/systems')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ name: 'Lab Store', owner: 'Lab Owner', type: 'DATABASE', environment: 'PRODUCTION' })
      .expect(201);
    const s3 = await request(app.getHttpServer())
      .post('/data-inventory/systems')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ name: 'Billing SaaS', owner: 'Billing Owner', type: 'SAAS', environment: 'PRODUCTION' })
      .expect(201);

    // Purpose + granted subject with NO matching DataElement yet
    const p = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ code: 'PJ_CARE', name: 'PJ Care', legalBasis: 'CONSENT' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ subjectExternalRef: 'PJ-PAT-1', purposeId: p.body.id, action: 'GRANT', channel: 'WEB' })
      .expect(201);

    // Create DSR -> must NOT fan out to all 3 systems; must enter NEEDS_SYSTEM_SELECTION
    const dsr1 = await request(app.getHttpServer())
      .post('/consent/dsr')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ type: 'ACCESS', subjectRef: 'PJ-PAT-1', details: 'Need data map' })
      .expect(201);
    expect(dsr1.body.status).toBe('NEEDS_SYSTEM_SELECTION');
    expect(dsr1.body.needsSystemSelection).toBe(true);
    expect(dsr1.body.systemActions.length).toBe(0);

    // Set cap=2, select 3 systems with rememberForPurposes=true -> capped at 2 with warning
    process.env.DSR_FANOUT_MAX_ACTIONS = '2';
    try {
      const selRes = await request(app.getHttpServer())
        .post(`/consent/dsr/${dsr1.body.id}/select-systems`)
        .set('Authorization', `Bearer ${adminAToken}`)
        .send({
          systemIds: [`reg:${s1.body.id}`, `reg:${s2.body.id}`, `reg:${s3.body.id}`],
          rememberForPurposes: true,
        })
        .expect(201);
      expect(selRes.body.createdActions.length).toBe(2);
      expect(selRes.body.warning).toContain('capped at 2');

      // Second DSR for same purpose automatically remembers previous selection (capped at 2)
      const dsr2 = await request(app.getHttpServer())
        .post('/consent/dsr')
        .set('Authorization', `Bearer ${adminAToken}`)
        .send({ type: 'ACCESS', subjectRef: 'PJ-PAT-1', details: 'Second DSR' })
        .expect(201);
      expect(dsr2.body.status).toBe('RECEIVED');
      expect(dsr2.body.systemActions.length).toBe(2);
    } finally {
      delete process.env.DSR_FANOUT_MAX_ACTIONS;
    }
  });

  it('J1 & J2: Inbound discovery API enforces data:write scope, PII guard, dry-run, idempotency, review queue, and approvals', async () => {
    // Missing scope -> 403; publishable -> 403
    await request(app.getHttpServer())
      .post('/v1/data/elements/batch')
      .set('X-API-Key', noScopeSecretKey)
      .send({ elements: [{ externalId: 'el-1', name: 'Meta 1' }] })
      .expect(403);
    await request(app.getHttpServer())
      .post('/v1/data/findings')
      .set('X-API-Key', publishableKey)
      .send({ type: 'STALE_DATA', detail: 'Should fail' })
      .expect(403);

    // Batch > 500 -> 400
    const tooMany = Array.from({ length: 501 }, (_, i) => ({ externalId: `e-${i}`, name: `E ${i}` }));
    await request(app.getHttpServer())
      .post('/v1/data/elements/batch')
      .set('X-API-Key', dataWriteKey)
      .send({ elements: tooMany })
      .expect(400);

    // Dry-run does not persist
    const dry = await request(app.getHttpServer())
      .post('/v1/data/elements/batch')
      .set('X-API-Key', dataWriteKey)
      .send({
        dryRun: true,
        elements: [{ externalId: 'pj.ext.1', name: 'Patient Header Meta', category: 'OTHER', sensitivity: 'INTERNAL', systemRef: 'Core EHR' }],
      })
      .expect(201);
    expect(dry.body.created).toBe(1);
    expect(await prisma.dataElement.count({ where: { organizationId: orgAId, externalId: 'pj.ext.1' } })).toBe(0);

    // Real upsert twice -> idempotent CREATE then UPDATE
    const ins = await request(app.getHttpServer())
      .post('/v1/data/elements/batch')
      .set('X-API-Key', dataWriteKey)
      .send({
        dryRun: false,
        elements: [{ externalId: 'pj.ext.1', name: 'Patient Header Meta', category: 'OTHER', sensitivity: 'INTERNAL', systemRef: 'Core EHR' }],
      })
      .expect(201);
    expect(ins.body.created).toBe(1);

    const upd = await request(app.getHttpServer())
      .post('/v1/data/elements/batch')
      .set('X-API-Key', dataWriteKey)
      .send({
        elements: [{ externalId: 'pj.ext.1', name: 'Patient Header Meta v2', category: 'OTHER', sensitivity: 'INTERNAL', systemRef: 'Core EHR' }],
      })
      .expect(201);
    expect(upd.body.updated).toBe(1);

    // PII rejected in finding
    await request(app.getHttpServer())
      .post('/v1/data/findings')
      .set('X-API-Key', dataWriteKey)
      .send({ type: 'STALE_DATA', detail: 'Contains john.doe@example.com' })
      .expect(400);

    // Classification suggestion does NOT auto-change element
    const sug = await request(app.getHttpServer())
      .post('/v1/data/findings')
      .set('X-API-Key', dataWriteKey)
      .send({
        type: 'CLASSIFICATION_SUGGESTION',
        elementRef: 'pj.ext.1',
        detail: 'Detected clinical schema naming',
        suggestedCategory: 'HEALTH',
        suggestedSensitivity: 'RESTRICTED',
        evidenceHash: 'sha256:abc123',
      })
      .expect(201);
    expect(sug.body.deduplicated).toBe(false);

    // Duplicate ingest -> deduplicated
    const sugDup = await request(app.getHttpServer())
      .post('/v1/data/findings')
      .set('X-API-Key', dataWriteKey)
      .send({
        type: 'CLASSIFICATION_SUGGESTION',
        elementRef: 'pj.ext.1',
        detail: 'Detected clinical schema naming',
        suggestedCategory: 'HEALTH',
        suggestedSensitivity: 'RESTRICTED',
        evidenceHash: 'sha256:abc123',
      })
      .expect(201);
    expect(sugDup.body.deduplicated).toBe(true);

    // Still OTHER/INTERNAL before human review!
    const elBefore = await prisma.dataElement.findFirst({ where: { organizationId: orgAId, externalId: 'pj.ext.1' } });
    expect(elBefore?.category).toBe('OTHER');
    expect(elBefore?.sensitivity).toBe('INTERNAL');

    // Auditor is read-only -> 403
    await request(app.getHttpServer())
      .post(`/data-inventory/findings/${sug.body.finding.id}/review`)
      .set('Authorization', `Bearer ${auditorAToken}`)
      .send({ decision: 'ACCEPT', note: 'Auditor blocked' })
      .expect(403);

    // Analyst accepts -> updates element
    await request(app.getHttpServer())
      .post(`/data-inventory/findings/${sug.body.finding.id}/review`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ decision: 'ACCEPT', note: 'Verified clinical metadata' })
      .expect(201);
    const elAfter = await prisma.dataElement.findFirst({ where: { organizationId: orgAId, externalId: 'pj.ext.1' } });
    expect(elAfter?.category).toBe('HEALTH');
    expect(elAfter?.sensitivity).toBe('RESTRICTED');

    // STALE_DATA -> ARCHIVE_REVIEW with approval (SoD: Analyst requests, Admin approves)
    const stale = await request(app.getHttpServer())
      .post('/v1/data/findings')
      .set('X-API-Key', dataWriteKey)
      .send({
        type: 'STALE_DATA',
        systemRef: 'Core EHR',
        elementRef: 'pj.ext.1',
        detail: 'Inactive archive snapshot',
        evidenceHash: 'sha256:stale1',
      })
      .expect(201);
    expect(stale.body.finding.actionType).toBe('ARCHIVE_REVIEW');

    await request(app.getHttpServer())
      .post(`/data-inventory/findings/${stale.body.finding.id}/request-approval`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ note: 'Review stale archive' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/data-inventory/findings/${stale.body.finding.id}/decide-approval`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ action: 'APPROVE', comment: 'Approved archive review' })
      .expect(201);

    const dash = await request(app.getHttpServer())
      .get('/data-inventory/dashboard')
      .set('Authorization', `Bearer ${adminAToken}`)
      .expect(200);
    expect(dash.body.discoveryFindings.archiveReviews).toBeGreaterThanOrEqual(1);
  });

  it('J3, J4, J5, J6: Access SoD, JIT expiry idempotency, campaign report, leaver import, cross-tenant & auditor checks', async () => {
    // Register resource owned by Admin A
    const rsrc = await request(app.getHttpServer())
      .post('/access-governance/resources')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ name: 'Clinical DB Admin', type: 'DATA', ownerUserId: adminAId, sensitivity: 'RESTRICTED' })
      .expect(201);

    // Auditor cannot create resources or requests
    await request(app.getHttpServer())
      .post('/access-governance/resources')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .send({ name: 'Blocked Resource' })
      .expect(403);
    await request(app.getHttpServer())
      .post('/access-governance/requests')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .send({ resourceId: rsrc.body.id, justification: 'Blocked', isPermanent: true })
      .expect(403);

    // Analyst requests JIT access (already expiring in 1 second for expiry test)
    const req1 = await request(app.getHttpServer())
      .post('/access-governance/requests')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        resourceId: rsrc.body.id,
        justification: 'Incident diagnostics window',
        isPermanent: false,
        startsAt: new Date(Date.now() - 3600_000).toISOString(),
        endsAt: new Date(Date.now() + 2000).toISOString(),
      })
      .expect(201);

    // Separation of duties: Analyst cannot approve own request -> 403
    await request(app.getHttpServer())
      .post(`/access-governance/requests/${req1.body.id}/decide`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ action: 'APPROVE', comment: 'Self approve attempt' })
      .expect(403);

    // Owner (Admin A) approves -> grant created + access.granted event emitted
    const dec = await request(app.getHttpServer())
      .post(`/access-governance/requests/${req1.body.id}/decide`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ action: 'APPROVE', comment: 'Approved JIT diagnostics' })
      .expect(201);
    const grantId = dec.body.grant.id;
    expect(dec.body.grant.status).toBe('ACTIVE');

    // J4: Certification campaign creates 1 item for active grant; exports CSV & PDF
    const camp = await request(app.getHttpServer())
      .post('/access-governance/campaigns')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ name: 'Q4 Access Review', cadence: 'QUARTERLY', resourceId: rsrc.body.id, dueAt: new Date(Date.now() - 10 * 86_400_000).toISOString() })
      .expect(201);
    expect(camp.body.items.length).toBe(1);

    // SLA escalation creates task + risk
    const slaRes = await accessService.evaluateCampaignSlaEscalations(orgAId);
    expect(slaRes.tasksCreated).toBeGreaterThanOrEqual(1);

    const csvRep = await request(app.getHttpServer())
      .get(`/access-governance/campaigns/${camp.body.id}/report?format=csv`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .expect(200);
    expect(csvRep.headers['content-type']).toContain('text/csv');

    const pdfRep = await request(app.getHttpServer())
      .get(`/access-governance/campaigns/${camp.body.id}/report?format=pdf`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .expect(200);
    expect(pdfRep.headers['content-type']).toContain('application/pdf');

    // J5: Leavers import rejects raw email column, accepts emailHash
    await request(app.getHttpServer())
      .post('/access-governance/leavers/import')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ csv: 'email,leaveDate\nfoo@bar.com,2026-12-31' })
      .expect(400);

    const analystHash = crypto
      .createHash('sha256')
      .update(`analyst-a-${ts}@pj.test`)
      .digest('hex');
    const lv = await request(app.getHttpServer())
      .post('/access-governance/leavers/import')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ csv: `emailHash,leaveDate\n${analystHash},2026-12-31` })
      .expect(201);
    expect(lv.body.items[0].flaggedGrantIds).toContain(grantId);
    expect(lv.body.items[0].createdTaskIds.length).toBe(1);

    // J3: Expiry job run TWICE -> idempotent
    await prisma.accessGrant.update({
      where: { id: grantId },
      data: { expiresAt: new Date(Date.now() - 5000) },
    });
    const exp1 = await accessService.evaluateAccessExpiries(orgAId);
    const exp2 = await accessService.evaluateAccessExpiries(orgAId);
    expect(exp1.expiredCount).toBe(1);
    expect(exp2.expiredCount).toBe(0);

    // J6: Outbound events captured in ConsentOutboxEvent
    const events = await consentPrisma.consentOutboxEvent.findMany({
      where: { organizationId: orgAId },
      select: { eventType: true },
    });
    const types = new Set(events.map((e) => e.eventType));
    expect(types.has('access.granted')).toBe(true);
    expect(types.has('access.expired')).toBe(true);
    expect(types.has('retention.action_required')).toBe(true);

    // Cross-tenant isolation: Org B sees 0 resources, 404 on Org A campaign
    const orgBRes = await request(app.getHttpServer())
      .get('/access-governance/resources')
      .set('Authorization', `Bearer ${adminBToken}`)
      .expect(200);
    expect(orgBRes.body.length).toBe(0);

    await request(app.getHttpServer())
      .get(`/access-governance/campaigns/${camp.body.id}/report?format=csv`)
      .set('Authorization', `Bearer ${adminBToken}`)
      .expect(404);

    // Direct Postgres RLS assertion on Phase J tables
    const rlsRows = await prisma.$queryRaw<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('registered_systems','data_discovery_findings','access_resources','access_requests','access_grants','access_certification_campaigns','access_certification_items','access_leavers') ORDER BY c.relname`;
    expect(rlsRows.length).toBe(8);
    for (const r of rlsRows) {
      expect(r.relrowsecurity).toBe(true);
      expect(r.relforcerowsecurity).toBe(true);
    }
  });
});
