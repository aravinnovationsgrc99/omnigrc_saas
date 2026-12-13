import { Test, TestingModule } from '@nestjs/testing';
import { PoliciesService } from './policies.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ApprovalEngineService } from '../approval/approval-engine.service';
import { NotFoundException, BadRequestException, ForbiddenException, ConflictException } from '@nestjs/common';
import { PolicyStatus, Role } from '@omnigrc/shared';
import { ResourceAuthorizationService } from '../auth/resource-authorization.service';

describe('PoliciesService', () => {
  let service: PoliciesService;
  let prisma: jest.Mocked<any>;
  let auditLogsService: jest.Mocked<any>;
  let approvalEngineService: jest.Mocked<any>;

  beforeEach(async () => {
    prisma = {
      $transaction: jest.fn().mockImplementation((cb: any) => {
        if (typeof cb === 'function') {
          return cb(prisma);
        }
        return Promise.all(cb);
      }),
      policy: {
        _latestUpdated: null as any,
        findMany: jest.fn(),
        count: jest.fn(),
        findFirst: jest.fn(),
        findUniqueOrThrow: jest.fn().mockImplementation(({ where }: any) => {
          const latest = prisma.policy._latestUpdated || {};
          return {
            id: where?.id || 'pol-1',
            code: latest.code || 'POL-001',
            title: latest.title || 'Updated Policy Title',
            version: latest.version || 2,
            status: latest.status || PolicyStatus.DRAFT,
            publishedVersion: null,
            versions: [],
            _count: latest._count || { controlAssociations: 0 },
            ...latest,
          };
        }),
        create: jest.fn(),
        update: jest.fn().mockImplementation(({ where, data }: any) => {
          const res = {
            id: where.id,
            code: 'POL-001',
            title: data.title || 'Policy Title',
            status: data.status || PolicyStatus.DRAFT,
            version: typeof data.version === 'object' ? 2 : data.version || 1,
            organizationId: 'org-1',
            ownerId: 'user-1',
            publishedVersion: null,
            versions: [],
            _count: { controlAssociations: 0 },
          };
          prisma.policy._latestUpdated = res;
          return res;
        }),
        updateMany: jest.fn().mockImplementation(({ where, data }: any) => {
          prisma.policy._latestUpdated = {
            id: where?.id || 'pol-1',
            code: 'POL-001',
            title: data?.title || 'Policy Title',
            status: data?.status || PolicyStatus.DRAFT,
            version: typeof data?.version === 'object' ? 2 : data?.version || 2,
            _count: { controlAssociations: 0 },
          };
          return { count: 1 };
        }),
        groupBy: jest.fn(),
      },
      policyVersion: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      policyAttestation: {
        create: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
      organizationMembership: {
        count: jest.fn().mockResolvedValue(10),
      },
      policyException: {
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      policyCategory: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: `cat-${data.name}`,
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      organization: {
        findUnique: jest.fn().mockResolvedValue({ id: 'org-1', name: 'Meridian Health Pvt. Ltd.' }),
      },
      user: {
        findUnique: jest.fn().mockImplementation(({ where }: any) =>
          Promise.resolve({ id: where?.id || 'usr-1', name: 'Test Member', email: 'member@enterprise.com' }),
        ),
        findFirst: jest.fn().mockImplementation(({ where }: any) =>
          Promise.resolve({ id: where?.id || 'usr-1', name: 'Test Member', email: 'member@enterprise.com' }),
        ),
      },
      organizationComplianceProfile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'prof-1',
          organizationId: 'org-1',
          industrySector: 'Healthcare',
          customAttributes: {
            description: 'Healthcare provider',
            businessActivities: 'Clinical Care and Telehealth Services',
            registeredAddress: '123 Medical Park, Suite 400',
          },
        }),
      },
    };

    auditLogsService = {
      log: jest.fn().mockResolvedValue({}),
    };

    approvalEngineService = {
      createApprovalInstance: jest.fn().mockResolvedValue({
        id: 'appr-pol-1',
        status: 'PENDING',
        resourceType: 'POLICY',
      }),
    };

    const resourceAuthService = {
      getScopeWhereClause: jest.fn().mockImplementation(async (ctx: any) => ({
        organizationId: ctx.organizationId,
      })),
      authorize: jest.fn().mockResolvedValue(undefined),
      validateHierarchyInvariants: jest.fn().mockResolvedValue(undefined),
      assertResourceAccess: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PoliciesService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditLogsService, useValue: auditLogsService },
        { provide: ResourceAuthorizationService, useValue: resourceAuthService },
        { provide: ApprovalEngineService, useValue: approvalEngineService },
      ],
    }).compile();

    service = module.get<PoliciesService>(PoliciesService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('should retrieve and map policies correctly without unbound context errors', async () => {
      const mockPolicy = {
        id: 'pol-100',
        organizationId: 'org-1',
        departmentId: null,
        projectId: null,
        code: 'POL-100',
        title: 'Network Security Policy',
        description: 'Covers firewalls and network segmentation',
        category: 'Information Security',
        status: PolicyStatus.PUBLISHED,
        ownerId: 'user-1',
        businessUnit: 'Engineering',
        publishedVersionId: 'ver-100',
        publishedVersion: {
          id: 'ver-100',
          policyId: 'pol-100',
          versionNumber: '1.0',
          content: '# Network Security',
          changeLog: 'Initial release',
          createdById: 'user-1',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
        versions: [
          {
            id: 'ver-100',
            policyId: 'pol-100',
            versionNumber: '1.0',
            content: '# Network Security',
            changeLog: 'Initial release',
            createdById: 'user-1',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        ],
        effectiveDate: new Date('2026-01-01T00:00:00.000Z'),
        reviewDate: new Date('2027-01-01T00:00:00.000Z'),
        reviewCadenceDays: 365,
        createdById: 'user-1',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        exceptions: [],
      };

      prisma.policy.findMany.mockResolvedValue([mockPolicy]);
      prisma.policy.count.mockResolvedValue(1);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      const result = await service.findAll(authCtx, { page: 1, limit: 10 });

      expect(result).toBeDefined();
      expect(result.total).toBe(1);
      expect(result.items.length).toBe(1);
      expect(result.items[0].id).toBe('pol-100');
      expect(result.items[0].code).toBe('POL-100');
      expect(result.items[0].publishedVersion?.versionNumber).toBe('1.0');
      expect(result.items[0].createdAt).toBe('2026-01-01T00:00:00.000Z');
      expect(result.items[0].updatedAt).toBe('2026-01-02T00:00:00.000Z');
    });
  });

  it('should create policy draft and initial policy version', async () => {
    const mockCreatedPolicy = {
      id: 'pol-1',
      organizationId: 'org-1',
      code: 'POL-001',
      title: 'InfoSec Policy',
      category: 'Security',
      status: PolicyStatus.DRAFT,
      ownerId: 'user-1',
      reviewCadenceDays: 365,
      createdById: 'user-1',
      createdAt: new Date(),
      updatedAt: new Date(),
      publishedVersion: null,
      versions: [],
    };

    prisma.policy.create.mockResolvedValue(mockCreatedPolicy);

    const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
    const result = await service.create(authCtx, {
      code: 'POL-001',
      title: 'InfoSec Policy',
      category: 'Security',
      ownerId: 'user-1',
      initialContent: '# InfoSec Policy',
    });

    expect(prisma.policy.create).toHaveBeenCalled();
    expect(result.code).toBe('POL-001');
    expect(result.status).toBe(PolicyStatus.DRAFT);
  });

  it('should transition policy lifecycle state explicitly', async () => {
    const draftPolicy = {
      id: 'pol-1',
      organizationId: 'org-1',
      status: PolicyStatus.DRAFT,
      code: 'POL-001',
      title: 'Test',
      versions: [{ id: 'ver-1', versionNumber: '1.0' }],
    };

    prisma.policy.findFirst.mockResolvedValue(draftPolicy);
    prisma.policy.update.mockResolvedValue({
      ...draftPolicy,
      status: PolicyStatus.UNDER_REVIEW,
    });

    const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
    const updated = await service.submitForReview(authCtx, 'pol-1', 1);
    expect(updated.status).toBe(PolicyStatus.UNDER_REVIEW);
  });

  it('should reject publish if policy is not approved', async () => {
    const draftPolicy = {
      id: 'pol-1',
      organizationId: 'org-1',
      status: PolicyStatus.DRAFT,
      code: 'POL-001',
      title: 'Test',
      version: 1,
    };

    prisma.policy.findFirst.mockResolvedValue(draftPolicy);

    const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
    await expect(service.publish(authCtx, 'pol-1', undefined, 1)).rejects.toThrow(BadRequestException);
  });

  describe('Policy Category Management', () => {
    it('should list categories merging defaults, persistent DB categories, and active policy counts', async () => {
      prisma.policy.groupBy.mockResolvedValue([
        { category: 'Information Security', _count: { id: 3 } },
        { category: 'Legacy Migrated Category', _count: { id: 1 } },
      ]);
      prisma.policyCategory.findMany.mockResolvedValue([
        { id: 'cat-custom-1', organizationId: 'org-1', name: 'Custom Cloud Governance', isDefault: false },
      ]);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      const categories = await service.listCategories(authCtx);

      expect(categories.length).toBeGreaterThanOrEqual(10);
      const infoSec = categories.find((c) => c.name === 'Information Security');
      expect(infoSec).toBeDefined();
      expect(infoSec?.policyCount).toBe(3);
      expect(infoSec?.isDefault).toBe(true);

      const customCat = categories.find((c) => c.name === 'Custom Cloud Governance');
      expect(customCat).toBeDefined();
      expect(customCat?.isDefault).toBe(false);

      const legacyCat = categories.find((c) => c.name === 'Legacy Migrated Category');
      expect(legacyCat).toBeDefined();
      expect(legacyCat?.policyCount).toBe(1);
    });

    it('should aggregate counts case-insensitively for policies with different casing (Custom SecOps vs custom secops)', async () => {
      prisma.policy.groupBy.mockResolvedValue([
        { category: 'Custom SecOps', _count: { id: 1 } },
        { category: 'custom secops', _count: { id: 1 } },
      ]);
      prisma.policyCategory.findMany.mockResolvedValue([
        { id: 'cat-custom-secops', organizationId: 'org-1', name: 'Custom SecOps', isDefault: false },
      ]);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      const categories = await service.listCategories(authCtx);

      // Must return exactly one category entry for Custom SecOps
      const secOpsMatches = categories.filter((c) => c.name.toLowerCase() === 'custom secops');
      expect(secOpsMatches.length).toBe(1);

      const secOps = secOpsMatches[0];
      // Display name must use canonical casing from durable store
      expect(secOps.name).toBe('Custom SecOps');
      // Aggregated policy count must be 1 + 1 = 2
      expect(secOps.policyCount).toBe(2);
      expect(secOps.isDefault).toBe(false);
    });

    it('should prioritize canonical display name from durable PolicyCategory over historical policy strings', async () => {
      prisma.policy.groupBy.mockResolvedValue([
        { category: 'all lowercase name', _count: { id: 5 } },
      ]);
      prisma.policyCategory.findMany.mockResolvedValue([
        { id: 'cat-durable', organizationId: 'org-1', name: 'All Lowercase Name', isDefault: false },
      ]);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      const categories = await service.listCategories(authCtx);

      const match = categories.find((c) => c.name.toLowerCase() === 'all lowercase name');
      expect(match).toBeDefined();
      expect(match?.name).toBe('All Lowercase Name');
      expect(match?.policyCount).toBe(5);
    });

    it('should preserve system default casing even when historical policies use lowercase values', async () => {
      prisma.policy.groupBy.mockResolvedValue([
        { category: 'information security', _count: { id: 4 } },
        { category: 'Information Security', _count: { id: 2 } },
      ]);
      prisma.policyCategory.findMany.mockResolvedValue([]);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      const categories = await service.listCategories(authCtx);

      const infoSecMatches = categories.filter((c) => c.name.toLowerCase() === 'information security');
      expect(infoSecMatches.length).toBe(1);

      const infoSec = infoSecMatches[0];
      expect(infoSec.name).toBe('Information Security');
      expect(infoSec.isDefault).toBe(true);
      expect(infoSec.policyCount).toBe(6);
    });

    it('should keep legacy categories without durable record visible with deterministic display name and combined counts', async () => {
      prisma.policy.groupBy.mockResolvedValue([
        { category: 'Legacy Untracked', _count: { id: 3 } },
        { category: 'legacy untracked', _count: { id: 2 } },
      ]);
      prisma.policyCategory.findMany.mockResolvedValue([]);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      const categories = await service.listCategories(authCtx);

      const untrackedMatches = categories.filter((c) => c.name.toLowerCase() === 'legacy untracked');
      expect(untrackedMatches.length).toBe(1);

      const untracked = untrackedMatches[0];
      expect(untracked.name).toBe('Legacy Untracked');
      expect(untracked.isDefault).toBe(false);
      expect(untracked.policyCount).toBe(5);
    });

    it('should create new category in persistent DB store and prevent duplicate within tenant', async () => {
      prisma.policy.groupBy.mockResolvedValue([]);
      prisma.policyCategory.findFirst.mockResolvedValueOnce(null);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      const created = await service.createCategory(authCtx, 'Threat Modeling');

      expect(created.name).toBe('Threat Modeling');
      expect(created.isDefault).toBe(false);
      expect(prisma.policyCategory.create).toHaveBeenCalledWith({
        data: {
          organizationId: 'org-1',
          name: 'Threat Modeling',
          isDefault: false,
        },
      });

      // Duplicate creation within the same tenant should be rejected
      prisma.policyCategory.findFirst.mockResolvedValueOnce({
        id: 'cat-threat-modeling',
        organizationId: 'org-1',
        name: 'Threat Modeling',
        isDefault: false,
      } as any);

      await expect(
        service.createCategory(authCtx, 'threat modeling'),
      ).rejects.toThrow('Policy category "threat modeling" already exists in this organization');
    });

    it('should enforce cross-tenant category isolation', async () => {
      prisma.policy.groupBy.mockResolvedValue([]);
      prisma.policyCategory.findMany.mockImplementation(async ({ where }: any) => {
        if (where?.organizationId === 'org-tenant-a') {
          return [{ id: 'cat-a', organizationId: 'org-tenant-a', name: 'Tenant A Custom', isDefault: false }];
        }
        return [];
      });

      const authCtxA = { userId: 'u-1', organizationId: 'org-tenant-a', role: Role.ADMIN };
      const authCtxB = { userId: 'u-2', organizationId: 'org-tenant-b', role: Role.ADMIN };

      const categoriesA = await service.listCategories(authCtxA);
      const categoriesB = await service.listCategories(authCtxB);

      expect(categoriesA.some((c) => c.name === 'Tenant A Custom')).toBe(true);
      expect(categoriesB.some((c) => c.name === 'Tenant A Custom')).toBe(false);
    });

    it('should reject deletion of system default categories regardless of policy count before any mutation', async () => {
      prisma.policy.count.mockResolvedValue(0);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      await expect(
        service.deleteCategory(authCtx, 'Data Privacy'),
      ).rejects.toThrow('System default category "Data Privacy" cannot be removed.');
      await expect(
        service.deleteCategory(authCtx, 'Information Security'),
      ).rejects.toThrow('System default category "Information Security" cannot be removed.');

      // Default category check must reject before any database query or audit log mutation
      expect(prisma.policy.count).not.toHaveBeenCalled();
      expect(auditLogsService.log).not.toHaveBeenCalled();
    });

    it('should block deletion of custom category with active policies', async () => {
      prisma.policy.count.mockResolvedValue(2);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      await expect(
        service.deleteCategory(authCtx, 'Custom Active Category'),
      ).rejects.toThrow('Cannot delete category "Custom Active Category" because it is currently assigned to 2 active policy/policies.');
    });

    it('should allow deletion of unused custom category with 0 active policies from persistent store', async () => {
      prisma.policy.count.mockResolvedValue(0);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      const result = await service.deleteCategory(authCtx, 'Unused Custom Category');

      expect(result.success).toBe(true);
      expect(result.message).toContain('Unused Custom Category');
      expect(prisma.policyCategory.deleteMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          name: { equals: 'Unused Custom Category', mode: 'insensitive' },
        },
      });
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'POLICY_CATEGORY_DELETED',
          entityId: 'Unused Custom Category',
        }),
      );
    });

    it('should reject deletion with empty category name', async () => {
      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      await expect(
        service.deleteCategory(authCtx, '   '),
      ).rejects.toThrow(BadRequestException);
    });

    it('should rename category and update affected policies and persistent DB record', async () => {
      prisma.policy.groupBy.mockResolvedValue([]);
      prisma.policy.updateMany.mockResolvedValue({ count: 3 });
      prisma.policyCategory.findFirst.mockResolvedValue(null);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      const renamed = await service.renameCategory(authCtx, 'Original SecOps', 'Renamed SecOps');

      expect(renamed.name).toBe('Renamed SecOps');
      expect(renamed.policyCount).toBe(3);
      expect(prisma.policy.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ category: 'Original SecOps' }),
          data: { category: 'Renamed SecOps' },
        }),
      );
      expect(prisma.policyCategory.updateMany).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          name: { equals: 'Original SecOps', mode: 'insensitive' },
        },
        data: {
          name: 'Renamed SecOps',
        },
      });
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'POLICY_CATEGORY_RENAMED',
          entityId: 'Renamed SecOps',
        }),
      );
    });

    it('should reject renaming category with empty new name or duplicate target name', async () => {
      prisma.policy.groupBy.mockResolvedValue([]);

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };

      await expect(
        service.renameCategory(authCtx, 'Existing SecOps', '   '),
      ).rejects.toThrow('New category name cannot be empty');

      await expect(
        service.renameCategory(authCtx, 'Existing SecOps', 'Information Security'),
      ).rejects.toThrow('Category "Information Security" already exists');
    });
  });

  describe('Draft Content Update', () => {
    it('should update draft content directly on draft version', async () => {
      const draftPolicy = {
        id: 'pol-draft-1',
        organizationId: 'org-1',
        status: PolicyStatus.DRAFT,
        code: 'POL-001',
        title: 'Draft Policy',
      };

      prisma.policy.findFirst.mockResolvedValue(draftPolicy);
      prisma.policyVersion.findFirst.mockResolvedValue({
        id: 'ver-draft-1',
        policyId: 'pol-draft-1',
        content: 'Old Content',
      });
      prisma.policy.update.mockResolvedValue({
        ...draftPolicy,
        title: 'Draft Policy Updated',
      });

      const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };
      await service.updateMetadata(authCtx, 'pol-draft-1', {
        title: 'Draft Policy Updated',
        content: '# New Updated Content',
        expectedVersion: 1,
      });

      expect(prisma.policyVersion.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'ver-draft-1' },
          data: { content: '# New Updated Content' },
        }),
      );
    });
  });

  describe('Policy Acknowledgement Tracking & Approvals (Phase 2)', () => {
    const authCtx = { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN };

    it('should attest to published policy version and create attestation record', async () => {
      const publishedPolicy = {
        id: 'pol-pub-1',
        code: 'POL-SEC-01',
        title: 'Information Security Policy',
        status: PolicyStatus.PUBLISHED,
        publishedVersionId: 'ver-pub-1',
        publishedVersion: { id: 'ver-pub-1', versionNumber: '1.0' },
        organizationId: 'org-1',
      };

      prisma.policy.findFirst.mockResolvedValue(publishedPolicy);
      prisma.policyAttestation.findUnique.mockResolvedValue(null);

      const mockAttestation = {
        id: 'att-1',
        organizationId: 'org-1',
        policyVersionId: 'ver-pub-1',
        userId: 'user-1',
        attestedAt: new Date(),
        ipAddress: '127.0.0.1',
      };
      prisma.policyAttestation.create.mockResolvedValue(mockAttestation);

      const res = await service.attestPolicy(authCtx, 'pol-pub-1', '127.0.0.1');

      expect(res.id).toBe('att-1');
      expect(res.policyVersionId).toBe('ver-pub-1');
      expect(prisma.policyAttestation.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: 'org-1',
          policyVersionId: 'ver-pub-1',
          userId: 'user-1',
          ipAddress: '127.0.0.1',
        }),
      });
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'POLICY_ATTESTED',
          entityId: 'att-1',
        }),
      );
    });

    it('should be idempotent and return existing attestation without creating duplicate', async () => {
      const publishedPolicy = {
        id: 'pol-pub-1',
        code: 'POL-SEC-01',
        status: PolicyStatus.PUBLISHED,
        publishedVersionId: 'ver-pub-1',
        organizationId: 'org-1',
      };
      const existing = {
        id: 'att-existing',
        organizationId: 'org-1',
        policyVersionId: 'ver-pub-1',
        userId: 'user-1',
        attestedAt: new Date('2026-10-15'),
        ipAddress: '127.0.0.1',
      };

      prisma.policy.findFirst.mockResolvedValue(publishedPolicy);
      prisma.policyAttestation.findUnique.mockResolvedValue(existing);

      const res = await service.attestPolicy(authCtx, 'pol-pub-1');

      expect(res.id).toBe('att-existing');
      expect(prisma.policyAttestation.create).not.toHaveBeenCalled();
    });

    it('should prevent attesting to unpublished policy', async () => {
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-draft-2',
        code: 'POL-DRAFT',
        status: PolicyStatus.DRAFT,
        publishedVersionId: null,
        organizationId: 'org-1',
      });

      await expect(service.attestPolicy(authCtx, 'pol-draft-2')).rejects.toThrow(BadRequestException);
    });

    it('should compute acknowledgement summary with compliance rate', async () => {
      const publishedPolicy = {
        id: 'pol-summary-1',
        code: 'POL-DATA-01',
        title: 'Data Protection Policy',
        status: PolicyStatus.PUBLISHED,
        publishedVersionId: 'ver-pub-2',
        publishedVersion: { id: 'ver-pub-2', versionNumber: '2.0' },
        organizationId: 'org-1',
      };

      prisma.policy.findFirst.mockResolvedValue(publishedPolicy);
      prisma.organizationMembership.count.mockResolvedValue(20);
      prisma.policyAttestation.findMany.mockResolvedValue([
        { id: 'att-1', userId: 'user-1', attestedAt: new Date(), ipAddress: null },
        { id: 'att-2', userId: 'user-2', attestedAt: new Date(), ipAddress: null },
      ]);

      const summary = await service.getPolicyAcknowledgementSummary(authCtx, 'pol-summary-1');

      expect(summary.totalEligibleUsers).toBe(20);
      expect(summary.attestedUsersCount).toBe(2);
      expect(summary.pendingUsersCount).toBe(18);
      expect(summary.compliancePercentage).toBe(10);
      expect(summary.versionNumber).toBe('2.0');
    });

    it('should find pending published policies for user where published version has not been acknowledged', async () => {
      const pol1 = {
        id: 'pol-1',
        code: 'POL-01',
        title: 'Policy 1',
        status: PolicyStatus.PUBLISHED,
        publishedVersionId: 'ver-1',
        publishedVersion: { id: 'ver-1', versionNumber: '1.0' },
        versions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const pol2 = {
        id: 'pol-2',
        code: 'POL-02',
        title: 'Policy 2 (Updated to 2.0)',
        status: PolicyStatus.PUBLISHED,
        publishedVersionId: 'ver-2',
        publishedVersion: { id: 'ver-2', versionNumber: '2.0' },
        versions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      prisma.policy.findMany.mockResolvedValue([pol1, pol2]);
      // User has only attested to ver-1 (meaning ver-2 on pol2 is still pending!)
      prisma.policyAttestation.findMany.mockResolvedValue([
        { policyVersionId: 'ver-1' },
      ]);

      const pending = await service.getMyPendingPolicies(authCtx);

      expect(pending.length).toBe(1);
      expect(pending[0].id).toBe('pol-2');
    });

    it('should submit policy for approval via ApprovalEngineService', async () => {
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-appr-1',
        code: 'POL-FIN-01',
        title: 'Financial Controls Policy',
        description: 'Covers internal financial controls',
        organizationId: 'org-1',
      });

      const approval = await service.submitForApproval(authCtx, 'pol-appr-1', {
        dueDays: 14,
      });

      expect(approval.id).toBe('appr-pol-1');
      expect(approvalEngineService.createApprovalInstance).toHaveBeenCalledWith(
        'org-1',
        'user-1',
        expect.objectContaining({
          resourceType: 'POLICY',
          resourceId: 'pol-appr-1',
          purpose: 'POLICY_APPROVAL',
          dueDays: 14,
        }),
      );
    });
  });

  describe('Phase 4: Policy Lifecycle & Concurrency', () => {
    const adminCtx = {
      userId: 'admin-1',
      organizationId: 'org-1',
      role: Role.ADMIN,
    };
    const analystCtx = {
      userId: 'analyst-1',
      organizationId: 'org-1',
      role: Role.ANALYST,
    };

    it('should reject policy review and transition from UNDER_REVIEW back to DRAFT', async () => {
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-rev-1',
        code: 'POL-REV-01',
        title: 'Draft Policy In Review',
        status: PolicyStatus.UNDER_REVIEW,
        organizationId: 'org-1',
        ownerId: 'analyst-1',
      });

      prisma.policy.update.mockResolvedValue({
        id: 'pol-rev-1',
        code: 'POL-REV-01',
        title: 'Draft Policy In Review',
        status: PolicyStatus.DRAFT,
        organizationId: 'org-1',
        ownerId: 'analyst-1',
        version: 2,
        _count: { controlAssociations: 3 },
      });

      prisma.policy.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'pol-rev-1',
        code: 'POL-REV-01',
        title: 'Draft Policy In Review',
        status: PolicyStatus.DRAFT,
        organizationId: 'org-1',
        ownerId: 'analyst-1',
        version: 2,
        publishedVersion: null,
        versions: [],
        _count: { controlAssociations: 3 },
      });

      const res = await service.reject(adminCtx, 'pol-rev-1', 'Requires updated cipher suites', 1);

      expect(res.status).toBe(PolicyStatus.DRAFT);
      expect(res.version).toBe(2);
      expect(res.mappedControlCount).toBe(3);
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'POLICY_REJECTED',
          organizationId: 'org-1',
        }),
        expect.anything(),
      );
    });

    it('should reject policy mutation when expectedVersion is missing at service boundary', async () => {
      await expect(
        service.updateMetadata(adminCtx, 'pol-rev-1', {
          title: 'Missing Version',
        } as any),
      ).rejects.toThrow('expectedVersion is mandatory and must be a positive integer');

      await expect(
        service.reject(adminCtx, 'pol-rev-1', 'Some reason', undefined as any),
      ).rejects.toThrow('expectedVersion is mandatory and must be a positive integer');

      await expect(
        service.submitForReview(adminCtx, 'pol-rev-1', undefined as any),
      ).rejects.toThrow('expectedVersion is mandatory and must be a positive integer');
    });

    it('should prevent non-admin from rejecting policy review', async () => {
      await expect(
        service.reject(analystCtx, 'pol-rev-1', 'Unauthorized rejection', 1),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should reject review rejection if policy is not in UNDER_REVIEW status', async () => {
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-draft-1',
        status: PolicyStatus.DRAFT,
        organizationId: 'org-1',
      });

      await expect(
        service.reject(adminCtx, 'pol-draft-1', 'Cannot reject draft', 1),
      ).rejects.toThrow(BadRequestException);
    });

    it('should detect concurrent modifications and throw ConflictException (409) when expectedUpdatedAt is stale', async () => {
      const serverUpdatedAt = new Date('2026-11-02T10:00:00.000Z');
      const staleClientTimestamp = new Date('2026-11-02T09:00:00.000Z').toISOString();

      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-conc-1',
        code: 'POL-CONC-01',
        title: 'Concurrency Test',
        organizationId: 'org-1',
        updatedAt: serverUpdatedAt,
      });

      await expect(
        service.updateMetadata(adminCtx, 'pol-conc-1', {
          title: 'Attempt Overwrite',
          expectedUpdatedAt: staleClientTimestamp,
          expectedVersion: 1,
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('should detect version conflict and throw ConflictException (409) when expectedVersion does not match', async () => {
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-ver-1',
        code: 'POL-VER-01',
        title: 'Version Conflict Test',
        organizationId: 'org-1',
        version: 3,
        updatedAt: new Date(),
      });
      prisma.policy.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.updateMetadata(adminCtx, 'pol-ver-1', {
          title: 'Attempt Overwrite with Stale Version',
          expectedVersion: 2,
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('should guarantee atomic concurrency: concurrent updates with same expectedVersion allows exactly one to succeed and one to receive 409', async () => {
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-race-1',
        code: 'POL-RACE-01',
        title: 'Race Condition Test',
        organizationId: 'org-1',
        version: 1,
        updatedAt: new Date(),
      });

      // Update 1 wins the atomic conditional update
      prisma.policy.updateMany.mockResolvedValueOnce({ count: 1 });
      // Update 2 loses because version was already incremented to 2
      prisma.policy.updateMany.mockResolvedValueOnce({ count: 0 });

      const promise1 = service.updateMetadata(adminCtx, 'pol-race-1', {
        title: 'Concurrent Winner',
        expectedVersion: 1,
      });

      const promise2 = service.updateMetadata(adminCtx, 'pol-race-1', {
        title: 'Concurrent Loser',
        expectedVersion: 1,
      });

      const results = await Promise.allSettled([promise1, promise2]);

      expect(results[0].status).toBe('fulfilled');
      expect(results[1].status).toBe('rejected');
      if (results[1].status === 'rejected') {
        expect(results[1].reason).toBeInstanceOf(ConflictException);
        expect(results[1].reason.message).toContain('Policy revision conflict');
      }
    });
  });

  describe('Policy Management AI & Document Operations (Consolidated WS3)', () => {
    const adminCtx = {
      userId: 'user-admin-1',
      organizationId: 'org-1',
      role: Role.ADMIN,
    };

    it('should generate structured GRC policy draft with standard sections and return suggested metadata', async () => {
      const result = await service.generateAiDraft(adminCtx, {
        title: 'Cloud Security and Infrastructure Access Policy',
        category: 'Information Security',
        policyType: 'INTERNAL',
        standardOrFramework: 'ISO 27001 / SOC 2',
      });

      expect(result).toBeDefined();
      expect(result.suggestedTitle).toBe('Cloud Security and Infrastructure Access Policy');
      expect(result.suggestedCode).toMatch(/^POL-INF-\d+$/);
      expect(result.suggestedCategory).toBe('Information Security');
      expect(result.content).toContain('# Cloud Security and Infrastructure Access Policy');
      expect(result.content).toContain('Purpose & Objectives');
      expect(result.content).toContain('Scope & Target Audience');
      expect(result.content).toContain('Policy Statements & Requirements');
      expect(result.content).toContain('Roles & Responsibilities');
      expect(result.content).toContain('Exceptions & Waivers');
      expect(result.content).toContain('Compliance Monitoring & Enforcement');
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'POLICY_AI_DRAFT_GENERATED' }),
      );
    });

    it('should generate draft via Claude when Claude is available', async () => {
      const mockClaude = {
        isAvailable: jest.fn().mockReturnValue(true),
        generateText: jest.fn().mockResolvedValue('# Claude Draft Policy Content'),
      };
      (service as any).claudeProvider = mockClaude;

      const result = await service.generateAiDraft(adminCtx, {
        title: 'Information Security Policy',
      });

      expect(mockClaude.generateText).toHaveBeenCalled();
      expect(result.content).toBe('# Claude Draft Policy Content');
      expect(result.providerUsed).toBe('Claude (Anthropic)');
    });

    it('should NOT silently fall back to Gemini when Claude fails', async () => {
      const mockClaude = {
        isAvailable: jest.fn().mockReturnValue(true),
        generateText: jest.fn().mockRejectedValue(new Error('Claude API error')),
      };
      const mockGemini = {
        isAvailable: jest.fn().mockReturnValue(true),
        generateText: jest.fn().mockResolvedValue('# Gemini Draft Policy Content'),
      };
      (service as any).claudeProvider = mockClaude;
      (service as any).geminiProvider = mockGemini;

      const result = await service.generateAiDraft(adminCtx, {
        title: 'Information Security Policy',
      });

      expect(mockClaude.generateText).toHaveBeenCalled();
      expect(mockGemini.generateText).not.toHaveBeenCalled();
      expect(result.providerUsed).toBe('AI unavailable: deterministic template');
      expect(result.content).toContain('AI unavailable: deterministic template');
    });

    it('should fall back to deterministic GRC template when both Claude and Gemini fail', async () => {
      const mockClaude = {
        isAvailable: jest.fn().mockReturnValue(true),
        generateText: jest.fn().mockRejectedValue(new Error('Claude API error')),
      };
      const mockGemini = {
        isAvailable: jest.fn().mockReturnValue(true),
        generateText: jest.fn().mockRejectedValue(new Error('Gemini API error')),
      };
      (service as any).claudeProvider = mockClaude;
      (service as any).geminiProvider = mockGemini;

      const result = await service.generateAiDraft(adminCtx, {
        title: 'Information Security Policy',
      });

      expect(result.providerUsed).toBe('AI unavailable: deterministic template');
      expect(result.content).toContain('Purpose & Objectives');
    });

    it('should validate policy with AI and return readiness score and actionable findings', async () => {
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-val-1',
        code: 'POL-SEC-001',
        title: 'Information Security Policy',
        category: 'Information Security',
        organizationId: 'org-1',
        versions: [{ content: 'Short draft with minimal content.' }],
        controlAssociations: [],
      });

      const report = await service.validatePolicyWithAi(adminCtx, 'pol-val-1');

      expect(report).toBeDefined();
      expect(report.policyId).toBe('pol-val-1');
      expect(report.overallScore).toBeGreaterThanOrEqual(35);
      expect(['PASSED', 'NEEDS_REVISION', 'DEFICIENT']).toContain(report.status);
      expect(report.findings.length).toBeGreaterThan(0);
      expect(report.findings[0]).toHaveProperty('recommendation');
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'POLICY_AI_VALIDATED' }),
      );
    });

    it('should share policy with recipient emails and log audit event', async () => {
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-share-1',
        code: 'POL-SEC-001',
        title: 'Information Security Policy',
        organizationId: 'org-1',
        publishedVersion: { id: 'pv-1', versionNumber: '1.0' },
        versions: [],
      });

      const shareResult = await service.sharePolicy(adminCtx, 'pol-share-1', {
        recipientEmails: ['ciso@enterprise.com', 'auditor@external.com'],
        message: 'Please review before external audit.',
      });

      expect(shareResult.success).toBe(true);
      expect(shareResult.sentToCount).toBe(2);
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'POLICY_SHARED' }),
      );
    });

    it('should reject sharing when no valid email is provided', async () => {
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-share-2',
        code: 'POL-SEC-002',
        title: 'Access Policy',
        organizationId: 'org-1',
      });

      await expect(
        service.sharePolicy(adminCtx, 'pol-share-2', { recipientEmails: ['invalid-email'] }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should import document content, extract title, and count words', async () => {
      const docMarkdown = '# Data Classification and Privacy Directive\n\nAll corporate records must be classified into Public, Internal, and Confidential categories.';

      const imported = await service.importDocumentContent(adminCtx, {
        content: docMarkdown,
        filename: 'data-classification.md',
        fileType: 'markdown',
      });

      expect(imported.extractedContent).toBe(docMarkdown);
      expect(imported.suggestedTitle).toBe('Data Classification and Privacy Directive');
      expect(imported.wordCount).toBeGreaterThan(10);
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'POLICY_DOCUMENT_IMPORTED' }),
      );
    });

    it('should validate dates and throw BadRequestException when expiryDate is before effectiveDate', async () => {
      await expect(
        service.create(adminCtx, {
          code: 'POL-DATE-ERR',
          title: 'Invalid Date Policy',
          category: 'Compliance',
          policyType: 'INTERNAL',
          effectiveDate: '2026-12-01',
          expiryDate: '2026-11-01',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should grant internal user share and log audit event', async () => {
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-share-internal-1',
        code: 'POL-INT-001',
        title: 'Internal Access Policy',
        organizationId: 'org-1',
      });

      const shareResult = await service.shareWithUser(adminCtx, 'pol-share-internal-1', {
        sharedWithUserId: 'usr-member-1',
        permission: 'VIEW',
      });

      expect(shareResult).toBeDefined();
      expect(shareResult.policyId).toBe('pol-share-internal-1');
      expect(shareResult.permission).toBe('VIEW');
      expect(shareResult.sharedWithUserId).toBe('usr-member-1');
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'POLICY_SHARE_GRANTED' }),
      );
    });

    it('should list active policy shares for a policy', async () => {
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-share-internal-1',
        code: 'POL-INT-001',
        title: 'Internal Access Policy',
        organizationId: 'org-1',
      });

      const shares = await service.getPolicyShares(adminCtx, 'pol-share-internal-1');
      expect(Array.isArray(shares)).toBe(true);
      expect(shares.length).toBeGreaterThanOrEqual(1);
    });

    it('should revoke internal policy share and log audit event', async () => {
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-share-internal-1',
        code: 'POL-INT-001',
        title: 'Internal Access Policy',
        organizationId: 'org-1',
      });

      const shares = await service.getPolicyShares(adminCtx, 'pol-share-internal-1');
      const activeShare = shares.find((s) => !s.revokedAt);
      expect(activeShare).toBeDefined();

      const revoked = await service.revokePolicyShare(adminCtx, 'pol-share-internal-1', activeShare!.id);
      expect(revoked.success).toBe(true);
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'POLICY_SHARE_REVOKED' }),
      );
    });

    it('should export genuine OOXML .docx buffer with document control table', async () => {
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-export-1',
        code: 'POL-DOCX-001',
        title: 'Document Export Verification Policy',
        organizationId: 'org-1',
        status: PolicyStatus.PUBLISHED,
        publishedVersion: {
          id: 'pv-exp-1',
          versionNumber: '1.0',
          content: '# 1. Purpose\nThis is a verified test policy.\n\n# 2. Scope\nApplies to all employees.',
        },
        versions: [],
        controlAssociations: [],
      });

      const docxResult = await service.exportDocx(adminCtx, 'pol-export-1');
      expect(docxResult).toBeDefined();
      expect(Buffer.isBuffer(docxResult.buffer)).toBe(true);
      expect(docxResult.buffer.length).toBeGreaterThan(100);
      expect(docxResult.filename).toContain('POL-DOCX-001');
      expect(docxResult.filename.endsWith('.docx')).toBe(true);

      // Verify genuine PKZip / OOXML Word document structure
      expect(docxResult.buffer[0]).toBe(0x50); // 'P'
      expect(docxResult.buffer[1]).toBe(0x4b); // 'K'
      expect(docxResult.buffer[2]).toBe(0x03);
      expect(docxResult.buffer[3]).toBe(0x04);

      const JSZip = require('jszip');
      const zip = await JSZip.loadAsync(docxResult.buffer);
      expect(zip.file('[Content_Types].xml')).not.toBeNull();
      expect(zip.file('word/document.xml')).not.toBeNull();
      expect(zip.file('word/styles.xml')).not.toBeNull();
      const docXml = await zip.file('word/document.xml').async('text');
      expect(docXml).toContain('POL-DOCX-001');
      expect(docXml).toContain('Document Export Verification Policy');
      expect(docXml).toContain('This is a verified test policy.');

      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'POLICY_DOCX_EXPORTED' }),
      );
    });
  });
});
