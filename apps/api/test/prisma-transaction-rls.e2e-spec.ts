import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import * as request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ConsentAdminPrismaClient } from '@prisma/consent-client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ConsentPrismaService } from '../src/consent/consent-prisma.service';
import { EvidenceScannerService } from '../src/evidence/evidence-scanner.service';
import { TenantContext } from '../src/tenant/tenant.context';
import { EvidenceScanStatus, Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';

function withUserAndPassword(baseUrl: string, user: string, password: string, schema?: string): string {
  const u = new URL(baseUrl);
  u.username = user;
  u.password = password;
  if (schema) {
    u.searchParams.set('schema', schema);
  }
  return u.toString();
}

describe('PrismaService.$transaction RLS & Restricted Role Regression (e2e)', () => {
  let adminPrisma: PrismaClient;
  let consentAdminPrisma: ConsentAdminPrismaClient;
  let app: INestApplication;
  let prisma: PrismaService;
  let consentPrisma: ConsentPrismaService;
  let jwt: JwtService;

  const prevDatabaseUrl = process.env.DATABASE_URL;
  const prevDirectUrl = process.env.DIRECT_URL;
  const prevConsentUrl = process.env.CONSENT_DATABASE_URL;
  const prevScheduler = process.env.SCHEDULER_ENABLED;
  const prevEnforce = process.env.ENFORCE_LICENSE_IN_DEV;

  let roleWasLogin = false;
  const ts = Date.now();
  const orgId = `tx-rls-org-${ts}`;
  const adminUserId = `tx-rls-adm-${ts}`;
  let adminToken: string;
  let controlId: string;

  beforeAll(async () => {
    const adminUrl =
      process.env.DIRECT_URL ||
      process.env.DATABASE_URL ||
      'postgresql://postgres:postgrespassword@localhost:5432/omnigrc?schema=public';
    const consentAdminUrl = withUserAndPassword(
      adminUrl,
      new URL(adminUrl).username || 'postgres',
      new URL(adminUrl).password || '',
      'consent',
    );

    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
    await adminPrisma.$connect();
    consentAdminPrisma = new ConsentAdminPrismaClient({
      datasources: { db: { url: consentAdminUrl } },
    });
    await consentAdminPrisma.$connect();

    const roleRows = await adminPrisma.$queryRawUnsafe<
      Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }>
    >(`SELECT rolname, rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'omnigrc_app'`);
    if (!roleRows[0]) {
      throw new Error('Restricted role omnigrc_app not found in Postgres.');
    }
    roleWasLogin = roleRows[0].rolcanlogin;
    const ephemeralPwd = crypto.randomBytes(24).toString('hex');
    const safePwd = ephemeralPwd.replace(/'/g, "''");
    await adminPrisma.$executeRawUnsafe(
      `ALTER ROLE omnigrc_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE LOGIN PASSWORD '${safePwd}'`,
    );

    const restrictedMainUrl = withUserAndPassword(adminUrl, 'omnigrc_app', ephemeralPwd, 'public');
    process.env.DATABASE_URL = restrictedMainUrl;
    process.env.SCHEDULER_ENABLED = 'false';
    process.env.ENFORCE_LICENSE_IN_DEV = 'true';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EvidenceScannerService)
      .useValue({ scanFile: jest.fn().mockResolvedValue(EvidenceScanStatus.CLEAN) })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(PrismaService);
    consentPrisma = app.get(ConsentPrismaService);
    jwt = app.get(JwtService);

    // Seed baseline org, license, admin user, control, and consent purpose using adminPrisma
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
    const lic = generateDevSignedLicenseArtifact({
      licenseId: `lic-tx-rls-${ts}`,
      licenseFormatVersion: '2.0',
      organizationId: orgId,
      deploymentId: depId,
      entitlements: [
        { code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true },
        { code: 'service:GRC_CORE_CONTROLS', name: 'Controls', enabled: true },
        { code: 'service:EVIDENCE_VAULT', name: 'Evidence', enabled: true },
      ],
    });

    await adminPrisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.is_system', 'true', true)`);
      await tx.organization.create({ data: { id: orgId, name: 'Tx RLS Test Org' } });
      await tx.user.create({
        data: {
          id: adminUserId,
          email: `tx-rls-${ts}@test.local`,
          name: 'Tx RLS Admin',
          passwordHash: 'not-used-jwt-signed',
          organizationId: orgId,
          role: Role.ADMIN,
        },
      });
      await tx.organizationMembership.create({
        data: { userId: adminUserId, organizationId: orgId, role: Role.ADMIN, status: 'ACTIVE' },
      });
      await tx.systemLicenseState.create({
        data: {
          organizationId: orgId,
          deploymentId: depId,
          signedArtifactJson: lic as any,
          everLicensedCapabilities: ['CONSENT_MANAGEMENT', 'GRC_CORE_CONTROLS', 'EVIDENCE_VAULT'],
          verifiedAt: new Date(),
        },
      });
      const ctrl = await tx.control.create({
        data: {
          organizationId: orgId,
          name: 'Consent Governance Control',
          description: 'Control for attach-evidence regression test under omnigrc_app',
          createdById: adminUserId,
        },
      });
      controlId = ctrl.id;
    });

    await TenantContext.run({ organizationId: orgId }, async () => {
      await consentPrisma.purpose.create({
        data: {
          organizationId: orgId,
          code: 'CARE_COMMS',
          name: 'Care Comms',
          legalBasis: 'CONSENT',
          dataCategories: ['contact'],
          status: 'ACTIVE',
        },
      });
    });

    adminToken = jwt.sign({
      sub: adminUserId,
      email: `tx-rls-${ts}@test.local`,
      organizationId: orgId,
      role: Role.ADMIN,
    });
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (consentAdminPrisma) {
      await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_states WHERE "organizationId" = $1`, orgId);
      await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.consent_events WHERE "organizationId" = $1`, orgId);
      await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.purposes WHERE "organizationId" = $1`, orgId);
      await consentAdminPrisma.$executeRawUnsafe(`DELETE FROM consent.subjects WHERE "organizationId" = $1`, orgId);
      await consentAdminPrisma.$disconnect();
    }
    if (adminPrisma) {
      await adminPrisma.controlEvidence.deleteMany({ where: { organizationId: orgId } });
      await adminPrisma.evidence.deleteMany({ where: { organizationId: orgId } });
      await adminPrisma.auditLogEntry.deleteMany({ where: { organizationId: orgId } });
      await adminPrisma.control.deleteMany({ where: { organizationId: orgId } });
      await adminPrisma.systemLicenseState.deleteMany({ where: { organizationId: orgId } });
      await adminPrisma.organizationMembership.deleteMany({ where: { organizationId: orgId } });
      await adminPrisma.user.deleteMany({ where: { organizationId: orgId } });
      await adminPrisma.organization.deleteMany({ where: { id: orgId } });
      if (!roleWasLogin) {
        await adminPrisma.$executeRawUnsafe(`ALTER ROLE omnigrc_app NOLOGIN PASSWORD NULL`);
      }
      await adminPrisma.$disconnect();
    }

    if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDatabaseUrl;
    if (prevDirectUrl === undefined) delete process.env.DIRECT_URL;
    else process.env.DIRECT_URL = prevDirectUrl;
    if (prevConsentUrl === undefined) delete process.env.CONSENT_DATABASE_URL;
    else process.env.CONSENT_DATABASE_URL = prevConsentUrl;
    if (prevScheduler === undefined) delete process.env.SCHEDULER_ENABLED;
    else process.env.SCHEDULER_ENABLED = prevScheduler;
    if (prevEnforce === undefined) delete process.env.ENFORCE_LICENSE_IN_DEV;
    else process.env.ENFORCE_LICENSE_IN_DEV = prevEnforce;
  });

  it('(0) verifies PrismaService runs as restricted omnigrc_app and ConsentPrismaService runs restricted', async () => {
    const mainRole = await prisma.$queryRawUnsafe<
      Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
    >(`SELECT current_user::text AS current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`);
    expect(mainRole[0]).toEqual({
      current_user: 'omnigrc_app',
      rolsuper: false,
      rolbypassrls: false,
    });

    const consentRoleRow = await consentAdminPrisma.$queryRawUnsafe<
      Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
    >(`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'omnigrc_consent_app'`);
    expect(consentRoleRow[0]).toEqual({
      rolname: 'omnigrc_consent_app',
      rolsuper: false,
      rolbypassrls: false,
    });

    if (process.env.CONSENT_DATABASE_URL?.includes('omnigrc_consent_app')) {
      const consentRole = await consentPrisma.$queryRawUnsafe<
        Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
      >(`SELECT current_user::text AS current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`);
      expect(consentRole[0]).toEqual({
        current_user: 'omnigrc_consent_app',
        rolsuper: false,
        rolbypassrls: false,
      });
    }
  });

  it('(a) inside TenantTransactionInterceptor/withTenantTransaction, prisma.$transaction reuses the active transaction (no nested BEGIN, same txid, same app.current_tenant)', async () => {
    const superProto = Object.getPrototypeOf(Object.getPrototypeOf(prisma));
    const superTxSpy = jest.spyOn(superProto, '$transaction');

    try {
      await TenantContext.run({ organizationId: orgId }, async () => {
        await prisma.withTenantTransaction(async (outerTx) => {
          const outerRows = (await outerTx.$queryRawUnsafe(
            `SELECT txid_current()::text AS txid, current_setting('app.current_tenant', true) AS tenant`,
          )) as Array<{ txid: string; tenant: string | null }>;

          const innerRows = (await prisma.$transaction(async (innerTx: any) => {
            expect(innerTx).toBe(outerTx);
            return innerTx.$queryRawUnsafe(
              `SELECT txid_current()::text AS txid, current_setting('app.current_tenant', true) AS tenant`,
            );
          })) as Array<{ txid: string; tenant: string | null }>;

          expect(innerRows[0].txid).toBe(outerRows[0].txid);
          expect(innerRows[0].tenant).toBe(orgId);
          expect(outerRows[0].tenant).toBe(orgId);
        });
      });

      expect(superTxSpy).toHaveBeenCalledTimes(1);
    } finally {
      superTxSpy.mockRestore();
    }
  });

  it('(b) outside any TenantContext, prisma.$transaction leaves app.current_tenant unset (behavior unchanged)', async () => {
    expect(TenantContext.getStore()).toBeUndefined();
    const rows = (await prisma.$transaction(async (tx: any) =>
      tx.$queryRawUnsafe(
        `SELECT current_user::text AS current_user, current_setting('app.current_tenant', true) AS tenant`,
      ),
    )) as Array<{ current_user: string; tenant: string | null }>;
    expect(rows[0].current_user).toBe('omnigrc_app');
    expect(rows[0].tenant === null || rows[0].tenant === '').toBe(true);
  });

  it('(c) inside system context, prisma.$transaction leaves app.current_tenant unset (behavior unchanged)', async () => {
    const rows = (await TenantContext.runSystemContext(async () =>
      prisma.$transaction(async (tx: any) =>
        tx.$queryRawUnsafe(
          `SELECT current_user::text AS current_user, current_setting('app.current_tenant', true) AS tenant`,
        ),
      ),
    )) as Array<{ current_user: string; tenant: string | null }>;
    expect(rows[0].current_user).toBe('omnigrc_app');
    expect(rows[0].tenant === null || rows[0].tenant === '').toBe(true);
  });

  it('(d) regression: POST /consent/controls/:controlId/attach-evidence succeeds under restricted role omnigrc_app and links CLEAN evidence to control', async () => {
    const res = await request(app.getHttpServer())
      .post(`/consent/controls/${controlId}/attach-evidence`)
      .set('Authorization', `Bearer ${adminToken}`);

    if (res.status !== 201) {
      throw new Error(`attach-evidence failed with ${res.status}: ${JSON.stringify(res.body)}`);
    }
    expect(res.body.evidence).toBeDefined();
    expect(res.body.evidence.status).toBe('ACTIVE');
    expect(res.body.evidence.scanStatus).toBe('CLEAN');

    const linkedRes = await request(app.getHttpServer())
      .get(`/controls/${controlId}/evidence`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const items = Array.isArray(linkedRes.body) ? linkedRes.body : linkedRes.body.items || linkedRes.body.data || [];
    expect(items.some((e: any) => e.id === res.body.evidence.id || e.evidenceId === res.body.evidence.id)).toBe(true);
  });
});
