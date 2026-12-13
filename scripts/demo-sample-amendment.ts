/**
 * Operator-only Demo Utility: Sample Framework Amendment Publish & Rollback (B4)
 *
 * Refuses to execute in NODE_ENV=production.
 * Never invents regulatory text: clones the currently ACTIVE ISO27001 version's
 * references, changes 1 reference description to "Sample amendment text (demo)",
 * removes 1 reference, runs previewPublish + publishVersion, and logs review-queue
 * counts before/after. With --rollback, executes rollbackPublish cleanly.
 *
 * Usage (Windows PowerShell):
 *   npx --prefix apps/api ts-node -P apps/api/tsconfig.json scripts/demo-sample-amendment.ts
 *   npx --prefix apps/api ts-node -P apps/api/tsconfig.json scripts/demo-sample-amendment.ts --rollback
 */
import 'reflect-metadata';
import {
  FrameworkCode,
  FrameworkVersionStatus,
  FrameworkReferenceType,
  MappingStatus,
} from '@omnigrc/shared';
import { PrismaService } from '../apps/api/src/prisma/prisma.service';
import { FrameworksService } from '../apps/api/src/frameworks/frameworks.service';
import { FrameworkEntitlementsService } from '../apps/api/src/frameworks/framework-entitlements.service';
import { TenantContext } from '../apps/api/src/tenant/tenant.context';

const DEMO_VERSION_STRING = '2022-demo-amendment';
const DEMO_VERSION_NAME = 'Sample amendment (demo)';
const DEMO_AMENDMENT_TEXT = 'Sample amendment text (demo)';

async function getReviewQueueSummary(prisma: PrismaService) {
  return TenantContext.runSystemContext(async () => {
    const totalFlagged = await prisma.controlFrameworkMapping.count({
      where: { status: MappingStatus.NEEDS_REVIEW },
    });
    const byOrgRows = await prisma.controlFrameworkMapping.findMany({
      where: { status: MappingStatus.NEEDS_REVIEW },
      select: {
        reviewReason: true,
        control: { select: { organizationId: true } },
      },
    });
    const perOrg: Record<string, number> = {};
    for (const row of byOrgRows) {
      const orgId = row.control?.organizationId || 'unknown';
      perOrg[orgId] = (perOrg[orgId] || 0) + 1;
    }
    return { totalFlagged, perOrg };
  });
}

