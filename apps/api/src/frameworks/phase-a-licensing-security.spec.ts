import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LicenseVerificationService } from '../license-verification/license-verification.service';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { TenantContext } from '../tenant/tenant.context';
import { generateDevSignedLicenseArtifact, FrameworkCode } from '@omnigrc/shared';

describe('Phase A — Licensing Reconciliation & Supabase Security Remediation Suite (Real PostgreSQL)', () => {
  jest.setTimeout(30000);

  let prisma: PrismaService;
  let licenseVerificationService: LicenseVerificationService;
  let frameworkEntitlementsService: FrameworkEntitlementsService;

  const ORG_A_ID = '3bda52cd-87d0-46f4-bedc-d13d528e28ba';
  const ORG_B_ID = '3a7590c7-33cf-4b8e-bb56-9c604a7a0acc';

  const DEPLOY_A_ID = 'deploy-org-a-cp-001';
  const DEPLOY_B_ID = 'deploy-org-b-cp-002';

  beforeAll(async () => {
    process.env.ENFORCE_LICENSE_IN_TEST = 'true';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      providers: [
        PrismaService,
        FrameworkEntitlementsService,
        LicenseVerificationService,
      ],
    }).compile();

    prisma = moduleFixture.get(PrismaService);
    await prisma.$connect();

    licenseVerificationService = moduleFixture.get(LicenseVerificationService);
    frameworkEntitlementsService = moduleFixture.get(FrameworkEntitlementsService);

    await TenantContext.runSystemContext(async () => {
      const catalog: Array<{ code: FrameworkCode; name: string }> = [
        { code: FrameworkCode.ISO27001, name: 'ISO/IEC 27001:2022' },
        { code: FrameworkCode.SOC2, name: 'SOC 2 Type II' },
        { code: FrameworkCode.GDPR, name: 'EU GDPR' },
        { code: FrameworkCode.DPDP, name: 'India DPDP 2023' },
        { code: FrameworkCode.ISO42001, name: 'ISO/IEC 42001:2023' },
        { code: FrameworkCode.HIPAA, name: 'HIPAA Security Rule' },
      ];
      for (const fw of catalog) {
        await prisma.framework.upsert({
          where: { code: fw.code },
          update: {},
          create: { code: fw.code, name: fw.name },
        });
      }

      await prisma.organization.upsert({
        where: { id: ORG_A_ID },
        update: { name: 'Phase A Test Org A' },
        create: { id: ORG_A_ID, name: 'Phase A Test Org A' },
      });
      await prisma.organization.upsert({
        where: { id: ORG_B_ID },
        update: { name: 'Phase A Test Org B' },
        create: { id: ORG_B_ID, name: 'Phase A Test Org B' },
      });

      await prisma.deployment.upsert({
        where: { organizationId: ORG_A_ID },
        update: { controlPlaneDeploymentId: DEPLOY_A_ID, status: 'ACTIVE' },
        create: {
          organizationId: ORG_A_ID,
          controlPlaneDeploymentId: DEPLOY_A_ID,
          status: 'ACTIVE',
        },
      });
      await prisma.deployment.upsert({
        where: { organizationId: ORG_B_ID },
        update: { controlPlaneDeploymentId: DEPLOY_B_ID, status: 'ACTIVE' },
        create: {
          organizationId: ORG_B_ID,
          controlPlaneDeploymentId: DEPLOY_B_ID,
          status: 'ACTIVE',
        },
      });
    });
  });

  beforeEach(async () => {
    await TenantContext.runSystemContext(async () => {
      await prisma.organizationFrameworkEntitlement.deleteMany({
        where: { organizationId: { in: [ORG_A_ID, ORG_B_ID] } },
      });
      await prisma.systemLicenseState.deleteMany({
        where: { organizationId: { in: [ORG_A_ID, ORG_B_ID] } },
      });
    });
  });

  afterAll(async () => {
    delete process.env.ENFORCE_LICENSE_IN_TEST;
    if (prisma) {
      await TenantContext.runSystemContext(async () => {
        await prisma.organizationFrameworkEntitlement.deleteMany({
          where: { organizationId: { in: [ORG_A_ID, ORG_B_ID] } },
        });
        await prisma.systemLicenseState.deleteMany({
          where: { organizationId: { in: [ORG_A_ID, ORG_B_ID] } },
        });
        await prisma.deployment.deleteMany({
          where: { organizationId: { in: [ORG_A_ID, ORG_B_ID] } },
        });
        await prisma.organization.deleteMany({
          where: { id: { in: [ORG_A_ID, ORG_B_ID] } },
        });
      });
      await prisma.$disconnect();
    }
  });

  describe('1. Control Plane <-> Data Plane Licensing Reconciliation', () => {
    it('Org A: Reconcile signed Ed25519 artifact (ISO27001=true, SOC2=true, HIPAA=true)', async () => {
      const artifactA = generateDevSignedLicenseArtifact({
        deploymentId: DEPLOY_A_ID,
        organizationId: ORG_A_ID,
        expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        entitlements: [
          { code: 'ISO27001', name: 'ISO 27001', enabled: true },
          { code: 'SOC2', name: 'SOC 2', enabled: true },
          { code: 'HIPAA', name: 'HIPAA', enabled: true },
        ],
      });

      await TenantContext.run({ organizationId: ORG_A_ID }, async () => {
        await licenseVerificationService.saveVerifiedStateForOrganization(ORG_A_ID, DEPLOY_A_ID, artifactA);

        expect(await frameworkEntitlementsService.isEntitled(ORG_A_ID, 'ISO27001')).toBe(true);
        expect(await frameworkEntitlementsService.isEntitled(ORG_A_ID, 'SOC2')).toBe(true);
        expect(await frameworkEntitlementsService.isEntitled(ORG_A_ID, 'HIPAA')).toBe(true);

        expect(await frameworkEntitlementsService.isEntitled(ORG_A_ID, 'GDPR')).toBe(false);
        expect(await frameworkEntitlementsService.isEntitled(ORG_A_ID, 'DPDP')).toBe(false);
        expect(await frameworkEntitlementsService.isEntitled(ORG_A_ID, 'ISO42001')).toBe(false);
      });
    });

    it('Org B: Reconcile signed Ed25519 artifact (ISO27001=true, SOC2=true, NIST_CSF=true)', async () => {
      const artifactB = generateDevSignedLicenseArtifact({
        deploymentId: DEPLOY_B_ID,
        organizationId: ORG_B_ID,
        expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        entitlements: [
          { code: 'ISO27001', name: 'ISO 27001', enabled: true },
          { code: 'SOC2', name: 'SOC 2', enabled: true },
          { code: 'NIST_CSF', name: 'NIST CSF', enabled: true },
        ],
      });

      await TenantContext.run({ organizationId: ORG_B_ID }, async () => {
        await licenseVerificationService.saveVerifiedStateForOrganization(ORG_B_ID, DEPLOY_B_ID, artifactB);

        expect(await frameworkEntitlementsService.isEntitled(ORG_B_ID, 'ISO27001')).toBe(true);
        expect(await frameworkEntitlementsService.isEntitled(ORG_B_ID, 'SOC2')).toBe(true);

        expect(await frameworkEntitlementsService.isEntitled(ORG_B_ID, 'HIPAA')).toBe(false);
        expect(await frameworkEntitlementsService.isEntitled(ORG_B_ID, 'GDPR')).toBe(false);
        expect(await frameworkEntitlementsService.isEntitled(ORG_B_ID, 'NIST_CSF')).toBe(false);
      });
    });

    it('Tenant Isolation: Org A signed artifact rejected when submitted for Org B', async () => {
      const artifactA = generateDevSignedLicenseArtifact({
        deploymentId: DEPLOY_A_ID,
        organizationId: ORG_A_ID,
      });

      await TenantContext.run({ organizationId: ORG_B_ID }, async () => {
        await expect(
          licenseVerificationService.saveVerifiedStateForOrganization(ORG_B_ID, DEPLOY_B_ID, artifactA),
        ).rejects.toThrow(BadRequestException);
      });
    });

    it('Signature Protection: Reject tampered signed license artifact', () => {
      const artifact = generateDevSignedLicenseArtifact({
        deploymentId: DEPLOY_A_ID,
        organizationId: ORG_A_ID,
      });

      artifact.payload.organizationId = ORG_B_ID;

      expect(() => licenseVerificationService.verifyArtifact(artifact)).toThrow(/signature verification failed/i);
    });
  });

  describe('2. Entitlement Lifecycle States & Version Specificity', () => {
    it('Expired Entitlement: Returns false when expiresAt is in the past', async () => {
      const expiredArtifact = generateDevSignedLicenseArtifact({
        deploymentId: DEPLOY_A_ID,
        organizationId: ORG_A_ID,
        expiresAt: new Date(Date.now() - 3600000).toISOString(),
        entitlements: [{ code: 'ISO27001', name: 'ISO 27001', enabled: true }],
      });

      await TenantContext.run({ organizationId: ORG_A_ID }, async () => {
        await licenseVerificationService.saveVerifiedStateForOrganization(ORG_A_ID, DEPLOY_A_ID, expiredArtifact);

        const status = await licenseVerificationService.getEvaluatedStateForOrganization(ORG_A_ID);
        expect(status.state).toBe('EXPIRED');
        expect(await frameworkEntitlementsService.isEntitled(ORG_A_ID, 'ISO27001')).toBe(false);
      });
    });

    it('Revoked/Disabled Entitlement: Setting enabled=false produces REVOKED status and denies access', async () => {
      const disabledArtifact = generateDevSignedLicenseArtifact({
        deploymentId: DEPLOY_A_ID,
        organizationId: ORG_A_ID,
        expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        entitlements: [{ code: 'SOC2', name: 'SOC 2', enabled: false }],
      });

      await TenantContext.run({ organizationId: ORG_A_ID }, async () => {
        await licenseVerificationService.saveVerifiedStateForOrganization(ORG_A_ID, DEPLOY_A_ID, disabledArtifact);

        expect(await frameworkEntitlementsService.isEntitled(ORG_A_ID, 'SOC2')).toBe(false);
      });
    });
  });

  describe('3. Development Fallback Lockdown', () => {
    it('Provisioned organization does not grant unentitled frameworks even if NODE_ENV is development', async () => {
      delete process.env.ENFORCE_LICENSE_IN_TEST;
      const originalNodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';

      try {
        await TenantContext.run({ organizationId: ORG_A_ID }, async () => {
          const entitled = await frameworkEntitlementsService.isEntitled(ORG_A_ID, 'GDPR');
          expect(entitled).toBe(false);
        });
      } finally {
        process.env.NODE_ENV = originalNodeEnv;
        process.env.ENFORCE_LICENSE_IN_TEST = 'true';
      }
    });
  });
});
