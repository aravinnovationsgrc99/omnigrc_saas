import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import * as crypto from 'crypto';
import * as http from 'http';
import * as fs from 'fs';
import { execFileSync, execSync } from 'child_process';
import * as path from 'path';
import * as bcrypt from 'bcrypt';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ConsentPrismaClient } from '@prisma/consent-client';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';
import { seedConsentDemoSample } from '../prisma/consent-demo-seed';
import { computeConsentEventHash } from '../src/consent/consent-crypto.util';

function consentDbUrl(): string {
  const b =
    process.env.DIRECT_URL ||
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgrespassword@localhost:5432/omnigrc';
  return b.includes('schema=') ? b.replace(/schema=[^&]+/, 'schema=consent') : `${b}?schema=consent`;
}

describe('CMP Phase F (F1 Report PDF/CSV, F2 30d Trend, F3 Retention Purge, F5 PII Guard, F6 Seed Chain, F7 EICAR & Revoked)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let consentPrisma: ConsentPrismaClient;

  const ts = Date.now();
  const orgId = `pf-org-${ts}`;
  const revokedOrgId = `pf-rev-${ts}`;
  const seedOrgId = `pf-seed-${ts}`;
  const email = `pf-admin-${ts}@example.com`;
  const revEmail = `pf-rev-${ts}@example.com`;
  const seedEmail = `pf-seed-${ts}@example.com`;
  const password = `PfStrong!${ts}`;
  let adminToken = '';
  let revToken = '';
  let seedToken = '';
  let secretKey = '';
  let revSecretKey = '';
  let purposeId = '';

  const cleanupOrg = async (oid: string) => {
    try {
      await consentPrisma.consentExport.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentAcknowledgement.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentDelivery.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentOutboxEvent.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentIntegration.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentDsrRequest.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentOrgSettings.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentEvent.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentState.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentApiKey.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentTokenNonce.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.subject.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.notice.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.purpose.deleteMany({ where: { organizationId: oid } });
      await consentPrisma.consentAuditOutbox.deleteMany({ where: { organizationId: oid } });
    } catch {}
    try {
      await prisma.evidence.deleteMany({ where: { organizationId: oid } });
      await prisma.complianceTask.deleteMany({ where: { organizationId: oid } });
      await prisma.auditLogEntry.deleteMany({ where: { organizationId: oid } });
      await prisma.systemLicenseState.deleteMany({ where: { organizationId: oid } });
      await prisma.user.deleteMany({ where: { organizationId: oid } });
      await prisma.organization.deleteMany({ where: { id: oid } });
    } catch {}
  };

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

    for (const [oid, em, active] of [
      [orgId, email, true],
      [seedOrgId, seedEmail, true],
      [revokedOrgId, revEmail, false],
    ] as const) {
      await prisma.organization.create({
        data: { id: oid, name: `PF Org ${oid}`, onboardingCompleted: true },
      });
      const lic = generateDevSignedLicenseArtifact({
        licenseId: `lic-${oid}`,
        licenseFormatVersion: '2.0',
        organizationId: oid,
        deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
        entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: active }],
      });
      await prisma.systemLicenseState.create({
        data: {
          organizationId: oid,
          deploymentId: lic.payload.deploymentId,
          signedArtifactJson: lic as any,
          verifiedAt: new Date(),
          everLicensedCapabilities: ['CONSENT_MANAGEMENT'],
          ...(active
            ? {}
            : {
                consentLapsedAt: new Date(Date.now() - 45 * 86_400_000),
              }),
        },
      });
      await prisma.user.create({
        data: { email: em, name: 'PF Admin', passwordHash: hash, role: Role.ADMIN, organizationId: oid },
      });
    }

    const login = async (em: string) => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ email: em, password });
      if (r.status !== 200) throw new Error(`Login failed for ${em}: ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.accessToken || r.body.access_token || r.body.tokens?.accessToken;
    };
    adminToken = await login(email);
    seedToken = await login(seedEmail);
    revToken = await login(revEmail);

    const sk = await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'PF Secret', type: 'SECRET' })
      .expect(201);
    secretKey = sk.body.plaintextKey;

    // Seed a key directly for revokedOrgId (since creating keys is blocked after revoke)
    const revPlain = `cmp_sk_live_revoked_${ts}`;
    await consentPrisma.consentApiKey.create({
      data: {
        organizationId: revokedOrgId,
        name: 'Pre-revoke key',
        type: 'SECRET',
        prefix: revPlain.slice(0, 18),
        keyHash: crypto.createHash('sha256').update(revPlain).digest('hex'),
        allowedOrigins: [],
        rateLimitPerMin: 120,
        status: 'ACTIVE',
      },
    });
    revSecretKey = revPlain;

    const pRes = await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'CARE', name: 'Care', legalBasis: 'CONSENT', dataCategories: ['contact'], retentionDays: 365 })
      .expect(201);
    purposeId = pRes.body.id;

    await request(app.getHttpServer())
      .post('/consent/notices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'PF Notice', purposeIds: [purposeId], language: 'en', text: 'PF notice text', version: 1, status: 'ACTIVE' })
      .expect(201);

    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectExternalRef: 'PF-SUBJ-1', purposeCode: 'CARE', action: 'GRANT', channel: 'WEB', noticeVersion: 1 })
      .expect(201);
  });

  afterAll(async () => {
    await cleanupOrg(orgId);
    await cleanupOrg(revokedOrgId);
    await cleanupOrg(seedOrgId);
    await consentPrisma.$disconnect();
    await prisma.$disconnect();
    await app.close();
  });

  it('F1 & F2: generates PDF & CSV compliance audit reports with SHA-256 + audit, and 30d trend in metrics', async () => {
    const metrics = await request(app.getHttpServer())
      .get('/consent/metrics')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(Array.isArray(metrics.body.trend30d)).toBe(true);
    expect(metrics.body.trend30d.length).toBe(30);
    expect(metrics.body.chainVerificationStatus).toBe('VERIFIED');
    const totalGrantsInTrend = metrics.body.trend30d.reduce((s: number, d: any) => s + d.grants, 0);
    expect(totalGrantsInTrend).toBeGreaterThanOrEqual(1);

    const csvRep = await request(app.getHttpServer())
      .post('/consent/reports/compliance')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ format: 'CSV' })
      .expect(201);
    expect(csvRep.body.sha256).toMatch(/^[0-9a-f]{64}$/);

    const csvDl = await request(app.getHttpServer())
      .get(csvRep.body.downloadUrl)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(csvDl.headers['x-content-sha256']).toBe(csvRep.body.sha256);
    expect(csvDl.text).toContain('chain,status,VERIFIED');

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
    expect(pdfDl.headers['content-type']).toContain('application/pdf');
    expect((pdfDl.body as Buffer).subarray(0, 8).toString('latin1')).toContain('%PDF-1.4');
    expect(crypto.createHash('sha256').update(pdfDl.body).digest('hex')).toBe(pdfRep.body.sha256);
    const pdfLatin = (pdfDl.body as Buffer).toString('latin1');
    expect(pdfLatin).toContain('OMNiGRC Consent Compliance Audit Report');
    expect(pdfLatin).toContain('Chain Verification Status: VERIFIED');
    expect(pdfLatin).toContain('CARE');
    expect(pdfLatin).toContain('%%EOF');

    const audit = await prisma.auditLogEntry.findMany({
      where: { organizationId: orgId, action: 'CONSENT_COMPLIANCE_REPORT_GENERATED' },
    });
    expect(audit.length).toBeGreaterThanOrEqual(2);
  });

  it('F3: retention purge removes residual identifierHashes past retention while preserving event chain', async () => {
    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ postErasureRetentionDays: 30 })
      .expect(200);

    const oldErased = await consentPrisma.subject.create({
      data: {
        organizationId: orgId,
        externalRef: 'PF-ERASED-OLD',
        identifierHashes: ['email:deadbeef'],
        erasedAt: new Date(Date.now() - 40 * 86_400_000),
      },
    });
    await consentPrisma.consentEvent.create({
      data: {
        organizationId: orgId,
        subjectId: oldErased.id,
        purposeId,
        seq: 1,
        noticeVersion: 1,
        action: 'GRANT',
        channel: 'WEB',
        prevHash: 'GENESIS',
        hash: 'placeholder',
      },
    });

    const purge = await request(app.getHttpServer())
      .post('/consent/retention/purge')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);
    expect(purge.body.purgedCount).toBe(1);

    const after = await consentPrisma.subject.findUnique({ where: { id: oldErased.id } });
    expect(after?.identifierHashes).toEqual([]);
    const eventsAfter = await consentPrisma.consentEvent.count({ where: { subjectId: oldErased.id } });
    expect(eventsAfter).toBe(1);

    // Clean up placeholder-hash event so later chain checks remain VERIFIED
    await consentPrisma.consentEvent.deleteMany({ where: { subjectId: oldErased.id } });
    await consentPrisma.subject.deleteMany({ where: { id: oldErased.id } });
  });

  it('F5: PII guard warns in WARN mode, blocks in REJECT mode, and allows in OFF mode', async () => {
    // WARN (default)
    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ externalRefPiiMode: 'WARN' })
      .expect(200);
    const warnEv = await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectExternalRef: 'john@example.com', purposeCode: 'CARE', action: 'GRANT', channel: 'WEB', noticeVersion: 1 })
      .expect(201);
    expect(warnEv.body.piiWarnings).toContain('email');

    // REJECT
    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ externalRefPiiMode: 'REJECT' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectExternalRef: '9876543210', purposeCode: 'CARE', action: 'GRANT', channel: 'WEB', noticeVersion: 1 })
      .expect(400);
    await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectExternalRef: 'ABCDE1234F', purposeCode: 'CARE', action: 'GRANT', channel: 'WEB', noticeVersion: 1 })
      .expect(400);
    const impRej = await request(app.getHttpServer())
      .post('/consent/subjects/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ csv: 'externalRef,language,isMinor,guardianRef\n1234 5678 9012,en,false,', dryRun: true })
      .expect(201);
    expect(impRej.body.errorRows).toBe(1);

    // OFF
    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ externalRefPiiMode: 'OFF' })
      .expect(200);
    const offEv = await request(app.getHttpServer())
      .post('/consent/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectExternalRef: 'off@example.com', purposeCode: 'CARE', action: 'GRANT', channel: 'WEB', noticeVersion: 1 })
      .expect(201);
    expect(offEv.body.piiWarnings).toBeUndefined();
  });

  it('F6: demo seed calls computeConsentEventHash and every demo subject chain verifies VERIFIED', async () => {
    const admin = await prisma.user.findUnique({ where: { email: seedEmail } });
    await seedConsentDemoSample(seedOrgId, admin!.id);
    const metrics = await request(app.getHttpServer())
      .get('/consent/metrics')
      .set('Authorization', `Bearer ${seedToken}`)
      .expect(200);
    expect(metrics.body.chainVerificationStatus).toBe('VERIFIED');
    expect(metrics.body.chainDetails.brokenSubjects).toBe(0);
    expect(metrics.body.chainDetails.checkedSubjects).toBeGreaterThanOrEqual(25);
  });

  it('F7(b): staff-capture rejects or quarantines EICAR test string upload', async () => {
    const eicar = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'ascii');
    const res = await request(app.getHttpServer())
      .post('/consent/staff-capture')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('subjectExternalRef', 'PF-EICAR-SUBJ')
      .field('channel', 'PAPER')
      .field('noticeVersion', '1')
      .field('purposes', JSON.stringify([{ code: 'CARE', action: 'GRANT' }]))
      .field('confirmedNoticeShown', 'true')
      .attach('file', eicar, { filename: 'eicar.txt', contentType: 'text/plain' });
    // Either rejected (400/422) by scanner or quarantined; must never mark scanStatus CLEAN
    if (res.status >= 200 && res.status < 300) {
      expect(res.body.evidence?.scanStatus).not.toBe('CLEAN');
      expect(res.body.evidence?.scanStatus).not.toBe('VERIFIED_CLEAN');
    } else {
      expect([400, 422, 500]).toContain(res.status);
    }
  });

  it('F7(f): revoked licence past grace blocks check (503) and admin writes (403) while keeping read/export (200)', async () => {
    const chk = await request(app.getHttpServer())
      .post('/v1/consent/check')
      .set('X-API-Key', revSecretKey)
      .send({ subjectRef: 'ANY', purposeCode: 'CARE' })
      .expect(503);
    expect(chk.body.allowed).not.toBe(true);

    await request(app.getHttpServer())
      .post('/consent/purposes')
      .set('Authorization', `Bearer ${revToken}`)
      .send({ code: 'NEW', name: 'Blocked', legalBasis: 'CONSENT', dataCategories: [], retentionDays: 365 })
      .expect(403);

    await request(app.getHttpServer())
      .get('/consent/purposes')
      .set('Authorization', `Bearer ${revToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get('/consent/dsr')
      .set('Authorization', `Bearer ${revToken}`)
      .expect(200);

    const ls = await request(app.getHttpServer())
      .get('/consent/license-status')
      .set('Authorization', `Bearer ${revToken}`)
      .expect(200);
    expect(ls.body.state || ls.body.status).toBeTruthy();
  });

  it('F3 (automated): dumps consent schema, restores into scratch DB, verifies every subject chain, and cleans up', async () => {
    const scriptPath = path.resolve(__dirname, '../../../scripts/consent-backup-restore.sh');
    const scratchDb = `omnigrc_consent_restore_e2e_${ts}`;
    const dumpFile = `/tmp/consent-e2e-dump-${ts}.sql`;
    const pgContainer =
      process.env.CONSENT_POSTGRES_CONTAINER ||
      execSync("docker ps --filter 'ancestor=postgres:16-alpine' --format '{{.Names}}' | head -n1", {
        encoding: 'utf8',
      }).trim() ||
      'omnigrc-postgres';
    try {
      const out = execFileSync(scriptPath, [pgContainer, 'omnigrc', scratchDb], {
        env: { ...process.env, DUMP_FILE: dumpFile },
        encoding: 'utf8',
      });
      expect(out).toContain('Dump complete:');
      expect(fs.existsSync(dumpFile)).toBe(true);

      const scratchUrl = `postgresql://postgres:postgrespassword@localhost:5432/${scratchDb}?schema=consent`;
      const scratchPrisma = new ConsentPrismaClient({ datasources: { db: { url: scratchUrl } } });
      await scratchPrisma.$connect();
      try {
        // Verify chain for the seeded demo org inside the restored scratch DB
        const events = await scratchPrisma.consentEvent.findMany({
          where: { organizationId: seedOrgId },
          orderBy: [{ subjectId: 'asc' }, { seq: 'asc' }],
        });
        expect(events.length).toBeGreaterThanOrEqual(100);
        const bySubj = new Map<string, any[]>();
        for (const e of events) {
          const arr = bySubj.get(e.subjectId) || [];
          arr.push(e);
          bySubj.set(e.subjectId, arr);
        }
        let broken = 0;
        for (const [, list] of bySubj) {
          let prev = 'GENESIS';
          for (let i = 0; i < list.length; i++) {
            const ev = list[i];
            const h = computeConsentEventHash({
              organizationId: ev.organizationId,
              subjectId: ev.subjectId,
              purposeId: ev.purposeId,
              seq: ev.seq,
              noticeVersion: ev.noticeVersion,
              action: ev.action,
              channel: ev.channel,
              actorType: ev.actorType,
              actorUserId: ev.actorUserId,
              source: ev.source,
              batchId: ev.batchId,
              proofEvidenceId: ev.proofEvidenceId,
              proofEvidenceHash: ev.proofEvidenceHash,
              guardianSubjectId: ev.guardianSubjectId,
              guardianVerificationMethod: ev.guardianVerificationMethod,
              guardianAssertedAtIso: ev.guardianAssertedAt ? new Date(ev.guardianAssertedAt).toISOString() : null,
              occurredAtIso: new Date(ev.occurredAt).toISOString(),
              recordedAtIso: new Date(ev.recordedAt).toISOString(),
              proofTextHash: ev.proofTextHash,
              proofPayloadHash: ev.proofPayloadHash,
              prevHash: ev.prevHash,
            });
            if (ev.seq !== i + 1 || ev.prevHash !== prev || h !== ev.hash) {
              broken++;
              break;
            }
            prev = ev.hash;
          }
        }
        expect(broken).toBe(0);
      } finally {
        await scratchPrisma.$disconnect();
      }
    } finally {
      try {
        execFileSync('docker', ['exec', pgContainer, 'psql', '-U', 'postgres', '-d', 'postgres', '-c', `DROP DATABASE IF EXISTS "${scratchDb}";`]);
      } catch {}
      try {
        if (fs.existsSync(dumpFile)) fs.unlinkSync(dumpFile);
      } catch {}
    }
  });

  it('F7(c): MANUAL integration notifyEmail=true sends email to local catcher; notifyEmail=false sends none', async () => {
    const caught: any[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          caught.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: `caught-${caught.length}` }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;
    const prevUrl = process.env.RESEND_API_URL;
    const prevKey = process.env.RESEND_API_KEY;
    process.env.RESEND_API_URL = `http://127.0.0.1:${port}/emails`;
    process.env.RESEND_API_KEY = 'local-catcher-key';

    // Re-instantiate a Nest module instance picking up RESEND_API_KEY for the mailer service
    const mod2: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app2 = mod2.createNestApplication();
    app2.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app2.init();

    try {
      const admin = await prisma.user.findUnique({ where: { email } });
      await prisma.user.update({ where: { id: admin!.id }, data: { emailNotifications: true } });

      // Ensure NOTIFICATIONS_EMAIL capability isn't blocking by checking via license
      const licMail = generateDevSignedLicenseArtifact({
        licenseId: `lic-mail-${ts}`,
        licenseFormatVersion: '2.0',
        organizationId: orgId,
        deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
        entitlements: [
          { code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true },
          { code: 'service:NOTIFICATIONS_EMAIL', name: 'Email', enabled: true },
        ],
      });
      await prisma.systemLicenseState.update({
        where: { organizationId: orgId },
        data: { signedArtifactJson: licMail as any, everLicensedCapabilities: ['CONSENT_MANAGEMENT', 'NOTIFICATIONS_EMAIL'] },
      });

      const intOn = await request(app2.getHttpServer())
        .post('/consent/integrations')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Manual Email ON',
          type: 'MANUAL',
          subscribedPurposes: ['CARE'],
          subscribedEvents: ['consent.withdrawn'],
          slaHours: 24,
          assigneeUserId: admin!.id,
          notifyEmail: true,
        })
        .expect(201);

      await request(app2.getHttpServer())
        .post('/consent/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ subjectExternalRef: 'PF-MAIL-ON', purposeCode: 'CARE', action: 'WITHDRAW', channel: 'WEB', noticeVersion: 1 })
        .expect(201);

      expect(caught.length).toBe(1);
      expect(caught[0].to).toContain(email);
      expect(caught[0].text || caught[0].html).toContain('PF-MAIL-ON');

      // Pause first integration and create one with notifyEmail=false
      const intOnId = intOn.body.integration?.id || intOn.body.id;
      await request(app2.getHttpServer())
        .patch(`/consent/integrations/${intOnId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'PAUSED' })
        .expect(200);

      await request(app2.getHttpServer())
        .post('/consent/integrations')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Manual Email OFF',
          type: 'MANUAL',
          subscribedPurposes: ['CARE'],
          subscribedEvents: ['consent.withdrawn'],
          slaHours: 24,
          assigneeUserId: admin!.id,
          notifyEmail: false,
        })
        .expect(201);

      await request(app2.getHttpServer())
        .post('/consent/events')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ subjectExternalRef: 'PF-MAIL-OFF', purposeCode: 'CARE', action: 'WITHDRAW', channel: 'WEB', noticeVersion: 1 })
        .expect(201);

      expect(caught.length).toBe(1);
    } finally {
      if (prevUrl === undefined) delete process.env.RESEND_API_URL;
      else process.env.RESEND_API_URL = prevUrl;
      if (prevKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = prevKey;
      await app2.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
