import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import {
  FrameworkCode,
  FrameworkVersionStatus,
  FrameworkReferenceType,
  MappingStatus,
  Role,
} from '@omnigrc/shared';
import { FrameworksController } from './frameworks.controller';
import { FrameworksService, computeReferenceContentHash } from './frameworks.service';
import { FrameworkCoverageService } from './framework-coverage.service';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { PlatformOperatorGuard } from './guards/platform-operator.guard';
import { FrameworkEntitlementGuard } from './guards/framework-entitlement.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { PrismaService } from '../prisma/prisma.service';
import { ResourceAuthorizationService } from '../auth/resource-authorization.service';
import { TenantContext } from '../tenant/tenant.context';

describe('Framework Library Security, Lifecycle, Diff, Impact & Cross-Tenant Review Queue', () => {
  describe('1. Lockdown of POST /frameworks/import (Platform Operator Only)', () => {
    let app: any;
    const mockAuditLogsService = { log: jest.fn().mockResolvedValue(undefined) };
    const mockFrameworksService = {
      importCustomFramework: jest.fn(),
    };
    const mockCoverageService = {};
    const jwtSecret = 'test-framework-lockdown-secret';
    let jwtService: JwtService;

    beforeEach(async () => {
      process.env.JWT_SECRET = jwtSecret;
      process.env.CONTROL_PLANE_PROVISIONING_SECRET = 'test-m2m-platform-secret';
      jwtService = new JwtService({ secret: jwtSecret });

      const module: TestingModule = await Test.createTestingModule({
        controllers: [FrameworksController],
        providers: [
          PlatformOperatorGuard,
          { provide: FrameworksService, useValue: mockFrameworksService },
          { provide: FrameworkCoverageService, useValue: mockCoverageService },
          { provide: AuditLogsService, useValue: mockAuditLogsService },
          { provide: PrismaService, useValue: { organization: { findFirst: jest.fn() } } },
          { provide: JwtService, useValue: jwtService },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn(), isEntitled: jest.fn() } },
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(RolesGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(FrameworkEntitlementGuard)
        .useValue({ canActivate: () => true })
        .compile();

      app = module.createNestApplication();
      await app.init();
      jest.clearAllMocks();
    });

    afterEach(async () => {
      if (app) {
        await app.close();
      }
    });

    it('returns HTTP 403 for a tenant ADMIN calling POST /frameworks/import and records metadata-only denied AuditLogEntry', async () => {
      const adminToken = jwtService.sign({
        sub: 'user-admin-tenant-a',
        organizationId: 'org-meridian',
        role: Role.ADMIN,
      });

      const payload = {
        code: 'CUSTOM_STD',
        name: 'Attempted Tenant Import',
        version: '1.0',
        clauses: [
          { code: 'C-1', title: 'Clause 1' },
          { code: 'C-2', title: 'Clause 2' },
        ],
      };

      const res = await request(app.getHttpServer())
        .post('/frameworks/import')
        .set('Authorization', `Bearer ${adminToken}`)
        .send(payload);

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('PLATFORM_OPERATOR_REQUIRED');
      expect(mockFrameworksService.importCustomFramework).not.toHaveBeenCalled();

      expect(mockAuditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-meridian',
          actorId: 'user-admin-tenant-a',
          action: 'FRAMEWORK_IMPORT_DENIED',
          entityType: 'Framework',
          metadata: expect.objectContaining({
            code: 'CUSTOM_STD',
            version: '1.0',
            referenceCount: 2,
            actorRole: Role.ADMIN,
            outcome: 'DENIED',
          }),
        }),
      );
    });

    it('returns HTTP 403 even if a tenant ADMIN also presents the M2M secret', async () => {
      const adminToken = jwtService.sign({
        sub: 'user-admin-tenant-a',
        organizationId: 'org-meridian',
        role: Role.ADMIN,
      });

      const res = await request(app.getHttpServer())
        .post('/frameworks/import')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('x-control-plane-secret', 'test-m2m-platform-secret')
        .send({ code: 'ISO27001', name: 'Override Attempt', clauses: [{ code: 'A.5.1', title: 'X' }] });

      expect(res.status).toBe(403);
      expect(mockFrameworksService.importCustomFramework).not.toHaveBeenCalled();
    });

    it('allows a platform operator with valid M2M secret and no tenant role to invoke POST /frameworks/import', async () => {
      mockFrameworksService.importCustomFramework.mockResolvedValue({
        id: 'fw-custom-1',
        code: 'CUSTOM_STD',
        name: 'Platform Managed Standard',
        version: '2026.1',
        clausesCount: 1,
        isSystem: false,
        createdAt: new Date().toISOString(),
      });

      const res = await request(app.getHttpServer())
        .post('/frameworks/import')
        .set('x-control-plane-secret', 'test-m2m-platform-secret')
        .set('x-operator-id', 'op-platform-1')
        .send({
          code: 'CUSTOM_STD',
          name: 'Platform Managed Standard',
          clauses: [{ code: 'C-1', title: 'Clause 1' }],
        });

      expect(res.status).toBe(201);
      expect(mockFrameworksService.importCustomFramework).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'CUSTOM_STD' }),
        expect.objectContaining({ operatorId: 'op-platform-1', operatorRole: 'PLATFORM_OPERATOR' }),
      );
    });
  });

  describe('2. Version Lifecycle (Create DRAFT, Publish supersedes ACTIVE, Retire, DRAFT hidden from tenants)', () => {
    let service: FrameworksService;
    let prisma: any;
    let entitlements: any;
    let auditLogs: any;

    beforeEach(async () => {
      prisma = {
        organization: { findFirst: jest.fn().mockResolvedValue({ id: 'org-platform-audit' }) },
        framework: { findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn() },
        frameworkVersion: {
          findFirst: jest.fn(),
          findMany: jest.fn(),
          findUnique: jest.fn(),
          create: jest.fn(),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        frameworkReference: {
          findMany: jest.fn(),
          findUnique: jest.fn(),
          create: jest.fn(),
          update: jest.fn(),
        },
        controlFrameworkMapping: {
          findMany: jest.fn(),
          findFirst: jest.fn(),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        $transaction: jest.fn(async (cb: any) => cb(prisma)),
      };

      entitlements = {
        getEntitledFrameworkIds: jest.fn().mockResolvedValue(['fw-iso']),
        assertEntitled: jest.fn().mockResolvedValue(undefined),
      };

      auditLogs = { log: jest.fn().mockResolvedValue(undefined) };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          FrameworksService,
          { provide: PrismaService, useValue: prisma },
          { provide: FrameworkEntitlementsService, useValue: entitlements },
          { provide: AuditLogsService, useValue: auditLogs },
          { provide: ResourceAuthorizationService, useValue: { getScopeWhereClause: jest.fn() } },
        ],
      }).compile();

      service = module.get(FrameworksService);
    });

    it('creates a DRAFT version with null verifiedById/verifiedAt and hides DRAFT versions from tenant reads', async () => {
      prisma.framework.findFirst.mockResolvedValue({
        id: 'fw-iso',
        code: FrameworkCode.ISO27001,
        name: 'ISO 27001',
      });
      prisma.frameworkVersion.findFirst.mockResolvedValue(null);
      prisma.frameworkVersion.create.mockResolvedValue({
        id: 'ver-draft-2026',
        frameworkId: 'fw-iso',
        version: '2026',
        name: 'ISO 27001:2026 Draft',
        status: FrameworkVersionStatus.DRAFT,
        publisher: 'ISO/IEC',
        effectiveDate: null,
        sourceUrl: 'https://www.iso.org/standard/27001',
        retrievedAt: new Date('2026-12-01T00:00:00Z'),
        verifiedById: null,
        verifiedAt: null,
        checksum: 'abc',
        supersedesVersionId: null,
        provenance: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        updatedAt: new Date('2026-12-01T00:00:00Z'),
      });
      prisma.frameworkReference.create.mockResolvedValue({ id: 'ref-draft-1' });

      const draft = await service.createDraftVersion(
        'ISO27001',
        {
          version: '2026',
          name: 'ISO 27001:2026 Draft',
          sourceUrl: 'https://www.iso.org/standard/27001',
          references: [{ identifier: 'A.5.1', title: 'Policies for information security' }],
        },
        { operatorId: 'op-1' },
      );

      expect(draft.status).toBe(FrameworkVersionStatus.DRAFT);
      expect(draft.verifiedAt).toBeNull();
      expect(draft.verifiedById).toBeNull();
      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'FRAMEWORK_VERSION_DRAFT_CREATED',
          metadata: expect.objectContaining({
            code: FrameworkCode.ISO27001,
            version: '2026',
            referenceCount: 1,
          }),
        }),
      );

      // Tenant version list explicitly filters out DRAFT
      prisma.frameworkVersion.findMany.mockResolvedValue([]);
      await service.getVersions('org-1', 'ISO27001');
      expect(prisma.frameworkVersion.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            frameworkId: 'fw-iso',
            status: { not: FrameworkVersionStatus.DRAFT },
          },
        }),
      );

      // Direct tenant read of a DRAFT version ID throws NotFoundException
      prisma.frameworkVersion.findUnique.mockResolvedValue({
        id: 'ver-draft-2026',
        frameworkId: 'fw-iso',
        version: '2026',
        status: FrameworkVersionStatus.DRAFT,
      });
      await expect(service.getVersionClauses('org-1', 'ISO27001', 'ver-draft-2026')).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.getReferences('org-1', 'ver-draft-2026')).rejects.toThrow(NotFoundException);
    });

    it('publishVersion transitions DRAFT -> ACTIVE, previous ACTIVE -> SUPERSEDED, and sets supersedesVersionId in one transaction', async () => {
      const prevActive = {
        id: 'ver-2022',
        frameworkId: 'fw-iso',
        version: '2022',
        status: FrameworkVersionStatus.ACTIVE,
        references: [
          {
            id: 'ref-old-1',
            identifier: 'A.5.1',
            title: 'Policies for information security',
            description: 'Policies description',
            normativeText: 'Shall define policies.',
            type: FrameworkReferenceType.CLAUSE,
          },
        ],
      };

      const draftVer = {
        id: 'ver-2026',
        frameworkId: 'fw-iso',
        version: '2026',
        name: 'ISO 27001:2026',
        status: FrameworkVersionStatus.DRAFT,
        references: [
          {
            id: 'ref-new-1',
            identifier: 'A.5.1',
            title: 'Policies for information security',
            description: 'Policies description',
            normativeText: 'Shall define policies.',
            type: FrameworkReferenceType.CLAUSE,
          },
        ],
      };

      prisma.framework.findFirst.mockResolvedValue({
        id: 'fw-iso',
        code: FrameworkCode.ISO27001,
        name: 'ISO 27001',
      });
      prisma.frameworkVersion.findUnique.mockResolvedValue(draftVer);
      prisma.frameworkVersion.findFirst.mockResolvedValue(prevActive);
      prisma.frameworkVersion.updateMany.mockResolvedValue({ count: 1 });
      prisma.frameworkVersion.update.mockResolvedValue({
        ...draftVer,
        status: FrameworkVersionStatus.ACTIVE,
        supersedesVersionId: 'ver-2022',
        publisher: 'ISO/IEC',
        effectiveDate: null,
        sourceUrl: 'https://www.iso.org/standard/27001',
        retrievedAt: new Date('2026-12-01T00:00:00Z'),
        verifiedById: null,
        verifiedAt: null,
        checksum: 'sha',
        provenance: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        _count: { references: 1 },
      });

      const result = await service.publishVersion('ISO27001', 'ver-2026', { operatorId: 'op-1' });

      expect(prisma.frameworkVersion.updateMany).toHaveBeenCalledWith({
        where: { frameworkId: 'fw-iso', status: FrameworkVersionStatus.ACTIVE },
        data: { status: FrameworkVersionStatus.SUPERSEDED },
      });
      expect(prisma.frameworkVersion.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'ver-2026' },
          data: {
            status: FrameworkVersionStatus.ACTIVE,
            supersedesVersionId: 'ver-2022',
          },
        }),
      );
      expect(result.publishedVersion.status).toBe(FrameworkVersionStatus.ACTIVE);
      expect(result.supersededVersionId).toBe('ver-2022');
      expect(result.publishedVersion.supersedesVersionId).toBe('ver-2022');
    });
  });

  describe('3. Diff Correctness (added, removed, changed by identifier & hash(title+description+normativeText))', () => {
    let service: FrameworksService;
    let prisma: any;

    beforeEach(async () => {
      prisma = {
        framework: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'fw-iso',
            code: FrameworkCode.ISO27001,
            name: 'ISO 27001',
          }),
        },
        frameworkVersion: {
          findUnique: jest.fn(),
        },
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          FrameworksService,
          { provide: PrismaService, useValue: prisma },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn().mockResolvedValue(undefined) } },
          { provide: AuditLogsService, useValue: { log: jest.fn() } },
          { provide: ResourceAuthorizationService, useValue: { getScopeWhereClause: jest.fn() } },
        ],
      }).compile();

      service = module.get(FrameworksService);
    });

    it('accurately detects added, removed, changed, and unchanged references across two versions', async () => {
      const verA = {
        id: 'ver-a',
        frameworkId: 'fw-iso',
        version: '2013',
        name: 'ISO 27001:2013',
        status: FrameworkVersionStatus.SUPERSEDED,
        references: [
          {
            id: 'a-1',
            identifier: 'A.5.1',
            type: 'CLAUSE',
            title: 'Information security policies',
            description: 'Same description',
            normativeText: 'Shall maintain policies.',
          },
          {
            id: 'a-2',
            identifier: 'A.8.1',
            type: 'CLAUSE',
            title: 'Inventory of assets',
            description: 'Old description',
            normativeText: 'Old normative requirement.',
          },
          {
            id: 'a-3',
            identifier: 'A.11.2',
            type: 'CLAUSE',
            title: 'Legacy cabling security',
            description: 'Removed in 2022',
            normativeText: 'Protect legacy cables.',
          },
        ],
      };

      const verB = {
        id: 'ver-b',
        frameworkId: 'fw-iso',
        version: '2022',
        name: 'ISO 27001:2022',
        status: FrameworkVersionStatus.ACTIVE,
        references: [
          {
            id: 'b-1',
            identifier: 'A.5.1',
            type: 'CLAUSE',
            title: 'Information security policies',
            description: 'Same description',
            normativeText: 'Shall maintain policies.',
          },
          {
            id: 'b-2',
            identifier: 'A.8.1',
            type: 'CLAUSE',
            title: 'Inventory of assets',
            description: 'Old description',
            normativeText: 'Updated normative requirement with cloud scope.',
          },
          {
            id: 'b-4',
            identifier: 'A.5.7',
            type: 'CLAUSE',
            title: 'Threat intelligence',
            description: 'Added in 2022',
            normativeText: 'Collect and analyze threat intelligence.',
          },
        ],
      };

      prisma.frameworkVersion.findUnique
        .mockResolvedValueOnce(verA)
        .mockResolvedValueOnce(verB);

      const diff = await service.diffVersions('org-1', 'ISO27001', 'ver-a', 'ver-b');

      expect(diff.counts).toEqual({
        added: 1,
        removed: 1,
        changed: 1,
        unchanged: 1,
      });
      expect(diff.added.map((x) => x.identifier)).toEqual(['A.5.7']);
      expect(diff.removed.map((x) => x.identifier)).toEqual(['A.11.2']);
      expect(diff.changed.map((x) => x.identifier)).toEqual(['A.8.1']);
      expect(diff.changed[0].changedFields).toEqual(['normativeText']);
      expect(diff.changed[0].previousHash).toBe(
        computeReferenceContentHash(verA.references[1]),
      );
      expect(diff.changed[0].hash).toBe(
        computeReferenceContentHash(verB.references[1]),
      );
    });
  });

  describe('4. Publish Impact & Compliance/Coverage Exclusion for NEEDS_REVIEW', () => {
    it('flags mappings on removed/changed references as NEEDS_REVIEW inside TenantContext.runSystemContext without auto-migrating', async () => {
      const systemCtxSpy = jest.spyOn(TenantContext, 'runSystemContext');
      const auditLogs = { log: jest.fn().mockResolvedValue(undefined) };

      const prevActive = {
        id: 'ver-2022',
        frameworkId: 'fw-iso',
        version: '2022',
        status: FrameworkVersionStatus.ACTIVE,
        references: [
          {
            id: 'ref-unchanged',
            identifier: 'A.5.1',
            type: 'CLAUSE',
            title: 'Policies',
            description: 'Policies desc',
            normativeText: 'Same',
          },
          {
            id: 'ref-changed',
            identifier: 'A.8.1',
            type: 'CLAUSE',
            title: 'User endpoints',
            description: 'Desc v1',
            normativeText: 'Normative v1',
          },
          {
            id: 'ref-removed',
            identifier: 'A.99.9',
            type: 'CLAUSE',
            title: 'Deprecated clause',
            description: 'Old clause',
            normativeText: 'Old normative',
          },
        ],
      };

      const draftVer = {
        id: 'ver-2026',
        frameworkId: 'fw-iso',
        version: '2026',
        name: 'ISO 27001:2026',
        status: FrameworkVersionStatus.DRAFT,
        references: [
          {
            id: 'ref-unchanged-v2',
            identifier: 'A.5.1',
            type: 'CLAUSE',
            title: 'Policies',
            description: 'Policies desc',
            normativeText: 'Same',
          },
          {
            id: 'ref-changed-v2',
            identifier: 'A.8.1',
            type: 'CLAUSE',
            title: 'User endpoints',
            description: 'Desc v2 updated',
            normativeText: 'Normative v2 updated',
          },
        ],
      };

      const prisma: any = {
        organization: { findFirst: jest.fn().mockResolvedValue({ id: 'org-meridian' }) },
        framework: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'fw-iso',
            code: FrameworkCode.ISO27001,
            name: 'ISO 27001',
          }),
        },
        frameworkVersion: {
          findUnique: jest.fn().mockResolvedValue(draftVer),
          findFirst: jest.fn().mockResolvedValue(prevActive),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({
            ...draftVer,
            status: FrameworkVersionStatus.ACTIVE,
            supersedesVersionId: 'ver-2022',
            createdAt: new Date(),
            updatedAt: new Date(),
            _count: { references: 2 },
          }),
        },
        controlFrameworkMapping: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'map-removed',
              controlId: 'ctrl-1',
              frameworkReferenceId: 'ref-removed',
              status: MappingStatus.APPROVED,
              control: { id: 'ctrl-1', organizationId: 'org-meridian' },
              frameworkReference: { id: 'ref-removed', identifier: 'A.99.9' },
            },
            {
              id: 'map-changed',
              controlId: 'ctrl-2',
              frameworkReferenceId: 'ref-changed',
              status: MappingStatus.OVERRIDDEN,
              control: { id: 'ctrl-2', organizationId: 'org-meridian' },
              frameworkReference: { id: 'ref-changed', identifier: 'A.8.1' },
            },
          ]),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        $transaction: jest.fn(async (cb: any) => cb(prisma)),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          FrameworksService,
          { provide: PrismaService, useValue: prisma },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn() } },
          { provide: AuditLogsService, useValue: auditLogs },
          { provide: ResourceAuthorizationService, useValue: { getScopeWhereClause: jest.fn() } },
        ],
      }).compile();

      const service = module.get(FrameworksService);
      const result = await service.publishVersion('ISO27001', 'ver-2026', { operatorId: 'op-1' });

      expect(systemCtxSpy).toHaveBeenCalled();
      expect(result.flaggedMappingsCount).toBe(2);
      expect(result.affectedOrganizationIds).toEqual(['org-meridian']);

      // Verify mappings were flagged with NEEDS_REVIEW and never re-pointed to new version IDs
      expect(prisma.controlFrameworkMapping.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['map-removed'] } },
          data: expect.objectContaining({
            status: MappingStatus.NEEDS_REVIEW,
            reviewReason: expect.stringContaining('removed in ISO27001 v2026'),
          }),
        }),
      );
      expect(prisma.controlFrameworkMapping.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['map-changed'] } },
          data: expect.objectContaining({
            status: MappingStatus.NEEDS_REVIEW,
            reviewReason: expect.stringContaining('changed in ISO27001 v2026'),
          }),
        }),
      );

      for (const call of prisma.controlFrameworkMapping.updateMany.mock.calls) {
        expect(call[0].data.frameworkReferenceId).toBeUndefined();
      }

      systemCtxSpy.mockRestore();
    });

    it('excludes NEEDS_REVIEW mappings from FrameworkCoverageService covered count and coverage percentage', async () => {
      const mockPrismaCoverage: any = {
        framework: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'fw-iso',
            code: FrameworkCode.ISO27001,
            name: 'ISO 27001',
          }),
        },
        frameworkVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'ver-2022',
            version: '2022',
            name: 'ISO 27001:2022',
            status: FrameworkVersionStatus.ACTIVE,
          }),
        },
        frameworkReference: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'ref-a51',
              identifier: 'A.5.1',
              title: 'Policies for information security',
              type: 'CLAUSE',
              normativeText: null,
            },
          ]),
        },
        frameworkClause: { findMany: jest.fn().mockResolvedValue([]) },
        controlFrameworkMapping: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'map-needs-review',
              controlId: 'ctrl-1',
              frameworkReferenceId: 'ref-a51',
              frameworkClauseId: null,
              status: MappingStatus.NEEDS_REVIEW,
              control: {
                id: 'ctrl-1',
                name: 'Information Security Policy Control',
                description: 'Policy control',
                category: 'Governance',
                departmentId: null,
                projectId: null,
                evidenceAssociations: [
                  {
                    evidence: {
                      id: 'ev-1',
                      title: 'Policy PDF',
                      fileName: 'policy.pdf',
                      status: 'ACTIVE',
                      scanStatus: 'CLEAN',
                      deletedAt: null,
                    },
                  },
                ],
                approvalAssociations: [
                  {
                    approvalInstance: {
                      id: 'app-1',
                      title: 'Control Sign-Off',
                      status: 'APPROVED',
                      purpose: 'CONTROL_SIGNOFF',
                    },
                  },
                ],
              },
            },
          ]),
        },
        auditLog: { findMany: jest.fn().mockResolvedValue([]) },
        controlTest: { findMany: jest.fn().mockResolvedValue([]) },
        evidenceFrameworkReference: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        auditCheckItem: { findMany: jest.fn().mockResolvedValue([]) },
      };

      const coverageModule: TestingModule = await Test.createTestingModule({
        providers: [
          FrameworkCoverageService,
          { provide: PrismaService, useValue: mockPrismaCoverage },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn().mockResolvedValue(undefined) } },
          { provide: ResourceAuthorizationService, useValue: { getScopeWhereClause: jest.fn().mockResolvedValue({ organizationId: 'org-meridian' }) } },
        ],
      }).compile();

      const coverageService = coverageModule.get(FrameworkCoverageService);
      const coverage = await coverageService.calculateCoverage(
        { userId: 'user-1', organizationId: 'org-meridian', role: Role.ADMIN },
        'ISO27001',
      );

      expect(coverage.summary.totalReferences).toBe(1);
      expect(coverage.summary.covered).toBe(0);
      expect(coverage.summary.partial).toBe(1);
      expect(coverage.summary.coveragePercentage).toBe(0);
      expect(coverage.references[0].status).toBe('PARTIAL');
      expect(coverage.references[0].mappedControls[0].mappingStatus).toBe(MappingStatus.NEEDS_REVIEW);
    });
  });

  describe('5. Cross-Tenant Isolation for Mapping Review Queue', () => {
    let service: FrameworksService;
    let prisma: any;
    let resourceAuth: any;

    const orgBMappings = [
      {
        id: 'map-org-b-only',
        controlId: 'ctrl-org-b',
        frameworkReferenceId: 'ref-old-b',
        frameworkClauseId: null,
        status: MappingStatus.NEEDS_REVIEW,
        reviewReason: 'Reference text changed in ISO27001 v2026',
        reviewFlaggedAt: new Date('2026-12-01T10:00:00Z'),
        reviewedById: 'op-1',
        reviewedAt: new Date('2026-12-01T10:00:00Z'),
        createdAt: new Date('2026-01-01T00:00:00Z'),
        control: { id: 'ctrl-org-b', name: 'Org B Access Control', category: 'Access', organizationId: 'org-b' },
        frameworkClause: null,
        frameworkReference: {
          id: 'ref-old-b',
          identifier: 'A.5.15',
          title: 'Access Control',
          frameworkVersion: {
            id: 'ver-2022',
            version: '2022',
            framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' },
          },
        },
      },
    ];

    beforeEach(async () => {
      resourceAuth = {
        getScopeWhereClause: jest.fn(async (ctx: any) => ({ organizationId: ctx.organizationId })),
      };

      prisma = {
        frameworkVersion: { findMany: jest.fn().mockResolvedValue([]) },
        controlFrameworkMapping: {
          findMany: jest.fn(async ({ where }: any) => {
            const scopedOrgId = where?.control?.organizationId;
            return orgBMappings.filter((m) => m.control.organizationId === scopedOrgId);
          }),
          findFirst: jest.fn(async ({ where }: any) => {
            const scopedOrgId = where?.control?.organizationId;
            return (
              orgBMappings.find(
                (m) => m.id === where.id && m.control.organizationId === scopedOrgId,
              ) || null
            );
          }),
          update: jest.fn(),
        },
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          FrameworksService,
          { provide: PrismaService, useValue: prisma },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn().mockResolvedValue(undefined) } },
          { provide: AuditLogsService, useValue: { log: jest.fn() } },
          { provide: ResourceAuthorizationService, useValue: resourceAuth },
        ],
      }).compile();

      service = module.get(FrameworksService);
    });

    it('never leaks Org B review-queue items to Org A and blocks cross-tenant resolution with NotFoundException', async () => {
      const orgACtx = { userId: 'admin-a', organizationId: 'org-a', role: Role.ADMIN };
      const orgBCtx = { userId: 'admin-b', organizationId: 'org-b', role: Role.ADMIN };

      const orgAQueue = await service.getMappingReviewQueue(orgACtx, { status: MappingStatus.NEEDS_REVIEW });
      expect(orgAQueue).toHaveLength(0);

      const orgBQueue = await service.getMappingReviewQueue(orgBCtx, { status: MappingStatus.NEEDS_REVIEW });
      expect(orgBQueue).toHaveLength(1);
      expect(orgBQueue[0].id).toBe('map-org-b-only');

      await expect(
        service.resolveMappingReview(orgACtx, 'map-org-b-only', { action: 'CONFIRM' }),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.controlFrameworkMapping.update).not.toHaveBeenCalled();
    });
  });

  describe('6. Carry-Forward of Unchanged Mappings & Per-Org Metadata-Only Audit Logs', () => {
    it('re-points unchanged mappings to new version keeping status, counts them in coverage, and writes counts-only per-org AuditLogEntry', async () => {
      const auditLogs = { log: jest.fn().mockResolvedValue(undefined) };

      const prevActive = {
        id: 'ver-2022',
        frameworkId: 'fw-iso',
        version: '2022',
        status: FrameworkVersionStatus.ACTIVE,
        references: [
          {
            id: 'ref-a51-v1',
            identifier: 'A.5.1',
            type: 'CLAUSE',
            title: 'Policies',
            description: 'Policies description',
            normativeText: 'Shall define policies.',
          },
          {
            id: 'ref-a81-v1',
            identifier: 'A.8.1',
            type: 'CLAUSE',
            title: 'Asset inventory',
            description: 'Old description',
            normativeText: 'Old text.',
          },
        ],
      };

      const draftVer = {
        id: 'ver-2026',
        frameworkId: 'fw-iso',
        version: '2026',
        name: 'ISO 27001:2026',
        status: FrameworkVersionStatus.DRAFT,
        references: [
          {
            id: 'ref-a51-v2',
            identifier: 'A.5.1',
            type: 'CLAUSE',
            title: 'Policies',
            description: 'Policies description',
            normativeText: 'Shall define policies.',
          },
          {
            id: 'ref-a81-v2',
            identifier: 'A.8.1',
            type: 'CLAUSE',
            title: 'Asset inventory',
            description: 'Updated description in 2026',
            normativeText: 'Updated text in 2026.',
          },
        ],
      };

      // Stateful mapping store to verify carry-forward + coverage integration
      const mappingStore = [
        {
          id: 'map-unchanged-approved',
          controlId: 'ctrl-policy',
          frameworkReferenceId: 'ref-a51-v1',
          frameworkClauseId: null,
          status: MappingStatus.APPROVED,
          reviewReason: null as string | null,
          reviewFlaggedAt: null as Date | null,
          control: {
            id: 'ctrl-policy',
            name: 'Information Security Policy Control',
            description: 'Policy control',
            category: 'Governance',
            organizationId: 'org-meridian',
            departmentId: null,
            projectId: null,
            evidenceAssociations: [
              {
                evidence: {
                  id: 'ev-1',
                  title: 'Policy PDF',
                  fileName: 'policy.pdf',
                  status: 'ACTIVE',
                  scanStatus: 'CLEAN',
                  deletedAt: null,
                },
              },
            ],
            approvalAssociations: [
              {
                approvalInstance: {
                  id: 'app-1',
                  title: 'Sign-Off',
                  status: 'APPROVED',
                  purpose: 'CONTROL_SIGNOFF',
                },
              },
            ],
          },
          frameworkReference: { id: 'ref-a51-v1', identifier: 'A.5.1' },
        },
        {
          id: 'map-changed-overridden',
          controlId: 'ctrl-assets',
          frameworkReferenceId: 'ref-a81-v1',
          frameworkClauseId: null,
          status: MappingStatus.OVERRIDDEN,
          reviewReason: null as string | null,
          reviewFlaggedAt: null as Date | null,
          control: {
            id: 'ctrl-assets',
            name: 'Asset Control',
            description: 'Assets',
            category: 'Assets',
            organizationId: 'org-meridian',
            departmentId: null,
            projectId: null,
            evidenceAssociations: [],
            approvalAssociations: [],
          },
          frameworkReference: { id: 'ref-a81-v1', identifier: 'A.8.1' },
        },
        {
          id: 'map-unchanged-rejected',
          controlId: 'ctrl-rejected',
          frameworkReferenceId: 'ref-a51-v1',
          frameworkClauseId: null,
          status: MappingStatus.REJECTED,
          reviewReason: null as string | null,
          reviewFlaggedAt: null as Date | null,
          control: {
            id: 'ctrl-rejected',
            name: 'Legacy Rejected Control',
            description: 'Rejected',
            category: 'Governance',
            organizationId: 'org-meridian',
            departmentId: null,
            projectId: null,
            evidenceAssociations: [],
            approvalAssociations: [],
          },
          frameworkReference: { id: 'ref-a51-v1', identifier: 'A.5.1' },
        },
      ];

      const prisma: any = {
        organization: { findFirst: jest.fn().mockResolvedValue({ id: 'org-meridian' }) },
        framework: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'fw-iso',
            code: FrameworkCode.ISO27001,
            name: 'ISO 27001',
          }),
        },
        frameworkVersion: {
          findUnique: jest.fn().mockResolvedValue(draftVer),
          findFirst: jest.fn().mockResolvedValue({
            ...draftVer,
            status: FrameworkVersionStatus.ACTIVE,
            supersedesVersionId: 'ver-2022',
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({
            ...draftVer,
            status: FrameworkVersionStatus.ACTIVE,
            supersedesVersionId: 'ver-2022',
            createdAt: new Date(),
            updatedAt: new Date(),
            _count: { references: 2 },
          }),
        },
        frameworkReference: {
          findMany: jest.fn().mockResolvedValue(draftVer.references),
        },
        frameworkClause: { findMany: jest.fn().mockResolvedValue([]) },
        evidenceFrameworkReference: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        auditCheckItem: { findMany: jest.fn().mockResolvedValue([]) },
        controlFrameworkMapping: {
          findMany: jest.fn(async ({ where }: any) => {
            if (where?.frameworkReferenceId?.in) {
              return mappingStore.filter((m) => where.frameworkReferenceId.in.includes(m.frameworkReferenceId));
            }
            if (where?.OR) {
              const refFilter = where.OR.find((o: any) => o.frameworkReferenceId?.in);
              if (refFilter) {
                return mappingStore.filter((m) => refFilter.frameworkReferenceId.in.includes(m.frameworkReferenceId));
              }
            }
            return [];
          }),
          updateMany: jest.fn(async ({ where, data }: any) => {
            const ids: string[] = where?.id?.in || [];
            let updated = 0;
            for (const row of mappingStore) {
              if (ids.includes(row.id)) {
                if (data.frameworkReferenceId !== undefined) row.frameworkReferenceId = data.frameworkReferenceId;
                if (data.status !== undefined) row.status = data.status;
                if (data.reviewReason !== undefined) row.reviewReason = data.reviewReason;
                if (data.reviewFlaggedAt !== undefined) row.reviewFlaggedAt = data.reviewFlaggedAt;
                updated++;
              }
            }
            return { count: updated };
          }),
        },
        $transaction: jest.fn(async (cb: any) => cb(prisma)),
      };

      // Note: publishVersion calls frameworkVersion.findFirst for previousActive BEFORE updating draftVersion
      prisma.frameworkVersion.findFirst.mockResolvedValueOnce(prevActive);

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          FrameworksService,
          FrameworkCoverageService,
          { provide: PrismaService, useValue: prisma },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn().mockResolvedValue(undefined) } },
          { provide: AuditLogsService, useValue: auditLogs },
          { provide: ResourceAuthorizationService, useValue: { getScopeWhereClause: jest.fn().mockResolvedValue({ organizationId: 'org-meridian' }) } },
        ],
      }).compile();

      const frameworksService = module.get(FrameworksService);
      const coverageService = module.get(FrameworkCoverageService);

      const pubResult = await frameworksService.publishVersion('ISO27001', 'ver-2026', { operatorId: 'op-1' });

      expect(pubResult.repointedMappingsCount).toBe(1);
      expect(pubResult.flaggedMappingsCount).toBe(1);

      const carried = mappingStore.find((m) => m.id === 'map-unchanged-approved')!;
      expect(carried.frameworkReferenceId).toBe('ref-a51-v2');
      expect(carried.status).toBe(MappingStatus.APPROVED);

      const flagged = mappingStore.find((m) => m.id === 'map-changed-overridden')!;
      expect(flagged.frameworkReferenceId).toBe('ref-a81-v1');
      expect(flagged.status).toBe(MappingStatus.NEEDS_REVIEW);

      const rejected = mappingStore.find((m) => m.id === 'map-unchanged-rejected')!;
      expect(rejected.frameworkReferenceId).toBe('ref-a51-v1');
      expect(rejected.status).toBe(MappingStatus.REJECTED);

      // Metadata-only per-org impact audit log has counts and version identifiers only
      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-meridian',
          actorId: 'op-1',
          action: 'FRAMEWORK_VERSION_PUBLISH_IMPACT',
          entityType: 'FrameworkVersion',
          entityId: 'ver-2026',
          metadata: {
            code: FrameworkCode.ISO27001,
            publishedVersionId: 'ver-2026',
            publishedVersion: '2026',
            previousVersionId: 'ver-2022',
            previousVersion: '2022',
            repointedCount: 1,
            flaggedCount: 1,
            untouchedCount: 1,
          },
        }),
        expect.anything(),
      );

      // Verify carried-forward mapping counts against the newly published ACTIVE version in FrameworkCoverageService
      const coverage = await coverageService.calculateCoverage(
        { userId: 'u-1', organizationId: 'org-meridian', role: Role.ADMIN },
        'ISO27001',
      );
      expect(coverage.version.id).toBe('ver-2026');
      expect(coverage.summary.covered).toBe(1);
      expect(coverage.summary.coveragePercentage).toBe(50);
      const a51Cov = coverage.references.find((r) => r.code === 'A.5.1')!;
      expect(a51Cov.status).toBe('COVERED');
    });
  });

  describe('7. Operator-Only Dry Run previewPublish(versionId) (No Writes)', () => {
    it('returns per-organization repoint/flag/untouched counts without performing any database writes', async () => {
      const systemCtxSpy = jest.spyOn(TenantContext, 'runSystemContext');
      const auditLogs = { log: jest.fn() };

      const prevActive = {
        id: 'ver-2022',
        frameworkId: 'fw-iso',
        version: '2022',
        status: FrameworkVersionStatus.ACTIVE,
        references: [
          { id: 'ref-a51-v1', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Desc', normativeText: 'Same' },
          { id: 'ref-a81-v1', identifier: 'A.8.1', type: 'CLAUSE', title: 'Assets', description: 'Old', normativeText: 'Old' },
          { id: 'ref-a99-v1', identifier: 'A.99', type: 'CLAUSE', title: 'Deprecated', description: 'Old', normativeText: 'Old' },
        ],
      };

      const draftVer = {
        id: 'ver-2026',
        frameworkId: 'fw-iso',
        version: '2026',
        name: 'ISO 27001:2026',
        status: FrameworkVersionStatus.DRAFT,
        framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' },
        references: [
          { id: 'ref-a51-v2', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Desc', normativeText: 'Same' },
          { id: 'ref-a81-v2', identifier: 'A.8.1', type: 'CLAUSE', title: 'Assets', description: 'New', normativeText: 'New' },
          { id: 'ref-a57-v2', identifier: 'A.5.7', type: 'CLAUSE', title: 'Threat Intel', description: 'New', normativeText: 'New' },
        ],
      };

      const mappings = [
        { id: 'm1', controlId: 'c1', frameworkReferenceId: 'ref-a51-v1', status: MappingStatus.APPROVED, control: { id: 'c1', organizationId: 'org-alpha' }, frameworkReference: { id: 'ref-a51-v1', identifier: 'A.5.1' } },
        { id: 'm2', controlId: 'c2', frameworkReferenceId: 'ref-a81-v1', status: MappingStatus.OVERRIDDEN, control: { id: 'c2', organizationId: 'org-alpha' }, frameworkReference: { id: 'ref-a81-v1', identifier: 'A.8.1' } },
        { id: 'm3', controlId: 'c3', frameworkReferenceId: 'ref-a51-v1', status: MappingStatus.REJECTED, control: { id: 'c3', organizationId: 'org-alpha' }, frameworkReference: { id: 'ref-a51-v1', identifier: 'A.5.1' } },
        { id: 'm4', controlId: 'c4', frameworkReferenceId: 'ref-a51-v1', status: MappingStatus.SUGGESTED, control: { id: 'c4', organizationId: 'org-beta' }, frameworkReference: { id: 'ref-a51-v1', identifier: 'A.5.1' } },
        { id: 'm5', controlId: 'c5', frameworkReferenceId: 'ref-a99-v1', status: MappingStatus.APPROVED, control: { id: 'c5', organizationId: 'org-beta' }, frameworkReference: { id: 'ref-a99-v1', identifier: 'A.99' } },
      ];

      const prisma: any = {
        frameworkVersion: {
          findUnique: jest.fn().mockResolvedValue(draftVer),
          findFirst: jest.fn().mockResolvedValue(prevActive),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        controlFrameworkMapping: {
          findMany: jest.fn(async ({ where }: any) => {
            if (where?.controlId) return [];
            return mappings;
          }),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        $transaction: jest.fn(),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          FrameworksService,
          { provide: PrismaService, useValue: prisma },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn() } },
          { provide: AuditLogsService, useValue: auditLogs },
          { provide: ResourceAuthorizationService, useValue: { getScopeWhereClause: jest.fn() } },
        ],
      }).compile();

      const service = module.get(FrameworksService);
      const preview = await service.previewPublish('ver-2026');

      expect(systemCtxSpy).toHaveBeenCalled();
      expect(preview.frameworkCode).toBe(FrameworkCode.ISO27001);
      expect(preview.targetVersion).toBe('2026');
      expect(preview.previousActiveVersion).toBe('2022');
      expect(preview.diffCounts).toEqual({ added: 1, removed: 1, changed: 1, unchanged: 1 });
      expect(preview.totals).toEqual({ repointCount: 2, flagCount: 2, untouchedCount: 1 });
      expect(preview.organizations).toEqual([
        { organizationId: 'org-alpha', repointCount: 1, flagCount: 1, untouchedCount: 1 },
        { organizationId: 'org-beta', repointCount: 1, flagCount: 1, untouchedCount: 0 },
      ]);

      // Zero writes guaranteed
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.frameworkVersion.update).not.toHaveBeenCalled();
      expect(prisma.frameworkVersion.updateMany).not.toHaveBeenCalled();
      expect(prisma.controlFrameworkMapping.update).not.toHaveBeenCalled();
      expect(prisma.controlFrameworkMapping.updateMany).not.toHaveBeenCalled();
      expect(auditLogs.log).not.toHaveBeenCalled();

      systemCtxSpy.mockRestore();
    });
  });
});
