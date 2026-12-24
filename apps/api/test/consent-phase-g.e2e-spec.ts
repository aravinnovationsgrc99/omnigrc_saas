import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import * as crypto from 'crypto';
import * as bcrypt from 'bcrypt';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ConsentPrismaClient } from '@prisma/consent-client';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';
import { deriveTenantHmacKey } from '../src/consent/consent-crypto.util';

function consentDbUrl(): string {
  const b =
    process.env.DIRECT_URL ||
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgrespassword@localhost:5432/omnigrc';
  return b.includes('schema=') ? b.replace(/schema=[^&]+/, 'schema=consent') : `${b}?schema=consent`;
}

function stableJson(value: any): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((v) => stableJson(v)).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return (
    '{' +
    keys
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
      .join(',') +
    '}'
  );
}

describe('CMP Phase G (G3 Withdrawal Actions, G4 Purpose Deviations, G5 Audit Stream & Daily Digest, G6 Logo/Templates)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let consentPrisma: ConsentPrismaClient;

  const ts = Date.now();
  const orgId = `pg-org-${ts}`;
  const adminEmail = `pg-admin-${ts}@example.com`;
  const analystEmail = `pg-analyst-${ts}@example.com`;
  const auditorEmail = `pg-auditor-${ts}@example.com`;
  const password = `PgStrong!${ts}`;

  let adminToken = '';
  let analystToken = '';
  let auditorToken = '';
  let adminUserId = '';

  let billingSecretKey = '';
  let portalPubKey = '';
  let siemAdminSecretKey = '';
  let carePurposeId = '';
  let mktPurposeId = '';
  let vendorId = '';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = new PrismaClient({
      datasources: { db: { url: process.env.DIRECT_URL || process.env.DATABASE_URL } },
    });
    consentPrisma = new ConsentPrismaClient({
      datasources: { db: { url: consentDbUrl() } },
    });
    await prisma.$connect();
    await consentPrisma.$connect();

    const hash = await bcrypt.hash(password, 10);
    await prisma.organization.create({
      data: { id: orgId, name: `PG Test Org ${ts}`, onboardingCompleted: true },
    });
    const lic = generateDevSignedLicenseArtifact({
      licenseId: `lic-pg-${ts}`,
      licenseFormatVersion: '2.0',
      organizationId: orgId,
      deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
      entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
    });
    await prisma.systemLicenseState.create({
      data: {
        organizationId: orgId,
        deploymentId: lic.payload.deploymentId,
        signedArtifactJson: lic as any,
        verifiedAt: new Date(),
        everLicensedCapabilities: ['CONSENT_MANAGEMENT'],
      },
    });

    const admin = await prisma.user.create({
      data: { email: adminEmail, name: 'PG Admin', passwordHash: hash, role: Role.ADMIN, organizationId: orgId },
    });
    adminUserId = admin.id;
    await prisma.user.create({
      data: { email: analystEmail, name: 'PG Analyst', passwordHash: hash, role: Role.ANALYST, organizationId: orgId },
    });
    await prisma.user.create({
      data: { email: auditorEmail, name: 'PG Auditor', passwordHash: hash, role: Role.EXTERNAL_AUDITOR, organizationId: orgId },
    });

    const vendor = await prisma.vendor.create({
      data: {
        organizationId: orgId,
        name: 'PG Downstream Processor',
        category: 'Analytics',
        owner: admin.name,
        createdById: admin.id,
      },
    });
    vendorId = vendor.id;

    const login = async (em: string) => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ email: em, password }).expect(200);
      return r.body.accessToken || r.body.access_token || r.body.tokens?.accessToken;
    };
    adminToken = await login(adminEmail);
    analystToken = await login(analystEmail);
    auditorToken = await login(auditorEmail);

    const k1 = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Billing Engine', type: 'SECRET', registeredPurposes: ['CARE'] })
      .expect(201);
    billingSecretKey = k1.body.plaintextKey;

    const k2 = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Portal App', type: 'PUBLISHABLE', allowedOrigins: ['http://127.0.0.1:3000'], registeredPurposes: ['CARE'] })
      .expect(201);
    portalPubKey = k2.body.plaintextKey;

    const k3 = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'SIEM Collector', type: 'SECRET', scopes: ['ADMIN'] })
      .expect(201);
    siemAdminSecretKey = k3.body.plaintextKey;

    const pCare = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: 'CARE',
        name: 'Patient Care',
        legalBasis: 'CONSENT',
        dataCategories: ['contact'],
        retentionDays: 365,
        withdrawalAction: 'ANONYMISE',
        exceptionNote: 'Retain pseudonymised billing reference for 7 years.',
        processorVendorIds: [vendorId],
      })
      .expect(201);
    carePurposeId = pCare.body.id;

    const pMkt = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: 'MARKETING',
        name: 'Marketing Outreach',
        legalBasis: 'CONSENT',
        dataCategories: ['contact'],
        retentionDays: 180,
      })
      .expect(201);
    mktPurposeId = pMkt.body.id;
    expect(pMkt.body.withdrawalAction).toBe('STOP_PROCESSING');

    await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'PG Notice',
        purposeIds: [carePurposeId, mktPurposeId],
        language: 'en',
        text: 'PG consent notice text',
        version: 1,
        status: 'ACTIVE',
      })
      .expect(201);
  });

  afterAll(async () => {
    try {
      await consentPrisma.consentCheckpoint.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentPurposeDeviation.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentExport.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentAcknowledgement.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentDelivery.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentOutboxEvent.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentIntegration.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentDsrRequest.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentOrgSettings.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentEvent.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentState.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentApiKey.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentTokenNonce.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.subject.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.notice.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.purpose.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentAuditOutbox.deleteMany({ where: { organizationId: orgId } });
    } catch {}
    try {
      await prisma.evidence.deleteMany({ where: { organizationId: orgId } });
      await prisma.notification.deleteMany({ where: { organizationId: orgId } });
      await prisma.complianceTask.deleteMany({ where: { organizationId: orgId } });
      await prisma.vendor.deleteMany({ where: { organizationId: orgId } });
      await prisma.auditLogEntry.deleteMany({ where: { organizationId: orgId } });
      await prisma.systemLicenseState.deleteMany({ where: { organizationId: orgId } });
      await prisma.user.deleteMany({ where: { organizationId: orgId } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
    } catch {}
    await consentPrisma.$disconnect();
    await prisma.$disconnect();
    await app.close();
  });

  it('G3: Purpose withdrawalAction & exceptionNote flow into event payloads, /changes, and MANUAL/processor tasks', async () => {
    await request(app.getHttpServer())
      .patch(`/consent/purposes/${mktPurposeId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ withdrawalAction: 'DELETE', exceptionNote: 'Hard delete mailing preference' })
      .expect(200);

    const manualInt = await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Manual Ops Team',
        type: 'MANUAL',
        subscribedPurposes: ['CARE'],
        subscribedEvents: ['consent.withdrawn'],
        slaHours: 24,
        assigneeUserId: adminUserId,
        notifyEmail: false,
      })
      .expect(201);
    const manualIntId = manualInt.body.integration.id;

    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectExternalRef: 'PG-SUBJ-G3', purposeCode: 'CARE', action: 'GRANT', channel: 'WEB', noticeVersion: 1 })
      .expect(201);

    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectExternalRef: 'PG-SUBJ-G3', purposeCode: 'CARE', action: 'WITHDRAW', channel: 'WEB', noticeVersion: 1 })
      .expect(201);

    const changes = await request(app.getHttpServer())
      .get('/v1/consent/changes?since=0&limit=50')
      .set('X-API-Key', billingSecretKey)
      .expect(200);
    const withdrawEvent = changes.body.changes.find(
      (c: any) => c.subjectRef === 'PG-SUBJ-G3' && c.eventType === 'consent.withdrawn',
    );
    expect(withdrawEvent).toBeDefined();
    expect(withdrawEvent.requiredAction).toBe('ANONYMISE');

    const deliveries = await request(app.getHttpServer())
      .get('/consent/deliveries?filter=my_actions')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const manualDelivery = deliveries.body.items.find(
      (d: any) => d.integrationId === manualIntId && d.outboxEvent?.subjectRef === 'PG-SUBJ-G3',
    );
    expect(manualDelivery).toBeDefined();
    expect(manualDelivery.outboxEvent.payload.requiredAction).toBe('ANONYMISE');

    const notifs = await prisma.notification.findMany({
      where: { organizationId: orgId, entityType: 'CONSENT_DELIVERY', entityId: manualDelivery.id },
    });
    expect(notifs.length).toBeGreaterThanOrEqual(1);
    expect(notifs[0].message).toContain('Required action: ANONYMISE');

    const procTasks = await prisma.complianceTask.findMany({
      where: { organizationId: orgId, category: 'CONSENT_PROCESSOR_WITHDRAWAL' },
    });
    expect(procTasks.length).toBeGreaterThanOrEqual(1);
    expect(procTasks[0].description).toContain('Required action: ANONYMISE');
  });

  it('G4: records purpose deviations on check/capture, deduplicates daily compliance tasks, updates dashboard counter, and stores zero PII', async () => {
    const piiEmail = 'patient.secret.name@example.com';

    // Repeated calls from Billing Engine for unregistered purpose MARKETING
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer())
        .post('/v1/consent/check')
        .set('X-API-Key', billingSecretKey)
        .send({ subjectRef: piiEmail, purposeCode: 'MARKETING' })
        .expect(201);
    }

    // Unknown purpose code via check
    await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', billingSecretKey)
      .send({ subjectRef: piiEmail, purposeCode: 'UNREGISTERED_XYZ' })
      .expect(201);

    // Unknown purpose code via capture (with Portal App key)
    const tokRes = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('X-API-Key', billingSecretKey)
      .send({ subjectRef: piiEmail, scope: 'CAPTURE' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', portalPubKey)
      .send({
        subjectToken: tokRes.body.token,
        purposes: [{ code: 'GHOST_PURPOSE', action: 'GRANT' }],
        noticeVersion: 1,
        channel: 'WEB_SDK',
      })
      .expect(400);

    const devRes = await request(app.getHttpServer())
      .get('/consent/deviations')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(devRes.body.length).toBe(3);

    const mktDev = devRes.body.find(
      (d: any) => d.systemName === 'Billing Engine' && d.purposeCode === 'MARKETING',
    );
    expect(mktDev).toBeDefined();
    expect(mktDev.reason).toBe('UNREGISTERED_FOR_SYSTEM');
    expect(mktDev.count).toBe(3);
    expect(mktDev.firstSeenAt).toBeTruthy();
    expect(mktDev.lastSeenAt).toBeTruthy();

    const capDev = devRes.body.find(
      (d: any) => d.systemName === 'Portal App' && d.purposeCode === 'GHOST_PURPOSE',
    );
    expect(capDev).toBeDefined();
    expect(capDev.reason).toBe('UNKNOWN_PURPOSE');
    expect(capDev.count).toBe(1);

    // Zero PII in deviations list or deviation compliance tasks
    expect(JSON.stringify(devRes.body)).not.toContain(piiEmail);

    const devTasks = await prisma.complianceTask.findMany({
      where: { organizationId: orgId, category: 'CONSENT_PURPOSE_DEVIATION' },
    });
    // 3 distinct (system, purpose, day) pairs -> 3 tasks despite 3 repeated MARKETING calls
    expect(devTasks.length).toBe(3);
    expect(JSON.stringify(devTasks)).not.toContain(piiEmail);

    const metrics = await request(app.getHttpServer())
      .get('/consent/metrics')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(metrics.body.purposeDeviations).toEqual({
      alertCount: 3,
      totalOccurrences: 5,
    });
  });

  it('G5: streams HMAC-signed NDJSON /audit-log/stream with ADMIN key scope and writes daily digest to consent_checkpoints & compliance report', async () => {
    // Reject non-ADMIN scopes/roles
    await request(app.getHttpServer())
      .get('/audit-log/stream')
      .set('X-API-Key', portalPubKey)
      .expect(403);
    await request(app.getHttpServer())
      .get('/audit-log/stream')
      .set('X-API-Key', billingSecretKey)
      .expect(403);
    await request(app.getHttpServer())
      .get('/audit-log/stream')
      .set('Authorization', `Bearer ${analystToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/audit-log/stream')
      .set('Authorization', `Bearer ${auditorToken}`)
      .expect(403);

    // Allow SECRET key with ADMIN scope
    const streamRes = await request(app.getHttpServer())
      .get('/audit-log/stream?limit=5')
      .set('X-API-Key', siemAdminSecretKey)
      .expect(200);
    expect(streamRes.headers['content-type']).toContain('application/x-ndjson');
    expect(streamRes.headers['x-audit-signature-alg']).toBe('hmac-sha256');
    const lines = streamRes.text.trim().split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);

    const tenantKey = deriveTenantHmacKey(orgId);
    const parsedLines = lines.map((l) => JSON.parse(l));
    for (const item of parsedLines) {
      const { hmac, ...payload } = item;
      const expected = crypto
        .createHmac('sha256', tenantKey)
        .update(stableJson(payload), 'utf8')
        .digest('hex');
      expect(hmac).toBe(expected);
    }

    // Cursor pagination from first line
    const firstCursor = parsedLines[0].cursor;
    const nextRes = await request(app.getHttpServer())
      .get(`/audit-log/stream?since=${encodeURIComponent(firstCursor)}&limit=5`)
      .set('X-API-Key', siemAdminSecretKey)
      .expect(200);
    const nextIds = nextRes.text
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l).id);
    expect(nextIds).not.toContain(parsedLines[0].id);

    // Daily checkpoint writes auditLogCount + SHA-256 digest to consent_checkpoints
    const cpRes = await request(app.getHttpServer())
      .post('/consent/checkpoint')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);
    expect(cpRes.body.length).toBe(1);
    const cpRow = await consentPrisma.consentCheckpoint.findFirst({
      where: { organizationId: orgId, checkpointDate: cpRes.body[0].checkpointDate },
    });
    expect(cpRow).not.toBeNull();
    expect(cpRow!.auditLogCount).toBeGreaterThan(0);
    expect(cpRow!.auditLogDigest).toMatch(/^[0-9a-f]{64}$/);

    // Verify independent SHA-256 computation matches consent_checkpoints.auditLogDigest
    const todayStart = new Date(`${cpRow!.checkpointDate}T00:00:00.000Z`);
    const todayEnd = new Date(`${cpRow!.checkpointDate}T23:59:59.999Z`);
    const expectedEntries = await prisma.auditLogEntry.findMany({
      where: {
        organizationId: orgId,
        createdAt: { gte: todayStart, lte: todayEnd },
        NOT: { action: 'CONSENT_CHAIN_CHECKPOINT', entityType: 'CONSENT_LEDGER' },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, createdAt: true },
    });
    const expectedDigest = crypto
      .createHash('sha256')
      .update(expectedEntries.map((e) => `${e.id}:${e.createdAt.toISOString()}`).join('\n'), 'utf8')
      .digest('hex');
    expect(cpRow!.auditLogCount).toBe(expectedEntries.length);
    expect(cpRow!.auditLogDigest).toBe(expectedDigest);

    // Compliance PDF & CSV reports include the daily audit digest
    const pdfRep = await request(app.getHttpServer())
      .post('/consent/reports/compliance')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ format: 'PDF' })
      .expect(201);
    const pdfDl = await request(app.getHttpServer())
      .get(pdfRep.body.downloadUrl)
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const pdfText = (pdfDl.body as Buffer).toString('latin1');
    expect(pdfText).toContain(`auditLogDigest=${expectedDigest}`);
    expect(pdfText).toContain(`auditLogCount=${expectedEntries.length}`);
  });

  it('G6: ships empty dsrResponseTemplates by default and rejects EICAR logo when ENABLE_MALWARE_SCANNER=true', async () => {
    const initialSettings = await request(app.getHttpServer())
      .get('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(initialSettings.body.dsrResponseTemplates).toEqual({});

    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dsrResponseTemplates: { NOMINATION: 'Org-authored nomination acknowledgement.' } })
      .expect(200);

    const updated = await request(app.getHttpServer())
      .get('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(updated.body.dsrResponseTemplates.NOMINATION).toBe('Org-authored nomination acknowledgement.');

    const prevScanner = process.env.ENABLE_MALWARE_SCANNER;
    process.env.ENABLE_MALWARE_SCANNER = 'true';
    try {
      const eicar = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'ascii');
      await request(app.getHttpServer())
        .post('/consent/settings/logo')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', eicar, { filename: 'eicar.png', contentType: 'image/png' })
        .expect(400);
    } finally {
      if (prevScanner === undefined) delete process.env.ENABLE_MALWARE_SCANNER;
      else process.env.ENABLE_MALWARE_SCANNER = prevScanner;
    }
  });
});
