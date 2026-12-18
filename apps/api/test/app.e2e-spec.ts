import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import * as bcrypt from 'bcrypt';
import { Role, OrgType } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ResendMailerService } from '../src/notifications/mailer/resend-mailer.service';
import { SlackNotifierService } from '../src/notifications/slack/slack-notifier.service';
import { registerTestSystemContext } from '../src/test-utils/tenant-test.helper';

describe('OMNiGRC Phase 1-8 Straight-Line Smoke E2E Test', () => {
  registerTestSystemContext();
  let app: INestApplication;
  let prisma: PrismaService;
  let accessToken: string;
  let organizationId: string;
  let adminUserId: string;
  let assetId: string;
  let riskId: string;
  let controlId: string;
  let taskId: string;

  const testEmail = `e2e_admin_${Date.now()}@omnigrc-test.com`;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ResendMailerService)
      .useValue({ sendEmail: jest.fn().mockResolvedValue(true) })
      .overrideProvider(SlackNotifierService)
      .useValue({ sendSlackAlert: jest.fn().mockResolvedValue(true) })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
      }),
    );
    await app.init();

    prisma = app.get<PrismaService>(PrismaService);
    const org = await prisma.organization.create({
      data: {
        name: 'Smoke Test Org',
        type: OrgType.STANDALONE,
        primaryRegion: 'India',
      },
    });
    organizationId = org.id;

    const passwordHash = await bcrypt.hash('Password123!', 10);
    const admin = await prisma.user.create({
      data: {
        organizationId,
        name: 'Smoke Admin',
        email: testEmail,
        passwordHash,
        role: Role.ADMIN,
      },
    });
    adminUserId = admin.id;
  });

  afterAll(async () => {
    if (prisma && organizationId) {
      await prisma.complianceTask.deleteMany({ where: { organizationId } }).catch(() => {});
      await prisma.controlFrameworkMapping.deleteMany({ where: { control: { organizationId } } }).catch(() => {});
      await prisma.control.deleteMany({ where: { organizationId } }).catch(() => {});
      await prisma.risk.deleteMany({ where: { organizationId } }).catch(() => {});
      await prisma.asset.deleteMany({ where: { organizationId } }).catch(() => {});
      await prisma.auditLogEntry.deleteMany({ where: { organizationId } }).catch(() => {});
      await prisma.user.deleteMany({ where: { organizationId } }).catch(() => {});
      await prisma.organization.deleteMany({ where: { id: organizationId } }).catch(() => {});
    }
    if (app) {
      await app.close();
    }
  });

  it('Phase 8: GET /health - system observability', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);

    expect(res.body.status).toBeDefined();
    expect(res.body.services.database.status).toBe('up');
  });

  it('Phase 1: POST /auth/register - Public org self-registration is restricted (403)', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({
        organizationName: 'Blocked Register Org',
        name: 'Blocked Admin',
        email: `blocked_${Date.now()}@omnigrc-test.com`,
        password: 'Password123!',
        primaryRegion: 'India',
      })
      .expect(403);

    expect(res.body.code).toBe('ORGANIZATION_CREATION_RESTRICTED');
  });

  it('Phase 1: POST /auth/login - Authenticate provisioned admin', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({
        email: testEmail,
        password: 'Password123!',
      })
      .expect(200);

    expect(res.body.tokens.accessToken).toBeDefined();
    accessToken = res.body.tokens.accessToken;
  });

  it('Phase 2: POST /assets - Create Asset linked to Organization', async () => {
    const res = await request(app.getHttpServer())
      .post('/assets')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: 'Primary Database Server',
        type: 'DATA_STORE',
        owner: adminUserId,
        criticality: 'HIGH',
        vendorName: 'AWS RDS',
        dataResidencyRegion: 'India',
      })
      .expect(201);

    expect(res.body.id).toBeDefined();
    expect(res.body.name).toBe('Primary Database Server');
    assetId = res.body.id;
  });

  it('Phase 3: POST /risks - Create Risk linked to Asset', async () => {
    const res = await request(app.getHttpServer())
      .post('/risks')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        title: 'Unauthorized Database Access Risk',
        description: 'Risk of unencrypted or unauthenticated access',
        likelihood: 4,
        impact: 5,
        status: 'OPEN',
        owner: adminUserId,
        assetId: assetId,
      })
      .expect(201);

    expect(res.body.id).toBeDefined();
    expect(res.body.score).toBe(20);
    expect(res.body.scoreBand).toBe('HIGH');
    riskId = res.body.id;
  });

  it('Phase 4: POST /controls - Create Control for Framework', async () => {
    const res = await request(app.getHttpServer())
      .post('/controls')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: 'User Registration and De-registration Policy',
        description: 'Strict onboarding and offboarding access controls',
        category: 'Access Control',
        owner: adminUserId,
      })
      .expect(201);

    expect(res.body.id).toBeDefined();
    expect(res.body.name).toBe('User Registration and De-registration Policy');
    controlId = res.body.id;
  });

  it('Phase 4: POST /controls/:id/suggest-mappings - Enqueue AI Control Mapping suggestion job', async () => {
    const res = await request(app.getHttpServer())
      .post(`/controls/${controlId}/suggest-mappings`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        frameworks: ['ISO27001', 'SOC2'],
      })
      .expect(201);

    expect(res.body.jobId).toBeDefined();
    expect(res.body.status).toBe('queued');

    // Wait briefly for background mapping job to settle before Phase 5/afterAll cleanup
    for (let i = 0; i < 20; i++) {
      const poll = await request(app.getHttpServer())
        .get(`/controls/${controlId}/mapping-jobs/${res.body.jobId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      if (['done', 'failed'].includes(poll.body.status)) {
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  });

  it('Phase 5: POST /compliance-tasks - Create Compliance Task linked to Control', async () => {
    const res = await request(app.getHttpServer())
      .post('/compliance-tasks')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        title: 'Audit User Access Logs for Q3',
        description: 'Verify all deactivated users have active access revoked',
        status: 'NOT_STARTED',
        owner: 'Compliance Analyst',
        controlId: controlId,
      })
      .expect(201);

    expect(res.body.id).toBeDefined();
    expect(res.body.title).toBe('Audit User Access Logs for Q3');
    taskId = res.body.id;
  });

  it('Phase 5: PATCH /compliance-tasks/:id/status - Move Task through Board', async () => {
    const res = await request(app.getHttpServer())
      .patch(`/compliance-tasks/${taskId}/status`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        status: 'IN_PROGRESS',
      })
      .expect(200);

    expect(res.body.status).toBe('IN_PROGRESS');
  });

  it('Phase 6: GET /audit-log - Audit Log Explorer verification', async () => {
    const res = await request(app.getHttpServer())
      .get('/audit-log')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    expect(res.body.items).toBeDefined();
    expect(res.body.total).toBeGreaterThanOrEqual(5);
  });

  it('Phase 8: POST /auth/onboarding/complete - Complete Onboarding Wizard', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/onboarding/complete')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        primaryFramework: 'ISO27001',
      })
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.onboardingCompleted).toBe(true);
  });
});
