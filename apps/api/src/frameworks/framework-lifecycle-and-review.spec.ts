import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import * as request from 'supertest';
import {
  FrameworkCode,
  FrameworkVersionStatus,
  FrameworkReferenceType,
  EntitlementStatus,
  FindingReviewStatus,
  MappingStatus,
  NotificationType,
  Role,
  isEffectivelyApproved,
} from '@omnigrc/shared';
import { FrameworksController } from './frameworks.controller';
import {
  FrameworksService,
  computeReferenceContentHash,
  computeVersionReferencesChecksum,
  computePublishPreviewChecksum,
} from './frameworks.service';
import { FrameworkCoverageService } from './framework-coverage.service';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  PlatformOperatorGuard,
  assertFrameworkOperatorSecretsConfigured,
  timingSafeSecretMatch,
} from './guards/platform-operator.guard';
import { FrameworkEntitlementGuard } from './guards/framework-entitlement.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { PrismaService } from '../prisma/prisma.service';
import { ResourceAuthorizationService } from '../auth/resource-authorization.service';
import { TenantContext } from '../tenant/tenant.context';
import { DocumentIntelligenceController } from '../document-intelligence/document-intelligence.controller';
import { DocumentIntelligenceService } from '../document-intelligence/document-intelligence.service';
import { AnalysisQueueService } from '../document-intelligence/analysis-queue.service';

