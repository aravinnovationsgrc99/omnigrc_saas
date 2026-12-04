import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  FrameworkCode,
  FrameworkVersionStatus,
  FrameworkReferenceType,
  EntitlementStatus,
  MappingStatus,
  Role,
} from '@omnigrc/shared';
import { PrismaService } from '../prisma/prisma.service';
import { FrameworksService } from './frameworks.service';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ResourceAuthorizationService } from '../auth/resource-authorization.service';
import { TenantContext } from '../tenant/tenant.context';

describe('Publish-Impact PostgreSQL RLS & Real-DB Publish/Rollback Security Suite', () => {
  jest.setTimeout(30000);

  let prisma: PrismaService;
  let frameworksService: FrameworksService;

  const ORG_ID = 'org-rls-publish-realdb-001';
  const USER_ID = 'user-rls-publish-realdb-001';
  const FW_CODE = FrameworkCode.ISO27001;

  let fwId = '';
  let prevActiveVerId = '';
  let draftVerId = '';
  let controlIds: string[] = [];

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PrismaService,
        FrameworksService,
        FrameworkEntitlementsService,
        { provide: AuditLogsService, useValue: { log: jest.fn().mockResolvedValue(undefined) } },
        {
          provide: ResourceAuthorizationService,
          useValue: { getScopeWhereClause: jest.fn(async () => ({ organizationId: ORG_ID })) },
        },
      ],
    }).compile();

    prisma = module.get(PrismaService);
    frameworksService = module.get(FrameworksService);
    await prisma.$connect();

    await TenantContext.runSystemContext(async () => {
      const fw = await prisma.framework.upsert({
        where: { code: FW_CODE },
        update: {},
        create: { code: FW_CODE, name: 'ISO/IEC 27001:2022' },
      });
      fwId = fw.id;

      await prisma.organization.upsert({
        where: { id: ORG_ID },
        update: { name: 'RLS Test Org' },
        create: { id: ORG_ID, name: 'RLS Test Org' },
      });

      await prisma.user.upsert({
        where: { id: USER_ID },
        update: { organizationId: ORG_ID, role: Role.ADMIN },
        create: {
          id: USER_ID,
          organizationId: ORG_ID,
          email: `rls-publish-${Date.now()}@omnigrc.local`,
          name: 'RLS Reviewer',
          passwordHash: 'hash',
          role: Role.ADMIN,
        },
      });
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await TenantContext.runSystemContext(async () => {
      if (controlIds.length > 0) {
        await prisma.controlFrameworkMapping.deleteMany({
          where: { controlId: { in: controlIds } },
        });
        await prisma.control.deleteMany({
          where: { id: { in: controlIds } },
        });
      }
      await prisma.organizationFrameworkEntitlement.deleteMany({
        where: { organizationId: ORG_ID },
      });
      if (draftVerId) {
        await prisma.frameworkVersionPublishImpact.deleteMany({
          where: { frameworkVersionId: draftVerId },
        });
        await prisma.frameworkVersion.deleteMany({
          where: { id: { in: [draftVerId, prevActiveVerId].filter(Boolean) } },
        });
      }
      await prisma.user.deleteMany({ where: { id: USER_ID } });
      await prisma.organization.deleteMany({ where: { id: ORG_ID } });
    });
    await prisma.$disconnect();
  });

  it('denies FrameworkVersionPublishImpact reads/writes in TenantContext via Prisma middleware AND PostgreSQL RLS/grants, while enforcing real-DB publish + rollback rules', async () => {
    const suffix = crypto.randomBytes(4).toString('hex');
    let v1RefSameId = '';
    let v2RefSameId = '';
    let v1RefRejectedPairId = '';
    let v2RefRejectedPairId = '';
    let v1RefChangedId = '';
    let v2RefChangedId = '';
    const originalReviewedAt = new Date('2026-03-01T10:00:00.000Z');

    await TenantContext.runSystemContext(async () => {
      // Ensure baseline active version for test
      const existingActive = await prisma.frameworkVersion.findFirst({
        where: { frameworkId: fwId, status: FrameworkVersionStatus.ACTIVE },
      });
      if (!existingActive) {
        const v1 = await prisma.frameworkVersion.create({
          data: {
            frameworkId: fwId,
            version: `rls-v1-${suffix}`,
            name: 'V1 Active',
            status: FrameworkVersionStatus.ACTIVE,
          },
        });
        prevActiveVerId = v1.id;
      } else {
        prevActiveVerId = existingActive.id;
      }

      const [r1Same, r1Rej, r1Chg] = await Promise.all([
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: prevActiveVerId,
            identifier: `RLS.SAME.${suffix}`,
            title: 'Unchanged Ref',
            description: 'Desc',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'Keep.',
          },
        }),
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: prevActiveVerId,
            identifier: `RLS.REJ.${suffix}`,
            title: 'Rejected Pair Ref',
            description: 'Desc',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'Same.',
          },
        }),
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: prevActiveVerId,
            identifier: `RLS.CHG.${suffix}`,
            title: 'Changed Ref',
            description: 'Old Desc',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'Old.',
          },
        }),
      ]);
      v1RefSameId = r1Same.id;
      v1RefRejectedPairId = r1Rej.id;
      v1RefChangedId = r1Chg.id;

      const v2 = await prisma.frameworkVersion.create({
        data: {
          frameworkId: fwId,
          version: `rls-v2-${suffix}`,
          name: 'V2 Draft',
          status: FrameworkVersionStatus.DRAFT,
        },
      });
      draftVerId = v2.id;

      const [r2Same, r2Rej, r2Chg] = await Promise.all([
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: draftVerId,
            identifier: `RLS.SAME.${suffix}`,
            title: 'Unchanged Ref',
            description: 'Desc',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'Keep.',
          },
        }),
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: draftVerId,
            identifier: `RLS.REJ.${suffix}`,
            title: 'Rejected Pair Ref',
            description: 'Desc',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'Same.',
          },
        }),
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: draftVerId,
            identifier: `RLS.CHG.${suffix}`,
            title: 'Changed Ref',
            description: 'New Desc',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'New!',
          },
        }),
      ]);
      v2RefSameId = r2Same.id;
      v2RefRejectedPairId = r2Rej.id;
      v2RefChangedId = r2Chg.id;

      const [c1, c2, c3] = await Promise.all([
        prisma.control.create({ data: { organizationId: ORG_ID, name: `Ctrl1-${suffix}`, description: 'D', createdById: USER_ID } }),
        prisma.control.create({ data: { organizationId: ORG_ID, name: `Ctrl2-${suffix}`, description: 'D', createdById: USER_ID } }),
        prisma.control.create({ data: { organizationId: ORG_ID, name: `Ctrl3-${suffix}`, description: 'D', createdById: USER_ID } }),
      ]);
      controlIds = [c1.id, c2.id, c3.id];

      // Repoint + preserve reviewedById/reviewedAt
      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: c1.id,
          frameworkReferenceId: v1RefSameId,
          status: MappingStatus.APPROVED,
          reviewedById: USER_ID,
          reviewedAt: originalReviewedAt,
        },
      });
      // Colliding REJECTED mapping on target MUST stay REJECTED
      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: c2.id,
          frameworkReferenceId: v1RefRejectedPairId,
          status: MappingStatus.APPROVED,
          reviewedById: USER_ID,
          reviewedAt: originalReviewedAt,
        },
      });
      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: c2.id,
          frameworkReferenceId: v2RefRejectedPairId,
          status: MappingStatus.REJECTED,
          reviewedById: USER_ID,
          reviewedAt: originalReviewedAt,
        },
      });
      // Changed ref -> gets flagged NEEDS_REVIEW
      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: c3.id,
          frameworkReferenceId: v1RefChangedId,
          status: MappingStatus.OVERRIDDEN,
          reviewedById: USER_ID,
          reviewedAt: originalReviewedAt,
        },
      });

      // Entitle org on v1
      await prisma.organizationFrameworkEntitlement.upsert({
        where: {
          organizationId_frameworkId_versionId: {
            organizationId: ORG_ID,
            frameworkId: fwId,
            versionId: prevActiveVerId,
          },
        },
        update: { status: EntitlementStatus.ACTIVE, licenseId: `lic-${suffix}` },
        create: {
          organizationId: ORG_ID,
          frameworkId: fwId,
          versionId: prevActiveVerId,
          status: EntitlementStatus.ACTIVE,
          licenseId: `lic-${suffix}`,
          expiresAt: new Date('2027-01-01T00:00:00.000Z'),
        },
      });
    });

    // 1. Preview & verify Item 6 RLS/Prisma denial in TenantContext
    await frameworksService.previewPublish(draftVerId, FW_CODE, true);

    await TenantContext.run({ organizationId: ORG_ID }, async () => {
      await expect(prisma.frameworkVersionPublishImpact.findMany()).rejects.toThrow(ForbiddenException);
    });

    // 2. Verify PostgreSQL-level permission denial for omnigrc_app AND FORCE RLS under app.current_tenant
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE omnigrc_app`);
        return tx.$queryRawUnsafe(`SELECT id FROM "framework_version_publish_impacts"`);
      }),
    ).rejects.toThrow(/permission denied/i);

    const rlsRowsInTenantTx: Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean; has_select: boolean }> =
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant', $1, true)`, ORG_ID);
        await tx.$executeRawUnsafe(`SET LOCAL ROW_SECURITY = ON`);
        // Non-superuser check: verify pg_class.relforcerowsecurity & pg_policies exist and omnigrc_app has 0 privileges
        return tx.$queryRawUnsafe(
          `SELECT c.relrowsecurity, c.relforcerowsecurity,
                  has_table_privilege('omnigrc_app', 'public.framework_version_publish_impacts', 'SELECT') AS has_select
           FROM pg_class c WHERE c.relname = 'framework_version_publish_impacts'`,
        ) as any;
      });
    expect(rlsRowsInTenantTx[0]).toEqual({
      relrowsecurity: true,
      relforcerowsecurity: true,
      has_select: false,
    });

    // 3. Publish and verify reviewer lineage preserved + REJECTED target untouched
    await frameworksService.publishVersion(FW_CODE, draftVerId, { carryEntitlements: true });

    await TenantContext.runSystemContext(async () => {
      const repointed = await prisma.controlFrameworkMapping.findFirst({
        where: { controlId: controlIds[0], frameworkReferenceId: v2RefSameId },
      });
      expect(repointed?.status).toBe(MappingStatus.APPROVED);
      expect(repointed?.reviewedById).toBe(USER_ID);
      expect(repointed?.reviewedAt?.toISOString()).toBe(originalReviewedAt.toISOString());

      const rejectedTarget = await prisma.controlFrameworkMapping.findFirst({
        where: { controlId: controlIds[1], frameworkReferenceId: v2RefRejectedPairId },
      });
      expect(rejectedTarget?.status).toBe(MappingStatus.REJECTED);

      // Renew carried entitlement so rollback rule 3b preserves it
      await prisma.organizationFrameworkEntitlement.update({
        where: {
          organizationId_frameworkId_versionId: {
            organizationId: ORG_ID,
            frameworkId: fwId,
            versionId: draftVerId,
          },
        },
        data: { expiresAt: new Date('2029-01-01T00:00:00.000Z') },
      });

      // Add post-publish mapping on v2 so rollback without force refuses cleanly (rule 3a)
      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: controlIds[2],
          frameworkReferenceId: v2RefSameId,
          status: MappingStatus.APPROVED,
        },
      });
    });

    await expect(frameworksService.rollbackPublish(draftVerId, FW_CODE)).rejects.toThrow(/Rollback refused/i);

    const forcedRollback = await frameworksService.rollbackPublish(draftVerId, FW_CODE, undefined, { force: true });
    expect(forcedRollback.forced).toBe(true);
    expect(forcedRollback.postPublishChanges?.newlyCreatedMappingsCount).toBe(1);
    expect(forcedRollback.skippedRenewedEntitlementsCount).toBe(1);

    await TenantContext.runSystemContext(async () => {
      const restoredChanged = await prisma.controlFrameworkMapping.findFirst({
        where: { controlId: controlIds[2], frameworkReferenceId: v1RefChangedId },
      });
      expect(restoredChanged?.status).toBe(MappingStatus.OVERRIDDEN);

      const untouchedRejected = await prisma.controlFrameworkMapping.findFirst({
        where: { controlId: controlIds[1], frameworkReferenceId: v2RefRejectedPairId },
      });
      expect(untouchedRejected?.status).toBe(MappingStatus.REJECTED);
    });
  });
});
