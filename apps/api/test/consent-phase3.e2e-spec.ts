import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as http from 'http';
import * as request from 'supertest';
import { PrismaClient as ConsentAdminPrismaClient } from '@prisma/consent-client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConsentPrismaService } from '../src/consent/consent-prisma.service';
import { ConsentIntegrationsService } from '../src/consent/consent-integrations.service';
import {
  SsrfSafeHttpClientService,
  SsrfSecurityException,
} from '../src/regulatory-intelligence/security/ssrf-safe-http-client.service';
import { verifyWebhookSignature, signWebhookPayload } from '../src/consent/consent-crypto.util';
import { clearConsentRateLimitBucketsForTesting } from '../src/consent/consent-api-key.guard';
import { Role, VendorCriticality, VendorStatus, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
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

describe('Consent Management Phase 3: Events, Acknowledgements & Integrations (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let consentPrisma: ConsentPrismaService;
  let consentAdminPrisma: ConsentAdminPrismaClient;
  let integrationsService: ConsentIntegrationsService;
  let ssrfHttpClient: SsrfSafeHttpClientService;
  let jwt: JwtService;

  let mockServer: http.Server;
  let mockPort: number;
  let mockMode: 'OK' | 'FAIL_503' | 'REDIRECT_169' | 'REDIRECT_127' | 'REDIRECT_10' = 'OK';
  const receivedDeliveries: Array<{
    headers: http.IncomingHttpHeaders;
    rawBody: string;
    payload: any;
  }> = [];
  const dedupedEventIds = new Set<string>();

  const ts = Date.now();
  const orgAId = `cmp-p3-org-a-${ts}`;
  const orgBId = `cmp-p3-org-b-${ts}`;

  let orgAAdminToken: string;
  let orgAAnalystToken: string;
  let orgAAuditorToken: string;
  let orgBAdminToken: string;

  let orgASecretKey: string;
  let orgBSecretKey: string;
  let processorVendorId: string;
  let purposeId: string;
  let noticeId: string;
  let webhookIntegrationId: string;
  let webhookSigningSecret: string;
  let pullIntegrationId: string;

  beforeAll(async () => {
    clearConsentRateLimitBucketsForTesting();
    process.env.SCHEDULER_ENABLED = 'false';
    process.env.CONSENT_HMAC_KEY = process.env.CONSENT_HMAC_KEY || 'p3-consent-hmac-key-2026-local-secret';
    process.env.CONSENT_SUBJECT_TOKEN_SECRET =
      process.env.CONSENT_SUBJECT_TOKEN_SECRET || 'p3-consent-subject-secret-2026-local';

    // Start local HTTP receiver used ONLY when explicitly allowlisted for valid test hops
    mockServer = http.createServer((req, res) => {
      if (req.url === '/redirect-test') {
        if (mockMode === 'REDIRECT_169') {
          res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
          return res.end();
        }
        if (mockMode === 'REDIRECT_127') {
          res.writeHead(302, { Location: 'http://127.0.0.1:9999/internal' });
          return res.end();
        }
        if (mockMode === 'REDIRECT_10') {
          res.writeHead(302, { Location: 'https://10.0.0.5/hook' });
          return res.end();
        }
      }

      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        if (mockMode === 'FAIL_503') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Downstream unavailable' }));
        }

        const sigCheck = verifyWebhookSignature({
          secret: webhookSigningSecret,
          timestamp: req.headers['x-consent-timestamp'] as string,
          rawBody,
          signatureHeader: req.headers['x-consent-signature'] as string,
          maxAgeSeconds: 300,
        });
        if (!sigCheck.ok) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: sigCheck.reason }));
        }

        const eventId = (req.headers['x-consent-event-id'] as string) || '';
        const payload = JSON.parse(rawBody);
        const alreadySeen = dedupedEventIds.has(eventId);
        dedupedEventIds.add(eventId);
        receivedDeliveries.push({ headers: req.headers, rawBody, payload });

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received: true, deduplicated: alreadySeen, eventId }));
      });
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => {
        mockPort = (mockServer.address() as any).port;
        resolve();
      });
    });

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
    ssrfHttpClient = app.get(SsrfSafeHttpClientService);
    jwt = app.get(JwtService);

    await TenantContext.run({ isSystemContext: true }, async () => {
      for (const [id, name] of [
        [orgAId, `CMP Phase 3 Org A ${ts}`],
        [orgBId, `CMP Phase 3 Org B ${ts}`],
      ] as const) {
        await prisma.organization.create({
          data: { id, name, onboardingCompleted: true },
        });
        const lic = generateDevSignedLicenseArtifact({
          licenseId: `lic-${id}`,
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
          },
        });
      }

      const makeUser = async (id: string, email: string, name: string, orgId: string, role: Role) => {
        await prisma.user.create({
          data: { id, email, name, passwordHash: 'jwt-only', organizationId: orgId, role },
        });
        await prisma.organizationMembership.create({
          data: { userId: id, organizationId: orgId, role, status: 'ACTIVE' },
        });
        return jwt.sign({ sub: id, email, organizationId: orgId, role });
      };

      orgAAdminToken = await makeUser(`p3-a-adm-${ts}`, `p3-a-adm-${ts}@test.local`, 'Priya Nair', orgAId, Role.ADMIN);
      orgAAnalystToken = await makeUser(`p3-a-ana-${ts}`, `p3-a-ana-${ts}@test.local`, 'Vikram Rao', orgAId, Role.ANALYST);
      orgAAuditorToken = await makeUser(`p3-a-aud-${ts}`, `p3-a-aud-${ts}@test.local`, 'External Auditor', orgAId, Role.EXTERNAL_AUDITOR);
      orgBAdminToken = await makeUser(`p3-b-adm-${ts}`, `p3-b-adm-${ts}@test.local`, 'OrgB Admin', orgBId, Role.ADMIN);

      const vendor = await prisma.vendor.create({
        data: {
          organizationId: orgAId,
          name: `Pramana Diagnostics Cloud ${ts}`,
          criticality: VendorCriticality.HIGH,
          status: VendorStatus.ACTIVE,
          owner: 'Meera Krishnan',
          createdById: `p3-a-adm-${ts}`,
        },
      });
      processorVendorId = vendor.id;
    });

    // Create secret API keys & Purpose + Notice for Org A and Org B
    const secA = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({ name: 'Org A Server Secret', type: 'SECRET' })
      .expect(201);
    orgASecretKey = secA.body.plaintextKey;

    const secB = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${orgBAdminToken}`)
      .send({ name: 'Org B Server Secret', type: 'SECRET' })
      .expect(201);
    orgBSecretKey = secB.body.plaintextKey;

    const pRes = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        code: 'CLINICAL_RESEARCH',
        name: 'Clinical Research Sharing',
        legalBasis: 'CONSENT',
        dataCategories: ['clinical_notes'],
        retentionDays: 365,
        required: false,
        processorVendorIds: [processorVendorId],
      })
      .expect(201);
    purposeId = pRes.body.id;

    const nRes = await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        title: 'Research Notice v1',
        purposeIds: [purposeId],
        language: 'en',
        text: 'Synthetic research consent notice.',
        status: 'ACTIVE',
      })
      .expect(201);
    noticeId = nRes.body.id;
  });

  afterAll(async () => {
    delete process.env.CONSENT_DEMO_WEBHOOK_ALLOWLIST;
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
    if (consentAdminPrisma && prisma) {
      await TenantContext.run({ isSystemContext: true }, async () => {
        for (const orgId of [orgAId, orgBId]) {
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_acknowledgements WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_deliveries WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_outbox_events WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_integrations WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_token_nonces WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_api_keys WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_audit_outbox WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_states WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_events WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.subjects WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.notices WHERE "organizationId" = $1`, orgId);
          await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.purposes WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM compliance_tasks WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM risks WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM vendors WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM notifications WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM audit_log_entries WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM organization_memberships WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM users WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM system_license_state WHERE "organizationId" = $1`, orgId);
          await prisma.$executeRawUnsafe(`DELETE FROM organizations WHERE id = $1`, orgId);
        }
      });
      await consentAdminPrisma.$disconnect();
    }
    if (app) {
      await app.close();
    }
  });

  it('1. HMAC signature and 5-minute timestamp validation', () => {
    const secret = 'whsec_test_validation_secret_key';
    const rawBody = JSON.stringify({ eventId: 'evt-1', action: 'WITHDRAW' });
    const nowSec = 1_700_000_000;
    const validTs = String(nowSec - 120);
    const sig = signWebhookPayload(secret, validTs, rawBody);

    expect(
      verifyWebhookSignature({
        secret,
        timestamp: validTs,
        rawBody,
        signatureHeader: sig,
        maxAgeSeconds: 300,
        nowSeconds: nowSec,
      }),
    ).toEqual({ ok: true });

    const staleTs = String(nowSec - 301);
    const staleSig = signWebhookPayload(secret, staleTs, rawBody);
    const staleRes = verifyWebhookSignature({
      secret,
      timestamp: staleTs,
      rawBody,
      signatureHeader: staleSig,
      maxAgeSeconds: 300,
      nowSeconds: nowSec,
    });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.reason).toContain('300s');

    const badSigRes = verifyWebhookSignature({
      secret,
      timestamp: validTs,
      rawBody,
      signatureHeader: 'v1=' + '0'.repeat(64),
      maxAgeSeconds: 300,
      nowSeconds: nowSec,
    });
    expect(badSigRes.ok).toBe(false);
  });

  it('2. SSRF blocks 127.0.0.1, 10.x, 169.254.169.254, and redirects to private/loopback ranges', async () => {
    delete process.env.CONSENT_DEMO_WEBHOOK_ALLOWLIST;

    for (const blockedUrl of [
      'https://127.0.0.1/webhook',
      'http://127.0.0.1:4200/webhook',
      'https://10.0.0.1/webhook',
      'https://169.254.169.254/latest/meta-data/',
    ]) {
      await request(app.getHttpServer())
        .post('/consent/integrations')
        .set('Authorization', `Bearer ${orgAAdminToken}`)
        .send({
          name: 'Blocked SSRF Endpoint',
          type: 'WEBHOOK',
          endpointUrl: blockedUrl,
          subscribedPurposes: ['CLINICAL_RESEARCH'],
          subscribedEvents: ['consent.withdrawn'],
          slaHours: 24,
        })
        .expect(403);
    }

    // Redirect checks: allow initial local hop to mock server, verify redirects to 169.254/127/10 throw SsrfSecurityException
    process.env.CONSENT_DEMO_WEBHOOK_ALLOWLIST = `127.0.0.1:${mockPort}`;
    for (const mode of ['REDIRECT_169', 'REDIRECT_127', 'REDIRECT_10'] as const) {
      mockMode = mode;
      await expect(
        ssrfHttpClient.postJson(`http://127.0.0.1:${mockPort}/redirect-test`, '{"ping":true}'),
      ).rejects.toThrow(SsrfSecurityException);
    }
    mockMode = 'OK';
  });

  it('3. RBAC enforcement: ADMIN manages integrations, ANALYST views/retries, EXTERNAL_AUDITOR read-only', async () => {
    process.env.CONSENT_DEMO_WEBHOOK_ALLOWLIST = `127.0.0.1:${mockPort}`;

    // ANALYST cannot register integration (403)
    await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .send({
        name: 'Analyst Attempt',
        type: 'PULL',
        slaHours: 24,
      })
      .expect(403);

    // EXTERNAL_AUDITOR cannot register integration (403)
    await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .send({
        name: 'Auditor Attempt',
        type: 'PULL',
        slaHours: 24,
      })
      .expect(403);

    // ADMIN registers WEBHOOK and PULL integrations
    const whRes = await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        name: 'Hospital EHR Webhook',
        type: 'WEBHOOK',
        endpointUrl: `http://127.0.0.1:${mockPort}/webhook/consent`,
        subscribedPurposes: ['CLINICAL_RESEARCH'],
        subscribedEvents: ['consent.granted', 'consent.withdrawn', 'consent.expired', 'notice.updated'],
        slaHours: 4,
      })
      .expect(201);
    webhookIntegrationId = whRes.body.integration.id;
    webhookSigningSecret = whRes.body.plaintextSecret;
    expect(webhookSigningSecret).toMatch(/^whsec_/);

    const pullRes = await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        name: 'Research Warehouse Pull',
        type: 'PULL',
        subscribedPurposes: ['CLINICAL_RESEARCH'],
        subscribedEvents: ['consent.granted', 'consent.withdrawn'],
        slaHours: 6,
      })
      .expect(201);
    pullIntegrationId = pullRes.body.integration.id;

    // Secret is never exposed in listIntegrations
    const listRes = await request(app.getHttpServer())
      .get('/consent/integrations')
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .expect(200);
    expect(JSON.stringify(listRes.body)).not.toContain(webhookSigningSecret);

    // Test-send works for ADMIN and ANALYST, rejected 403 for EXTERNAL_AUDITOR
    await request(app.getHttpServer())
      .post(`/consent/integrations/${webhookIntegrationId}/test`)
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .expect(403);

    const testRes = await request(app.getHttpServer())
      .post(`/consent/integrations/${webhookIntegrationId}/test`)
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .expect(201);
    expect(testRes.body.ok).toBe(true);
    expect(testRes.body.statusCode).toBe(200);
  });

  it('4. Per-subject ordering (seq N+1 blocked until N acked), minimal payload, and idempotent redelivery', async () => {
    receivedDeliveries.length = 0;
    const ordRef = `ORD-SUBJ-${ts}`;

    // Pause PULL integration temporarily for clean webhook testing? No, both subscribe cleanly; we ack seq 1 on webhook!
    // Record seq 1 (GRANT) and seq 2 (WITHDRAW) while temporarily pausing dispatch by recording in direct sequence
    // Record seq 1 -> auto-dispatches seq 1 (DELIVERED, unacked!)
    const g1 = await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: ordRef,
        purposeId,
        noticeId,
        action: 'GRANT',
        channel: 'WEB',
        identifierHashes: ['email:sensitive.patient@example.test'],
        idempotencyKey: `ord-1-${ts}`,
      })
      .expect(201);

    expect(receivedDeliveries).toHaveLength(1);
    const firstPayload = receivedDeliveries[0].payload;
    expect(firstPayload.seq).toBe(1);
    expect(firstPayload.subjectRef).toBe(ordRef);
    expect(firstPayload.purposeCode).toBe('CLINICAL_RESEARCH');
    expect(JSON.stringify(firstPayload)).not.toContain('sensitive.patient@example.test');

    // Now record seq 2 (WITHDRAW) while seq 1 is only DELIVERED (NOT ACKNOWLEDGED)
    const w2 = await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: ordRef,
        purposeId,
        noticeId,
        action: 'WITHDRAW',
        channel: 'WEB',
        idempotencyKey: `ord-2-${ts}`,
      })
      .expect(201);

    // Seq 2 MUST NOT be delivered while seq 1 is unacknowledged!
    expect(receivedDeliveries).toHaveLength(1);

    // Processor vendor task must have been created on WITHDRAW
    const procTasks = await TenantContext.run({ organizationId: orgAId }, async () => {
      return prisma.complianceTask.findMany({
        where: {
          organizationId: orgAId,
          obligationReference: `consent-processor-withdraw:${w2.body.event.id}:${processorVendorId}`,
        },
      });
    });
    expect(procTasks).toHaveLength(1);
    expect(procTasks[0].title).toContain('Notify processor');
    expect(procTasks[0].owner).toBe('Priya Nair');

    // Acknowledge seq 1 -> now seq 2 immediately delivers!
    const ack1 = await request(app.getHttpServer())
      .post(`/v1/consent/events/${firstPayload.eventId}/ack`)
      .set('X-API-Key', orgASecretKey)
      .send({
        integrationId: webhookIntegrationId,
        status: 'APPLIED',
        reason: 'Processed seq 1',
      })
      .expect(201);
    expect(ack1.body.status).toBe('ACKNOWLEDGED');

    expect(receivedDeliveries).toHaveLength(2);
    expect(receivedDeliveries[1].payload.seq).toBe(2);
    expect(receivedDeliveries[1].payload.eventType).toBe('consent.withdrawn');

    // Replay seq 1 manually -> receiver deduplicates idempotently via X-Consent-Event-Id
    const delivsRes = await request(app.getHttpServer())
      .get('/consent/deliveries')
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .expect(200);
    const seq1Deliv = delivsRes.body.items.find(
      (d: any) => d.integrationId === webhookIntegrationId && d.outboxEventId === firstPayload.eventId,
    );
    expect(seq1Deliv).toBeTruthy();

    // EXTERNAL_AUDITOR cannot replay (403)
    await request(app.getHttpServer())
      .post(`/consent/deliveries/${seq1Deliv.id}/replay`)
      .set('Authorization', `Bearer ${orgAAuditorToken}`)
      .expect(403);

    // ANALYST replays -> delivered idempotently
    await request(app.getHttpServer())
      .post(`/consent/deliveries/${seq1Deliv.id}/replay`)
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .expect(201);
    expect(receivedDeliveries).toHaveLength(3);
    expect(receivedDeliveries[2].headers['x-consent-event-id']).toBe(firstPayload.eventId);

    // Ack seq 2 cleanly so next tests start unblocked
    await request(app.getHttpServer())
      .post(`/v1/consent/events/${receivedDeliveries[1].payload.eventId}/ack`)
      .set('X-API-Key', orgASecretKey)
      .send({ integrationId: webhookIntegrationId, status: 'APPLIED' })
      .expect(201);
  });

  it('5. Retry with exponential backoff, dead-letter after limit, and manual replay recovery', async () => {
    receivedDeliveries.length = 0;
    const retryRef = `RETRY-SUBJ-${ts}`;
    mockMode = 'FAIL_503';

    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: retryRef,
        purposeId,
        noticeId,
        action: 'GRANT',
        channel: 'WEB',
        idempotencyKey: `retry-${ts}`,
      })
      .expect(201);

    // Attempt 1 failed -> status = FAILED
    let delivs = await request(app.getHttpServer())
      .get('/consent/deliveries?filter=failed')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    const targetDeliv = delivs.body.items.find(
      (d: any) => d.integrationId === webhookIntegrationId && d.outboxEvent?.subjectRef === retryRef,
    );
    expect(targetDeliv).toBeTruthy();
    expect(targetDeliv.status).toBe('FAILED');
    expect(targetDeliv.attempts).toBe(1);

    // Run 4 more forced dispatches -> transitions to DEAD_LETTERED at maxAttempts=5
    for (let i = 0; i < 4; i++) {
      await integrationsService.dispatchPendingDeliveries(orgAId, {
        forceImmediate: true,
        backoffBaseMs: 50,
      });
    }

    const detailDl = await request(app.getHttpServer())
      .get(`/consent/deliveries/${targetDeliv.id}`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(detailDl.body.status).toBe('DEAD_LETTERED');
    expect(detailDl.body.attempts).toBe(5);
    expect(detailDl.body.lastStatusCode).toBe(503);

    // Bring mock back up -> manual replay recovers to DELIVERED
    mockMode = 'OK';
    const replayed = await request(app.getHttpServer())
      .post(`/consent/deliveries/${targetDeliv.id}/replay`)
      .set('Authorization', `Bearer ${orgAAnalystToken}`)
      .expect(201);
    expect(replayed.body.status).toBe('DELIVERED');

    // Acknowledge so chain stays clean
    await request(app.getHttpServer())
      .post(`/v1/consent/events/${targetDeliv.outboxEventId}/ack`)
      .set('X-API-Key', orgASecretKey)
      .send({ integrationId: webhookIntegrationId, status: 'APPLIED' })
      .expect(201);
  });

  it('6. SLA breach escalation: 1x SLA creates ComplianceTask, 2x SLA opens Risk, append-only ConsentAcknowledgement, then Ack resolves', async () => {
    const slaRef = `SLA-SUBJ-${ts}`;
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .send({
        subjectExternalRef: slaRef,
        purposeId,
        noticeId,
        action: 'WITHDRAW',
        channel: 'WEB',
        idempotencyKey: `sla-wd-${ts}`,
      })
      .expect(201);

    const listRes = await request(app.getHttpServer())
      .get('/consent/deliveries?filter=delivered')
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    const deliv = listRes.body.items.find(
      (d: any) => d.integrationId === webhookIntegrationId && d.outboxEvent?.subjectRef === slaRef,
    );
    expect(deliv).toBeTruthy();
    expect(deliv.status).toBe('DELIVERED'); // 2xx means RECEIVED only

    const occurredAtMs = new Date(deliv.outboxEvent.occurredAt).getTime();
    // Simulate 5 hours later (> 4h SLA, < 8h 2x SLA)
    const after1x = await integrationsService.evaluateSlaBreaches(
      orgAId,
      new Date(occurredAtMs + 5 * 3600_000),
    );
    expect(after1x.tasksCreated).toBeGreaterThanOrEqual(1);
    expect(after1x.risksCreated).toBe(0);

    // Calling again at 5h must NOT duplicate task
    const repeat1x = await integrationsService.evaluateSlaBreaches(
      orgAId,
      new Date(occurredAtMs + 5 * 3600_000),
    );
    expect(repeat1x.tasksCreated).toBe(0);

    // Simulate 9 hours later (> 8h 2x SLA)
    const after2x = await integrationsService.evaluateSlaBreaches(
      orgAId,
      new Date(occurredAtMs + 9 * 3600_000),
    );
    expect(after2x.risksCreated).toBeGreaterThanOrEqual(1);

    const detailRes = await request(app.getHttpServer())
      .get(`/consent/deliveries/${deliv.id}`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(detailRes.body.slaTaskId).toBeTruthy();
    expect(detailRes.body.slaRiskId).toBeTruthy();

    // Verify Risk & AuditLogEntry created in main DB
    const risk = await TenantContext.run({ organizationId: orgAId }, async () => {
      return prisma.risk.findFirst({ where: { id: detailRes.body.slaRiskId } });
    });
    expect(risk).toBeTruthy();
    expect(risk!.owner).toBe('Priya Nair');

    // Ack APPLIED -> updates delivery to ACKNOWLEDGED and inserts append-only receipt
    await request(app.getHttpServer())
      .post(`/v1/consent/events/${deliv.outboxEventId}/ack`)
      .set('X-API-Key', orgASecretKey)
      .send({ integrationId: webhookIntegrationId, status: 'APPLIED', reason: 'Confirmed stopped' })
      .expect(201);

    const ackedDetail = await request(app.getHttpServer())
      .get(`/consent/deliveries/${deliv.id}`)
      .set('Authorization', `Bearer ${orgAAdminToken}`)
      .expect(200);
    expect(ackedDetail.body.status).toBe('ACKNOWLEDGED');
    expect(ackedDetail.body.acknowledgements).toHaveLength(1);

    // Verify ConsentAcknowledgement is append-only in both ORM & DB role
    const ackId = ackedDetail.body.acknowledgements[0].id;
    await TenantContext.run({ organizationId: orgAId }, async () => {
      await expect(
        consentPrisma.consentAcknowledgement.update({
          where: { id: ackId },
          data: { status: 'FAILED' },
        }),
      ).rejects.toThrow(BadRequestException);
    });
    if (process.env.CONSENT_DATABASE_URL?.includes('omnigrc_consent_app')) {
      await expect(
        TenantContext.run({ isSystemContext: true }, async () => {
          await consentPrisma.$executeRawUnsafe(
            `UPDATE consent.consent_acknowledgements SET status = 'FAILED' WHERE id = $1`,
            ackId,
          );
        }),
      ).rejects.toThrow(/permission denied/i);
    }
  });

  it('7. Pull cursor pagination & cross-tenant isolation on changes and ack', async () => {
    const page1 = await request(app.getHttpServer())
      .get('/v1/consent/changes?since=0&limit=2')
      .set('X-API-Key', orgASecretKey)
      .expect(200);
    expect(page1.body.changes).toHaveLength(2);
    expect(page1.body.hasMore).toBe(true);
    expect(page1.body.nextCursor).toBeGreaterThan(0);

    const page2 = await request(app.getHttpServer())
      .get(`/v1/consent/changes?since=${page1.body.nextCursor}&limit=50`)
      .set('X-API-Key', orgASecretKey)
      .expect(200);
    expect(page2.body.changes.length).toBeGreaterThanOrEqual(1);
    expect(page2.body.changes.every((c: any) => c.cursor > page1.body.nextCursor)).toBe(true);

    // Pull integration ack via same /ack endpoint
    const pullEvtId = page1.body.changes.find((c: any) => c.action === 'GRANT' || c.action === 'WITHDRAW')?.eventId;
    if (pullEvtId) {
      await request(app.getHttpServer())
        .post(`/v1/consent/events/${pullEvtId}/ack`)
        .set('X-API-Key', orgASecretKey)
        .send({ integrationId: pullIntegrationId, status: 'NOT_APPLICABLE' })
        .expect(201);
    }

    // Cross-tenant isolation: Org B gets 0 changes from Org A, cannot ack Org A event (404), cannot read Org A deliveries (404)
    const orgBChanges = await request(app.getHttpServer())
      .get('/v1/consent/changes?since=0&limit=50')
      .set('X-API-Key', orgBSecretKey)
      .expect(200);
    expect(orgBChanges.body.changes).toEqual([]);

    if (pullEvtId) {
      await request(app.getHttpServer())
        .post(`/v1/consent/events/${pullEvtId}/ack`)
        .set('X-API-Key', orgBSecretKey)
        .send({ status: 'APPLIED' })
        .expect(404);
    }

    const orgBDeliveries = await request(app.getHttpServer())
      .get('/consent/deliveries')
      .set('Authorization', `Bearer ${orgBAdminToken}`)
      .expect(200);
    expect(orgBDeliveries.body.items).toEqual([]);
  });
});
