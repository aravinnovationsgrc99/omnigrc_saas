import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  EntitlementStatus,
  FrameworkCode,
  FrameworkVersionStatus,
  jcsCanonicalize,
  SignedLicenseArtifact,
} from '@omnigrc/shared';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { LicenseVerificationService } from '../license-verification/license-verification.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant.context';

const E2E_KEYPAIR = crypto.generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

describe('E2E End-to-End Commercial Entitlement Verification Flow (Real PostgreSQL)', () => {
  let entitlementsService: FrameworkEntitlementsService;
  let licenseVerificationService: LicenseVerificationService;
  let prisma: PrismaService;

  const TEST_ORG_ID = 'org-e2e-entitlements-realdb-001';
  const DEPLOY_ID = 'deploy-e2e-entitlements-realdb-001';
  const KEY_ID = 'e2e-test-key-id';

  let isoFrameworkId = '';
  let isoVersionId = '';

  beforeAll(async () => {
    jest.setTimeout(30000);
    process.env.ENFORCE_LICENSE_IN_TEST = 'true';

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PrismaService,
        FrameworkEntitlementsService,
        LicenseVerificationService,
      ],
    }).compile();

    prisma = module.get<PrismaService>(PrismaService);
    await prisma.$connect();

    entitlementsService = module.get<FrameworkEntitlementsService>(FrameworkEntitlementsService);
    licenseVerificationService = module.get<LicenseVerificationService>(LicenseVerificationService);
    licenseVerificationService['trustedPublicKeyRegistry'].set(KEY_ID, E2E_KEYPAIR.publicKey);

    await TenantContext.runSystemContext(async () => {
      const catalog: Array<{ code: FrameworkCode; name: string }> = [
        { code: FrameworkCode.ISO27001, name: 'ISO/IEC 27001:2022' },
        { code: FrameworkCode.SOC2, name: 'SOC 2 Type II' },
        { code: FrameworkCode.HIPAA, name: 'HIPAA Security Rule' },
        { code: FrameworkCode.GDPR, name: 'EU GDPR' },
        { code: FrameworkCode.DPDP, name: 'India DPDP 2023' },
        { code: FrameworkCode.ISO42001, name: 'ISO/IEC 42001:2023' },
      ];
      for (const fw of catalog) {
        await prisma.framework.upsert({
          where: { code: fw.code },
          update: {},
          create: { code: fw.code, name: fw.name },
        });
      }

      const iso = await prisma.framework.findUnique({ where: { code: FrameworkCode.ISO27001 } });
      isoFrameworkId = iso!.id;

      const ver = await prisma.frameworkVersion.upsert({
        where: { frameworkId_version: { frameworkId: isoFrameworkId, version: '2022' } },
        update: {},
        create: {
          frameworkId: isoFrameworkId,
          version: '2022',
          name: 'ISO/IEC 27001:2022',
          status: FrameworkVersionStatus.ACTIVE,
        },
      });
      isoVersionId = ver.id;

      await prisma.organization.upsert({
        where: { id: TEST_ORG_ID },
        update: { name: 'E2E Test Org' },
        create: { id: TEST_ORG_ID, name: 'E2E Test Org' },
      });

      await prisma.deployment.upsert({
        where: { organizationId: TEST_ORG_ID },
        update: { controlPlaneDeploymentId: DEPLOY_ID, status: 'ACTIVE' },
        create: {
          organizationId: TEST_ORG_ID,
          controlPlaneDeploymentId: DEPLOY_ID,
          status: 'ACTIVE',
        },
      });
    });
  });

  beforeEach(async () => {
    await TenantContext.runSystemContext(async () => {
      await prisma.organizationFrameworkEntitlement.deleteMany({
        where: { organizationId: TEST_ORG_ID },
      });
      await prisma.systemLicenseState.deleteMany({
        where: { organizationId: TEST_ORG_ID },
      });
    });
  });

  afterAll(async () => {
    delete process.env.ENFORCE_LICENSE_IN_TEST;
    if (prisma) {
      await TenantContext.runSystemContext(async () => {
        await prisma.organizationFrameworkEntitlement.deleteMany({
          where: { organizationId: TEST_ORG_ID },
        });
        await prisma.systemLicenseState.deleteMany({
          where: { organizationId: TEST_ORG_ID },
        });
        await prisma.deployment.deleteMany({
          where: { organizationId: TEST_ORG_ID },
        });
        await prisma.organization.deleteMany({
          where: { id: TEST_ORG_ID },
        });
      });
      await prisma.$disconnect();
    }
  });

  function createSignedLicenseArtifact(opts: {
    status?: string;
    expiresAt?: string;
    entitlements: Array<{ code: string; enabled: boolean }>;
  }): SignedLicenseArtifact {
    const payload = {
      licenseId: 'lic_e2e_123',
      licenseFormatVersion: '1.0',
      product: 'OMNIGRC' as any,
      status: (opts.status as any) || 'ACTIVE',
      customerId: 'cust_e2e',
      commercialAgreementId: 'ca_e2e',
      deploymentId: DEPLOY_ID,
      organizationId: TEST_ORG_ID,
      startsAt: '2026-01-01T00:00:00.000Z',
      expiresAt: opts.expiresAt || '2027-01-01T00:00:00.000Z',
      maxDeployments: 1,
      entitlements: opts.entitlements.map((e) => ({
        code: e.code,
        name: e.code,
        enabled: e.enabled,
        value: null,
      })),
      issuedAt: '2026-01-01T00:00:00.000Z',
      keyId: KEY_ID,
    };

    const canonicalJson = jcsCanonicalize(payload);
    const signatureBuffer = crypto.sign(null, Buffer.from(canonicalJson, 'utf-8'), E2E_KEYPAIR.privateKey);

    return {
      formatVersion: '1.0',
      keyId: KEY_ID,
      algorithm: 'Ed25519',
      payload,
      signature: signatureBuffer.toString('base64'),
    };
  }

  it('A. Entitled Organization: Control Plane signed artifact provisions ACTIVE entitlement in Data Plane', async () => {
    const artifact = createSignedLicenseArtifact({
      entitlements: [
        { code: 'framework:ISO27001', enabled: true },
        { code: 'framework:SOC2', enabled: false },
      ],
    });

    const verification = licenseVerificationService.verifyArtifact(artifact);
    expect(verification.valid).toBe(true);

    await TenantContext.run({ organizationId: TEST_ORG_ID }, async () => {
      await entitlementsService.reconcileSignedLicenseEntitlements(
        artifact.payload.organizationId,
        artifact.payload.entitlements,
        artifact.payload.expiresAt,
        artifact.payload.licenseId,
      );

      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'ISO27001')).toBe(true);
      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'SOC2')).toBe(false);
    });
  }, 30000);

  it('B. Unentitled Organization: Accessing ungranted framework throws 403 Forbidden', async () => {
    const artifact = createSignedLicenseArtifact({
      entitlements: [{ code: 'framework:ISO27001', enabled: true }],
    });

    await TenantContext.run({ organizationId: TEST_ORG_ID }, async () => {
      await entitlementsService.reconcileSignedLicenseEntitlements(
        TEST_ORG_ID,
        artifact.payload.entitlements,
      );

      await expect(entitlementsService.assertEntitled(TEST_ORG_ID, 'HIPAA')).rejects.toThrow(
        expect.objectContaining({
          status: 403,
          response: expect.objectContaining({
            code: 'FRAMEWORK_NOT_ENTITLED',
            frameworkCode: 'HIPAA',
          }),
        }),
      );
    });
  }, 30000);

  it('C. Expired Entitlement: ACTIVE entitlement past expiresAt date returns false and throws 403', async () => {
    const artifact = createSignedLicenseArtifact({
      expiresAt: '2025-01-01T00:00:00.000Z',
      entitlements: [{ code: 'framework:ISO27001', enabled: true }],
    });

    await TenantContext.run({ organizationId: TEST_ORG_ID }, async () => {
      await entitlementsService.reconcileSignedLicenseEntitlements(
        TEST_ORG_ID,
        artifact.payload.entitlements,
        artifact.payload.expiresAt,
      );

      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'ISO27001')).toBe(false);
      await expect(entitlementsService.assertEntitled(TEST_ORG_ID, 'ISO27001')).rejects.toThrow(
        expect.objectContaining({ status: 403 }),
      );
    });
  }, 30000);

  it('D. Revoked Entitlement: Explicitly REVOKED framework entitlement returns false', async () => {
    const artifact = createSignedLicenseArtifact({
      entitlements: [{ code: 'framework:ISO27001', enabled: false }],
    });

    await TenantContext.run({ organizationId: TEST_ORG_ID }, async () => {
      await entitlementsService.reconcileSignedLicenseEntitlements(
        TEST_ORG_ID,
        artifact.payload.entitlements,
      );

      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'ISO27001')).toBe(false);
    });
  }, 30000);

  it('E. Conflict Resolution & Version Override: Version-specific REVOKED overrides Framework-wide ACTIVE', async () => {
    await TenantContext.run({ organizationId: TEST_ORG_ID }, async () => {
      await prisma.organizationFrameworkEntitlement.create({
        data: {
          organizationId: TEST_ORG_ID,
          frameworkId: isoFrameworkId,
          versionId: null,
          status: EntitlementStatus.ACTIVE,
        },
      });

      await prisma.organizationFrameworkEntitlement.create({
        data: {
          organizationId: TEST_ORG_ID,
          frameworkId: isoFrameworkId,
          versionId: isoVersionId,
          status: EntitlementStatus.REVOKED,
        },
      });

      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'ISO27001')).toBe(true);
      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'ISO27001', isoVersionId)).toBe(false);
    });
  }, 30000);

  it('F. Reactivation: Re-enabling valid commercial entitlement restores access to ACTIVE', async () => {
    await TenantContext.run({ organizationId: TEST_ORG_ID }, async () => {
      const revokedArtifact = createSignedLicenseArtifact({
        entitlements: [{ code: 'framework:ISO27001', enabled: false }],
      });
      await entitlementsService.reconcileSignedLicenseEntitlements(
        TEST_ORG_ID,
        revokedArtifact.payload.entitlements,
      );
      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'ISO27001')).toBe(false);

      const activeArtifact = createSignedLicenseArtifact({
        entitlements: [{ code: 'framework:ISO27001', enabled: true }],
      });
      await entitlementsService.reconcileSignedLicenseEntitlements(
        TEST_ORG_ID,
        activeArtifact.payload.entitlements,
      );
      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'ISO27001')).toBe(true);
    });
  }, 30000);

  it('G. Prisma TenantContext enforcement: accessing entitlements without TenantContext is denied', async () => {
    await expect(
      prisma.organizationFrameworkEntitlement.findMany({ where: { organizationId: TEST_ORG_ID } }),
    ).rejects.toThrow(ForbiddenException);
  });
});
