import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Rate Limiting / Throttle (e2e)', () => {
  let app: INestApplication;
  let accessToken: string;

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

    const prisma = app.get(PrismaService);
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

  it('returns 429 on the 11th failed POST /auth/login within one minute', async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 11; i++) {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'nonexistent-throttle-check@omnigrc-test.com',
          password: 'WrongPassword123!',
        });
      statuses.push(res.status);
    }

    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});
