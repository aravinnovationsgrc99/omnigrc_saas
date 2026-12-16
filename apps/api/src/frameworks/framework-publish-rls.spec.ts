import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import {
  EntitlementStatus,
  FrameworkCode,
  FrameworkReferenceType,
  FrameworkVersionStatus,
  MappingStatus,
  NotificationType,
  Role,
} from '@omnigrc/shared';
import { PrismaService } from '../prisma/prisma.service';
import { FrameworksService } from './frameworks.service';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { FrameworkCoverageService } from './framework-coverage.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ResourceAuthorizationService } from '../auth/resource-authorization.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ResendMailerService } from '../notifications/mailer/resend-mailer.service';
import { SlackNotifierService } from '../notifications/slack/slack-notifier.service';
import { TenantContext } from '../tenant/tenant.context';

describe('Real-DB Framework Publish, Carry-Forward, Collision, Rollback, RLS & Tenant Isolation Suite (C4)', () => {
  jest.setTimeout(30000);

  let prisma: PrismaService;
  let frameworksService: FrameworksService;
  let coverageService: FrameworkCoverageService;

  const ORG_A_ID = 'org-rls-publish-realdb-001';
  const ORG_B_ID = 'org-rls-publish-realdb-002';
  const USER_A_ID = 'user-rls-publish-realdb-001';
  const USER_B_ID = 'user-rls-publish-realdb-002';
  const FW_CODE = FrameworkCode.ISO27001;

  let fwId = '';
  let baselineActiveVerId: string | null = null;
  const createdVersionIds: string[] = [];
  const createdControlIds: string[] = [];

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PrismaService,
        FrameworksService,
        FrameworkEntitlementsService,
        FrameworkCoverageService,
        NotificationsService,
        { provide: ResendMailerService, useValue: { sendEmail: jest.fn().mockResolvedValue(false) } },
        { provide: SlackNotifierService, useValue: { sendSlackAlert: jest.fn().mockResolvedValue(false) } },
        { provide: AuditLogsService, useValue: { log: jest.fn().mockResolvedValue(undefined) } },
        {
          provide: ResourceAuthorizationService,
          useValue: {
            getScopeWhereClause: jest.fn(async (authCtx: { organizationId: string }) => ({
              organizationId: authCtx.organizationId,
            })),
          },
        },
      ],
    }).compile();

    prisma = module.get(PrismaService);
    frameworksService = module.get(FrameworksService);
    coverageService = module.get(FrameworkCoverageService);
    await prisma.$connect();

    await TenantContext.runSystemContext(async () => {
      const fw = await prisma.framework.upsert({
        where: { code: FW_CODE },
        update: {},
        create: { code: FW_CODE, name: 'ISO/IEC 27001:2022' },
      });
      fwId = fw.id;

      const existingActive = await prisma.frameworkVersion.findFirst({
        where: { frameworkId: fwId, status: FrameworkVersionStatus.ACTIVE },
        orderBy: { createdAt: 'desc' },
      });
      baselineActiveVerId = existingActive?.id || null;

      await prisma.organization.upsert({
        where: { id: ORG_A_ID },
        update: { name: 'RLS Test Org A' },
        create: { id: ORG_A_ID, name: 'RLS Test Org A' },
      });
      await prisma.organization.upsert({
        where: { id: ORG_B_ID },
        update: { name: 'RLS Test Org B' },
        create: { id: ORG_B_ID, name: 'RLS Test Org B' },
      });

      await prisma.user.upsert({
        where: { id: USER_A_ID },
        update: { organizationId: ORG_A_ID, role: Role.ADMIN, emailNotifications: false },
        create: {
          id: USER_A_ID,
          organizationId: ORG_A_ID,
          email: `rls-publish-a-${Date.now()}@omnigrc.local`,
          name: 'RLS Reviewer A',
          passwordHash: 'hash',
          role: Role.ADMIN,
          emailNotifications: false,
        },
      });
      await prisma.user.upsert({
        where: { id: USER_B_ID },
        update: { organizationId: ORG_B_ID, role: Role.ADMIN, emailNotifications: false },
        create: {
          id: USER_B_ID,
          organizationId: ORG_B_ID,
          email: `rls-publish-b-${Date.now()}@omnigrc.local`,
          name: 'RLS Reviewer B',
          passwordHash: 'hash',
          role: Role.ADMIN,
          emailNotifications: false,
        },
      });
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await TenantContext.runSystemContext(async () => {
      await prisma.notification.deleteMany({
        where: { organizationId: { in: [ORG_A_ID, ORG_B_ID] } },
      });
      if (createdControlIds.length > 0) {
        await prisma.controlEvidence.deleteMany({
          where: { controlId: { in: createdControlIds } },
        });
        await prisma.evidence.deleteMany({
          where: { organizationId: { in: [ORG_A_ID, ORG_B_ID] } },
        });
        await prisma.controlFrameworkMapping.deleteMany({
          where: { controlId: { in: createdControlIds } },
        });
        await prisma.control.deleteMany({
          where: { id: { in: createdControlIds } },
        });
      }
      await prisma.organizationFrameworkEntitlement.deleteMany({
        where: {
          OR: [
            { organizationId: { in: [ORG_A_ID, ORG_B_ID] } },
            ...(createdVersionIds.length > 0 ? [{ versionId: { in: createdVersionIds } }] : []),
          ],
        },
      });
      if (createdVersionIds.length > 0) {
        await prisma.frameworkVersionPublishImpact.deleteMany({
          where: { frameworkVersionId: { in: createdVersionIds } },
        });
        await prisma.frameworkReference.deleteMany({
          where: { frameworkVersionId: { in: createdVersionIds } },
        });
        await prisma.frameworkVersion.deleteMany({
          where: { id: { in: createdVersionIds } },
        });
      }
      if (baselineActiveVerId) {
        await prisma.frameworkVersion.updateMany({
          where: { id: baselineActiveVerId },
          data: { status: FrameworkVersionStatus.ACTIVE },
        });
      }
      await prisma.user.deleteMany({ where: { id: { in: [USER_A_ID, USER_B_ID] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [ORG_A_ID, ORG_B_ID] } } });
    });
    await prisma.$disconnect();
  });

  async function setupActiveAndDraftPair(prefix: string) {
    const suffix = `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
    return TenantContext.runSystemContext(async () => {
      await prisma.frameworkVersion.updateMany({
        where: { frameworkId: fwId, status: FrameworkVersionStatus.ACTIVE },
        data: { status: FrameworkVersionStatus.SUPERSEDED },
      });

      const v1 = await prisma.frameworkVersion.create({
        data: {
          frameworkId: fwId,
          version: `${suffix}-v1`,
          name: `V1 (${suffix})`,
          status: FrameworkVersionStatus.ACTIVE,
        },
      });
      const v2 = await prisma.frameworkVersion.create({
        data: {
          frameworkId: fwId,
          version: `${suffix}-v2`,
          name: `V2 (${suffix})`,
          status: FrameworkVersionStatus.DRAFT,
          supersedesVersionId: v1.id,
        },
      });
      createdVersionIds.push(v1.id, v2.id);

      await prisma.organizationFrameworkEntitlement.upsert({
        where: {
          organizationId_frameworkId_versionId: {
            organizationId: ORG_A_ID,
            frameworkId: fwId,
            versionId: v1.id,
          },
        },
        update: {
          status: EntitlementStatus.ACTIVE,
          licenseId: `lic-${suffix}`,
          expiresAt: new Date('2027-06-01T00:00:00.000Z'),
        },
        create: {
          organizationId: ORG_A_ID,
          frameworkId: fwId,
          versionId: v1.id,
          status: EntitlementStatus.ACTIVE,
          licenseId: `lic-${suffix}`,
          expiresAt: new Date('2027-06-01T00:00:00.000Z'),
        },
      });

      return { suffix, v1, v2 };
    });
  }

  it('rls-denial: blocks FrameworkVersionPublishImpact in TenantContext and denies omnigrc_app table access with FORCE RLS', async () => {
    const { v2 } = await setupActiveAndDraftPair('rls');
    await frameworksService.previewPublish(v2.id, FW_CODE, true);

    await TenantContext.run({ organizationId: ORG_A_ID }, async () => {
      await expect(prisma.frameworkVersionPublishImpact.findMany()).rejects.toThrow(
        ForbiddenException,
      );
    });

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE omnigrc_app`);
        return tx.$queryRawUnsafe(`SELECT id FROM "framework_version_publish_impacts"`);
      }),
    ).rejects.toThrow(/permission denied/i);

    const rlsRowsInTenantTx: Array<{
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      has_select: boolean;
    }> = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant', $1, true)`, ORG_A_ID);
      await tx.$executeRawUnsafe(`SET LOCAL ROW_SECURITY = ON`);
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
  });

  it('preview-drift: returns non-mutating counts and blocks publish if draft references drift after previewPublish', async () => {
    const { suffix, v1, v2 } = await setupActiveAndDraftPair('drift');
    await TenantContext.runSystemContext(async () => {
      await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v1.id,
          identifier: `DRIFT.${suffix}`,
          title: 'Initial Title',
          description: 'Desc v1',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Normative v1.',
        },
      });
      await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v2.id,
          identifier: `DRIFT.${suffix}`,
          title: 'Initial Title',
          description: 'Desc v2 initial',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Normative v2.',
        },
      });
    });

    const preview = await frameworksService.previewPublish(v2.id, FW_CODE, true);
    expect(preview.totals.repointCount).toBe(0);

    // Mutate v2 reference after preview
    await TenantContext.runSystemContext(async () => {
      await prisma.frameworkReference.updateMany({
        where: { frameworkVersionId: v2.id, identifier: `DRIFT.${suffix}` },
        data: { description: 'Mutated after preview' },
      });
    });

    await expect(
      frameworksService.publishVersion(FW_CODE, v2.id, { carryEntitlements: true }),
    ).rejects.toThrow(BadRequestException);
  });

  it('publish: promotes DRAFT -> ACTIVE, supersedes v1, and writes FRAMEWORK_VERSION_PUBLISHED notification without clause text', async () => {
    const { suffix, v1, v2 } = await setupActiveAndDraftPair('pub');
    const secretClauseText = `Confidential regulatory clause body ${suffix}`;

    await TenantContext.runSystemContext(async () => {
      const r1 = await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v1.id,
          identifier: `PUB.CHG.${suffix}`,
          title: 'Publish Changed Ref',
          description: 'Prior clause description',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Prior normative text',
        },
      });
      await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v2.id,
          identifier: `PUB.CHG.${suffix}`,
          title: 'Publish Changed Ref',
          description: secretClauseText,
          type: FrameworkReferenceType.CLAUSE,
          normativeText: secretClauseText,
        },
      });
      const ctrl = await prisma.control.create({
        data: {
          organizationId: ORG_A_ID,
          name: `PubCtrl-${suffix}`,
          description: 'Control desc',
          createdById: USER_A_ID,
        },
      });
      createdControlIds.push(ctrl.id);

      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: ctrl.id,
          frameworkReferenceId: r1.id,
          status: MappingStatus.APPROVED,
          reviewedById: USER_A_ID,
          reviewedAt: new Date(),
        },
      });
    });

    await frameworksService.previewPublish(v2.id, FW_CODE, true);
    const result = await frameworksService.publishVersion(FW_CODE, v2.id, {
      carryEntitlements: true,
    });
    expect(result.publishedVersion.status).toBe(FrameworkVersionStatus.ACTIVE);
    expect(result.supersededVersionId).toBe(v1.id);
    expect(result.flaggedMappingsCount).toBe(1);

    await TenantContext.runSystemContext(async () => {
      const superseded = await prisma.frameworkVersion.findUnique({ where: { id: v1.id } });
      expect(superseded?.status).toBe(FrameworkVersionStatus.SUPERSEDED);

      const notif = await prisma.notification.findFirst({
        where: {
          organizationId: ORG_A_ID,
          userId: USER_A_ID,
          type: NotificationType.FRAMEWORK_VERSION_PUBLISHED,
          entityId: v2.id,
        },
      });
      expect(notif).toBeDefined();
      expect(notif?.message).toContain('/frameworks?tab=review-queue');
      expect(notif?.message).toContain('0 mapping(s) carried forward, 1 mapping(s) flagged for review');
      expect(notif?.message).not.toContain(secretClauseText);
    });
  });

  it('carry-forward: repoints unchanged identifier mappings preserving APPROVED status, reviewedById, and reviewedAt', async () => {
    const { suffix, v1, v2 } = await setupActiveAndDraftPair('cf');
    const originalReviewedAt = new Date('2026-03-01T10:00:00.000Z');
    let r2SameId = '';
    let ctrlId = '';

    await TenantContext.runSystemContext(async () => {
      const r1 = await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v1.id,
          identifier: `CF.SAME.${suffix}`,
          title: 'Unchanged Ref',
          description: 'Desc',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Keep.',
        },
      });
      const r2 = await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v2.id,
          identifier: `CF.SAME.${suffix}`,
          title: 'Unchanged Ref',
          description: 'Desc',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Keep.',
        },
      });
      r2SameId = r2.id;

      const ctrl = await prisma.control.create({
        data: {
          organizationId: ORG_A_ID,
          name: `CFCtrl-${suffix}`,
          description: 'D',
          createdById: USER_A_ID,
        },
      });
      ctrlId = ctrl.id;
      createdControlIds.push(ctrl.id);

      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: ctrl.id,
          frameworkReferenceId: r1.id,
          status: MappingStatus.APPROVED,
          reviewedById: USER_A_ID,
          reviewedAt: originalReviewedAt,
        },
      });
    });

    await frameworksService.previewPublish(v2.id, FW_CODE, true);
    const res = await frameworksService.publishVersion(FW_CODE, v2.id, { carryEntitlements: true });
    expect(res.repointedMappingsCount).toBe(1);

    await TenantContext.runSystemContext(async () => {
      const repointed = await prisma.controlFrameworkMapping.findFirst({
        where: { controlId: ctrlId, frameworkReferenceId: r2SameId },
      });
      expect(repointed).toBeDefined();
      expect(repointed?.status).toBe(MappingStatus.APPROVED);
      expect(repointed?.reviewedById).toBe(USER_A_ID);
      expect(repointed?.reviewedAt?.toISOString()).toBe(originalReviewedAt.toISOString());
    });
  });

  it('collision: keeps existing REJECTED mapping on target untouched when source mapping collides', async () => {
    const { suffix, v1, v2 } = await setupActiveAndDraftPair('col');
    const reviewedAt = new Date('2026-03-01T10:00:00.000Z');
    let r2RejId = '';
    let ctrlId = '';

    await TenantContext.runSystemContext(async () => {
      const r1 = await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v1.id,
          identifier: `COL.REJ.${suffix}`,
          title: 'Collision Ref',
          description: 'Desc',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Same.',
        },
      });
      const r2 = await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v2.id,
          identifier: `COL.REJ.${suffix}`,
          title: 'Collision Ref',
          description: 'Desc',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Same.',
        },
      });
      r2RejId = r2.id;

      const ctrl = await prisma.control.create({
        data: {
          organizationId: ORG_A_ID,
          name: `ColCtrl-${suffix}`,
          description: 'D',
          createdById: USER_A_ID,
        },
      });
      ctrlId = ctrl.id;
      createdControlIds.push(ctrl.id);

      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: ctrl.id,
          frameworkReferenceId: r1.id,
          status: MappingStatus.APPROVED,
          reviewedById: USER_A_ID,
          reviewedAt,
        },
      });
      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: ctrl.id,
          frameworkReferenceId: r2.id,
          status: MappingStatus.REJECTED,
          reviewedById: USER_A_ID,
          reviewedAt,
        },
      });
    });

    await frameworksService.previewPublish(v2.id, FW_CODE, true);
    await frameworksService.publishVersion(FW_CODE, v2.id, { carryEntitlements: true });

    await TenantContext.runSystemContext(async () => {
      const targetRow = await prisma.controlFrameworkMapping.findFirst({
        where: { controlId: ctrlId, frameworkReferenceId: r2RejId },
      });
      expect(targetRow?.status).toBe(MappingStatus.REJECTED);
    });
  });

  it('rollback-refusal: refuses after post-publish mapping unless force=true, preserves renewed entitlements, and leaves new v2 mapping on DRAFT', async () => {
    const { suffix, v1, v2 } = await setupActiveAndDraftPair('rb');
    let r1ChangedId = '';
    let r2SameId = '';
    let ctrlChgId = '';
    let ctrlNewId = '';

    await TenantContext.runSystemContext(async () => {
      await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v1.id,
          identifier: `RB.SAME.${suffix}`,
          title: 'Unchanged Ref',
          description: 'Desc',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Same.',
        },
      });
      const r2Same = await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v2.id,
          identifier: `RB.SAME.${suffix}`,
          title: 'Unchanged Ref',
          description: 'Desc',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Same.',
        },
      });
      r2SameId = r2Same.id;

      const r1Chg = await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v1.id,
          identifier: `RB.CHG.${suffix}`,
          title: 'Changed Ref',
          description: 'Old',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Old.',
        },
      });
      r1ChangedId = r1Chg.id;
      await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v2.id,
          identifier: `RB.CHG.${suffix}`,
          title: 'Changed Ref',
          description: 'New',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'New.',
        },
      });

      const [c1, c2] = await Promise.all([
        prisma.control.create({
          data: { organizationId: ORG_A_ID, name: `RBCtrl1-${suffix}`, description: 'D', createdById: USER_A_ID },
        }),
        prisma.control.create({
          data: { organizationId: ORG_A_ID, name: `RBCtrl2-${suffix}`, description: 'D', createdById: USER_A_ID },
        }),
      ]);
      ctrlChgId = c1.id;
      ctrlNewId = c2.id;
      createdControlIds.push(c1.id, c2.id);

      await prisma.controlFrameworkMapping.create({
        data: {
          controlId: c1.id,
          frameworkReferenceId: r1ChangedId,
          status: MappingStatus.OVERRIDDEN,
          reviewedById: USER_A_ID,
          reviewedAt: new Date(),
        },
      });
    });

    await frameworksService.previewPublish(v2.id, FW_CODE, true);
    await frameworksService.publishVersion(FW_CODE, v2.id, { carryEntitlements: true });

    let postPublishNewMapId = '';
    await TenantContext.runSystemContext(async () => {
      // Renew carried entitlement so rollback preserves it
      await prisma.organizationFrameworkEntitlement.update({
        where: {
          organizationId_frameworkId_versionId: {
            organizationId: ORG_A_ID,
            frameworkId: fwId,
            versionId: v2.id,
          },
        },
        data: { expiresAt: new Date('2029-01-01T00:00:00.000Z') },
      });

      const created = await prisma.controlFrameworkMapping.create({
        data: {
          controlId: ctrlNewId,
          frameworkReferenceId: r2SameId,
          status: MappingStatus.APPROVED,
        },
      });
      postPublishNewMapId = created.id;
    });

    await expect(frameworksService.rollbackPublish(v2.id, FW_CODE)).rejects.toThrow(
      ConflictException,
    );

    const forced = await frameworksService.rollbackPublish(v2.id, FW_CODE, undefined, {
      force: true,
    });
    expect(forced.forced).toBe(true);
    expect(forced.postPublishChanges?.newlyCreatedMappingsCount).toBe(1);
    expect(forced.skippedRenewedEntitlementsCount).toBe(1);

    await TenantContext.runSystemContext(async () => {
      const v2After = await prisma.frameworkVersion.findUnique({ where: { id: v2.id } });
      expect(v2After?.status).toBe(FrameworkVersionStatus.DRAFT);

      const restoredChanged = await prisma.controlFrameworkMapping.findFirst({
        where: { controlId: ctrlChgId, frameworkReferenceId: r1ChangedId },
      });
      expect(restoredChanged?.status).toBe(MappingStatus.OVERRIDDEN);

      // Post-publish mapping created on v2 remains linked to v2's reference while v2 is DRAFT
      const postPubMap = await prisma.controlFrameworkMapping.findUnique({
        where: { id: postPublishNewMapId },
        include: { frameworkReference: { include: { frameworkVersion: true } } },
      });
      expect(postPubMap?.frameworkReferenceId).toBe(r2SameId);
      expect(postPubMap?.frameworkReference?.frameworkVersion?.status).toBe(
        FrameworkVersionStatus.DRAFT,
      );
    });
  });

  it('cross-tenant review queue: isolates getMappingReviewQueue and resolveMappingReview across organizations on real DB', async () => {
    const { suffix, v1, v2 } = await setupActiveAndDraftPair('xtq');
    let flaggedMappingId = '';

    await TenantContext.runSystemContext(async () => {
      await prisma.organizationFrameworkEntitlement.upsert({
        where: {
          organizationId_frameworkId_versionId: {
            organizationId: ORG_B_ID,
            frameworkId: fwId,
            versionId: v2.id,
          },
        },
        update: { status: EntitlementStatus.ACTIVE },
        create: {
          organizationId: ORG_B_ID,
          frameworkId: fwId,
          versionId: v2.id,
          status: EntitlementStatus.ACTIVE,
          expiresAt: new Date('2027-06-01T00:00:00.000Z'),
        },
      });

      const r1 = await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v1.id,
          identifier: `XTQ.${suffix}`,
          title: 'Review Ref',
          description: 'Old',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'Old.',
        },
      });
      await prisma.frameworkReference.create({
        data: {
          frameworkVersionId: v2.id,
          identifier: `XTQ.${suffix}`,
          title: 'Review Ref',
          description: 'New changed description',
          type: FrameworkReferenceType.CLAUSE,
          normativeText: 'New.',
        },
      });

      const ctrlA = await prisma.control.create({
        data: {
          organizationId: ORG_A_ID,
          name: `XTQ-CtrlA-${suffix}`,
          description: 'Org A control',
          createdById: USER_A_ID,
        },
      });
      createdControlIds.push(ctrlA.id);

      const m = await prisma.controlFrameworkMapping.create({
        data: {
          controlId: ctrlA.id,
          frameworkReferenceId: r1.id,
          status: MappingStatus.APPROVED,
          reviewedById: USER_A_ID,
          reviewedAt: new Date(),
        },
      });
      flaggedMappingId = m.id;
    });

    await frameworksService.previewPublish(v2.id, FW_CODE, true);
    await frameworksService.publishVersion(FW_CODE, v2.id, { carryEntitlements: true });

    const queueA = await TenantContext.run({ organizationId: ORG_A_ID }, () =>
      frameworksService.getMappingReviewQueue(
        { organizationId: ORG_A_ID, userId: USER_A_ID, role: Role.ADMIN },
        { frameworkIdOrCode: FW_CODE },
      ),
    );
    expect(queueA.some((item) => item.id === flaggedMappingId)).toBe(true);

    const queueB = await TenantContext.run({ organizationId: ORG_B_ID }, () =>
      frameworksService.getMappingReviewQueue(
        { organizationId: ORG_B_ID, userId: USER_B_ID, role: Role.ADMIN },
        { frameworkIdOrCode: FW_CODE },
      ),
    );
    expect(queueB.some((item) => item.id === flaggedMappingId)).toBe(false);

    await expect(
      TenantContext.run({ organizationId: ORG_B_ID }, () =>
        frameworksService.resolveMappingReview(
          { organizationId: ORG_B_ID, userId: USER_B_ID, role: Role.ADMIN },
          flaggedMappingId,
          { action: 'CONFIRM', note: 'Cross-tenant hijack attempt' },
        ),
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('coverage after publish: counts carried-forward APPROVED reference as COVERED and flagged NEEDS_REVIEW reference as NOT_COVERED on v2', async () => {
    const { suffix, v1, v2 } = await setupActiveAndDraftPair('cov');

    await TenantContext.runSystemContext(async () => {
      const [r1Same, r1Chg] = await Promise.all([
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: v1.id,
            identifier: `COV.SAME.${suffix}`,
            title: 'Covered Unchanged',
            description: 'Same text',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'Same norm.',
          },
        }),
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: v1.id,
            identifier: `COV.CHG.${suffix}`,
            title: 'Changed Needs Review',
            description: 'Old desc',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'Old norm.',
          },
        }),
      ]);

      await Promise.all([
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: v2.id,
            identifier: `COV.SAME.${suffix}`,
            title: 'Covered Unchanged',
            description: 'Same text',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'Same norm.',
          },
        }),
        prisma.frameworkReference.create({
          data: {
            frameworkVersionId: v2.id,
            identifier: `COV.CHG.${suffix}`,
            title: 'Changed Needs Review',
            description: 'New modified desc',
            type: FrameworkReferenceType.CLAUSE,
            normativeText: 'New norm.',
          },
        }),
      ]);

      const [cSame, cChg] = await Promise.all([
        prisma.control.create({
          data: {
            organizationId: ORG_A_ID,
            name: `CovSame-${suffix}`,
            description: 'D',
            createdById: USER_A_ID,
          },
        }),
        prisma.control.create({
          data: {
            organizationId: ORG_A_ID,
            name: `CovChg-${suffix}`,
            description: 'D',
            createdById: USER_A_ID,
          },
        }),
      ]);
      createdControlIds.push(cSame.id, cChg.id);

      const ev = await prisma.evidence.create({
        data: {
          organizationId: ORG_A_ID,
          title: `Clean Evidence ${suffix}`,
          fileName: `ev-${suffix}.pdf`,
          fileSize: 1024,
          mimeType: 'application/pdf',
          storageKey: `test/ev-${suffix}.pdf`,
          status: 'ACTIVE',
          scanStatus: 'CLEAN',
          uploadedById: USER_A_ID,
        },
      });
      await prisma.controlEvidence.create({
        data: {
          organizationId: ORG_A_ID,
          controlId: cSame.id,
          evidenceId: ev.id,
        },
      });

      await Promise.all([
        prisma.controlFrameworkMapping.create({
          data: {
            controlId: cSame.id,
            frameworkReferenceId: r1Same.id,
            status: MappingStatus.APPROVED,
            reviewedById: USER_A_ID,
            reviewedAt: new Date(),
          },
        }),
        prisma.controlFrameworkMapping.create({
          data: {
            controlId: cChg.id,
            frameworkReferenceId: r1Chg.id,
            status: MappingStatus.APPROVED,
            reviewedById: USER_A_ID,
            reviewedAt: new Date(),
          },
        }),
      ]);
    });

    await frameworksService.previewPublish(v2.id, FW_CODE, true);
    await frameworksService.publishVersion(FW_CODE, v2.id, { carryEntitlements: true });

    const coverage = await TenantContext.run({ organizationId: ORG_A_ID }, () =>
      coverageService.calculateCoverage(
        { organizationId: ORG_A_ID, userId: USER_A_ID, role: Role.ADMIN },
        FW_CODE,
        { versionId: v2.id },
      ),
    );

    const sameItem = coverage.references.find((r) => r.code === `COV.SAME.${suffix}`);
    const chgItem = coverage.references.find((r) => r.code === `COV.CHG.${suffix}`);
    expect(sameItem?.status).toBe('COVERED');
    expect(chgItem?.status).toBe('NOT_COVERED');
    expect(coverage.summary.covered).toBe(1);
    expect(coverage.summary.notCovered).toBe(1);
    expect(coverage.summary.coveragePercentage).toBe(50);
  });
});