async function main() {
  if (
    process.env.NODE_ENV === 'production' &&
    !(process.env.ALLOW_DEMO_AMENDMENT === 'true' && process.env.FRAMEWORK_OPERATOR_ROUTES_ENABLED === 'true')
  ) {
    console.error(
      'REFUSED: demo-sample-amendment.ts cannot run when NODE_ENV=production unless ALLOW_DEMO_AMENDMENT=true and FRAMEWORK_OPERATOR_ROUTES_ENABLED=true.',
    );
    process.exit(1);
  }

  const isRollback = process.argv.includes('--rollback');
  const isForce = process.argv.includes('--force');

  const prisma = new PrismaService();
  await prisma.$connect();

  const entitlements = new FrameworkEntitlementsService(prisma);
  const frameworksService = new FrameworksService(prisma, entitlements);
  const operatorMeta = { operatorId: 'PLATFORM_OPERATOR', operatorRole: 'SCRIPT_DEMO' };

  try {
    console.log(
      `[demo-sample-amendment] Mode: ${isRollback ? 'ROLLBACK' : 'PUBLISH'} | NODE_ENV=${process.env.NODE_ENV || 'unset'}`,
    );

    const beforeQueue = await getReviewQueueSummary(prisma);
    console.log('[BEFORE] Review queue counts (NEEDS_REVIEW):', JSON.stringify(beforeQueue));

    if (isRollback) {
      const activeDemo = await TenantContext.runSystemContext(async () => {
        const fw = await prisma.framework.findUnique({
          where: { code: FrameworkCode.ISO27001 },
          select: { id: true },
        });
        if (!fw) throw new Error('ISO27001 framework not found.');
        return prisma.frameworkVersion.findFirst({
          where: {
            frameworkId: fw.id,
            version: DEMO_VERSION_STRING,
            status: FrameworkVersionStatus.ACTIVE,
          },
        });
      });

      if (!activeDemo) {
        throw new Error(
          `No ACTIVE "${DEMO_VERSION_NAME}" (${DEMO_VERSION_STRING}) version found for ISO27001 to roll back.`,
        );
      }

      const rbResult = await frameworksService.rollbackPublish(
        activeDemo.id,
        FrameworkCode.ISO27001,
        operatorMeta,
        { force: isForce },
      );
      console.log('[ROLLBACK RESULT]:', JSON.stringify(rbResult, null, 2));

      const afterQueue = await getReviewQueueSummary(prisma);
      console.log('[AFTER ROLLBACK] Review queue counts (NEEDS_REVIEW):', JSON.stringify(afterQueue));
      return;
    }

    // PUBLISH mode
    const { activeVersion, mappedRefIds } = await TenantContext.runSystemContext(async () => {
      const fw = await prisma.framework.findUnique({
        where: { code: FrameworkCode.ISO27001 },
        select: { id: true },
      });
      if (!fw) {
        throw new Error('ISO27001 framework not found. Run prisma db seed first.');
      }

      // Clean up previous rolled-back/stale DRAFT demo version if present so script is repeatable
      const staleDraft = await prisma.frameworkVersion.findFirst({
        where: {
          frameworkId: fw.id,
          version: DEMO_VERSION_STRING,
          status: FrameworkVersionStatus.DRAFT,
        },
      });
      if (staleDraft) {
        await prisma.frameworkVersionPublishImpact.deleteMany({
          where: { frameworkVersionId: staleDraft.id },
        });
        await prisma.frameworkVersion.delete({ where: { id: staleDraft.id } });
      }

      const active = await prisma.frameworkVersion.findFirst({
        where: { frameworkId: fw.id, status: FrameworkVersionStatus.ACTIVE },
        include: {
          references: { orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }] },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!active || active.references.length < 2) {
        throw new Error(
          'Active ISO27001 version must have at least 2 FrameworkReference rows (run migrate-framework-references.ts after seed.ts).',
        );
      }

      const existingMappings = await prisma.controlFrameworkMapping.findMany({
        where: {
          frameworkReferenceId: { in: active.references.map((r) => r.id) },
          status: { in: [MappingStatus.APPROVED, MappingStatus.OVERRIDDEN, MappingStatus.SUGGESTED] },
        },
        select: { frameworkReferenceId: true },
      });
      const mappedSet = new Set(
        existingMappings.map((m) => m.frameworkReferenceId).filter((id): id is string => Boolean(id)),
      );

      return { activeVersion: active, mappedRefIds: mappedSet };
    });

    const refs = activeVersion.references;
    const mappedRefs = refs.filter((r) => mappedRefIds.has(r.id));
    const changedTarget = mappedRefs[0] || refs[0];
    const removedTarget =
      mappedRefs.find((r) => r.id !== changedTarget.id) ||
      refs.find((r) => r.id !== changedTarget.id)!;

    console.log(
      `[DRAFT BUILD] Base active version=${activeVersion.version} (${refs.length} refs). ` +
        `Changing description on ${changedTarget.identifier}; removing ${removedTarget.identifier}.`,
    );

    const draftReferences = refs
      .filter((r) => r.id !== removedTarget.id)
      .map((r) => ({
        identifier: r.identifier,
        title: r.title,
        description: r.id === changedTarget.id ? DEMO_AMENDMENT_TEXT : (r.description ?? r.title),
        normativeText:
          r.id === changedTarget.id ? DEMO_AMENDMENT_TEXT : (r.normativeText ?? undefined),
        type: (r.type as FrameworkReferenceType) || FrameworkReferenceType.CLAUSE,
        sortOrder: r.sortOrder,
      }));

    const draftVersion = await frameworksService.createDraftVersion(
      FrameworkCode.ISO27001,
      {
        version: DEMO_VERSION_STRING,
        name: DEMO_VERSION_NAME,
        publisher: activeVersion.publisher || 'OMNiGRC Demo Operator',
        sourceUrl: activeVersion.sourceUrl || undefined,
        references: draftReferences,
      },
      operatorMeta,
    );
    console.log(`[DRAFT CREATED] id=${draftVersion.id} version=${draftVersion.version} name="${draftVersion.name}"`);

    const preview = await frameworksService.previewPublish(
      draftVersion.id,
      FrameworkCode.ISO27001,
      true,
    );
    console.log('[PREVIEW PUBLISH]:', JSON.stringify(preview, null, 2));

    const publishResult = await frameworksService.publishVersion(
      FrameworkCode.ISO27001,
      draftVersion.id,
      { carryEntitlements: true },
      operatorMeta,
    );
    console.log('[PUBLISH RESULT]:', JSON.stringify(publishResult, null, 2));

    const afterQueue = await getReviewQueueSummary(prisma);
    console.log('[AFTER PUBLISH] Review queue counts (NEEDS_REVIEW):', JSON.stringify(afterQueue));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('[demo-sample-amendment] ERROR:', err?.message || err);
  process.exit(1);
});