describe('Framework Library Security, Lifecycle, Diff, Hardening & Review Queue', () => {
  describe('1. Hardened PlatformOperatorGuard (Denials, Self-Asserted Headers, Secret Validation, Timing-Safe, Feature Flag)', () => {
    let app: any;
    const mockAuditLogsService = { log: jest.fn().mockResolvedValue(undefined) };
    const mockFrameworksService = {
      importCustomFramework: jest.fn(),
      previewPublish: jest.fn().mockResolvedValue({ organizations: [], totals: { repointCount: 0, flagCount: 0, untouchedCount: 0 }, diffCounts: { added: 0, removed: 0, changed: 0, unchanged: 0 } }),
      rollbackPublish: jest.fn().mockResolvedValue({ restoredMappingsCount: 0 }),
    };
    const jwtSecret = 'test-framework-lockdown-secret';
    const operatorJwtSecret = 'test-cp-operator-jwt-secret';
    let jwtService: JwtService;

    beforeEach(async () => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = jwtSecret;
      process.env.CONTROL_PLANE_PROVISIONING_SECRET = 'test-m2m-platform-secret';
      process.env.OPERATOR_JWT_SECRET = operatorJwtSecret;
      delete process.env.FRAMEWORK_OPERATOR_ROUTES_ENABLED;

      jwtService = new JwtService({ secret: jwtSecret });

      const module: TestingModule = await Test.createTestingModule({
        controllers: [FrameworksController],
        providers: [
          PlatformOperatorGuard,
          { provide: FrameworksService, useValue: mockFrameworksService },
          { provide: FrameworkCoverageService, useValue: {} },
          { provide: AuditLogsService, useValue: mockAuditLogsService },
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
      process.env.NODE_ENV = 'test';
      delete process.env.FRAMEWORK_OPERATOR_ROUTES_ENABLED;
      delete process.env.OPERATOR_JWT_SECRET;
      if (app) {
        await app.close();
      }
    });

    it('1a. spoofed x-organization-id on denied attempt returns 403 and writes ZERO tenant audit log entries', async () => {
      const adminToken = jwtService.sign({
        sub: 'user-admin-tenant-a',
        organizationId: 'org-meridian',
        role: Role.ADMIN,
      });

      const res = await request(app.getHttpServer())
        .post('/frameworks/import')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('x-organization-id', 'org-spoofed-victim')
        .set('x-operator-id', 'spoofed-super-admin')
        .send({ code: 'CUSTOM_STD', name: 'Attempt', clauses: [{ code: 'C-1', title: 'X' }] });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('PLATFORM_OPERATOR_REQUIRED');
      expect(mockFrameworksService.importCustomFramework).not.toHaveBeenCalled();
      expect(mockAuditLogsService.log).not.toHaveBeenCalled();
    });

    it('1b. ignores self-asserted x-operator-id/x-operator-role headers and attributes M2M calls to PLATFORM_OPERATOR unless verified operator token is provided', async () => {
      mockFrameworksService.importCustomFramework.mockResolvedValue({
        id: 'fw-custom-1',
        code: 'CUSTOM_STD',
        name: 'Platform Managed Standard',
        version: '2026.1',
        clausesCount: 1,
        isSystem: false,
        createdAt: new Date().toISOString(),
      });

      const resSpoofed = await request(app.getHttpServer())
        .post('/frameworks/import')
        .set('x-control-plane-secret', 'test-m2m-platform-secret')
        .set('x-operator-id', 'forged-operator-999')
        .set('x-operator-role', 'PLATFORM_SUPER_ADMIN')
        .set('x-organization-id', 'org-victim')
        .send({ code: 'CUSTOM_STD', name: 'Platform Managed Standard', clauses: [{ code: 'C-1', title: 'Clause 1' }] });

      expect(resSpoofed.status).toBe(201);
      expect(mockFrameworksService.importCustomFramework).toHaveBeenCalledWith(
        expect.anything(),
        { operatorId: 'PLATFORM_OPERATOR', operatorRole: 'PLATFORM_OPERATOR' },
      );

      jest.clearAllMocks();
      const verifiedOpToken = new JwtService({ secret: operatorJwtSecret }).sign(
        { sub: 'op-verified-42', role: 'PLATFORM_SUPER_ADMIN' },
        { issuer: 'OMNiGRC Control Plane', audience: 'omnigrc-operator-api', algorithm: 'HS256' },
      );

      const resToken = await request(app.getHttpServer())
        .post('/frameworks/import')
        .set('x-control-plane-secret', 'test-m2m-platform-secret')
        .set('x-operator-token', verifiedOpToken)
        .set('x-operator-id', 'forged-operator-999')
        .send({ code: 'CUSTOM_STD', name: 'Platform Managed Standard', clauses: [{ code: 'C-1', title: 'Clause 1' }] });

      expect(resToken.status).toBe(201);
      expect(mockFrameworksService.importCustomFramework).toHaveBeenCalledWith(
        expect.anything(),
        { operatorId: 'op-verified-42', operatorRole: 'PLATFORM_SUPER_ADMIN' },
      );
    });

    it('1c. missing JWT_SECRET or CONTROL_PLANE_*_SECRET fails startup outside test environment', () => {
      const prevEnv = process.env.NODE_ENV;
      const prevJwt = process.env.JWT_SECRET;
      const prevProv = process.env.CONTROL_PLANE_PROVISIONING_SECRET;
      const prevM2m = process.env.CONTROL_PLANE_M2M_SECRET;

      try {
        process.env.NODE_ENV = 'production';
        delete process.env.JWT_SECRET;
        expect(() => assertFrameworkOperatorSecretsConfigured()).toThrow(/JWT_SECRET/);

        process.env.JWT_SECRET = 'strong-prod-jwt-secret';
        delete process.env.CONTROL_PLANE_PROVISIONING_SECRET;
        delete process.env.CONTROL_PLANE_M2M_SECRET;
        expect(() => assertFrameworkOperatorSecretsConfigured()).toThrow(/CONTROL_PLANE_PROVISIONING_SECRET/);

        process.env.CONTROL_PLANE_M2M_SECRET = 'strong-m2m-secret';
        expect(() => assertFrameworkOperatorSecretsConfigured()).not.toThrow();
      } finally {
        process.env.NODE_ENV = prevEnv;
        if (prevJwt !== undefined) process.env.JWT_SECRET = prevJwt;
        else delete process.env.JWT_SECRET;
        if (prevProv !== undefined) process.env.CONTROL_PLANE_PROVISIONING_SECRET = prevProv;
        else delete process.env.CONTROL_PLANE_PROVISIONING_SECRET;
        if (prevM2m !== undefined) process.env.CONTROL_PLANE_M2M_SECRET = prevM2m;
        else delete process.env.CONTROL_PLANE_M2M_SECRET;
      }
    });

    it('1d. uses timing-safe SHA-256 digest comparison for x-control-plane-secret', () => {
      const spy = jest.spyOn(crypto, 'timingSafeEqual');
      expect(timingSafeSecretMatch('test-m2m-platform-secret', 'test-m2m-platform-secret')).toBe(true);
      expect(timingSafeSecretMatch('test-m2m-platform-WRONG!', 'test-m2m-platform-secret')).toBe(false);
      expect(timingSafeSecretMatch('short', 'test-m2m-platform-secret')).toBe(false);
      expect(spy).toHaveBeenCalledTimes(3);
      spy.mockRestore();
    });

    it('1e. FRAMEWORK_OPERATOR_ROUTES_ENABLED=false (and default production) disables operator routes with 404', async () => {
      process.env.FRAMEWORK_OPERATOR_ROUTES_ENABLED = 'false';

      const r1 = await request(app.getHttpServer())
        .post('/frameworks/import')
        .set('x-control-plane-secret', 'test-m2m-platform-secret')
        .send({ code: 'CUSTOM', name: 'X', clauses: [] });
      const r2 = await request(app.getHttpServer())
        .post('/frameworks/ISO27001/versions/ver-1/preview-publish')
        .set('x-control-plane-secret', 'test-m2m-platform-secret');
      const r3 = await request(app.getHttpServer())
        .post('/frameworks/ISO27001/versions/ver-1/rollback')
        .set('x-control-plane-secret', 'test-m2m-platform-secret');

      expect(r1.status).toBe(404);
      expect(r2.status).toBe(404);
      expect(r3.status).toBe(404);

      delete process.env.FRAMEWORK_OPERATOR_ROUTES_ENABLED;
      process.env.NODE_ENV = 'production';
      const rProd = await request(app.getHttpServer())
        .post('/frameworks/ISO27001/versions/ver-1/publish')
        .set('x-control-plane-secret', 'test-m2m-platform-secret');
      expect(rProd.status).toBe(404);
    });
  });

  function createImpactStoreMock() {
    const store: any[] = [];
    return {
      store,
      delegate: {
        findUnique: jest.fn(async ({ where }: any) => {
          const k = where?.frameworkVersionId_status;
          if (!k) return null;
          return (
            store.find((r) => r.frameworkVersionId === k.frameworkVersionId && r.status === k.status) ||
            null
          );
        }),
        upsert: jest.fn(async ({ where, create, update }: any) => {
          const k = where?.frameworkVersionId_status;
          const idx = store.findIndex(
            (r) => r.frameworkVersionId === k.frameworkVersionId && r.status === k.status,
          );
          if (idx >= 0) {
            store[idx] = { ...store[idx], ...update };
            return store[idx];
          }
          const created = { id: `imp-${store.length + 1}`, ...create };
          store.push(created);
          return created;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const row = store.find((r) => r.id === where.id);
          if (row) Object.assign(row, data);
          return row;
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          let removed = 0;
          for (let i = store.length - 1; i >= 0; i--) {
            if (
              store[i].frameworkVersionId === where.frameworkVersionId &&
              store[i].status === where.status
            ) {
              store.splice(i, 1);
              removed++;
            }
          }
          return { count: removed };
        }),
      },
    };
  }

  describe('2. Version Lifecycle, Preview Precondition & DRAFT Invisibility', () => {
    let service: FrameworksService;
    let prisma: any;
    let entitlements: any;
    let auditLogs: any;
    let impactMock: ReturnType<typeof createImpactStoreMock>;

    beforeEach(async () => {
      impactMock = createImpactStoreMock();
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
          findMany: jest.fn().mockResolvedValue([]),
          findFirst: jest.fn(),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        organizationFrameworkEntitlement: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn(),
        },
        frameworkVersionPublishImpact: impactMock.delegate,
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
      prisma.framework.findFirst.mockResolvedValue({ id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' });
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
        { operatorId: 'PLATFORM_OPERATOR' },
      );

      expect(draft.status).toBe(FrameworkVersionStatus.DRAFT);
      expect(draft.verifiedAt).toBeNull();
      expect(draft.verifiedById).toBeNull();

      prisma.frameworkVersion.findMany.mockResolvedValue([]);
      await service.getVersions('org-1', 'ISO27001');
      expect(prisma.frameworkVersion.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { frameworkId: 'fw-iso', status: { not: FrameworkVersionStatus.DRAFT } },
        }),
      );

      prisma.frameworkVersion.findUnique.mockResolvedValue({
        id: 'ver-draft-2026',
        frameworkId: 'fw-iso',
        version: '2026',
        status: FrameworkVersionStatus.DRAFT,
      });
      await expect(service.getVersionClauses('org-1', 'ISO27001', 'ver-draft-2026')).rejects.toThrow(NotFoundException);
      await expect(service.getReferences('org-1', 'ver-draft-2026')).rejects.toThrow(NotFoundException);
    });

    it('requires previewPublish to run before publishVersion and then supersedes previous ACTIVE version', async () => {
      const prevActive = {
        id: 'ver-2022',
        frameworkId: 'fw-iso',
        version: '2022',
        status: FrameworkVersionStatus.ACTIVE,
        references: [{ id: 'ref-old-1', identifier: 'A.5.1', title: 'Policies', description: 'Desc', normativeText: 'Shall.', type: FrameworkReferenceType.CLAUSE }],
      };

      const draftVer = {
        id: 'ver-2026',
        frameworkId: 'fw-iso',
        version: '2026',
        name: 'ISO 27001:2026',
        status: FrameworkVersionStatus.DRAFT,
        framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' },
        references: [{ id: 'ref-new-1', identifier: 'A.5.1', title: 'Policies', description: 'Desc', normativeText: 'Shall.', type: FrameworkReferenceType.CLAUSE }],
      };

      prisma.framework.findFirst.mockResolvedValue({ id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' });
      prisma.frameworkVersion.findUnique.mockResolvedValue(draftVer);
      prisma.frameworkVersion.findFirst.mockResolvedValue(prevActive);
      prisma.frameworkVersion.updateMany.mockResolvedValue({ count: 1 });
      prisma.frameworkVersion.update.mockResolvedValue({
        ...draftVer,
        status: FrameworkVersionStatus.ACTIVE,
        supersedesVersionId: 'ver-2022',
        createdAt: new Date(),
        updatedAt: new Date(),
        _count: { references: 1 },
      });

      // Without prior previewPublish -> rejected
      await expect(service.publishVersion('ISO27001', 'ver-2026')).rejects.toThrow(BadRequestException);

      // Run previewPublish first -> succeeds
      await service.previewPublish('ver-2026', 'ISO27001');
      const result = await service.publishVersion('ISO27001', 'ver-2026', { carryEntitlements: true }, { operatorId: 'PLATFORM_OPERATOR' });

      expect(result.publishedVersion.status).toBe(FrameworkVersionStatus.ACTIVE);
      expect(result.supersededVersionId).toBe('ver-2022');
      expect(result.publishedVersion.supersedesVersionId).toBe('ver-2022');
    });
  });

  describe('3. Diff Correctness', () => {
    let service: FrameworksService;
    let prisma: any;

    beforeEach(async () => {
      prisma = {
        framework: { findFirst: jest.fn().mockResolvedValue({ id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' }) },
        frameworkVersion: { findUnique: jest.fn() },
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
        id: 'ver-a', frameworkId: 'fw-iso', version: '2013', name: 'ISO 2013', status: FrameworkVersionStatus.SUPERSEDED,
        references: [
          { id: 'a-1', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Same', normativeText: 'Maintain.' },
          { id: 'a-2', identifier: 'A.8.1', type: 'CLAUSE', title: 'Assets', description: 'Old', normativeText: 'Old req.' },
          { id: 'a-3', identifier: 'A.11.2', type: 'CLAUSE', title: 'Cabling', description: 'Removed', normativeText: 'Protect.' },
        ],
      };
      const verB = {
        id: 'ver-b', frameworkId: 'fw-iso', version: '2022', name: 'ISO 2022', status: FrameworkVersionStatus.ACTIVE,
        references: [
          { id: 'b-1', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Same', normativeText: 'Maintain.' },
          { id: 'b-2', identifier: 'A.8.1', type: 'CLAUSE', title: 'Assets', description: 'Old', normativeText: 'Updated cloud scope.' },
          { id: 'b-4', identifier: 'A.5.7', type: 'CLAUSE', title: 'Threat Intel', description: 'Added', normativeText: 'Collect.' },
        ],
      };

      prisma.frameworkVersion.findUnique.mockResolvedValueOnce(verA).mockResolvedValueOnce(verB);
      const diff = await service.diffVersions('org-1', 'ISO27001', 'ver-a', 'ver-b');

      expect(diff.counts).toEqual({ added: 1, removed: 1, changed: 1, unchanged: 1 });
      expect(diff.added.map((x) => x.identifier)).toEqual(['A.5.7']);
      expect(diff.removed.map((x) => x.identifier)).toEqual(['A.11.2']);
      expect(diff.changed.map((x) => x.identifier)).toEqual(['A.8.1']);
      expect(diff.changed[0].previousHash).toBe(computeReferenceContentHash(verA.references[1]));
      expect(diff.changed[0].hash).toBe(computeReferenceContentHash(verB.references[1]));
    });
  });

  describe('4. Publish Carry-Forward, Entitlements, Skipped Collision, Rollback & Coverage', () => {
    it('supports carryEntitlements=true (copies expiresAt & licenseId without extending) and rollbackPublish reverses everything cleanly', async () => {
      const impactMock = createImpactStoreMock();
      const auditLogs = { log: jest.fn().mockResolvedValue(undefined) };
      const fixedExpiry = new Date('2027-06-30T00:00:00Z');

      const versionsStore: any[] = [
        {
          id: 'ver-2022',
          frameworkId: 'fw-iso',
          version: '2022',
          name: 'ISO 2022',
          status: FrameworkVersionStatus.ACTIVE,
          supersedesVersionId: null,
          references: [
            { id: 'ref-a51-v1', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Desc', normativeText: 'Same' },
            { id: 'ref-a81-v1', identifier: 'A.8.1', type: 'CLAUSE', title: 'Assets', description: 'Old', normativeText: 'Old' },
          ],
          framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'ver-2026',
          frameworkId: 'fw-iso',
          version: '2026',
          name: 'ISO 2026',
          status: FrameworkVersionStatus.DRAFT,
          supersedesVersionId: null,
          references: [
            { id: 'ref-a51-v2', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Desc', normativeText: 'Same' },
            { id: 'ref-a81-v2', identifier: 'A.8.1', type: 'CLAUSE', title: 'Assets', description: 'New', normativeText: 'New' },
          ],
          framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      const mappingStore: any[] = [
        {
          id: 'map-unchanged',
          controlId: 'ctrl-1',
          frameworkReferenceId: 'ref-a51-v1',
          status: MappingStatus.APPROVED,
          reviewReason: null,
          reviewFlaggedAt: null,
          control: { id: 'ctrl-1', organizationId: 'org-alpha' },
          frameworkReference: { id: 'ref-a51-v1', identifier: 'A.5.1' },
        },
        {
          id: 'map-changed',
          controlId: 'ctrl-2',
          frameworkReferenceId: 'ref-a81-v1',
          status: MappingStatus.OVERRIDDEN,
          reviewReason: null,
          reviewFlaggedAt: null,
          control: { id: 'ctrl-2', organizationId: 'org-alpha' },
          frameworkReference: { id: 'ref-a81-v1', identifier: 'A.8.1' },
        },
        {
          id: 'map-unrelated-needs-review',
          controlId: 'ctrl-other',
          frameworkReferenceId: 'ref-unrelated',
          status: MappingStatus.NEEDS_REVIEW,
          reviewReason: 'Pre-existing review flag',
          reviewFlaggedAt: new Date('2026-11-01T00:00:00Z'),
          control: { id: 'ctrl-other', organizationId: 'org-alpha' },
          frameworkReference: { id: 'ref-unrelated', identifier: 'A.9.9' },
        },
      ];

      const entStore: any[] = [
        {
          id: 'ent-old-alpha',
          organizationId: 'org-alpha',
          frameworkId: 'fw-iso',
          versionId: 'ver-2022',
          licenseId: 'lic-alpha-99',
          status: EntitlementStatus.ACTIVE,
          expiresAt: fixedExpiry,
          source: 'ARAV_CONTROL_PLANE',
          provenance: { edition: 'enterprise' },
        },
      ];

      const prisma: any = {
        organization: { findFirst: jest.fn().mockResolvedValue({ id: 'org-alpha' }) },
        framework: { findFirst: jest.fn().mockResolvedValue({ id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' }) },
        frameworkVersion: {
          findUnique: jest.fn(async ({ where }: any) => versionsStore.find((v) => v.id === where.id) || null),
          findFirst: jest.fn(async ({ where }: any) =>
            versionsStore.find((v) => v.frameworkId === where.frameworkId && v.status === where.status) || null,
          ),
          updateMany: jest.fn(async ({ where, data }: any) => {
            let count = 0;
            for (const v of versionsStore) {
              if (v.frameworkId === where.frameworkId && v.status === where.status) {
                Object.assign(v, data);
                count++;
              }
            }
            return { count };
          }),
          update: jest.fn(async ({ where, data }: any) => {
            const v = versionsStore.find((x) => x.id === where.id)!;
            Object.assign(v, data);
            return { ...v, _count: { references: v.references.length } };
          }),
        },
        controlFrameworkMapping: {
          findMany: jest.fn(async ({ where }: any) => {
            if (where?.frameworkReferenceId?.in) {
              return mappingStore.filter((m) => where.frameworkReferenceId.in.includes(m.frameworkReferenceId));
            }
            if (where?.id?.in) {
              return mappingStore.filter((m) => where.id.in.includes(m.id));
            }
            return [];
          }),
          updateMany: jest.fn(async ({ where, data }: any) => {
            const ids: string[] = where?.id?.in || (where?.id ? [where.id] : []);
            let count = 0;
            for (const m of mappingStore) {
              const idMatch = ids.length === 0 || ids.includes(m.id);
              const statusMatch =
                !where?.status ||
                (typeof where.status === 'string'
                  ? m.status === where.status
                  : where.status?.not
                    ? m.status !== where.status.not
                    : true);
              if (idMatch && statusMatch) {
                Object.assign(m, data, { updatedAt: new Date() });
                count++;
              }
            }
            return { count };
          }),
        },
        organizationFrameworkEntitlement: {
          findMany: jest.fn(async ({ where }: any) => {
            if (where?.id?.in) {
              return entStore.filter((e) => where.id.in.includes(e.id));
            }
            return entStore.filter(
              (e) =>
                e.frameworkId === where.frameworkId &&
                e.versionId === where.versionId &&
                (!where.status || e.status === where.status),
            );
          }),
          create: jest.fn(async ({ data }: any) => {
            const row = { id: `ent-new-${entStore.length + 1}`, ...data };
            entStore.push(row);
            return row;
          }),
          deleteMany: jest.fn(async ({ where }: any) => {
            const ids: string[] = where?.id?.in || [];
            let count = 0;
            for (let i = entStore.length - 1; i >= 0; i--) {
              if (ids.includes(entStore[i].id)) {
                entStore.splice(i, 1);
                count++;
              }
            }
            return { count };
          }),
        },
        frameworkVersionPublishImpact: impactMock.delegate,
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

      await service.previewPublish('ver-2026', 'ISO27001', true);
      const pubRes = await service.publishVersion('ISO27001', 'ver-2026', { carryEntitlements: true }, { operatorId: 'PLATFORM_OPERATOR' });

      expect(pubRes.carriedEntitlementsCount).toBe(1);
      const carriedEnt = entStore.find((e) => e.versionId === 'ver-2026');
      expect(carriedEnt).toBeDefined();
      expect(carriedEnt.licenseId).toBe('lic-alpha-99');
      expect(new Date(carriedEnt.expiresAt).toISOString()).toBe(fixedExpiry.toISOString());

      // Check per-org AuditLogEntry contains counts & version IDs only (never mapping IDs)
      const orgAuditCall = auditLogs.log.mock.calls.find(
        (c: any) => c[0].action === 'FRAMEWORK_VERSION_PUBLISH_IMPACT',
      );
      expect(orgAuditCall[0].metadata).toEqual({
        code: FrameworkCode.ISO27001,
        publishedVersionId: 'ver-2026',
        publishedVersion: '2026',
        previousVersionId: 'ver-2022',
        previousVersion: '2022',
        repointedCount: 1,
        flaggedCount: 1,
        untouchedCount: 0,
        carriedEntitlementsCount: 1,
      });

      // Now roll back publish
      const rollbackRes = await service.rollbackPublish('ver-2026', 'ISO27001', { operatorId: 'PLATFORM_OPERATOR' });
      expect(rollbackRes.restoredActiveVersionId).toBe('ver-2022');
      expect(rollbackRes.restoredMappingsCount).toBe(1);
      expect(rollbackRes.clearedFlagsCount).toBe(1);
      expect(rollbackRes.revokedEntitlementsCount).toBe(1);

      expect(versionsStore.find((v) => v.id === 'ver-2022')!.status).toBe(FrameworkVersionStatus.ACTIVE);
      expect(versionsStore.find((v) => v.id === 'ver-2026')!.status).toBe(FrameworkVersionStatus.DRAFT);
      expect(mappingStore.find((m) => m.id === 'map-unchanged')!.frameworkReferenceId).toBe('ref-a51-v1');
      expect(mappingStore.find((m) => m.id === 'map-changed')!.status).toBe(MappingStatus.OVERRIDDEN);
      expect(mappingStore.find((m) => m.id === 'map-unrelated-needs-review')!.status).toBe(MappingStatus.NEEDS_REVIEW);
      expect(entStore.find((e) => e.versionId === 'ver-2026')).toBeUndefined();
    });

    it('respects carryEntitlements=false (carries zero entitlements for a new edition)', async () => {
      const impactMock = createImpactStoreMock();
      const auditLogs = { log: jest.fn().mockResolvedValue(undefined) };
      const draftVer = {
        id: 'ver-new-edition',
        frameworkId: 'fw-iso',
        version: '2030',
        name: 'ISO 2030 New Edition',
        status: FrameworkVersionStatus.DRAFT,
        framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' },
        references: [{ id: 'ref-e1', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Desc', normativeText: 'Text' }],
      };
      const prevActive = {
        id: 'ver-2022',
        frameworkId: 'fw-iso',
        version: '2022',
        status: FrameworkVersionStatus.ACTIVE,
        references: [{ id: 'ref-v1', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Desc', normativeText: 'Text' }],
      };

      const entCreateSpy = jest.fn();
      const prisma: any = {
        organization: { findFirst: jest.fn().mockResolvedValue({ id: 'org-alpha' }) },
        framework: { findFirst: jest.fn().mockResolvedValue({ id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' }) },
        frameworkVersion: {
          findUnique: jest.fn().mockResolvedValue(draftVer),
          findFirst: jest.fn().mockResolvedValue(prevActive),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({ ...draftVer, status: FrameworkVersionStatus.ACTIVE, supersedesVersionId: 'ver-2022', createdAt: new Date(), updatedAt: new Date(), _count: { references: 1 } }),
        },
        controlFrameworkMapping: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
        organizationFrameworkEntitlement: {
          findMany: jest.fn().mockResolvedValue([{ id: 'ent-1', organizationId: 'org-alpha', frameworkId: 'fw-iso', versionId: 'ver-2022', status: EntitlementStatus.ACTIVE, licenseId: 'lic-1' }]),
          create: entCreateSpy,
        },
        frameworkVersionPublishImpact: impactMock.delegate,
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
      await service.previewPublish('ver-new-edition', 'ISO27001', false);
      const res = await service.publishVersion('ISO27001', 'ver-new-edition', { carryEntitlements: false }, { operatorId: 'PLATFORM_OPERATOR' });

      expect(res.carriedEntitlementsCount).toBe(0);
      expect(entCreateSpy).not.toHaveBeenCalled();
    });

    it('3. resolves skipped unchanged mapping collisions by promoting unapproved target mapping so coverage does not silently drop', async () => {
      const impactMock = createImpactStoreMock();
      const auditLogs = { log: jest.fn().mockResolvedValue(undefined) };

      const prevActive = {
        id: 'ver-2022',
        frameworkId: 'fw-iso',
        version: '2022',
        status: FrameworkVersionStatus.ACTIVE,
        references: [
          { id: 'ref-a51-v1', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Desc', normativeText: 'Same' },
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
        ],
      };

      const mappingStore: any[] = [
        {
          id: 'map-old-approved',
          controlId: 'ctrl-1',
          frameworkReferenceId: 'ref-a51-v1',
          frameworkClauseId: null,
          status: MappingStatus.APPROVED,
          reviewedById: 'human-1',
          reviewedAt: new Date('2026-01-01T00:00:00Z'),
          control: {
            id: 'ctrl-1',
            name: 'Policy Control',
            description: 'Policies',
            category: 'Governance',
            organizationId: 'org-meridian',
            departmentId: null,
            projectId: null,
            evidenceAssociations: [{ evidence: { id: 'ev-1', title: 'Doc', fileName: 'doc.pdf', status: 'ACTIVE', scanStatus: 'CLEAN', deletedAt: null } }],
            approvalAssociations: [],
          },
          frameworkReference: { id: 'ref-a51-v1', identifier: 'A.5.1' },
        },
        {
          id: 'map-preexisting-suggested-on-new-ref',
          controlId: 'ctrl-1',
          frameworkReferenceId: 'ref-a51-v2',
          frameworkClauseId: null,
          status: MappingStatus.SUGGESTED,
          reviewedById: null,
          reviewedAt: null,
          control: {
            id: 'ctrl-1',
            name: 'Policy Control',
            description: 'Policies',
            category: 'Governance',
            organizationId: 'org-meridian',
            departmentId: null,
            projectId: null,
            evidenceAssociations: [{ evidence: { id: 'ev-1', title: 'Doc', fileName: 'doc.pdf', status: 'ACTIVE', scanStatus: 'CLEAN', deletedAt: null } }],
            approvalAssociations: [],
          },
          frameworkReference: { id: 'ref-a51-v2', identifier: 'A.5.1' },
        },
      ];

      const prisma: any = {
        organization: { findFirst: jest.fn().mockResolvedValue({ id: 'org-meridian' }) },
        framework: { findFirst: jest.fn().mockResolvedValue({ id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' }) },
        frameworkVersion: {
          findUnique: jest.fn().mockResolvedValue(draftVer),
          findFirst: jest.fn()
            .mockResolvedValueOnce(prevActive)
            .mockResolvedValueOnce(prevActive)
            .mockResolvedValueOnce({ ...draftVer, status: FrameworkVersionStatus.ACTIVE }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({ ...draftVer, status: FrameworkVersionStatus.ACTIVE, supersedesVersionId: 'ver-2022', createdAt: new Date(), updatedAt: new Date(), _count: { references: 1 } }),
        },
        frameworkReference: { findMany: jest.fn().mockResolvedValue(draftVer.references) },
        frameworkClause: { findMany: jest.fn().mockResolvedValue([]) },
        evidenceFrameworkReference: { findMany: jest.fn().mockResolvedValue([]) },
        approvalInstance: { findMany: jest.fn().mockResolvedValue([]) },
        auditCheckItem: { findMany: jest.fn().mockResolvedValue([]) },
        organizationFrameworkEntitlement: { findMany: jest.fn().mockResolvedValue([]) },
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
          update: jest.fn(async ({ where, data }: any) => {
            const m = mappingStore.find((x) => x.id === where.id)!;
            Object.assign(m, data);
            return m;
          }),
          updateMany: jest.fn(async ({ where, data }: any) => {
            const ids: string[] = where?.id?.in || (where?.id ? [where.id] : []);
            let count = 0;
            for (const m of mappingStore) {
              const idMatch = ids.length === 0 || ids.includes(m.id);
              const statusMatch =
                !where?.status ||
                (typeof where.status === 'string'
                  ? m.status === where.status
                  : where.status?.not
                    ? m.status !== where.status.not
                    : true);
              if (idMatch && statusMatch) {
                Object.assign(m, data);
                count++;
              }
            }
            return { count };
          }),
        },
        frameworkVersionPublishImpact: impactMock.delegate,
        $transaction: jest.fn(async (cb: any) => cb(prisma)),
      };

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

      await frameworksService.previewPublish('ver-2026', 'ISO27001');
      const pub = await frameworksService.publishVersion('ISO27001', 'ver-2026');
      expect(pub.repointedMappingsCount).toBe(1);

      const promoted = mappingStore.find((m) => m.id === 'map-preexisting-suggested-on-new-ref')!;
      expect(promoted.status).toBe(MappingStatus.APPROVED);
      expect(promoted.reviewedById).toBe('human-1');
      expect(new Date(promoted.reviewedAt).toISOString()).toBe('2026-01-01T00:00:00.000Z');

      const coverage = await coverageService.calculateCoverage(
        { userId: 'u-1', organizationId: 'org-meridian', role: Role.ADMIN },
        'ISO27001',
      );
      expect(coverage.summary.covered).toBe(1);
      expect(coverage.summary.coveragePercentage).toBe(100);
    });

    it('5. excludes NEEDS_REVIEW and accepts OVERRIDDEN via shared isEffectivelyApproved helper in FrameworkCoverageService', async () => {
      expect(isEffectivelyApproved(MappingStatus.APPROVED)).toBe(true);
      expect(isEffectivelyApproved(MappingStatus.OVERRIDDEN)).toBe(true);
      expect(isEffectivelyApproved(MappingStatus.NEEDS_REVIEW)).toBe(false);
      expect(isEffectivelyApproved(MappingStatus.SUGGESTED)).toBe(false);
      expect(isEffectivelyApproved(MappingStatus.REJECTED)).toBe(false);

      const mockPrismaCoverage: any = {
        framework: { findFirst: jest.fn().mockResolvedValue({ id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' }) },
        frameworkVersion: { findFirst: jest.fn().mockResolvedValue({ id: 'ver-2022', version: '2022', name: 'ISO 27001:2022', status: FrameworkVersionStatus.ACTIVE }) },
        frameworkReference: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'ref-a51', identifier: 'A.5.1', title: 'Policies', type: 'CLAUSE', normativeText: null },
            { id: 'ref-a52', identifier: 'A.5.2', title: 'Roles', type: 'CLAUSE', normativeText: null },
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
                id: 'ctrl-1', name: 'Policy Control', description: 'D', category: 'Gov', departmentId: null, projectId: null,
                evidenceAssociations: [{ evidence: { id: 'ev-1', title: 'Doc', fileName: 'doc.pdf', status: 'ACTIVE', scanStatus: 'CLEAN', deletedAt: null } }],
                approvalAssociations: [],
              },
            },
            {
              id: 'map-overridden',
              controlId: 'ctrl-2',
              frameworkReferenceId: 'ref-a52',
              frameworkClauseId: null,
              status: MappingStatus.OVERRIDDEN,
              control: {
                id: 'ctrl-2', name: 'Roles Control', description: 'D', category: 'Gov', departmentId: null, projectId: null,
                evidenceAssociations: [{ evidence: { id: 'ev-2', title: 'Doc2', fileName: 'doc2.pdf', status: 'ACTIVE', scanStatus: 'CLEAN', deletedAt: null } }],
                approvalAssociations: [],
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

      expect(coverage.summary.covered).toBe(1);
      expect(coverage.summary.partial).toBe(1);
      expect(coverage.references.find((r) => r.referenceId === 'ref-a51')!.status).toBe('PARTIAL');
      expect(coverage.references.find((r) => r.referenceId === 'ref-a52')!.status).toBe('COVERED');
    });
  });

  describe('5. Cross-Tenant Isolation for Mapping Review Queue', () => {
    it('never leaks Org B review-queue items to Org A and blocks cross-tenant resolution with NotFoundException', async () => {
      const orgBMappings = [
        {
          id: 'map-org-b-only',
          controlId: 'ctrl-org-b',
          frameworkReferenceId: 'ref-old-b',
          frameworkClauseId: null,
          status: MappingStatus.NEEDS_REVIEW,
          reviewReason: 'Reference text changed in ISO27001 v2026',
          reviewFlaggedAt: new Date('2026-12-01T10:00:00Z'),
          reviewedById: 'PLATFORM_OPERATOR',
          reviewedAt: new Date('2026-12-01T10:00:00Z'),
          createdAt: new Date('2026-01-01T00:00:00Z'),
          control: { id: 'ctrl-org-b', name: 'Org B Access Control', category: 'Access', organizationId: 'org-b' },
          frameworkClause: null,
          frameworkReference: {
            id: 'ref-old-b', identifier: 'A.5.15', title: 'Access Control',
            frameworkVersion: { id: 'ver-2022', version: '2022', framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' } },
          },
        },
      ];

      const prisma: any = {
        frameworkVersion: { findMany: jest.fn().mockResolvedValue([]) },
        controlFrameworkMapping: {
          findMany: jest.fn(async ({ where }: any) => orgBMappings.filter((m) => m.control.organizationId === where?.control?.organizationId)),
          findFirst: jest.fn(async ({ where }: any) => orgBMappings.find((m) => m.id === where.id && m.control.organizationId === where?.control?.organizationId) || null),
          update: jest.fn(),
        },
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          FrameworksService,
          { provide: PrismaService, useValue: prisma },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn().mockResolvedValue(undefined) } },
          { provide: AuditLogsService, useValue: { log: jest.fn() } },
          { provide: ResourceAuthorizationService, useValue: { getScopeWhereClause: jest.fn(async (ctx: any) => ({ organizationId: ctx.organizationId })) } },
        ],
      }).compile();

      const service = module.get(FrameworksService);
      expect(await service.getMappingReviewQueue({ userId: 'a', organizationId: 'org-a', role: Role.ADMIN }, { status: MappingStatus.NEEDS_REVIEW })).toHaveLength(0);
      expect(await service.getMappingReviewQueue({ userId: 'b', organizationId: 'org-b', role: Role.ADMIN }, { status: MappingStatus.NEEDS_REVIEW })).toHaveLength(1);
      await expect(service.resolveMappingReview({ userId: 'a', organizationId: 'org-a', role: Role.ADMIN }, 'map-org-b-only', { action: 'CONFIRM' })).rejects.toThrow(NotFoundException);
    });
  });

  describe('6. DocumentIntelligence Conversion Mapping Safeguards', () => {
    it('persists SUGGESTED when relying on AI fallback without explicit target, and APPROVED with reviewedById/reviewedAt when human confirms target', async () => {
      const upsertSpy = jest.fn(async ({ create }: any) => ({ id: 'map-di-1', ...create }));
      const mockPrisma: any = {
        extractedFinding: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'find-1',
            documentAnalysisId: 'ana-1',
            organizationId: 'org-1',
            reviewStatus: FindingReviewStatus.ACCEPTED,
            humanComment: null,
            aiConfidence: 'HIGH',
            aiSuggestedControlId: 'ctrl-1',
            aiSuggestedReferenceId: 'ref-a51',
            documentAnalysis: { evidenceId: 'ev-1' },
          }),
          update: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        control: { findFirst: jest.fn().mockResolvedValue({ id: 'ctrl-1', organizationId: 'org-1', deletedAt: null }) },
        frameworkReference: {
          findFirst: jest.fn().mockResolvedValue({ id: 'ref-a51', frameworkVersionId: 'ver-1', frameworkVersion: { frameworkId: 'fw-iso' } }),
        },
        controlFrameworkMapping: { upsert: upsertSpy },
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          DocumentIntelligenceService,
          { provide: PrismaService, useValue: mockPrisma },
          { provide: AuditLogsService, useValue: { log: jest.fn() } },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn() } },
          { provide: ResourceAuthorizationService, useValue: { getScopeWhereClause: jest.fn().mockResolvedValue({ organizationId: 'org-1' }) } },
          { provide: AnalysisQueueService, useValue: {} },
        ],
      }).compile();

      const diService = module.get(DocumentIntelligenceService);

      // 1. Omitting explicit controlId/frameworkReferenceId falls back to AI suggestion -> MUST be SUGGESTED with no reviewer stamp
      await diService.convertFindingToAction(
        { userId: 'user-1', organizationId: 'org-1', role: Role.ADMIN },
        'ana-1',
        'find-1',
        { conversionType: 'CONTROL_MAPPING' },
      );

      expect(upsertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            status: MappingStatus.SUGGESTED,
            reviewedById: null,
            reviewedAt: null,
          }),
        }),
      );

      upsertSpy.mockClear();

      // 2. Explicit human controlId + frameworkReferenceId -> APPROVED with reviewedById and reviewedAt
      await diService.convertFindingToAction(
        { userId: 'user-reviewer-99', organizationId: 'org-1', role: Role.ADMIN },
        'ana-1',
        'find-1',
        { conversionType: 'CONTROL_MAPPING', controlId: 'ctrl-1', frameworkReferenceId: 'ref-a51' },
      );

      expect(upsertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            status: MappingStatus.APPROVED,
            reviewedById: 'user-reviewer-99',
            reviewedAt: expect.any(Date),
          }),
        }),
      );
    });
  });

  describe('7. Operator-Only Dry Run previewPublish(versionId)', () => {
    it('returns per-organization repoint/flag/untouched counts without writing to mappings, versions, entitlements, or tenant audit logs', async () => {
      const auditLogs = { log: jest.fn() };
      const impactMock = createImpactStoreMock();

      const prevActive = {
        id: 'ver-2022',
        frameworkId: 'fw-iso',
        version: '2022',
        status: FrameworkVersionStatus.ACTIVE,
        references: [
          { id: 'ref-a51-v1', identifier: 'A.5.1', type: 'CLAUSE', title: 'Policies', description: 'Desc', normativeText: 'Same' },
          { id: 'ref-a81-v1', identifier: 'A.8.1', type: 'CLAUSE', title: 'Assets', description: 'Old', normativeText: 'Old' },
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
        ],
      };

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
            return [
              { id: 'm1', controlId: 'c1', frameworkReferenceId: 'ref-a51-v1', status: MappingStatus.APPROVED, control: { id: 'c1', organizationId: 'org-alpha' }, frameworkReference: { id: 'ref-a51-v1', identifier: 'A.5.1' } },
              { id: 'm2', controlId: 'c2', frameworkReferenceId: 'ref-a81-v1', status: MappingStatus.OVERRIDDEN, control: { id: 'c2', organizationId: 'org-beta' }, frameworkReference: { id: 'ref-a81-v1', identifier: 'A.8.1' } },
            ];
          }),
          update: jest.fn(),
          updateMany: jest.fn(),
        },
        organizationFrameworkEntitlement: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn() },
        frameworkVersionPublishImpact: impactMock.delegate,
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

      expect(preview.totals).toEqual({ repointCount: 1, flagCount: 1, untouchedCount: 0 });
      expect(preview.organizations).toEqual([
        { organizationId: 'org-alpha', repointCount: 1, flagCount: 0, untouchedCount: 0, carryEntitlementCount: 0 },
        { organizationId: 'org-beta', repointCount: 0, flagCount: 1, untouchedCount: 0, carryEntitlementCount: 0 },
      ]);
      expect(prisma.frameworkVersion.update).not.toHaveBeenCalled();
      expect(prisma.controlFrameworkMapping.updateMany).not.toHaveBeenCalled();
      expect(auditLogs.log).not.toHaveBeenCalled();
      expect(impactMock.store[0]).toEqual(
        expect.objectContaining({
          frameworkVersionId: 'ver-2026',
          status: 'PREVIEWED',
        }),
      );
      expect(impactMock.store[0].previewChecksum).toMatch(/^[a-f0-9]{64}$/);
    });

    it('Part A Closeout: refuses rollback on post-publish mapping changes unless force=true, protects renewed entitlements & REJECTED mappings, and enforces preview expiry + drift', async () => {
      const impactMock = createImpactStoreMock();
      const auditLogs = { log: jest.fn().mockResolvedValue(undefined) };
      const origReviewedAt = new Date('2026-02-14T12:00:00Z');
      const oldExpiry = new Date('2027-01-01T00:00:00Z');
      const renewedExpiry = new Date('2028-01-01T00:00:00Z');

      const versionsStore: any[] = [
        {
          id: 'ver-1',
          frameworkId: 'fw-iso',
          version: '2022',
          name: 'ISO 2022',
          status: FrameworkVersionStatus.ACTIVE,
          framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' },
          createdAt: new Date(),
          updatedAt: new Date(),
          supersedesVersionId: null,
          references: [
            { id: 'r1-a', identifier: 'A.5.1', type: 'CLAUSE', title: 'Same', description: 'D', normativeText: 'N' },
            { id: 'r1-b', identifier: 'A.5.2', type: 'CLAUSE', title: 'Same2', description: 'D2', normativeText: 'N2' },
            { id: 'r1-c', identifier: 'A.8.1', type: 'CLAUSE', title: 'Changed', description: 'Old', normativeText: 'Old' },
          ],
        },
        {
          id: 'ver-2',
          frameworkId: 'fw-iso',
          version: '2026',
          name: 'ISO 2026',
          status: FrameworkVersionStatus.DRAFT,
          framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 2026' },
          createdAt: new Date(),
          updatedAt: new Date(),
          supersedesVersionId: null,
          references: [
            { id: 'r2-a', identifier: 'A.5.1', type: 'CLAUSE', title: 'Same', description: 'D', normativeText: 'N' },
            { id: 'r2-b', identifier: 'A.5.2', type: 'CLAUSE', title: 'Same2', description: 'D2', normativeText: 'N2' },
            { id: 'r2-c', identifier: 'A.8.1', type: 'CLAUSE', title: 'Changed', description: 'New', normativeText: 'New' },
          ],
        },
      ];

      const mappingStore: any[] = [
        {
          id: 'm-repoint',
          controlId: 'c-1',
          frameworkReferenceId: 'r1-a',
          status: MappingStatus.APPROVED,
          reviewedById: 'reviewer-alice',
          reviewedAt: origReviewedAt,
          reviewReason: null,
          reviewFlaggedAt: null,
          updatedAt: new Date('2026-02-14T12:00:00Z'),
          control: { id: 'c-1', organizationId: 'org-1' },
          frameworkReference: { id: 'r1-a', identifier: 'A.5.1' },
        },
        {
          id: 'm-old-approved-for-rejected-target',
          controlId: 'c-2',
          frameworkReferenceId: 'r1-b',
          status: MappingStatus.APPROVED,
          reviewedById: 'reviewer-bob',
          reviewedAt: origReviewedAt,
          reviewReason: null,
          reviewFlaggedAt: null,
          updatedAt: new Date('2026-02-14T12:00:00Z'),
          control: { id: 'c-2', organizationId: 'org-1' },
          frameworkReference: { id: 'r1-b', identifier: 'A.5.2' },
        },
        {
          id: 'm-rejected-on-target',
          controlId: 'c-2',
          frameworkReferenceId: 'r2-b',
          status: MappingStatus.REJECTED,
          reviewedById: 'reviewer-carol',
          reviewedAt: origReviewedAt,
          reviewReason: 'Not applicable',
          reviewFlaggedAt: null,
          updatedAt: new Date('2026-02-14T12:00:00Z'),
          control: { id: 'c-2', organizationId: 'org-1' },
          frameworkReference: { id: 'r2-b', identifier: 'A.5.2' },
        },
        {
          id: 'm-flag',
          controlId: 'c-3',
          frameworkReferenceId: 'r1-c',
          status: MappingStatus.APPROVED,
          reviewedById: 'reviewer-alice',
          reviewedAt: origReviewedAt,
          reviewReason: null,
          reviewFlaggedAt: null,
          updatedAt: new Date('2026-02-14T12:00:00Z'),
          control: { id: 'c-3', organizationId: 'org-1' },
          frameworkReference: { id: 'r1-c', identifier: 'A.8.1' },
        },
      ];

      const entStore: any[] = [
        {
          id: 'ent-v1',
          organizationId: 'org-1',
          frameworkId: 'fw-iso',
          versionId: 'ver-1',
          licenseId: 'lic-1',
          status: EntitlementStatus.ACTIVE,
          expiresAt: oldExpiry,
          source: 'ARAV_CONTROL_PLANE',
          provenance: {},
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        },
      ];

      const prisma: any = {
        organization: { findFirst: jest.fn().mockResolvedValue({ id: 'org-1' }) },
        framework: { findFirst: jest.fn().mockResolvedValue({ id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' }) },
        frameworkVersion: {
          findUnique: jest.fn(async ({ where }: any) => versionsStore.find((v) => v.id === where.id) || null),
          findFirst: jest.fn(async ({ where }: any) => versionsStore.find((v) => v.frameworkId === where.frameworkId && v.status === where.status) || null),
          updateMany: jest.fn(async ({ where, data }: any) => {
            let count = 0;
            for (const v of versionsStore) {
              if (v.frameworkId === where.frameworkId && v.status === where.status) {
                Object.assign(v, data);
                count++;
              }
            }
            return { count };
          }),
          update: jest.fn(async ({ where, data }: any) => {
            const v = versionsStore.find((x) => x.id === where.id)!;
            Object.assign(v, data);
            return { ...v, _count: { references: v.references.length } };
          }),
        },
        controlFrameworkMapping: {
          findMany: jest.fn(async ({ where }: any) => {
            if (where?.frameworkReferenceId?.in) {
              return mappingStore.filter((m) => where.frameworkReferenceId.in.includes(m.frameworkReferenceId));
            }
            if (where?.id?.in) {
              return mappingStore.filter((m) => where.id.in.includes(m.id));
            }
            return [];
          }),
          updateMany: jest.fn(async ({ where, data }: any) => {
            const ids: string[] = where?.id?.in || (where?.id ? [where.id] : []);
            let count = 0;
            for (const m of mappingStore) {
              const idMatch = ids.length === 0 || ids.includes(m.id);
              const statusMatch =
                !where?.status ||
                (typeof where.status === 'string'
                  ? m.status === where.status
                  : where.status?.not
                    ? m.status !== where.status.not
                    : true);
              if (idMatch && statusMatch) {
                Object.assign(m, data);
                count++;
              }
            }
            return { count };
          }),
        },
        organizationFrameworkEntitlement: {
          findMany: jest.fn(async ({ where }: any) => {
            if (where?.id?.in) return entStore.filter((e) => where.id.in.includes(e.id));
            return entStore.filter(
              (e) =>
                e.frameworkId === where.frameworkId &&
                e.versionId === where.versionId &&
                (!where.status || e.status === where.status),
            );
          }),
          create: jest.fn(async ({ data }: any) => {
            const nowTs = new Date();
            const row = { id: `ent-carried-${entStore.length + 1}`, createdAt: nowTs, updatedAt: nowTs, ...data };
            entStore.push(row);
            return row;
          }),
          deleteMany: jest.fn(async ({ where }: any) => {
            const ids: string[] = where?.id?.in || [];
            let count = 0;
            for (let i = entStore.length - 1; i >= 0; i--) {
              if (ids.includes(entStore[i].id)) {
                entStore.splice(i, 1);
                count++;
              }
            }
            return { count };
          }),
        },
        frameworkVersionPublishImpact: impactMock.delegate,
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

      // 1. Expired preview (>24h) fails publishVersion
      await service.previewPublish('ver-2', 'ISO27001', true);
      impactMock.store[0].previewedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
      await expect(service.publishVersion('ISO27001', 'ver-2')).rejects.toThrow(/expired/i);

      // 2. Preview drift (mapping created/changed between preview & publish) fails publishVersion
      await service.previewPublish('ver-2', 'ISO27001', true);
      mappingStore.push({
        id: 'm-drift',
        controlId: 'c-99',
        frameworkReferenceId: 'r1-a',
        status: MappingStatus.APPROVED,
        reviewedById: 'reviewer-alice',
        reviewedAt: origReviewedAt,
        control: { id: 'c-99', organizationId: 'org-1' },
        frameworkReference: { id: 'r1-a', identifier: 'A.5.1' },
      });
      await expect(service.publishVersion('ISO27001', 'ver-2')).rejects.toThrow(/drifted|changed/i);

      // Remove synthetic drift & re-preview cleanly
      mappingStore.pop();
      await service.previewPublish('ver-2', 'ISO27001', true);
      await service.publishVersion('ISO27001', 'ver-2', { carryEntitlements: true }, { operatorId: 'PLATFORM_OPERATOR' });

      // Verify REJECTED target was NEVER overwritten and repoint preserved reviewedById/reviewedAt
      expect(mappingStore.find((m) => m.id === 'm-rejected-on-target')!.status).toBe(MappingStatus.REJECTED);
      const repointedRow = mappingStore.find((m) => m.id === 'm-repoint')!;
      expect(repointedRow.frameworkReferenceId).toBe('r2-a');
      expect(repointedRow.reviewedById).toBe('reviewer-alice');
      expect(new Date(repointedRow.reviewedAt).toISOString()).toBe(origReviewedAt.toISOString());

      // Simulate post-publish resolution of flag + newly created mapping on ver-2 + entitlement renewal
      mappingStore.find((m) => m.id === 'm-flag')!.status = MappingStatus.APPROVED;
      mappingStore.push({
        id: 'm-new-on-v2',
        controlId: 'c-new',
        frameworkReferenceId: 'r2-a',
        status: MappingStatus.APPROVED,
        createdAt: new Date(Date.now() + 5000),
      });
      const carried = entStore.find((e) => e.versionId === 'ver-2')!;
      carried.expiresAt = renewedExpiry;
      carried.updatedAt = new Date(Date.now() + 5000);

      // 3a. Rollback without force MUST refuse (409 ConflictException)
      await expect(service.rollbackPublish('ver-2', 'ISO27001')).rejects.toThrow(ConflictException);

      // 3a+3b+3c. Force rollback succeeds, reports affected counts, keeps renewed entitlement, keeps REJECTED untouched
      const forcedRb = await service.rollbackPublish('ver-2', 'ISO27001', { operatorId: 'PLATFORM_OPERATOR' }, { force: true });
      expect(forcedRb.forced).toBe(true);
      expect(forcedRb.postPublishChanges).toEqual({
        resolvedOrEditedMappingsCount: 1,
        newlyCreatedMappingsCount: 1,
        totalAffectedCount: 2,
      });
      expect(forcedRb.skippedRenewedEntitlementsCount).toBe(1);
      expect(forcedRb.revokedEntitlementsCount).toBe(0);
      expect(entStore.find((e) => e.id === carried.id)).toBeDefined();
      expect(mappingStore.find((m) => m.id === 'm-rejected-on-target')!.status).toBe(MappingStatus.REJECTED);
    });
  });

  describe('8. Finding Conversion Endpoint Guard & Audit Metadata', () => {
    it('enforces Roles decorator excluding EXTERNAL_AUDITOR and writes metadata-only CONTROL_MAPPING_APPROVED audit log with source=FINDING_CONVERSION', async () => {
      const rolesMeta: Role[] = Reflect.getMetadata('roles', DocumentIntelligenceController.prototype.convertFinding);
      expect(rolesMeta).toEqual([Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST]);
      expect(rolesMeta).not.toContain(Role.EXTERNAL_AUDITOR);

      const auditLogSpy = jest.fn().mockResolvedValue(undefined);
      const mockPrisma: any = {
        extractedFinding: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'find-9',
            documentAnalysisId: 'ana-9',
            organizationId: 'org-1',
            reviewStatus: FindingReviewStatus.ACCEPTED,
            humanComment: null,
            aiTitle: 'Sensitive Secret Title Should Not Leak',
            aiConfidence: 'HIGH',
            documentAnalysis: { evidenceId: 'ev-9' },
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        control: { findFirst: jest.fn().mockResolvedValue({ id: 'ctrl-9', organizationId: 'org-1', deletedAt: null }) },
        frameworkReference: {
          findFirst: jest.fn().mockResolvedValue({ id: 'ref-9', frameworkVersionId: 'ver-9', frameworkVersion: { frameworkId: 'fw-9' } }),
        },
        controlFrameworkMapping: { upsert: jest.fn().mockResolvedValue({ id: 'map-9', status: MappingStatus.APPROVED }) },
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          DocumentIntelligenceService,
          { provide: PrismaService, useValue: mockPrisma },
          { provide: AuditLogsService, useValue: { log: auditLogSpy } },
          { provide: FrameworkEntitlementsService, useValue: { assertEntitled: jest.fn() } },
          { provide: ResourceAuthorizationService, useValue: { getScopeWhereClause: jest.fn().mockResolvedValue({ organizationId: 'org-1' }) } },
          { provide: AnalysisQueueService, useValue: {} },
        ],
      }).compile();

      const diService = module.get(DocumentIntelligenceService);
      await expect(
        diService.convertFindingToAction(
          { userId: 'auditor-1', organizationId: 'org-1', role: Role.EXTERNAL_AUDITOR },
          'ana-9',
          'find-9',
          { conversionType: 'CONTROL_MAPPING', controlId: 'ctrl-9', frameworkReferenceId: 'ref-9' },
        ),
      ).rejects.toThrow(ForbiddenException);

      await diService.convertFindingToAction(
        { userId: 'analyst-9', organizationId: 'org-1', role: Role.ANALYST },
        'ana-9',
        'find-9',
        { conversionType: 'CONTROL_MAPPING', controlId: 'ctrl-9', frameworkReferenceId: 'ref-9' },
      );

      expect(auditLogSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'CONTROL_MAPPING_APPROVED',
          entityType: 'ControlFrameworkMapping',
          entityId: 'map-9',
          metadata: expect.objectContaining({
            source: 'FINDING_CONVERSION',
            reviewerId: 'analyst-9',
            status: MappingStatus.APPROVED,
            findingId: 'find-9',
          }),
        }),
      );
      expect(auditLogSpy.mock.calls[0][0].metadata.title).toBeUndefined();
    });
  });

  describe('8. B3 Publish Notification Delivery (FRAMEWORK_VERSION_PUBLISHED)', () => {
    it('notifies each affected organization admins after publishVersion commits with counts and review-queue link (no clause text)', async () => {
      const notifySpy = jest.fn().mockResolvedValue(undefined);
      let storedImpact: any = null;
      const v1Refs = [
        {
          id: 'ref-v1-same',
          identifier: 'A.5.1',
          title: 'Policies for information security',
          description: 'Sensitive confidential regulatory clause text v1',
          normativeText: 'Shall define policies.',
          type: FrameworkReferenceType.CONTROL,
        },
        {
          id: 'ref-v1-changed',
          identifier: 'A.5.2',
          title: 'Information security roles',
          description: 'Old clause text',
          normativeText: 'Old normative text',
          type: FrameworkReferenceType.CONTROL,
        },
      ];
      const v2Refs = [
        { ...v1Refs[0], id: 'ref-v2-same' },
        {
          id: 'ref-v2-changed',
          identifier: 'A.5.2',
          title: 'Information security roles',
          description: 'Sensitive new clause text should never be in notification',
          normativeText: 'New secret normative text',
          type: FrameworkReferenceType.CONTROL,
        },
      ];

      const txMock: any = {
        frameworkVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'ver-v2',
            frameworkId: 'fw-iso',
            version: '2026.2',
            status: FrameworkVersionStatus.DRAFT,
            framework: { id: 'fw-iso', code: FrameworkCode.ISO27001, name: 'ISO 27001' },
            references: v2Refs,
          }),
          findFirst: jest.fn().mockResolvedValue({
            id: 'ver-v1',
            frameworkId: 'fw-iso',
            version: '2022',
            status: FrameworkVersionStatus.ACTIVE,
            references: v1Refs,
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          update: jest.fn().mockResolvedValue({
            id: 'ver-v2',
            frameworkId: 'fw-iso',
            version: '2026.2',
            name: 'ISO 2026.2',
            status: FrameworkVersionStatus.ACTIVE,
            createdAt: new Date(),
            updatedAt: new Date(),
            _count: { references: 2 },
          }),
        },
        frameworkVersionPublishImpact: {
          findUnique: jest.fn().mockImplementation(async () => storedImpact),
          upsert: jest.fn().mockImplementation(async ({ create }: any) => {
            storedImpact = { ...create, previewedAt: new Date() };
            return storedImpact;
          }),
          deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
          update: jest.fn().mockResolvedValue({ id: 'imp-1', status: 'PUBLISHED' }),
        },
        controlFrameworkMapping: {
          findMany: jest.fn().mockImplementation(async ({ where }: any) => {
            const allRows = [
              {
                id: 'map-1',
                controlId: 'ctrl-1',
                frameworkReferenceId: 'ref-v1-same',
                frameworkReference: { id: 'ref-v1-same', identifier: 'A.5.1' },
                status: MappingStatus.APPROVED,
                reviewedById: 'u-1',
                reviewedAt: new Date(),
                reviewReason: null,
                reviewFlaggedAt: null,
                control: { id: 'ctrl-1', organizationId: 'org-notify-1' },
              },
              {
                id: 'map-2',
                controlId: 'ctrl-2',
                frameworkReferenceId: 'ref-v1-changed',
                frameworkReference: { id: 'ref-v1-changed', identifier: 'A.5.2' },
                status: MappingStatus.APPROVED,
                reviewedById: 'u-1',
                reviewedAt: new Date(),
                reviewReason: null,
                reviewFlaggedAt: null,
                control: { id: 'ctrl-2', organizationId: 'org-notify-1' },
              },
            ];
            if (where?.frameworkReferenceId?.in) {
              return allRows.filter((r) => where.frameworkReferenceId.in.includes(r.frameworkReferenceId));
            }
            return [];
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        organizationFrameworkEntitlement: {
          findMany: jest.fn().mockImplementation(async ({ where }: any) => {
            if (where?.versionId === 'ver-v1') {
              return [
                {
                  id: 'ent-1',
                  organizationId: 'org-notify-1',
                  frameworkId: 'fw-iso',
                  versionId: 'ver-v1',
                  status: EntitlementStatus.ACTIVE,
                  expiresAt: null,
                  licenseId: 'lic-1',
                },
              ];
            }
            return [];
          }),
          create: jest.fn().mockResolvedValue({
            id: 'ent-2',
            organizationId: 'org-notify-1',
            expiresAt: null,
            licenseId: 'lic-1',
            updatedAt: new Date(),
          }),
        },
      };

      const prismaMock: any = {
        framework: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'fw-iso',
            code: FrameworkCode.ISO27001,
            name: 'ISO 27001',
          }),
        },
        frameworkVersion: txMock.frameworkVersion,
        frameworkVersionPublishImpact: txMock.frameworkVersionPublishImpact,
        controlFrameworkMapping: txMock.controlFrameworkMapping,
        organizationFrameworkEntitlement: txMock.organizationFrameworkEntitlement,
        $transaction: jest.fn(async (fn: any) => fn(txMock)),
      };

      const service = new FrameworksService(
        prismaMock,
        {} as FrameworkEntitlementsService,
        { log: jest.fn().mockResolvedValue(undefined) } as any,
        undefined,
        { notify: notifySpy } as unknown as NotificationsService,
      );

      await service.previewPublish('ver-v2', FrameworkCode.ISO27001, true);
      await service.publishVersion(FrameworkCode.ISO27001, 'ver-v2', { carryEntitlements: true });

      expect(notifySpy).toHaveBeenCalledTimes(1);
      const callArg = notifySpy.mock.calls[0][0];
      expect(callArg.organizationId).toBe('org-notify-1');
      expect(callArg.type).toBe(NotificationType.FRAMEWORK_VERSION_PUBLISHED);
      expect(callArg.entityType).toBe('FrameworkVersion');
      expect(callArg.entityId).toBe('ver-v2');
      expect(callArg.message).toContain('1 mapping(s) carried forward');
      expect(callArg.message).toContain('1 mapping(s) flagged for review');
      expect(callArg.message).toContain('/frameworks?tab=review-queue');
      expect(callArg.message).not.toContain('Sensitive confidential');
      expect(callArg.message).not.toContain('Sensitive new clause text');
      expect(callArg.message).not.toContain('Shall define policies');
    });
  });
});
