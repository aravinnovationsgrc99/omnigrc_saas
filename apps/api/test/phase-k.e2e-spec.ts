import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import * as bcrypt from 'bcrypt';
import * as http from 'http';
import * as crypto from 'crypto';
import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';
import { MfaService, clearMfaRateLimitBucketsForTesting } from '../src/auth/mfa.service';
import { EffectiveServiceStateResolver } from '../src/service-control/effective-service-state-resolver.service';

process.env.SCHEDULER_ENABLED = 'false';

describe('CMP Phase K — PRIVACY_OFFICER, OIDC SSO, TOTP MFA & Session Security E2E', () => {
  jest.setTimeout(90000);

  let app: INestApplication;
  let prisma: PrismaClient;
  let mfaService: MfaService;
  let stateResolver: EffectiveServiceStateResolver;
  let mockIdpProc: ChildProcess | null = null;
  const idpPort = 4199;
  const idpUrl = `http://127.0.0.1:${idpPort}`;

  const ts = Date.now();
  const orgId = `pk-org-${ts}`;
  const password = `PkStrong!${ts}`;
  let adminToken = '';
  let adminRefreshToken = '';
  let dpoToken = '';
  let dpoRefreshToken = '';
  let adminEmail = `pk-admin-${ts}@pk.test`;
  let dpoEmail = `pk-dpo-${ts}@pk.test`;
  let adminId = '';
  let dpoId = '';

  async function login(email: string, pwd = password, totpCode?: string) {
    return request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: pwd, ...(totpCode ? { totpCode } : {}) });
  }

  beforeAll(async () => {
    // Launch local mock OIDC IdP from docs/cmp-demo/mock-oidc-idp.js
    const idpScript = path.resolve(__dirname, '../../../docs/cmp-demo/mock-oidc-idp.js');
    mockIdpProc = spawn(process.execPath, [idpScript], {
      env: { ...process.env, MOCK_OIDC_PORT: String(idpPort), MOCK_OIDC_ISSUER: idpUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Mock OIDC IdP failed to start')), 8000);
      mockIdpProc!.stdout!.on('data', (chunk) => {
        if (String(chunk).includes('Mock OIDC IdP listening')) {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = new PrismaClient();
    mfaService = app.get(MfaService);
    stateResolver = app.get(EffectiveServiceStateResolver);

    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
    await prisma.organization.create({
      data: { id: orgId, name: `PK Org ${ts}`, onboardingCompleted: true },
    });
    const caps = [
      'CONSENT_MANAGEMENT',
      'DATA_GOVERNANCE',
      'ACCESS_GOVERNANCE',
      'APPROVAL_ENGINE',
      'INCIDENT_MGMT',
      'GRC_CORE_TASKS',
      'GRC_CORE_RISKS',
    ];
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

    const hash = await bcrypt.hash(password, 10);
    const admin = await prisma.user.create({
      data: { organizationId: orgId, email: adminEmail, name: 'PK Admin', passwordHash: hash, role: Role.ADMIN },
    });
    const dpo = await prisma.user.create({
      data: { organizationId: orgId, email: dpoEmail, name: 'PK Privacy Officer', passwordHash: hash, role: Role.PRIVACY_OFFICER },
    });
    adminId = admin.id;
    dpoId = dpo.id;

    const aRes = await login(adminEmail);
    expect(aRes.status).toBe(200);
    adminToken = aRes.body.tokens.accessToken;
    adminRefreshToken = aRes.body.tokens.refreshToken;

    const dRes = await login(dpoEmail);
    expect(dRes.status).toBe(200);
    dpoToken = dRes.body.tokens.accessToken;
    dpoRefreshToken = dRes.body.tokens.refreshToken;
  });

  afterAll(async () => {
    if (mockIdpProc) mockIdpProc.kill();
    try {
      await prisma.organization.deleteMany({ where: { id: orgId } });
    } catch {
      // ignore
    }
    await prisma.$disconnect();
    await app.close();
  });

  it('K2: PRIVACY_OFFICER allowed on privacy workflows & reads, denied (403) on keys/integrations/settings/users/SSO', async () => {
    // Allowed reads
    await request(app.getHttpServer()).get('/consent/purposes').set('Authorization', `Bearer ${dpoToken}`).expect(200);
    await request(app.getHttpServer()).get('/consent/notices').set('Authorization', `Bearer ${dpoToken}`).expect(200);
    await request(app.getHttpServer()).get('/consent/dsr').set('Authorization', `Bearer ${dpoToken}`).expect(200);
    await request(app.getHttpServer()).get('/consent/api-keys').set('Authorization', `Bearer ${dpoToken}`).expect(200);
    await request(app.getHttpServer()).get('/data-inventory/elements').set('Authorization', `Bearer ${dpoToken}`).expect(200);
    await request(app.getHttpServer()).get('/data-inventory/findings').set('Authorization', `Bearer ${dpoToken}`).expect(200);
    await request(app.getHttpServer()).get('/data-inventory/retention-reviews').set('Authorization', `Bearer ${dpoToken}`).expect(200);

    // Allowed mutations: DSR create, consent report, consent export
    const dsr = await request(app.getHttpServer())
      .post('/consent/dsr')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ type: 'ACCESS', subjectRef: `PK-SUBJ-${ts}`, details: 'DPO DSR check' })
      .expect(201);
    expect(dsr.body.id).toBeTruthy();

    await request(app.getHttpServer())
      .post('/consent/reports/compliance')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ from: '2026-11-01', to: '2026-12-24' })
      .expect(201);

    // Denied (403): API keys, integrations, settings, retention purge, invitations, SSO config, security policy
    await request(app.getHttpServer())
      .post('/consent/api-keys')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ name: 'DPO Denied Key', type: 'SECRET' })
      .expect(403);
    await request(app.getHttpServer())
      .post('/consent/integrations')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ name: 'Denied Integration', type: 'PULL', slaHours: 24 })
      .expect(403);
    await request(app.getHttpServer())
      .put('/consent/settings')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ dsrDefaultDueDays: 10 })
      .expect(403);
    await request(app.getHttpServer())
      .post('/consent/retention/purge')
      .set('Authorization', `Bearer ${dpoToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .post('/auth/invitations')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ email: 'new@pk.test', role: 'ANALYST' })
      .expect(403);
    await request(app.getHttpServer())
      .put('/auth/sso/oidc/config')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ discoveryUrl: `${idpUrl}/.well-known/openid-configuration`, clientId: 'c1' })
      .expect(403);
    await request(app.getHttpServer())
      .put('/auth/security-policy')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ requireMfaForPrivileged: true })
      .expect(403);
  });

  it('K3: OIDC SSO (PKCE S256, nonce, RS256 JWKS, autoProvision, domain check, enforceSso + audited break-glass)', async () => {
    // Reject ADMIN as default role
    await request(app.getHttpServer())
      .put('/auth/sso/oidc/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        discoveryUrl: `${idpUrl}/.well-known/openid-configuration`,
        clientId: 'omnigrc-pk-client',
        clientSecret: 'pk-super-secret',
        defaultRole: 'ADMIN',
      })
      .expect(400);

    // Configure OIDC (autoProvision=false initially)
    await request(app.getHttpServer())
      .put('/auth/sso/oidc/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        enabled: true,
        discoveryUrl: `${idpUrl}/.well-known/openid-configuration`,
        clientId: 'omnigrc-pk-client',
        clientSecret: 'pk-super-secret',
        allowedEmailDomains: ['pk.test'],
        groupToRoleMapping: { 'privacy-officers': 'PRIVACY_OFFICER' },
        defaultRole: 'EXTERNAL_AUDITOR',
        autoProvision: false,
        enforceSso: false,
        breakGlassAdminEmail: adminEmail,
      })
      .expect(200);

    // Secret must never be returned in GET config
    const getCfg = await request(app.getHttpServer())
      .get('/auth/sso/oidc/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(getCfg.body.config.clientSecretEncrypted).toBeUndefined();
    expect(getCfg.body.config.hasClientSecret).toBe(true);
    expect(getCfg.body.scimSupported).toBe(false);

    // Helper: authorize against mock IdP
    const runOidcFlow = async (email: string, groups: string) => {
      const start = await request(app.getHttpServer())
        .get(`/auth/sso/oidc/start?organizationId=${orgId}&redirectUri=http://127.0.0.1:3000/callback`)
        .expect(200);
      const authUrl = new URL(start.body.authorizationUrl);
      authUrl.searchParams.set('mock_email', email);
      authUrl.searchParams.set('mock_groups', groups);
      authUrl.searchParams.set('mode', 'json');
      const idpRes = await fetch(authUrl.toString());
      const idpBody: any = await idpRes.json();
      return request(app.getHttpServer())
        .post('/auth/sso/oidc/callback')
        .send({ state: idpBody.state, code: idpBody.code });
    };

    // Unprovisioned user denied when autoProvision=false
    const denyNoProv = await runOidcFlow(`new-sso-${ts}@pk.test`, 'privacy-officers');
    expect(denyNoProv.status).toBe(403);

    // Disallowed domain denied
    const denyDomain = await runOidcFlow(`evil-${ts}@other.com`, 'privacy-officers');
    expect(denyDomain.status).toBe(403);

    // Enable autoProvision=true and enforceSso=true
    await request(app.getHttpServer())
      .put('/auth/sso/oidc/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        enabled: true,
        discoveryUrl: `${idpUrl}/.well-known/openid-configuration`,
        clientId: 'omnigrc-pk-client',
        allowedEmailDomains: ['pk.test'],
        groupToRoleMapping: { 'privacy-officers': 'PRIVACY_OFFICER' },
        defaultRole: 'EXTERNAL_AUDITOR',
        autoProvision: true,
        enforceSso: true,
        breakGlassAdminEmail: adminEmail,
      })
      .expect(200);

    // Group-mapped SSO login auto-provisions PRIVACY_OFFICER
    const okSso = await runOidcFlow(`sso-dpo-${ts}@pk.test`, 'privacy-officers');
    expect(okSso.status).toBe(200);
    expect(okSso.body.user.role).toBe('PRIVACY_OFFICER');
    expect(okSso.body.tokens.accessToken).toBeTruthy();

    // Local password login blocked for regular DPO user when enforceSso=true
    const blockedPwd = await login(dpoEmail);
    expect(blockedPwd.status).toBe(403);

    // Audited break-glass local admin still works
    const bgRes = await login(adminEmail);
    expect(bgRes.status).toBe(200);
    const bgAudit = await prisma.auditLogEntry.findFirst({
      where: { organizationId: orgId, action: 'BREAK_GLASS_LOGIN' },
    });
    expect(bgAudit).toBeTruthy();

    // Disable enforceSso for subsequent MFA/Session tests
    await request(app.getHttpServer())
      .put('/auth/sso/oidc/config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        enabled: false,
        discoveryUrl: `${idpUrl}/.well-known/openid-configuration`,
        clientId: 'omnigrc-pk-client',
        enforceSso: false,
      })
      .expect(200);
  });

  it('K4 & K5: TOTP MFA enrolment/recovery/rate-limit, refresh rotation reuse detection, idle timeout & RLS', async () => {
    clearMfaRateLimitBucketsForTesting();
    // Policy: require MFA for ADMIN & PRIVACY_OFFICER
    await request(app.getHttpServer())
      .put('/auth/security-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ requireMfaForPrivileged: true, sessionIdleTimeoutMinutes: 60 })
      .expect(200);

    // Enrol MFA for DPO
    const start = await request(app.getHttpServer())
      .post('/auth/mfa/enrol/start')
      .set('Authorization', `Bearer ${dpoToken}`)
      .expect(200);
    expect(start.body.secret).toBeTruthy();

    const win = Math.floor(Math.floor(Date.now() / 1000) / 30);
    const validTotp = mfaService.generateTotpCodeForWindow(start.body.secret, win);

    const confirm = await request(app.getHttpServer())
      .post('/auth/mfa/enrol/confirm')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ code: validTotp })
      .expect(200);
    expect(confirm.body.enabled).toBe(true);
    expect(confirm.body.recoveryCodes.length).toBe(8);
    const recovery = confirm.body.recoveryCodes[0];

    // Login without TOTP -> 401 MFA_REQUIRED
    const noCode = await login(dpoEmail);
    expect(noCode.status).toBe(401);

    // Login with valid TOTP -> 200
    const withTotp = await login(dpoEmail, password, validTotp);
    expect(withTotp.status).toBe(200);

    // Login with recovery code works ONCE, second reuse fails
    const withRec1 = await login(dpoEmail, password, recovery);
    expect(withRec1.status).toBe(200);
    const withRec2 = await login(dpoEmail, password, recovery);
    expect(withRec2.status).toBe(401);

    // Rate limit hits 429 on repeated MFA failures (direct service check avoids /auth/login 10/min IP throttle)
    clearMfaRateLimitBucketsForTesting();
    let got429 = false;
    for (let i = 0; i < 7; i++) {
      try {
        await mfaService.verifyForLogin(orgId, dpoId, '000000');
      } catch (err: any) {
        if (err?.status === 429 || err?.getStatus?.() === 429) got429 = true;
      }
    }
    expect(got429).toBe(true);

    // Disable MFA
    clearMfaRateLimitBucketsForTesting();
    await request(app.getHttpServer())
      .post('/auth/mfa/disable')
      .set('Authorization', `Bearer ${dpoToken}`)
      .send({ code: validTotp })
      .expect(200);

    // K5: Refresh token rotation + reuse revokes entire family
    const rt1 = adminRefreshToken;
    const rot1 = await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: rt1 })
      .expect(200);
    const rt2 = rot1.body.refreshToken;
    expect(rt2).not.toBe(rt1);

    // Reuse rt1 -> 401 and revokes rt2 family!
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: rt1 })
      .expect(401);
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: rt2 })
      .expect(401);

    const reuseAudit = await prisma.auditLogEntry.findFirst({
      where: { organizationId: orgId, action: 'REFRESH_TOKEN_REUSE_DETECTED' },
    });
    expect(reuseAudit).toBeTruthy();

    // K5: Idle timeout enforcement
    const rtIdle = dpoRefreshToken;
    const idleHash = crypto.createHash('sha256').update(rtIdle).digest('hex');
    await prisma.refreshTokenSession.update({
      where: { tokenHash: idleHash },
      data: { lastActivityAt: new Date(Date.now() - 120 * 60_000) },
    });
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: rtIdle })
      .expect(401);

    // Direct Postgres RLS check on Phase K tables
    const rlsRows = await prisma.$queryRaw<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('oidc_configs','oidc_auth_states','refresh_token_sessions') ORDER BY c.relname`;
    expect(rlsRows.length).toBe(3);
    for (const r of rlsRows) {
      expect(r.relrowsecurity).toBe(true);
      expect(r.relforcerowsecurity).toBe(true);
    }
  });
});
