import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import * as crypto from 'crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConsentPrismaService } from '../src/consent/consent-prisma.service';
import { parseTrustProxyHops } from '../src/common/proxy-config';
import { hashApiKey } from '../src/consent/consent-crypto.util';
import { clearConsentRateLimitBucketsForTesting } from '../src/consent/consent-api-key.guard';
import { generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { TenantContext } from '../src/tenant/tenant.context';
import { registerTestSystemContext } from '../src/test-utils/tenant-test.helper';

describe('Rate Limiting / Throttle & Proxy Client IP (e2e)', () => {
  registerTestSystemContext();
  let app: INestApplication;
  let prisma: PrismaService;
  let consentPrisma: ConsentPrismaService;
  let accessToken: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    (app as any).set('trust proxy', parseTrustProxyHops('1'));
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    consentPrisma = app.get(ConsentPrismaService);
    const jwt = app.get(JwtService);
    const rows = await prisma.$queryRaw<
      Array<{ userId: string; email: string; organizationId: string; role: string }>
    >`SELECT om."userId", u.email, om."organizationId", om.role::text AS role
      FROM organization_memberships om
      JOIN users u ON u.id = om."userId"
      WHERE om.status = 'ACTIVE'
      LIMIT 1`;
    const membership = rows[0];
    if (!membership) {
      throw new Error('No active organization membership found in database for throttle e2e test.');
    }

    accessToken = jwt.sign({
      sub: membership.userId,
      email: membership.email,
      organizationId: membership.organizationId,
      role: membership.role,
    });
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('allows 50 rapid GET /frameworks requests without returning 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 50; i++) {
      const res = await request(app.getHttpServer())
        .get('/frameworks')
        .set('Authorization', `Bearer ${accessToken}`);
      statuses.push(res.status);
    }

    expect(statuses.every((s) => s !== 429)).toBe(true);
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it('gives two different client IPs via trusted proxy separate /auth/login throttle buckets', async () => {
    const ipA = '198.51.100.11';
    const ipB = '198.51.100.22';
    const statusesA: number[] = [];
    for (let i = 1; i <= 11; i++) {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .set('X-Forwarded-For', ipA)
        .send({ email: 'bucket-a@omnigrc-test.com', password: 'WrongPassword123!' });
      statusesA.push(res.status);
    }
    expect(statusesA.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statusesA[10]).toBe(429);

    const statusesB: number[] = [];
    for (let i = 1; i <= 11; i++) {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .set('X-Forwarded-For', ipB)
        .send({ email: 'bucket-b@omnigrc-test.com', password: 'WrongPassword123!' });
      statusesB.push(res.status);
    }
    expect(statusesB.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statusesB[10]).toBe(429);
  });

  it('ignores leftmost spoofed X-Forwarded-For entries when TRUST_PROXY_HOPS=1 and ignores all when TRUST_PROXY_HOPS is disabled', async () => {
    const realProxyClient = '203.0.113.77';
    const spoofedStatuses: number[] = [];
    for (let i = 1; i <= 11; i++) {
      // Attacker changes the leftmost X-Forwarded-For value on every request, while the trusted proxy appends realProxyClient
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .set('X-Forwarded-For', `10.0.0.${i}, ${realProxyClient}`)
        .send({ email: 'spoof@omnigrc-test.com', password: 'WrongPassword123!' });
      spoofedStatuses.push(res.status);
    }
    expect(spoofedStatuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(spoofedStatuses[10]).toBe(429);

    // Direct API with TRUST_PROXY_HOPS=0/false ignores X-Forwarded-For completely
    const directMod: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const directApp = directMod.createNestApplication();
    (directApp as any).set('trust proxy', parseTrustProxyHops('0'));
    await directApp.init();
    try {
      const directStatuses: number[] = [];
      for (let i = 1; i <= 11; i++) {
        const res = await request(directApp.getHttpServer())
          .post('/auth/login')
          .set('X-Forwarded-For', `198.51.100.${100 + i}`)
          .send({ email: 'direct-spoof@omnigrc-test.com', password: 'WrongPassword123!' });
        directStatuses.push(res.status);
      }
      expect(directStatuses.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(directStatuses[10]).toBe(429);
    } finally {
      await directApp.close();
    }
  });

  it('consent per-key rate limits remain keyed by API key and unaffected by X-Forwarded-For changes', async () => {
    clearConsentRateLimitBucketsForTesting();
    const orgId = `throttle-consent-org-${Date.now()}`;
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
    const rawKey = `cmp_sk_live_${crypto.randomBytes(16).toString('hex')}`;
    const lic = generateDevSignedLicenseArtifact({
      licenseId: `lic-throttle-${Date.now()}`,
      licenseFormatVersion: '2.0',
      organizationId: orgId,
      deploymentId: depId,
      entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
    });

    await prisma.organization.create({ data: { id: orgId, name: 'Throttle Consent Org' } });
    await prisma.systemLicenseState.create({
      data: {
        organizationId: orgId,
        deploymentId: depId,
        signedArtifactJson: lic as any,
        everLicensedCapabilities: ['CONSENT_MANAGEMENT'],
        verifiedAt: new Date(),
      },
    });
    const keyRow = await TenantContext.run({ organizationId: orgId }, () =>
      consentPrisma.consentApiKey.create({
        data: {
          organizationId: orgId,
          name: 'Throttle Per-Key Test',
          type: 'SECRET',
          prefix: rawKey.slice(0, 16),
          keyHash: hashApiKey(rawKey),
          allowedOrigins: [],
          rateLimitPerMin: 5,
          status: 'ACTIVE',
        },
      }),
    );

    try {
      const checkStatuses: number[] = [];
      for (let i = 1; i <= 6; i++) {
        const res = await request(app.getHttpServer())
          .post('/v1/consent/check')
          .set('X-API-Key', rawKey)
          .set('X-Forwarded-For', `203.0.113.${150 + i}`)
          .send({ subjectRef: `SUB-${i}`, purposeCode: 'MARKETING' });
        checkStatuses.push(res.status);
      }
      expect(checkStatuses.slice(0, 5).every((s) => s === 200 || s === 201)).toBe(true);
      expect(checkStatuses[5]).toBe(429);
    } finally {
      await TenantContext.run({ organizationId: orgId }, () =>
        consentPrisma.consentApiKey.deleteMany({ where: { id: keyRow.id } }),
      );
      await prisma.systemLicenseState.deleteMany({ where: { organizationId: orgId } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
    }
  });
});
