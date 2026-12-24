import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
const execFileAsync = promisify(execFile);
import * as bcrypt from 'bcrypt';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ConsentPrismaClient } from '@prisma/consent-client';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';

function resolveConsentDbUrl(): string {
  const base =
    process.env.CONSENT_DATABASE_URL ||
    'postgresql://omnigrc_consent_app:omnigrc_consent_app_local@localhost:5432/omnigrc?schema=consent';
  return base;
}

describe('CMP Phase E (E1 OpenAPI, E2 Node/Python SDK, E3 Branding/XSS/Languages, E4 SRI, E6 Link Policy)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let prisma: PrismaClient;
  let consentPrisma: ConsentPrismaClient;

  const ts = Date.now();
  const orgId = `pe-org-${ts}`;
  const adminEmail = `pe-admin-${ts}@example.com`;
  const password = `PeStrong!${ts}`;
  let adminToken = '';
  let adminUserId = '';
  let secretKey = '';
  let publishableKey = '';
  let purposeId = '';
  let outboxEventId = '';

  const repoRoot = path.resolve(__dirname, '..', '..', '..');

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    await app.listen(0, '127.0.0.1');
    const addr = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    prisma = new PrismaClient({
      datasources: { db: { url: process.env.DIRECT_URL || process.env.DATABASE_URL } },
    });
    consentPrisma = new ConsentPrismaClient({
      datasources: { db: { url: process.env.DIRECT_URL ? process.env.DIRECT_URL.replace(/schema=[^&]+/, 'schema=consent') + (process.env.DIRECT_URL.includes('schema=') ? '' : '?schema=consent') : resolveConsentDbUrl() } },
    });
    await prisma.$connect();
    await consentPrisma.$connect();

    const hash = await bcrypt.hash(password, 10);
    await prisma.organization.create({
      data: { id: orgId, name: `PE Test Org ${ts}`, onboardingCompleted: true },
    });
    const lic = generateDevSignedLicenseArtifact({
      licenseId: `lic-pe-${ts}`,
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
      data: { email: adminEmail, name: 'PE Admin', passwordHash: hash, role: Role.ADMIN, organizationId: orgId },
    });
    adminUserId = admin.id;

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: adminEmail, password })
      .expect(200);
    adminToken = loginRes.body.accessToken || loginRes.body.access_token || loginRes.body.tokens?.accessToken;

    const skRes = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'PE Secret', type: 'SECRET' })
      .expect(201);
    secretKey = skRes.body.plaintextKey;

    const pkRes = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'PE Pub', type: 'PUBLISHABLE', allowedOrigins: ['http://127.0.0.1:3000'] })
      .expect(201);
    publishableKey = pkRes.body.plaintextKey;

    const pRes = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        code: 'MARKETING',
        name: 'Marketing Communications',
        legalBasis: 'CONSENT',
        dataCategories: ['contact_ref'],
        retentionDays: 365,
      })
      .expect(201);
    purposeId = pRes.body.id;

    await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'PE Notice',
        purposeIds: [purposeId],
        language: 'en',
        text: 'Notice text for Phase E contract testing.',
        version: 1,
        status: 'ACTIVE',
      })
      .expect(201);
  });

  afterAll(async () => {
    try {
      await consentPrisma.consentAcknowledgement.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentDelivery.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentOutboxEvent.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentIntegration.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentDsrRequest.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentOrgSettings.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentEvent.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentState.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentApiKey.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.subject.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.notice.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.purpose.deleteMany({ where: { organizationId: orgId } });
      await consentPrisma.consentAuditOutbox.deleteMany({ where: { organizationId: orgId } });
    } catch {}
    try {
      await prisma.complianceTask.deleteMany({ where: { organizationId: orgId } });
      await prisma.auditLogEntry.deleteMany({ where: { organizationId: orgId } });
      await prisma.systemLicenseState.deleteMany({ where: { organizationId: orgId } });
      await prisma.user.deleteMany({ where: { organizationId: orgId } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
    } catch {}
    await consentPrisma.$disconnect();
    await prisma.$disconnect();
    await app.close();
  });

  it('verifies E3 branding validation, contrast check, XSS sanitization, and admin languages', async () => {
    // Low contrast rejected
    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ branding: { primaryColor: '#ffff00' } })
      .expect(400);

    // SVG data URI rejected (XSS safety)
    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ branding: { logoDataUri: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' } })
      .expect(400);

    // javascript: footer URL rejected
    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ branding: { footerLinks: [{ label: 'Bad', url: 'javascript:alert(1)' }] } })
      .expect(400);

    // 1x1 PNG data URI + safe primary color + XSS payload text sanitized + custom language
    const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const upd = await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        supportedLanguages: ['en', 'hi', 'ta'],
        branding: {
          primaryColor: '#0f766e',
          logoDataUri: png1x1,
          contactText: '<script>alert(1)</script>privacy@example.com',
          grievanceText: '<img src=x onerror=alert(2)>Officer',
          footerLinks: [{ label: 'Privacy Policy', url: 'https://example.com/privacy' }],
        },
      })
      .expect(200);

    expect(upd.body.supportedLanguages).toEqual(['en', 'hi', 'ta']);
    expect(upd.body.branding.contrastRatio).toBeGreaterThanOrEqual(4.5);
    expect(upd.body.branding.contactText).not.toContain('<');
    expect(upd.body.branding.contactText).not.toContain('>');
    expect(upd.body.branding.grievanceText).not.toContain('<');
    expect(upd.body.branding.logoDataUri).toBe(png1x1);

    const pubNotice = await request(app.getHttpServer())
      .get('/v1/consent/notices/active?lang=en')
      .set('X-API-Key', publishableKey)
      .expect(200);
    expect(pubNotice.body.branding.primaryColor).toBe('#0f766e');
    expect(pubNotice.body.supportedLanguages).toEqual(['en', 'hi', 'ta']);
  });

  it('verifies E1 OpenAPI contract test against every documented /v1/consent/* endpoint', async () => {
    const specPath = path.join(repoRoot, 'docs', 'cmp-openapi.json');
    const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
    const documentedPaths = Object.keys(spec.paths).filter((p) => p.startsWith('/v1/consent/'));
    const exercised = new Set<string>();

    // Create a PULL integration so ack has a delivery/event target
    await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'PE Pull System',
        type: 'PULL',
        subscribedPurposes: ['MARKETING'],
        subscribedEvents: ['consent.granted', 'consent.withdrawn'],
        slaHours: 24,
      })
      .expect(201);

    // 1. POST /v1/consent/subject-token
    const tokRes = await request(app.getHttpServer())
      .post('/v1/consent/subject-token')
      .set('X-API-Key', secretKey)
      .send({ subjectRef: 'PE-SUBJ-1', ttlSeconds: 900, scope: 'PREFERENCES' })
      .expect(201);
    const subjectToken = tokRes.body.token;
    expect(subjectToken).toBeTruthy();
    exercised.add('/v1/consent/subject-token');

    // 2. GET /v1/consent/notices/active
    await request(app.getHttpServer())
      .get('/v1/consent/notices/active?lang=en')
      .set('X-API-Key', publishableKey)
      .expect(200);
    exercised.add('/v1/consent/notices/active');

    // 3. POST /v1/consent/capture
    await request(app.getHttpServer())
      .post('/v1/consent/capture')
      .set('X-API-Key', publishableKey)
      .send({
        subjectToken,
        purposes: [{ code: 'MARKETING', action: 'GRANT' }],
        noticeVersion: 1,
        channel: 'WEB_SDK',
        idempotencyKey: `pe-cap-${ts}`,
      })
      .expect(201);
    exercised.add('/v1/consent/capture');

    // 4. POST /v1/consent/check
    const chk = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', secretKey)
      .send({ subjectRef: 'PE-SUBJ-1', purposeCode: 'MARKETING' })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(chk.body.allowed).toBe(true);
    exercised.add('/v1/consent/check');

    // 5. GET /v1/consent/state
    await request(app.getHttpServer())
      .get(`/v1/consent/state?subjectToken=${encodeURIComponent(subjectToken)}`)
      .set('X-API-Key', publishableKey)
      .expect(200);
    exercised.add('/v1/consent/state');

    // 6. GET /v1/consent/subjects/{ref}/state
    await request(app.getHttpServer())
      .get('/v1/consent/subjects/PE-SUBJ-1/state')
      .set('X-API-Key', secretKey)
      .expect(200);
    exercised.add('/v1/consent/subjects/{ref}/state');

    // 7. GET /v1/consent/subjects/{ref}/export
    const csvRes = await request(app.getHttpServer())
      .get('/v1/consent/subjects/PE-SUBJ-1/export')
      .set('X-API-Key', secretKey)
      .expect(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    exercised.add('/v1/consent/subjects/{ref}/export');

    // 8. GET /v1/consent/changes
    const chRes = await request(app.getHttpServer())
      .get('/v1/consent/changes?since=0&limit=50')
      .set('X-API-Key', secretKey)
      .expect(200);
    expect(Array.isArray(chRes.body.changes)).toBe(true);
    expect(chRes.body.changes.length).toBeGreaterThanOrEqual(1);
    const grantedChange = chRes.body.changes.find((c: any) => c.eventType === 'consent.granted');
    expect(grantedChange).toBeTruthy();
    outboxEventId = grantedChange.eventId;
    exercised.add('/v1/consent/changes');

    // 9. POST /v1/consent/events/{id}/ack
    await request(app.getHttpServer())
      .post(`/v1/consent/events/${encodeURIComponent(outboxEventId)}/ack`)
      .set('X-API-Key', secretKey)
      .send({ status: 'APPLIED', reason: 'Contract test ack', appliedAt: new Date().toISOString() })
      .expect(201);
    exercised.add('/v1/consent/events/{id}/ack');

    // 10. POST /v1/consent/dsr
    await request(app.getHttpServer())
      .post('/v1/consent/dsr')
      .set('X-API-Key', publishableKey)
      .send({ type: 'ACCESS', subjectRef: 'PE-SUBJ-1', details: 'Contract test DSR' })
      .expect(201);
    exercised.add('/v1/consent/dsr');

    // 11. GET /v1/consent/preferences
    const prefRes = await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(subjectToken)}&lang=en`)
      .expect(200);
    expect(prefRes.body.branding.primaryColor).toBe('#0f766e');
    expect(prefRes.body.availableLanguages).toContain('ta');
    exercised.add('/v1/consent/preferences');

    // 12. POST /v1/consent/preferences/submit
    await request(app.getHttpServer())
      .post('/v1/consent/preferences/submit')
      .send({ token: subjectToken, purposes: [{ code: 'MARKETING', action: 'GRANT' }] })
      .expect(201);
    exercised.add('/v1/consent/preferences/submit');

    // 13. POST /v1/consent/preferences/dsr
    await request(app.getHttpServer())
      .post('/v1/consent/preferences/dsr')
      .send({ token: subjectToken, type: 'GRIEVANCE', details: 'Contract test grievance' })
      .expect(201);
    exercised.add('/v1/consent/preferences/dsr');

    expect(Array.from(exercised).sort()).toEqual(documentedPaths.sort());
  });

  it('verifies E2 Node and Python mini-clients against the live API', async () => {
    // Node mini-client
    const nodeSdk = require(path.join(repoRoot, 'docs', 'cmp-sdk', 'node', 'omnigrc-consent.js'));
    const secret = 'test-webhook-secret';
    const rawBody = JSON.stringify({ eventId: outboxEventId, eventType: 'consent.granted' });
    const nowSec = Math.floor(Date.now() / 1000);
    const sig = 'v1=' + crypto.createHmac('sha256', secret).update(`${nowSec}.${rawBody}`).digest('hex');

    expect(nodeSdk.verifyWebhookSignature({ secret, timestamp: String(nowSec), rawBody, signature: sig }).ok).toBe(true);
    expect(nodeSdk.verifyWebhookSignature({ secret, timestamp: String(nowSec - 301), rawBody, signature: sig }).ok).toBe(false);
    expect(nodeSdk.verifyWebhookSignature({ secret, timestamp: String(nowSec), rawBody, signature: 'v1=bad' }).ok).toBe(false);

    const nodeClient = new nodeSdk.ConsentClient({ baseUrl, secretKey, cacheTtlMs: 5000 });
    const nc1 = await nodeClient.check('PE-SUBJ-1', 'MARKETING', { sensitive: true });
    expect(nc1.allowed).toBe(true);
    expect(nc1.fromCache).toBe(false);
    const nc2 = await nodeClient.check('PE-SUBJ-1', 'MARKETING', { sensitive: true });
    expect(nc2.fromCache).toBe(true);

    const offlineClient = new nodeSdk.ConsentClient({ baseUrl: 'http://127.0.0.1:1', secretKey, timeoutMs: 300 });
    const offRes = await offlineClient.check('PE-SUBJ-1', 'MARKETING', { sensitive: true });
    expect(offRes.allowed).toBe(false);

    const pulled = await nodeClient.pullChanges({ since: 0, limit: 10 });
    expect(pulled.changes.length).toBeGreaterThanOrEqual(1);
    const ackRes = await nodeClient.ack(outboxEventId, { status: 'APPLIED', reason: 'Node SDK test' });
    expect(ackRes).toBeTruthy();

    // Python mini-client
    const pyDir = path.join(repoRoot, 'docs', 'cmp-sdk', 'python');
    const pyCode = [
      'import sys, time, hmac, hashlib, json',
      `sys.path.insert(0, ${JSON.stringify(pyDir)})`,
      'from omnigrc_consent import ConsentClient, verify_webhook_signature',
      'sec = "test-webhook-secret"',
      `body = json.dumps({"eventId": ${JSON.stringify(outboxEventId)}})`,
      'now = int(time.time())',
      'sig = "v1=" + hmac.new(sec.encode(), f"{now}.{body}".encode(), hashlib.sha256).hexdigest()',
      'assert verify_webhook_signature(sec, str(now), body, sig)[0] is True',
      'assert verify_webhook_signature(sec, str(now - 301), body, sig)[0] is False',
      'assert verify_webhook_signature(sec, str(now), body, "v1=bad")[0] is False',
      `c = ConsentClient(${JSON.stringify(baseUrl)}, ${JSON.stringify(secretKey)}, cache_ttl_sec=5)`,
      'd1 = c.check("PE-SUBJ-1", "MARKETING", sensitive=True)',
      'assert d1["allowed"] is True and d1["fromCache"] is False',
      'd2 = c.check("PE-SUBJ-1", "MARKETING", sensitive=True)',
      'assert d2["fromCache"] is True',
      'off = ConsentClient("http://127.0.0.1:1", "bad", timeout_sec=0.3)',
      'assert off.check("PE-SUBJ-1", "MARKETING", sensitive=True)["allowed"] is False',
      'page = c.pull_changes(since=0, limit=10)',
      'assert len(page["changes"]) >= 1',
      `c.ack(${JSON.stringify(outboxEventId)}, status="APPLIED", reason="Python SDK test")`,
      'print("PYTHON_SDK_OK")',
    ].join('\n');
    const { stdout: pyOut } = await execFileAsync('python3', ['-c', pyCode], { encoding: 'utf8' });
    expect(pyOut).toContain('PYTHON_SDK_OK');
  });

  it('verifies E4 versioned SDK manifest and SHA-384 SRI hash', () => {
    const sdkDir = path.join(repoRoot, 'apps', 'web', 'public', 'sdk');
    const manifest = JSON.parse(fs.readFileSync(path.join(sdkDir, 'manifest.json'), 'utf8'));
    const versioned = fs.readFileSync(path.join(sdkDir, path.basename(manifest.file)));
    const expected = 'sha384-' + crypto.createHash('sha384').update(versioned).digest('base64');
    expect(manifest.integrity).toBe(expected);
    expect(versioned.toString('utf8')).toContain('mountReopenLink');
    expect(versioned.toString('utf8')).toContain('onChange');
  });

  it('verifies E6 link policy (<=365d, >30d warning, reissue revokes old and records issuer, bulk revoke)', async () => {
    // Reject >365
    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ defaultLinkTtlDays: 366 })
      .expect(400);

    // Accept 90
    const sRes = await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ defaultLinkTtlDays: 90 })
      .expect(200);
    expect(sRes.body.defaultLinkTtlDays).toBe(90);

    // Generate link using default 90d -> warning returned
    const gen = await request(app.getHttpServer())
      .post('/consent/links/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectRefs: ['PE-LINK-A', 'PE-LINK-B'], format: 'json' })
      .expect(201);
    expect(gen.body.warning).toBeTruthy();
    expect(gen.body.issuedById).toBe(adminUserId);
    const oldTokenA = gen.body.links.find((l: any) => l.externalRef === 'PE-LINK-A').token;
    const oldTokenB = gen.body.links.find((l: any) => l.externalRef === 'PE-LINK-B').token;

    // Re-issue link for PE-LINK-A -> old token 401, new token 200, audit records issuer
    const reissue = await request(app.getHttpServer())
      .post('/consent/subjects/PE-LINK-A/reissue-link')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ttlSeconds: 3600 })
      .expect(201);
    expect(reissue.body.issuedById).toBe(adminUserId);
    await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(oldTokenA)}`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(reissue.body.token)}`)
      .expect(200);

    // Bulk revoke PE-LINK-A and PE-LINK-B
    const bulk = await request(app.getHttpServer())
      .post('/consent/links/revoke-bulk')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectRefs: ['PE-LINK-A', 'PE-LINK-B'] })
      .expect(201);
    expect(bulk.body.revokedCount).toBe(2);
    await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(reissue.body.token)}`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/v1/consent/preferences?token=${encodeURIComponent(oldTokenB)}`)
      .expect(401);

    const reissueAudit = await prisma.auditLogEntry.findFirst({
      where: { organizationId: orgId, action: 'CONSENT_PREFERENCE_LINK_REISSUED' },
    });
    expect(reissueAudit).toBeTruthy();
    expect((reissueAudit!.metadata as any).issuedById).toBe(adminUserId);
  });
});
