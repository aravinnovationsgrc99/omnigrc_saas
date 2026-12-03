import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { LicenseVerificationService } from '../license-verification/license-verification.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant.context';
import { EntitlementStatus, FrameworkCode, jcsCanonicalize, SignedLicenseArtifact } from '@omnigrc/shared';
import * as crypto from 'crypto';

// Generated Ed25519 keypair for testing
const E2E_KEYPAIR = crypto.generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

describe('E2E End-to-End Commercial Entitlement Verification Flow', () => {
  let entitlementsService: FrameworkEntitlementsService;
  let licenseVerificationService: LicenseVerificationService;
  let prisma: any;

  const TEST_ORG_ID = 'org-e2e-test-entitlements';
  const KEY_ID = 'e2e-test-key-id';

  const frameworksStore = [
    { id: 'fw-iso27001', code: FrameworkCode.ISO27001, name: 'ISO/IEC 27001:2022' },
    { id: 'fw-soc2', code: FrameworkCode.SOC2, name: 'SOC 2 Type II' },
    { id: 'fw-hipaa', code: FrameworkCode.HIPAA, name: 'HIPAA Security Rule' },
  ];
  const versionsStore = [
    { id: 'ver-iso-2022', frameworkId: 'fw-iso27001', version: '2022', name: 'ISO/IEC 27001:2022' },
  ];
  let entitlementsStore: any[] = [];
  let orgsStore: any[] = [];
  let licenseStateStore: any[] = [];
  let deploymentStore: any[] = [];

  const assertTenantOrSystemContext = (model: string) => {
    if (!TenantContext.getOrganizationId() && !TenantContext.isSystemContext()) {
      throw new ForbiddenException(
        `Tenant context missing: access to tenant-scoped model "${model}" denied.`,
      );
    }
  };

  beforeAll(async () => {
    jest.setTimeout(30000);
    process.env.ENFORCE_LICENSE_IN_TEST = 'true';
  });

  afterAll(async () => {
    delete process.env.ENFORCE_LICENSE_IN_TEST;
  });

  beforeEach(async () => {
    entitlementsStore = [];
    orgsStore = [{ id: TEST_ORG_ID, name: 'E2E Test Org' }];
    licenseStateStore = [];
    deploymentStore = [];

    const mockPrisma: any = {
      organization: {
        upsert: jest.fn(async ({ where, create }: any) => {
          const existing = orgsStore.find((o) => o.id === where.id);
          if (existing) return existing;
          const row = { ...create };
          orgsStore.push(row);
          return row;
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          orgsStore = orgsStore.filter((o) => o.id !== where?.id);
          return { count: 1 };
        }),
      },
      framework: {
        findMany: jest.fn(async () => frameworksStore),
        findUnique: jest.fn(async ({ where }: any) =>
          frameworksStore.find((f) => (where.code ? f.code === where.code : f.id === where.id)) || null,
        ),
        findFirst: jest.fn(async ({ where }: any) => {
          if (where?.OR) {
            return (
              frameworksStore.find((f) =>
                where.OR.some((c: any) => (c.id && f.id === c.id) || (c.code && f.code === c.code)),
              ) || null
            );
          }
          return frameworksStore.find((f) => f.id === where?.id || f.code === where?.code) || null;
        }),
      },
      frameworkVersion: {
        findFirst: jest.fn(async ({ where }: any) =>
          versionsStore.find((v) => v.frameworkId === where?.frameworkId) || null,
        ),
      },
      systemLicenseState: {
        findFirst: jest.fn(async ({ where }: any) => {
          assertTenantOrSystemContext('SystemLicenseState');
          return licenseStateStore.find((s) => s.organizationId === where?.organizationId) || null;
        }),
      },
      deployment: {
        findFirst: jest.fn(async ({ where }: any) =>
          deploymentStore.find((d) => d.organizationId === where?.organizationId) || null,
        ),
      },
      organizationFrameworkEntitlement: {
        findMany: jest.fn(async ({ where }: any) => {
          assertTenantOrSystemContext('OrganizationFrameworkEntitlement');
          return entitlementsStore.filter(
            (e) =>
              (!where?.organizationId || e.organizationId === where.organizationId) &&
              (!where?.frameworkId || e.frameworkId === where.frameworkId),
          );
        }),
        findFirst: jest.fn(async ({ where }: any) => {
          assertTenantOrSystemContext('OrganizationFrameworkEntitlement');
          return (
            entitlementsStore.find(
              (e) =>
                (!where?.organizationId || e.organizationId === where.organizationId) &&
                (!where?.frameworkId || e.frameworkId === where.frameworkId) &&
                (where?.versionId === undefined || e.versionId === where.versionId),
            ) || null
          );
        }),
        create: jest.fn(async ({ data }: any) => {
          assertTenantOrSystemContext('OrganizationFrameworkEntitlement');
          const row = { id: `ent-${entitlementsStore.length + 1}`, ...data };
          entitlementsStore.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          assertTenantOrSystemContext('OrganizationFrameworkEntitlement');
          const row = entitlementsStore.find((e) => e.id === where.id);
          if (row) Object.assign(row, data);
          return row;
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          assertTenantOrSystemContext('OrganizationFrameworkEntitlement');
          entitlementsStore = entitlementsStore.filter((e) => e.organizationId !== where?.organizationId);
          return { count: 1 };
        }),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FrameworkEntitlementsService,
        LicenseVerificationService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    entitlementsService = module.get<FrameworkEntitlementsService>(FrameworkEntitlementsService);
    licenseVerificationService = module.get<LicenseVerificationService>(LicenseVerificationService);
    prisma = module.get<PrismaService>(PrismaService);

    licenseVerificationService['trustedPublicKeyRegistry'].set(KEY_ID, E2E_KEYPAIR.publicKey);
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
      deploymentId: 'dep_e2e',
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
      const iso = await prisma.framework.findUnique({ where: { code: 'ISO27001' } });
      const version = await prisma.frameworkVersion.findFirst({ where: { frameworkId: iso!.id } });

      await prisma.organizationFrameworkEntitlement.create({
        data: {
          organizationId: TEST_ORG_ID,
          frameworkId: iso!.id,
          versionId: null,
          status: EntitlementStatus.ACTIVE,
        },
      });

      await prisma.organizationFrameworkEntitlement.create({
        data: {
          organizationId: TEST_ORG_ID,
          frameworkId: iso!.id,
          versionId: version!.id,
          status: EntitlementStatus.REVOKED,
        },
      });

      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'ISO27001')).toBe(true);
      expect(await entitlementsService.isEntitled(TEST_ORG_ID, 'ISO27001', version!.id)).toBe(false);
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
});
