import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { NotificationsService } from '../notifications/notifications.service';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { ResourceAuthorizationService, ResourceAuthContext } from '../auth/resource-authorization.service';
import { TenantContext } from '../tenant/tenant.context';
import {
  FrameworkItemDto,
  FrameworkClauseItemDto,
  FrameworkVersionDto,
  CustomFrameworkImportDto,
  isWithdrawnFrameworkReference,
  CreateDraftFrameworkVersionDto,
  FrameworkVersionDiffDto,
  FrameworkVersionDiffItemDto,
  PublishFrameworkVersionDto,
  PublishFrameworkVersionResultDto,
  RollbackFrameworkVersionDto,
  RollbackPublishResultDto,
  PreviewPublishOrganizationImpactDto,
  PreviewPublishResultDto,
  MappingReviewQueueItemDto,
  ResolveMappingReviewDto,
  FrameworkCode,
  FrameworkVersionStatus,
  FrameworkReferenceType,
  EntitlementStatus,
  MappingStatus,
  NotificationType,
  isEffectivelyApproved,
} from '@omnigrc/shared';

export interface PlatformOperatorContext {
  operatorId?: string;
  operatorRole?: string;
}

/**
 * Deterministic SHA-256 hash of a reference's substantive fields (title + description + normativeText).
 */
export function computeReferenceContentHash(ref: {
  title?: string | null;
  description?: string | null;
  normativeText?: string | null;
}): string {
  const payload = JSON.stringify({
    title: (ref.title || '').trim(),
    description: (ref.description || '').trim(),
    normativeText: (ref.normativeText || '').trim(),
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

const PUBLISH_PREVIEW_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function computePublishPreviewChecksum(params: {
  targetVersionId: string;
  targetReferences: any[];
  previousActiveVersionId: string | null;
  previousActiveReferences: any[];
  carryEntitlements: boolean;
  analysis: {
    repointRecords: Array<{ mappingId: string; previousReferenceId: string; newReferenceId: string }>;
    promotionRecords: Array<{
      targetMappingId: string;
      targetStatus: string;
      targetReviewedById?: string | null;
      targetReviewedAt?: string | null;
    }>;
    removedFlagRecords: Array<{ mappingId: string }>;
    changedFlagRecords: Array<{ mappingId: string }>;
    entitlementCarryCandidates: Array<{
      organizationId: string;
      expiresAt?: Date | string | null;
      licenseId?: string | null;
    }>;
  };
}): string {
  const canonicalPayload = {
    targetVersionId: params.targetVersionId,
    targetReferencesChecksum: computeVersionReferencesChecksum(params.targetReferences),
    previousActiveVersionId: params.previousActiveVersionId,
    previousReferencesChecksum: computeVersionReferencesChecksum(params.previousActiveReferences),
    carryEntitlements: params.carryEntitlements,
    repoints: [...(params.analysis.repointRecords || [])]
      .map((r) => `${r.mappingId}:${r.previousReferenceId}->${r.newReferenceId}`)
      .sort(),
    promotions: [...(params.analysis.promotionRecords || [])]
      .map(
        (p) =>
          `${p.targetMappingId}:${p.targetStatus}:${p.targetReviewedById || ''}:${p.targetReviewedAt || ''}`,
      )
      .sort(),
    removedFlags: [...(params.analysis.removedFlagRecords || [])]
      .map((f) => f.mappingId)
      .sort(),
    changedFlags: [...(params.analysis.changedFlagRecords || [])]
      .map((f) => f.mappingId)
      .sort(),
    entitlements: [...(params.analysis.entitlementCarryCandidates || [])]
      .map((e) => {
        const exp = e.expiresAt ? new Date(e.expiresAt).toISOString() : '';
        return `${e.organizationId}:${e.licenseId || ''}:${exp}`;
      })
      .sort(),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonicalPayload)).digest('hex');
}

export function computeVersionReferencesChecksum(refs: any[]): string {
  const canonical = [...(refs || [])]
    .sort((a, b) => String(a.identifier || '').localeCompare(String(b.identifier || '')))
    .map((r) => ({
      identifier: String(r.identifier || '').trim(),
      title: String(r.title || '').trim(),
      description: String(r.description || r.title || '').trim(),
      normativeText: (r.normativeText || '').trim(),
      type: r.type || FrameworkReferenceType.CLAUSE,
    }));
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

@Injectable()
export class FrameworksService {
  private readonly logger = new Logger(FrameworksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly frameworkEntitlementsService: FrameworkEntitlementsService,
    @Optional() private readonly auditLogsService?: AuditLogsService,
    @Optional() private readonly resourceAuthService?: ResourceAuthorizationService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {}

  private async resolveFrameworkByIdOrCode(idOrCode: string) {
    const isEnumCode = Object.values(FrameworkCode).includes(idOrCode as FrameworkCode);
    const fw = await this.prisma.framework.findFirst({
      where: isEnumCode
        ? { OR: [{ id: idOrCode }, { code: idOrCode as FrameworkCode }] }
        : { id: idOrCode },
    });
    if (!fw) {
      throw new NotFoundException(`Framework ${idOrCode} not found.`);
    }
    return fw;
  }

  private mapVersionDto(v: any): FrameworkVersionDto {
    return {
      id: v.id,
      frameworkId: v.frameworkId,
      version: v.version,
      name: v.name,
      status: v.status,
      publisher: v.publisher ?? null,
      effectiveDate: v.effectiveDate ? v.effectiveDate.toISOString() : null,
      sourceUrl: v.sourceUrl ?? null,
      retrievedAt: v.retrievedAt ? v.retrievedAt.toISOString() : null,
      verifiedById: v.verifiedById ?? null,
      verifiedAt: v.verifiedAt ? v.verifiedAt.toISOString() : null,
      checksum: v.checksum ?? null,
      supersedesVersionId: v.supersedesVersionId ?? null,
      provenance: (v.provenance as any) ?? null,
      createdAt: v.createdAt.toISOString(),
      updatedAt: v.updatedAt.toISOString(),
      referencesCount: v._count?.references,
    };
  }

  private async writePlatformAuditLog(
    action: string,
    entityType: string,
    entityId: string,
    metadata: Record<string, any>,
    operatorMeta?: PlatformOperatorContext,
  ): Promise<void> {
    if (!this.auditLogsService) return;

    try {
      let orgId: string | undefined = TenantContext.getOrganizationId() || undefined;

      if (!orgId) {
        const fallbackOrg = await TenantContext.runSystemContext(async () =>
          this.prisma.organization.findFirst({
            select: { id: true },
            orderBy: { createdAt: 'asc' },
          }),
        );
        orgId = fallbackOrg?.id;
      }

      if (!orgId) return;

      const actorId = operatorMeta?.operatorId || 'PLATFORM_OPERATOR';
      await TenantContext.runSystemContext(async () => {
        await this.auditLogsService!.log({
          organizationId: orgId!,
          actorId,
          action,
          entityType,
          entityId,
          metadata,
        });
      });
    } catch (err: any) {
      this.logger.warn(`Non-fatal audit log error for "${action}": ${err?.message || err}`);
    }
  }

  async findAll(organizationId?: string): Promise<FrameworkItemDto[]> {
    const frameworks = await this.prisma.framework.findMany({
      include: {
        versions: {
          where: { status: 'ACTIVE' },
          orderBy: { version: 'desc' },
          select: {
            version: true,
            _count: { select: { references: true } },
          },
        },
        _count: { select: { clauses: true } },
      },
      orderBy: { code: 'asc' },
    });

    let entitledIds: string[] | null = null;
    if (organizationId) {
      entitledIds = await this.frameworkEntitlementsService.getEntitledFrameworkIds(organizationId);
    }

    const filtered = entitledIds !== null
      ? frameworks.filter((fw) => entitledIds!.includes(fw.id))
      : frameworks;

    return filtered.map((fw) => {
      const activeVersion = fw.versions?.[0];
      const authoritativeCount = (activeVersion?._count?.references && activeVersion._count.references > 0)
        ? activeVersion._count.references
        : fw._count.clauses;
      return {
        id: fw.id,
        code: fw.code,
        name: fw.name,
        description: `Reference security & compliance framework (${fw.code}).`,
        version: activeVersion?.version || null,
        isSystem: true,
        clausesCount: authoritativeCount,
        createdAt: fw.createdAt.toISOString(),
      };
    });
  }

  async findOne(organizationId: string, idOrCode: string, versionId?: string): Promise<FrameworkItemDto> {
    await this.frameworkEntitlementsService.assertEntitled(organizationId, idOrCode, versionId);

    const isEnumCode = Object.values(FrameworkCode).includes(idOrCode as FrameworkCode);
    const framework = await this.prisma.framework.findFirst({
      where: isEnumCode
        ? { OR: [{ id: idOrCode }, { code: idOrCode as FrameworkCode }] }
        : { id: idOrCode },
      include: {
        clauses: { orderBy: { code: 'asc' } },
        versions: {
          where: versionId
            ? { id: versionId, status: { not: FrameworkVersionStatus.DRAFT } }
            : { status: 'ACTIVE' },
          orderBy: { version: 'desc' },
          include: {
            references: {
              orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }],
            },
            _count: { select: { references: true } },
          },
        },
        _count: { select: { clauses: true } },
      },
    });

    if (!framework) {
      throw new NotFoundException(`Framework ${idOrCode} not found.`);
    }

    if (versionId && (!framework.versions || framework.versions.length === 0)) {
      throw new NotFoundException(`Framework Version with ID ${versionId} not found.`);
    }

    const activeVersion = framework.versions?.[0];
    let resolvedClauses: FrameworkClauseItemDto[];
    let clausesCount = framework._count.clauses;

    if (activeVersion && activeVersion.references && activeVersion.references.length > 0) {
      resolvedClauses = activeVersion.references.map((r) => ({
        id: r.id,
        frameworkId: framework.id,
        code: r.identifier,
        title: r.title,
        description: r.description || null,
      }));
      clausesCount = activeVersion.references.length;
    } else {
      resolvedClauses = framework.clauses.map((c) => ({
        id: c.id,
        frameworkId: c.frameworkId,
        code: c.code,
        title: c.title,
        description: null,
      }));
    }

    return {
      id: framework.id,
      code: framework.code,
      name: framework.name,
      description: `Reference security & compliance framework (${framework.code}).`,
      version: activeVersion?.version || null,
      isSystem: true,
      clausesCount,
      clauses: resolvedClauses,
      createdAt: framework.createdAt.toISOString(),
    };
  }

  /**
   * Lists non-DRAFT versions for a framework (DRAFT versions are invisible to tenant reads).
   */
  async getVersions(organizationId: string, frameworkIdOrCode: string): Promise<FrameworkVersionDto[]> {
    await this.frameworkEntitlementsService.assertEntitled(organizationId, frameworkIdOrCode);

    const fw = await this.resolveFrameworkByIdOrCode(frameworkIdOrCode);

    const versions = await this.prisma.frameworkVersion.findMany({
      where: {
        frameworkId: fw.id,
        status: { not: FrameworkVersionStatus.DRAFT },
      },
      include: {
        _count: { select: { references: true } },
      },
      orderBy: { version: 'desc' },
    });

    return versions.map((v) => this.mapVersionDto(v));
  }

  async getVersionClauses(
    organizationId: string,
    frameworkIdOrCode: string,
    versionId: string,
    options?: { search?: string; type?: string; page?: number; limit?: number; includeWithdrawn?: boolean },
  ) {
    await this.frameworkEntitlementsService.assertEntitled(organizationId, frameworkIdOrCode);

    const fw = await this.resolveFrameworkByIdOrCode(frameworkIdOrCode);

    const version = await this.prisma.frameworkVersion.findUnique({
      where: { id: versionId },
    });
    if (!version || version.status === FrameworkVersionStatus.DRAFT) {
      throw new NotFoundException(`Framework Version with ID ${versionId} not found.`);
    }

    // Verify relational integrity: version belongs to the framework
    if (version.frameworkId !== fw.id) {
      throw new BadRequestException(
        `Framework Version "${versionId}" does not belong to Framework "${frameworkIdOrCode}".`,
      );
    }

    // Also assert version-level entitlement
    await this.frameworkEntitlementsService.assertEntitled(organizationId, fw.id, version.id);

    const where: any = { frameworkVersionId: version.id };
    if (options?.type) {
      where.type = options.type;
    }
    if (options?.search && options.search.trim()) {
      const term = options.search.trim();
      where.OR = [
        { identifier: { contains: term, mode: 'insensitive' } },
        { title: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
      ];
    }

    const allRefs = await this.prisma.frameworkReference.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }],
    });
    const filtered = options?.includeWithdrawn ? allRefs : allRefs.filter((r) => !isWithdrawnFrameworkReference(r));
    const pageSize = options?.limit ? Math.min(options.limit, 2000) : undefined;
    const offset = options?.page && pageSize ? (options.page - 1) * pageSize : 0;
    const refs = pageSize ? filtered.slice(offset, offset + pageSize) : filtered;

    return refs.map((r) => ({
      id: r.id,
      frameworkVersionId: r.frameworkVersionId,
      parentRefId: r.parentRefId,
      type: r.type,
      identifier: r.identifier,
      title: r.title,
      description: r.description,
      normativeText: r.normativeText,
      sortOrder: r.sortOrder,
      provenance: r.provenance as any,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async getReferences(
    organizationId: string,
    versionId: string,
    options?: { search?: string; type?: string; page?: number; limit?: number; includeWithdrawn?: boolean },
  ) {
    const version = await this.prisma.frameworkVersion.findUnique({
      where: { id: versionId },
    });

    if (!version || version.status === FrameworkVersionStatus.DRAFT) {
      throw new NotFoundException(`Framework Version with ID ${versionId} not found.`);
    }

    await this.frameworkEntitlementsService.assertEntitled(organizationId, version.frameworkId, version.id);

    const where: any = { frameworkVersionId: versionId };
    if (options?.type) {
      where.type = options.type;
    }
    if (options?.search && options.search.trim()) {
      const term = options.search.trim();
      where.OR = [
        { identifier: { contains: term, mode: 'insensitive' } },
        { title: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
      ];
    }

    const allRefs = await this.prisma.frameworkReference.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }],
    });
    const filtered = options?.includeWithdrawn ? allRefs : allRefs.filter((r) => !isWithdrawnFrameworkReference(r));
    const pageSize = options?.limit ? Math.min(options.limit, 2000) : undefined;
    const offset = options?.page && pageSize ? (options.page - 1) * pageSize : 0;
    const refs = pageSize ? filtered.slice(offset, offset + pageSize) : filtered;

    return refs.map((r) => ({
      id: r.id,
      frameworkVersionId: r.frameworkVersionId,
      parentRefId: r.parentRefId,
      type: r.type,
      identifier: r.identifier,
      title: r.title,
      description: r.description,
      normativeText: r.normativeText,
      sortOrder: r.sortOrder,
      provenance: r.provenance as any,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async getReference(organizationId: string, refId: string) {
    const ref = await this.prisma.frameworkReference.findUnique({
      where: { id: refId },
      include: {
        frameworkVersion: {
          select: { id: true, frameworkId: true, version: true, name: true, status: true },
        },
      },
    });

    if (!ref || (ref.frameworkVersion as any).status === FrameworkVersionStatus.DRAFT) {
      throw new NotFoundException(`Framework reference "${refId}" not found.`);
    }

    await this.frameworkEntitlementsService.assertEntitled(
      organizationId,
      ref.frameworkVersion.frameworkId,
      ref.frameworkVersionId,
    );

    return {
      id: ref.id,
      frameworkVersionId: ref.frameworkVersionId,
      frameworkId: ref.frameworkVersion.frameworkId,
      version: ref.frameworkVersion.version,
      versionName: ref.frameworkVersion.name,
      identifier: ref.identifier,
      title: ref.title,
      description: ref.description,
      normativeText: ref.normativeText,
      sortOrder: ref.sortOrder,
    };
  }

  /**
   * Computes deterministic diff between two sets of FrameworkReference rows matched by identifier.
   */
  public computeReferencesDiff(
    refsA: Array<{
      id?: string;
      identifier: string;
      type: FrameworkReferenceType | string;
      title: string;
      description?: string | null;
      normativeText?: string | null;
    }>,
    refsB: Array<{
      id?: string;
      identifier: string;
      type: FrameworkReferenceType | string;
      title: string;
      description?: string | null;
      normativeText?: string | null;
    }>,
  ): {
    added: FrameworkVersionDiffItemDto[];
    removed: FrameworkVersionDiffItemDto[];
    changed: FrameworkVersionDiffItemDto[];
    unchangedCount: number;
  } {
    const mapA = new Map(refsA.map((r) => [r.identifier, r]));
    const mapB = new Map(refsB.map((r) => [r.identifier, r]));

    const added: FrameworkVersionDiffItemDto[] = [];
    const removed: FrameworkVersionDiffItemDto[] = [];
    const changed: FrameworkVersionDiffItemDto[] = [];
    let unchangedCount = 0;

    for (const refB of refsB) {
      const refA = mapA.get(refB.identifier);
      const hashB = computeReferenceContentHash(refB);
      if (!refA) {
        added.push({
          identifier: refB.identifier,
          type: refB.type,
          title: refB.title,
          description: refB.description ?? null,
          normativeText: refB.normativeText ?? null,
          hash: hashB,
        });
      } else {
        const hashA = computeReferenceContentHash(refA);
        if (hashA !== hashB) {
          const changedFields: string[] = [];
          if ((refA.title || '').trim() !== (refB.title || '').trim()) changedFields.push('title');
          if ((refA.description || '').trim() !== (refB.description || '').trim()) changedFields.push('description');
          if ((refA.normativeText || '').trim() !== (refB.normativeText || '').trim()) changedFields.push('normativeText');
          changed.push({
            identifier: refB.identifier,
            type: refB.type,
            title: refB.title,
            description: refB.description ?? null,
            normativeText: refB.normativeText ?? null,
            previousTitle: refA.title,
            previousDescription: refA.description ?? null,
            previousNormativeText: refA.normativeText ?? null,
            changedFields,
            hash: hashB,
            previousHash: hashA,
          });
        } else {
          unchangedCount++;
        }
      }
    }

    for (const refA of refsA) {
      if (!mapB.has(refA.identifier)) {
        removed.push({
          identifier: refA.identifier,
          type: refA.type,
          title: refA.title,
          description: refA.description ?? null,
          normativeText: refA.normativeText ?? null,
          hash: computeReferenceContentHash(refA),
        });
      }
    }

    return { added, removed, changed, unchangedCount };
  }

  /**
   * Diff two non-DRAFT versions of an entitled framework.
   */
  async diffVersions(
    organizationId: string,
    frameworkIdOrCode: string,
    versionAId: string,
    versionBId: string,
  ): Promise<FrameworkVersionDiffDto> {
    await this.frameworkEntitlementsService.assertEntitled(organizationId, frameworkIdOrCode);

    const fw = await this.resolveFrameworkByIdOrCode(frameworkIdOrCode);

    const [versionA, versionB] = await Promise.all([
      this.prisma.frameworkVersion.findUnique({
        where: { id: versionAId },
        include: { references: { orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }] } },
      }),
      this.prisma.frameworkVersion.findUnique({
        where: { id: versionBId },
        include: { references: { orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }] } },
      }),
    ]);

    if (!versionA || versionA.status === FrameworkVersionStatus.DRAFT) {
      throw new NotFoundException(`Framework Version "${versionAId}" not found.`);
    }
    if (!versionB || versionB.status === FrameworkVersionStatus.DRAFT) {
      throw new NotFoundException(`Framework Version "${versionBId}" not found.`);
    }
    if (versionA.frameworkId !== fw.id || versionB.frameworkId !== fw.id) {
      throw new BadRequestException('Both versions must belong to the specified framework.');
    }

    await Promise.all([
      this.frameworkEntitlementsService.assertEntitled(organizationId, fw.id, versionA.id),
      this.frameworkEntitlementsService.assertEntitled(organizationId, fw.id, versionB.id),
    ]);

    const { added, removed, changed, unchangedCount } = this.computeReferencesDiff(
      versionA.references || [],
      versionB.references || [],
    );

    return {
      frameworkId: fw.id,
      frameworkCode: fw.code,
      frameworkName: fw.name,
      versionA: { id: versionA.id, version: versionA.version, name: versionA.name, status: versionA.status },
      versionB: { id: versionB.id, version: versionB.version, name: versionB.name, status: versionB.status },
      counts: {
        added: added.length,
        removed: removed.length,
        changed: changed.length,
        unchanged: unchangedCount,
      },
      added,
      removed,
      changed,
    };
  }

  /**
   * Platform-operator only: Creates a new DRAFT FrameworkVersion with a JSON list of references.
   * Always leaves verifiedAt/verifiedById null unless explicitly passed by operator.
   */
  async createDraftVersion(
    frameworkIdOrCode: string,
    dto: CreateDraftFrameworkVersionDto,
    operatorMeta?: PlatformOperatorContext,
  ): Promise<FrameworkVersionDto> {
    if (!dto?.version || !dto.version.trim() || !Array.isArray(dto.references) || dto.references.length === 0) {
      throw new BadRequestException('Draft version requires a non-empty version string and at least one reference.');
    }

    const fw = await this.resolveFrameworkByIdOrCode(frameworkIdOrCode);
    const versionStr = dto.version.trim();

    const existingVer = await this.prisma.frameworkVersion.findFirst({
      where: { frameworkId: fw.id, version: versionStr },
    });
    if (existingVer) {
      throw new BadRequestException(`Version "${versionStr}" already exists for framework ${fw.code}.`);
    }

    const seenIdentifiers = new Set<string>();
    for (const ref of dto.references) {
      if (!ref.identifier || !ref.title) {
        throw new BadRequestException('Each reference must contain a non-empty identifier and title.');
      }
      const idTrimmed = ref.identifier.trim();
      if (seenIdentifiers.has(idTrimmed)) {
        throw new BadRequestException(`Duplicate reference identifier "${idTrimmed}" in draft payload.`);
      }
      seenIdentifiers.add(idTrimmed);
    }

    const canonicalPayload = JSON.stringify(
      [...dto.references]
        .sort((a, b) => a.identifier.localeCompare(b.identifier))
        .map((r) => ({
          identifier: r.identifier.trim(),
          title: r.title.trim(),
          description: (r.description || r.title).trim(),
          normativeText: (r.normativeText || '').trim(),
          type: r.type || FrameworkReferenceType.CLAUSE,
        })),
    );
    const checksum = dto.checksum || crypto.createHash('sha256').update(canonicalPayload).digest('hex');

    const created = await this.prisma.$transaction(async (tx) => {
      const ver = await tx.frameworkVersion.create({
        data: {
          frameworkId: fw.id,
          version: versionStr,
          name: dto.name?.trim() || `${fw.name} v${versionStr}`,
          status: FrameworkVersionStatus.DRAFT,
          publisher: dto.publisher || 'Platform Operator',
          effectiveDate: dto.effectiveDate ? new Date(dto.effectiveDate) : null,
          sourceUrl: dto.sourceUrl || null,
          retrievedAt: dto.retrievedAt ? new Date(dto.retrievedAt) : new Date(),
          verifiedById: dto.verifiedById || null,
          verifiedAt: dto.verifiedAt ? new Date(dto.verifiedAt) : null,
          checksum,
          provenance: dto.provenance || {
            source: 'Platform Operator Draft Version',
            createdAt: new Date().toISOString(),
          },
        },
      });

      const refIdByIdentifier = new Map<string, string>();
      for (let idx = 0; idx < dto.references.length; idx++) {
        const item = dto.references[idx];
        const refRow = await tx.frameworkReference.create({
          data: {
            frameworkVersionId: ver.id,
            type: (item.type as any) || FrameworkReferenceType.CLAUSE,
            identifier: item.identifier.trim(),
            title: item.title.trim(),
            description: item.description ? item.description.trim() : item.title.trim(),
            normativeText: item.normativeText ? item.normativeText.trim() : null,
            sortOrder: item.sortOrder ?? idx + 1,
            provenance: item.provenance ?? undefined,
          },
        });
        refIdByIdentifier.set(item.identifier.trim(), refRow.id);
      }

      for (const item of dto.references) {
        if (item.parentIdentifier) {
          const childId = refIdByIdentifier.get(item.identifier.trim());
          const parentId = refIdByIdentifier.get(item.parentIdentifier.trim());
          if (childId && parentId) {
            await tx.frameworkReference.update({
              where: { id: childId },
              data: { parentRefId: parentId },
            });
          }
        }
      }

      return ver;
    }, { timeout: 60000 });

    await this.writePlatformAuditLog(
      'FRAMEWORK_VERSION_DRAFT_CREATED',
      'FrameworkVersion',
      created.id,
      {
        code: fw.code,
        version: created.version,
        referenceCount: dto.references.length,
        checksum,
      },
      operatorMeta,
    );

    return {
      ...this.mapVersionDto(created),
      referencesCount: dto.references.length,
    };
  }

  /**
   * Computes deterministic transition impact (diff + per-tenant mapping & entitlement classification)
   * without performing any database mutations. Shared by previewPublish and publishVersion.
   */
  private async analyzePublishTransition(
    db: any,
    fw: { id: string; code: any; name: string },
    draftVersion: any,
    previousActive: any | null,
    carryEntitlements = true,
    now: Date = new Date(),
  ): Promise<{
    diffResult: {
      added: FrameworkVersionDiffItemDto[];
      removed: FrameworkVersionDiffItemDto[];
      changed: FrameworkVersionDiffItemDto[];
      unchangedCount: number;
    };
    repointRecords: Array<{
      mappingId: string;
      previousReferenceId: string;
      newReferenceId: string;
      expectedStatus: string;
      organizationId?: string | null;
    }>;
    preExistingTargetMappingIds: string[];
    promotionRecords: Array<{
      targetMappingId: string;
      targetStatus: MappingStatus;
      targetReviewedById: string | null;
      targetReviewedAt: string | null;
      previousStatus: string;
      previousReviewedById: string | null;
      previousReviewedAt: string | null;
      previousReviewReason: string | null;
      previousReviewFlaggedAt: string | null;
      organizationId?: string | null;
    }>;
    removedFlagRecords: Array<{
      mappingId: string;
      previousStatus: string;
      previousReviewReason: string | null;
      previousReviewFlaggedAt: string | null;
      organizationId?: string | null;
    }>;
    changedFlagRecords: Array<{
      mappingId: string;
      previousStatus: string;
      previousReviewReason: string | null;
      previousReviewFlaggedAt: string | null;
      organizationId?: string | null;
    }>;
    entitlementCarryCandidates: Array<{
      organizationId: string;
      expiresAt: Date | null;
      licenseId: string | null;
      source: string;
      provenance: Record<string, any>;
    }>;
    organizations: PreviewPublishOrganizationImpactDto[];
    totals: { repointCount: number; flagCount: number; untouchedCount: number };
  }> {
    let diffResult = {
      added: [] as FrameworkVersionDiffItemDto[],
      removed: [] as FrameworkVersionDiffItemDto[],
      changed: [] as FrameworkVersionDiffItemDto[],
      unchangedCount: draftVersion.references?.length || 0,
    };

    const repointRecords: Array<{
      mappingId: string;
      previousReferenceId: string;
      newReferenceId: string;
      expectedStatus: string;
      organizationId?: string | null;
    }> = [];
    const preExistingTargetMappingIds: string[] = [];
    const promotionRecords: Array<{
      targetMappingId: string;
      targetStatus: MappingStatus;
      targetReviewedById: string | null;
      targetReviewedAt: string | null;
      previousStatus: string;
      previousReviewedById: string | null;
      previousReviewedAt: string | null;
      previousReviewReason: string | null;
      previousReviewFlaggedAt: string | null;
      organizationId?: string | null;
    }> = [];
    const removedFlagRecords: Array<{
      mappingId: string;
      previousStatus: string;
      previousReviewReason: string | null;
      previousReviewFlaggedAt: string | null;
      organizationId?: string | null;
    }> = [];
    const changedFlagRecords: Array<{
      mappingId: string;
      previousStatus: string;
      previousReviewReason: string | null;
      previousReviewFlaggedAt: string | null;
      organizationId?: string | null;
    }> = [];
    const entitlementCarryCandidates: Array<{
      organizationId: string;
      expiresAt: Date | null;
      licenseId: string | null;
      source: string;
      provenance: Record<string, any>;
    }> = [];

    const orgStatsMap = new Map<string, PreviewPublishOrganizationImpactDto>();

    const getOrgBucket = (orgId: string): PreviewPublishOrganizationImpactDto => {
      const existing = orgStatsMap.get(orgId);
      if (existing) return existing;
      const fresh: PreviewPublishOrganizationImpactDto = {
        organizationId: orgId,
        repointCount: 0,
        flagCount: 0,
        untouchedCount: 0,
        carryEntitlementCount: 0,
      };
      orgStatsMap.set(orgId, fresh);
      return fresh;
    };

    const allDraftRefIds = (draftVersion.references || []).map((r: any) => r.id).filter(Boolean);
    const existingAllOnDraft =
      allDraftRefIds.length > 0
        ? ((await db.controlFrameworkMapping.findMany({
            where: {
              frameworkReferenceId: { in: allDraftRefIds },
            },
            select: {
              id: true,
              controlId: true,
              frameworkReferenceId: true,
              status: true,
              reviewedById: true,
              reviewedAt: true,
              reviewReason: true,
              reviewFlaggedAt: true,
            },
          })) || [])
        : [];
    for (const ex of existingAllOnDraft) {
      if (ex?.id) {
        preExistingTargetMappingIds.push(ex.id);
      }
    }

    if (previousActive) {
      diffResult = this.computeReferencesDiff(
        previousActive.references || [],
        draftVersion.references || [],
      );

      const removedIdentifiers = new Set(diffResult.removed.map((r) => r.identifier));
      const changedIdentifiers = new Set(diffResult.changed.map((r) => r.identifier));
      const draftRefIdByIdentifier = new Map<string, string>(
        (draftVersion.references || []).map((r: any) => [r.identifier, r.id]),
      );

      const unchangedTargetRefByPrevRefId = new Map<string, string>();
      for (const prevRef of previousActive.references || []) {
        if (
          !removedIdentifiers.has(prevRef.identifier) &&
          !changedIdentifiers.has(prevRef.identifier)
        ) {
          const targetNewRefId = draftRefIdByIdentifier.get(prevRef.identifier);
          if (targetNewRefId) {
            unchangedTargetRefByPrevRefId.set(prevRef.id, targetNewRefId);
          }
        }
      }

      const prevAllRefIds = (previousActive.references || []).map((r: any) => r.id);
      const mappingsOnPrev =
        prevAllRefIds.length > 0
          ? ((await db.controlFrameworkMapping.findMany({
              where: {
                frameworkReferenceId: { in: prevAllRefIds },
              },
              include: {
                control: { select: { id: true, organizationId: true } },
                frameworkReference: { select: { id: true, identifier: true } },
              },
            })) || [])
          : [];

      // Inspect pre-existing mappings on (controlId, targetNewRefId) so skipped mappings never silently lose approved coverage
      const existingDraftMappingByKey = new Map<string, any>();
      for (const ex of existingAllOnDraft) {
        existingDraftMappingByKey.set(`${ex.controlId}:${ex.frameworkReferenceId}`, ex);
      }

      const activeStatuses = new Set<string>([
        MappingStatus.APPROVED,
        MappingStatus.OVERRIDDEN,
        MappingStatus.SUGGESTED,
      ]);

      for (const mapping of mappingsOnPrev) {
        const orgId = mapping.control?.organizationId;
        const orgStats = orgId ? getOrgBucket(orgId) : null;
        const refIdentifier = mapping.frameworkReference?.identifier || '';

        if (!activeStatuses.has(mapping.status)) {
          if (orgStats) orgStats.untouchedCount++;
          continue;
        }

        const targetNewRefId = unchangedTargetRefByPrevRefId.get(mapping.frameworkReferenceId);
        if (targetNewRefId) {
          const collisionKey = `${mapping.controlId}:${targetNewRefId}`;
          const existingDraft = existingDraftMappingByKey.get(collisionKey);
          if (!existingDraft) {
            repointRecords.push({
              mappingId: mapping.id,
              previousReferenceId: mapping.frameworkReferenceId,
              newReferenceId: targetNewRefId,
              expectedStatus: mapping.status,
              organizationId: orgId || null,
            });
            existingDraftMappingByKey.set(collisionKey, mapping);
            if (orgStats) orgStats.repointCount++;
          } else if (existingDraft.status === MappingStatus.REJECTED) {
            // Respect explicit human REJECTED decision on target version: never overwrite or promote
            if (orgStats) orgStats.untouchedCount++;
          } else if (
            isEffectivelyApproved(mapping.status) &&
            !isEffectivelyApproved(existingDraft.status)
          ) {
            // Existing mapping on target version had weaker/unapproved status: promote it while preserving reviewer lineage
            promotionRecords.push({
              targetMappingId: existingDraft.id,
              targetStatus: mapping.status as MappingStatus,
              targetReviewedById: mapping.reviewedById ?? null,
              targetReviewedAt: mapping.reviewedAt ? new Date(mapping.reviewedAt).toISOString() : null,
              previousStatus: existingDraft.status,
              previousReviewedById: existingDraft.reviewedById ?? null,
              previousReviewedAt: existingDraft.reviewedAt
                ? new Date(existingDraft.reviewedAt).toISOString()
                : null,
              previousReviewReason: existingDraft.reviewReason ?? null,
              previousReviewFlaggedAt: existingDraft.reviewFlaggedAt
                ? new Date(existingDraft.reviewFlaggedAt).toISOString()
                : null,
              organizationId: orgId || null,
            });
            existingDraftMappingByKey.set(collisionKey, { ...existingDraft, status: mapping.status });
            if (orgStats) orgStats.repointCount++;
          } else if (orgStats) {
            orgStats.untouchedCount++;
          }
          continue;
        }

        if (removedIdentifiers.has(refIdentifier)) {
          removedFlagRecords.push({
            mappingId: mapping.id,
            previousStatus: mapping.status,
            previousReviewReason: mapping.reviewReason ?? null,
            previousReviewFlaggedAt: mapping.reviewFlaggedAt
              ? new Date(mapping.reviewFlaggedAt).toISOString()
              : null,
            organizationId: orgId || null,
          });
          if (orgStats) orgStats.flagCount++;
        } else if (changedIdentifiers.has(refIdentifier)) {
          changedFlagRecords.push({
            mappingId: mapping.id,
            previousStatus: mapping.status,
            previousReviewReason: mapping.reviewReason ?? null,
            previousReviewFlaggedAt: mapping.reviewFlaggedAt
              ? new Date(mapping.reviewFlaggedAt).toISOString()
              : null,
            organizationId: orgId || null,
          });
          if (orgStats) orgStats.flagCount++;
        } else if (orgStats) {
          orgStats.untouchedCount++;
        }
      }

      // Compute version-specific entitlement carry-forward (only when carryEntitlements === true)
      if (carryEntitlements && db.organizationFrameworkEntitlement) {
        const [oldVersionEntitlements, existingDraftEntitlements] = await Promise.all([
          db.organizationFrameworkEntitlement.findMany({
            where: {
              frameworkId: fw.id,
              versionId: previousActive.id,
              status: EntitlementStatus.ACTIVE,
            },
          }),
          db.organizationFrameworkEntitlement.findMany({
            where: {
              frameworkId: fw.id,
              versionId: draftVersion.id,
            },
            select: { organizationId: true },
          }),
        ]);

        const existingTargetOrgIds = new Set(
          (existingDraftEntitlements || []).map((e: any) => e.organizationId),
        );

        for (const oldEnt of oldVersionEntitlements || []) {
          if (oldEnt.expiresAt) {
            const exp = new Date(oldEnt.expiresAt);
            if (!isNaN(exp.getTime()) && exp.getTime() <= now.getTime()) {
              continue;
            }
          }
          if (existingTargetOrgIds.has(oldEnt.organizationId)) {
            continue;
          }
          existingTargetOrgIds.add(oldEnt.organizationId);
          entitlementCarryCandidates.push({
            organizationId: oldEnt.organizationId,
            expiresAt: oldEnt.expiresAt ? new Date(oldEnt.expiresAt) : null,
            licenseId: oldEnt.licenseId ?? (oldEnt.provenance as any)?.licenseId ?? null,
            source: oldEnt.source || 'ARAV_CONTROL_PLANE',
            provenance: {
              ...((oldEnt.provenance as any) || {}),
              carriedFromVersionId: previousActive.id,
              carriedAt: now.toISOString(),
            },
          });
          const orgStats = getOrgBucket(oldEnt.organizationId);
          orgStats.carryEntitlementCount = (orgStats.carryEntitlementCount || 0) + 1;
        }
      }
    }

    const organizations = Array.from(orgStatsMap.values()).sort((a, b) =>
      a.organizationId.localeCompare(b.organizationId),
    );
    const totals = organizations.reduce(
      (acc, org) => ({
        repointCount: acc.repointCount + org.repointCount,
        flagCount: acc.flagCount + org.flagCount,
        untouchedCount: acc.untouchedCount + org.untouchedCount,
      }),
      { repointCount: 0, flagCount: 0, untouchedCount: 0 },
    );

    return {
      diffResult,
      repointRecords,
      promotionRecords,
      removedFlagRecords,
      changedFlagRecords,
      entitlementCarryCandidates,
      preExistingTargetMappingIds,
      organizations,
      totals,
    };
  }

  /**
   * Platform-operator only: Read-only dry-run preview of publishing a DRAFT version.
   * Performs zero mutations on versions, references, mappings, entitlements, or tenant audit logs,
   * and records a server-side PREVIEWED checkpoint so publishVersion can verify preview ran first.
   */
  async previewPublish(
    versionId: string,
    frameworkIdOrCode?: string,
    carryEntitlements = true,
  ): Promise<PreviewPublishResultDto> {
    const now = new Date();
    return TenantContext.runSystemContext(async () => {
      const draftVersion = await this.prisma.frameworkVersion.findUnique({
        where: { id: versionId },
        include: {
          framework: { select: { id: true, code: true, name: true } },
          references: { orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }] },
        },
      });

      if (!draftVersion) {
        throw new NotFoundException(`Framework Version "${versionId}" not found.`);
      }

      if (frameworkIdOrCode) {
        const fw = await this.resolveFrameworkByIdOrCode(frameworkIdOrCode);
        if (draftVersion.frameworkId !== fw.id) {
          throw new NotFoundException(`Framework Version "${versionId}" not found for ${fw.code}.`);
        }
      }

      if (draftVersion.status !== FrameworkVersionStatus.DRAFT) {
        throw new BadRequestException(
          `Only DRAFT versions can be previewed for publish. Current status is "${draftVersion.status}".`,
        );
      }

      const previousActive = await this.prisma.frameworkVersion.findFirst({
        where: {
          frameworkId: draftVersion.frameworkId,
          status: FrameworkVersionStatus.ACTIVE,
        },
        include: {
          references: { orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }] },
        },
        orderBy: { createdAt: 'desc' },
      });

      const analysis = await this.analyzePublishTransition(
        this.prisma,
        draftVersion.framework,
        draftVersion,
        previousActive,
        carryEntitlements,
        now,
      );

      const previewChecksum = computePublishPreviewChecksum({
        targetVersionId: draftVersion.id,
        targetReferences: draftVersion.references || [],
        previousActiveVersionId: previousActive?.id ?? null,
        previousActiveReferences: previousActive?.references || [],
        carryEntitlements,
        analysis,
      });
      if ((this.prisma as any).frameworkVersionPublishImpact?.upsert) {
        await (this.prisma as any).frameworkVersionPublishImpact.upsert({
          where: {
            frameworkVersionId_status: {
              frameworkVersionId: draftVersion.id,
              status: 'PREVIEWED',
            },
          },
          create: {
            frameworkId: draftVersion.frameworkId,
            frameworkVersionId: draftVersion.id,
            previousVersionId: previousActive?.id ?? null,
            status: 'PREVIEWED',
            previewChecksum,
            previewedAt: now,
            carryEntitlements,
          },
          update: {
            previousVersionId: previousActive?.id ?? null,
            previewChecksum,
            previewedAt: now,
            carryEntitlements,
          },
        });
      }

      return {
        frameworkId: draftVersion.framework.id,
        frameworkCode: draftVersion.framework.code,
        frameworkName: draftVersion.framework.name,
        targetVersionId: draftVersion.id,
        targetVersion: draftVersion.version,
        previousActiveVersionId: previousActive?.id ?? null,
        previousActiveVersion: previousActive?.version ?? null,
        diffCounts: {
          added: analysis.diffResult.added.length,
          removed: analysis.diffResult.removed.length,
          changed: analysis.diffResult.changed.length,
          unchanged: analysis.diffResult.unchangedCount,
        },
        totals: analysis.totals,
        organizations: analysis.organizations,
      };
    });
  }

  /**
   * Platform-operator only: Publishes a DRAFT version to ACTIVE in a single transaction,
   * requires previewPublish to have run for the same draft version/checksum,
   * sets any previous ACTIVE version to SUPERSEDED, carries forward unchanged mappings &
   * version-specific entitlements (copying expiresAt and licenseId without extending),
   * flags removed/changed mappings as NEEDS_REVIEW, and stores exact IDs server-side in
   * FrameworkVersionPublishImpact (never in audit metadata).
   */
  async publishVersion(
    frameworkIdOrCode: string,
    versionId: string,
    optionsOrOperatorMeta?: PublishFrameworkVersionDto | PlatformOperatorContext,
    maybeOperatorMeta?: PlatformOperatorContext,
  ): Promise<PublishFrameworkVersionResultDto> {
    const fw = await this.resolveFrameworkByIdOrCode(frameworkIdOrCode);
    const now = new Date();

    const isOptsDto =
      optionsOrOperatorMeta &&
      ('carryEntitlements' in optionsOrOperatorMeta || !('operatorId' in optionsOrOperatorMeta));
    const options: PublishFrameworkVersionDto = isOptsDto
      ? (optionsOrOperatorMeta as PublishFrameworkVersionDto)
      : {};
    const operatorMeta: PlatformOperatorContext | undefined = maybeOperatorMeta
      ? maybeOperatorMeta
      : !isOptsDto
        ? (optionsOrOperatorMeta as PlatformOperatorContext | undefined)
        : undefined;
    const carryEntitlements = options.carryEntitlements !== false;

    const txResult = await TenantContext.runSystemContext(async () => {
      return this.prisma.$transaction(async (tx) => {
        const draftVersion = await tx.frameworkVersion.findUnique({
          where: { id: versionId },
          include: {
            references: { orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }] },
          },
        });

        if (!draftVersion || draftVersion.frameworkId !== fw.id) {
          throw new NotFoundException(`Framework Version "${versionId}" not found for ${fw.code}.`);
        }

        if (draftVersion.status !== FrameworkVersionStatus.DRAFT) {
          throw new BadRequestException(
            `Only DRAFT versions can be published. Current status is "${draftVersion.status}".`,
          );
        }

        const impactDelegate = (tx as any).frameworkVersionPublishImpact;
        if (!impactDelegate?.findUnique) {
          throw new BadRequestException(
            'Publish impact tracking store is unavailable; cannot verify previewPublish precondition.',
          );
        }

        const previewRecord = await impactDelegate.findUnique({
          where: {
            frameworkVersionId_status: {
              frameworkVersionId: draftVersion.id,
              status: 'PREVIEWED',
            },
          },
        });

        if (!previewRecord) {
          throw new BadRequestException(
            'previewPublish must be executed for this exact draft version before publishing.',
          );
        }

        if (
          !previewRecord.previewedAt ||
          now.getTime() - new Date(previewRecord.previewedAt).getTime() > PUBLISH_PREVIEW_MAX_AGE_MS
        ) {
          throw new BadRequestException(
            'Publish preview has expired (exceeded 24-hour validity window). Run previewPublish again before publishing.',
          );
        }

        const previousActive = await tx.frameworkVersion.findFirst({
          where: {
            frameworkId: fw.id,
            status: FrameworkVersionStatus.ACTIVE,
          },
          include: {
            references: { orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }] },
          },
          orderBy: { createdAt: 'desc' },
        });

        const analysis = await this.analyzePublishTransition(
          tx,
          fw,
          draftVersion,
          previousActive,
          carryEntitlements,
          now,
        );

        const recomputedChecksum = computePublishPreviewChecksum({
          targetVersionId: draftVersion.id,
          targetReferences: draftVersion.references || [],
          previousActiveVersionId: previousActive?.id ?? null,
          previousActiveReferences: previousActive?.references || [],
          carryEntitlements,
          analysis,
        });

        if (previewRecord.previewChecksum !== recomputedChecksum) {
          throw new BadRequestException(
            'Publish impact has changed since previewPublish was run (references, mappings, or entitlements drifted). Run previewPublish again.',
          );
        }

        const createdEntitlements: Array<{
          entitlementId: string;
          organizationId: string;
          carriedExpiresAt: string | null;
          carriedLicenseId: string | null;
          carriedUpdatedAt: string | null;
        }> = [];

        if (previousActive) {
          // 1. Supersede all currently ACTIVE versions of this framework
          await tx.frameworkVersion.updateMany({
            where: {
              frameworkId: fw.id,
              status: FrameworkVersionStatus.ACTIVE,
            },
            data: {
              status: FrameworkVersionStatus.SUPERSEDED,
            },
          });

          // 2a. Carry forward unchanged mappings to matching identifier in new version, preserving status/reviewer lineage (never touch REJECTED)
          const repointByNewRef = new Map<string, string[]>();
          for (const r of analysis.repointRecords) {
            const list = repointByNewRef.get(r.newReferenceId) || [];
            list.push(r.mappingId);
            repointByNewRef.set(r.newReferenceId, list);
          }
          for (const [newRefId, mappingIds] of repointByNewRef.entries()) {
            if (mappingIds.length > 0) {
              await tx.controlFrameworkMapping.updateMany({
                where: {
                  id: { in: mappingIds },
                  status: { not: MappingStatus.REJECTED },
                },
                data: {
                  frameworkReferenceId: newRefId,
                },
              });
            }
          }

          // 2b. Promote pre-existing unapproved non-REJECTED mappings on target version while preserving reviewedById and reviewedAt
          for (const promo of analysis.promotionRecords) {
            await tx.controlFrameworkMapping.updateMany({
              where: {
                id: promo.targetMappingId,
                status: { not: MappingStatus.REJECTED },
              },
              data: {
                status: promo.targetStatus,
                reviewedById: promo.targetReviewedById ?? null,
                reviewedAt: promo.targetReviewedAt ? new Date(promo.targetReviewedAt) : null,
                reviewReason: null,
                reviewFlaggedAt: null,
              },
            });
          }

          // 2c. Flag removed/changed mappings as NEEDS_REVIEW (never auto-migrated, never touch REJECTED)
          const removedIds = analysis.removedFlagRecords.map((f) => f.mappingId);
          if (removedIds.length > 0) {
            await tx.controlFrameworkMapping.updateMany({
              where: {
                id: { in: removedIds },
                status: { not: MappingStatus.REJECTED },
              },
              data: {
                status: MappingStatus.NEEDS_REVIEW,
                reviewReason: `Reference was removed in ${fw.code} v${draftVersion.version}.`,
                reviewFlaggedAt: now,
              },
            });
          }

          const changedIds = analysis.changedFlagRecords.map((f) => f.mappingId);
          if (changedIds.length > 0) {
            await tx.controlFrameworkMapping.updateMany({
              where: {
                id: { in: changedIds },
                status: { not: MappingStatus.REJECTED },
              },
              data: {
                status: MappingStatus.NEEDS_REVIEW,
                reviewReason: `Reference text/normative content changed in ${fw.code} v${draftVersion.version}.`,
                reviewFlaggedAt: now,
              },
            });
          }

          // 2d. Carry forward active version-specific entitlements when carryEntitlements === true
          if (carryEntitlements && analysis.entitlementCarryCandidates.length > 0) {
            for (const candidate of analysis.entitlementCarryCandidates) {
              const createdEnt = await tx.organizationFrameworkEntitlement.create({
                data: {
                  organizationId: candidate.organizationId,
                  frameworkId: fw.id,
                  versionId: draftVersion.id,
                  licenseId: candidate.licenseId,
                  status: EntitlementStatus.ACTIVE,
                  grantedAt: now,
                  expiresAt: candidate.expiresAt,
                  source: candidate.source,
                  provenance: candidate.provenance as any,
                },
              });
              createdEntitlements.push({
                entitlementId: createdEnt.id,
                organizationId: createdEnt.organizationId,
                carriedExpiresAt: createdEnt.expiresAt
                  ? new Date(createdEnt.expiresAt).toISOString()
                  : null,
                carriedLicenseId: createdEnt.licenseId ?? null,
                carriedUpdatedAt: createdEnt.updatedAt
                  ? new Date(createdEnt.updatedAt).toISOString()
                  : now.toISOString(),
              });
            }
          }
        }

        // 3. Publish DRAFT -> ACTIVE and set supersedesVersionId
        const publishedVersion = await tx.frameworkVersion.update({
          where: { id: draftVersion.id },
          data: {
            status: FrameworkVersionStatus.ACTIVE,
            supersedesVersionId: previousActive ? previousActive.id : null,
          },
          include: {
            _count: { select: { references: true } },
          },
        });

        // Capture completion timestamp AFTER mapping & entitlement writes so @updatedAt during publish never exceeds publishedAt
        const publishCompletedAt = new Date();

        // 4. Persist exact rollback payload strictly server-side (never in AuditLogEntry metadata)
        await impactDelegate.deleteMany({
          where: { frameworkVersionId: draftVersion.id, status: 'PUBLISHED' },
        });
        await impactDelegate.update({
          where: { id: previewRecord.id },
          data: {
            status: 'PUBLISHED',
            previousVersionId: previousActive?.id ?? null,
            publishedAt: publishCompletedAt,
            carryEntitlements,
            impactedRecordsJson: {
              repoints: analysis.repointRecords.map((r) => ({
                mappingId: r.mappingId,
                previousReferenceId: r.previousReferenceId,
                expectedReferenceId: r.newReferenceId,
                expectedStatus: r.expectedStatus,
                organizationId: r.organizationId || null,
              })),
              promotions: analysis.promotionRecords,
              flags: [...analysis.removedFlagRecords, ...analysis.changedFlagRecords],
              createdEntitlements,
              preExistingTargetMappingIds: analysis.preExistingTargetMappingIds,
            },
          },
        });

        // 5. Write metadata-only AuditLogEntry per affected tenant (counts & version identifiers ONLY)
        if (this.auditLogsService) {
          const actorId = operatorMeta?.operatorId || 'PLATFORM_OPERATOR';
          for (const orgStats of analysis.organizations) {
            await this.auditLogsService.log(
              {
                organizationId: orgStats.organizationId,
                actorId,
                action: 'FRAMEWORK_VERSION_PUBLISH_IMPACT',
                entityType: 'FrameworkVersion',
                entityId: publishedVersion.id,
                metadata: {
                  code: fw.code,
                  publishedVersionId: publishedVersion.id,
                  publishedVersion: publishedVersion.version,
                  previousVersionId: previousActive?.id || null,
                  previousVersion: previousActive?.version || null,
                  repointedCount: orgStats.repointCount,
                  flaggedCount: orgStats.flagCount,
                  untouchedCount: orgStats.untouchedCount,
                  carriedEntitlementsCount: orgStats.carryEntitlementCount || 0,
                },
              },
              tx,
            );
          }
        }

        return {
          publishedVersion,
          supersededVersionId: previousActive ? previousActive.id : null,
          diffCounts: {
            added: analysis.diffResult.added.length,
            removed: analysis.diffResult.removed.length,
            changed: analysis.diffResult.changed.length,
            unchanged: analysis.diffResult.unchangedCount,
          },
          repointedMappingsCount: analysis.totals.repointCount,
          flaggedMappingsCount: analysis.totals.flagCount,
          carriedEntitlementsCount: createdEntitlements.length,
          affectedOrganizationIds: analysis.organizations.map((o) => o.organizationId),
          affectedOrgStats: analysis.organizations.map((o) => ({
            organizationId: o.organizationId,
            repointCount: o.repointCount,
            flagCount: o.flagCount,
          })),
        };
      }, { timeout: 60000 });
    });

    await this.writePlatformAuditLog(
      'FRAMEWORK_VERSION_PUBLISHED',
      'FrameworkVersion',
      txResult.publishedVersion.id,
      {
        code: fw.code,
        version: txResult.publishedVersion.version,
        supersedesVersionId: txResult.supersededVersionId,
        referenceCount: txResult.publishedVersion._count?.references || 0,
        repointedMappingsCount: txResult.repointedMappingsCount,
        flaggedMappingsCount: txResult.flaggedMappingsCount,
        carriedEntitlementsCount: txResult.carriedEntitlementsCount,
        diffCounts: txResult.diffCounts,
      },
      operatorMeta,
    );

    if (this.notificationsService && txResult.affectedOrgStats.length > 0) {
      for (const orgStat of txResult.affectedOrgStats) {
        try {
          await TenantContext.run({ organizationId: orgStat.organizationId }, async () => {
            const runNotify = () =>
              this.notificationsService!.notify({
                organizationId: orgStat.organizationId,
                type: NotificationType.FRAMEWORK_VERSION_PUBLISHED,
                message: `Framework ${fw.code} version ${txResult.publishedVersion.version} published: ${orgStat.repointCount} mapping(s) carried forward, ${orgStat.flagCount} mapping(s) flagged for review. Open /frameworks?tab=review-queue`,
                entityType: 'FrameworkVersion',
                entityId: txResult.publishedVersion.id,
              });
            if (typeof (this.prisma as any).runWithTenantTransaction === 'function') {
              await (this.prisma as any).runWithTenantTransaction(orgStat.organizationId, runNotify);
            } else {
              await runNotify();
            }
          });
        } catch (err) {
          this.logger.warn(
            `Failed to send publish notification for org ${orgStat.organizationId}: ${err instanceof Error ? err.message : 'unknown error'}`,
          );
        }
      }
    }

    return {
      publishedVersion: this.mapVersionDto(txResult.publishedVersion),
      supersededVersionId: txResult.supersededVersionId,
      diffCounts: txResult.diffCounts,
      repointedMappingsCount: txResult.repointedMappingsCount,
      flaggedMappingsCount: txResult.flaggedMappingsCount,
      carriedEntitlementsCount: txResult.carriedEntitlementsCount,
      affectedOrganizationIds: txResult.affectedOrganizationIds,
    };
  }

  /**
   * Platform-operator only: Reverses a published version transition using the stored
   * FrameworkVersionPublishImpact record — restores re-pointed and promoted mappings,
   * clears ONLY NEEDS_REVIEW flags created by this publish, deletes carried-over entitlements,
   * returns the previous version to ACTIVE, and sets the rolled-back version to DRAFT.
   */
  async rollbackPublish(
    versionId: string,
    frameworkIdOrCode?: string,
    operatorMeta?: PlatformOperatorContext,
    options: RollbackFrameworkVersionDto = {},
  ): Promise<RollbackPublishResultDto> {
    const force = Boolean(options?.force);
    const now = new Date();
    const txResult = await TenantContext.runSystemContext(async () => {
      return this.prisma.$transaction(async (tx) => {
        const targetVersion = await tx.frameworkVersion.findUnique({
          where: { id: versionId },
          include: {
            framework: { select: { id: true, code: true, name: true } },
            references: { select: { id: true } },
            _count: { select: { references: true } },
          },
        });

        if (!targetVersion) {
          throw new NotFoundException(`Framework Version "${versionId}" not found.`);
        }

        if (frameworkIdOrCode) {
          const fw = await this.resolveFrameworkByIdOrCode(frameworkIdOrCode);
          if (targetVersion.frameworkId !== fw.id) {
            throw new NotFoundException(`Framework Version "${versionId}" not found for ${fw.code}.`);
          }
        }

        const impactDelegate = (tx as any).frameworkVersionPublishImpact;
        if (!impactDelegate?.findUnique) {
          throw new BadRequestException('Publish impact tracking store is unavailable.');
        }

        const impactRecord = await impactDelegate.findUnique({
          where: {
            frameworkVersionId_status: {
              frameworkVersionId: targetVersion.id,
              status: 'PUBLISHED',
            },
          },
        });

        if (!impactRecord) {
          throw new NotFoundException(
            `No PUBLISHED impact record found to roll back for version "${targetVersion.version}".`,
          );
        }

        const records = (impactRecord.impactedRecordsJson as any) || {};
        const repoints: Array<{
          mappingId: string;
          previousReferenceId: string;
          expectedReferenceId?: string;
          expectedStatus?: string;
          organizationId?: string | null;
        }> = Array.isArray(records.repoints) ? records.repoints : [];
        const promotions: Array<any> = Array.isArray(records.promotions) ? records.promotions : [];
        const flags: Array<any> = Array.isArray(records.flags) ? records.flags : [];
        const createdEntitlements: Array<{
          entitlementId: string;
          organizationId: string;
          carriedExpiresAt?: string | null;
          carriedLicenseId?: string | null;
          carriedUpdatedAt?: string | null;
        }> = Array.isArray(records.createdEntitlements) ? records.createdEntitlements : [];
        const preExistingTargetMappingIds = new Set<string>(
          Array.isArray(records.preExistingTargetMappingIds) ? records.preExistingTargetMappingIds : [],
        );

        const publishedAt = impactRecord.publishedAt
          ? new Date(impactRecord.publishedAt)
          : impactRecord.updatedAt
            ? new Date(impactRecord.updatedAt)
            : null;

        // 0. Check post-publish changes (resolved flags, edited tracked mappings, newly created mappings on target refs)
        const trackedIds = Array.from(
          new Set([
            ...repoints.map((r) => r.mappingId),
            ...promotions.map((p) => p.targetMappingId),
            ...flags.map((f) => f.mappingId),
          ]),
        );
        const currentTrackedRows =
          trackedIds.length > 0
            ? ((await tx.controlFrameworkMapping.findMany({
                where: { id: { in: trackedIds } },
                select: {
                  id: true,
                  status: true,
                  frameworkReferenceId: true,
                  reviewReason: true,
                  reviewFlaggedAt: true,
                  reviewedById: true,
                  reviewedAt: true,
                },
              })) || [])
            : [];
        const trackedById = new Map<string, any>(currentTrackedRows.map((m: any) => [m.id, m]));

        const changedTrackedIds = new Set<string>();
        for (const f of flags) {
          const cur = trackedById.get(f.mappingId);
          if (!cur || cur.status !== MappingStatus.NEEDS_REVIEW) {
            changedTrackedIds.add(f.mappingId);
          }
        }
        for (const r of repoints) {
          const cur = trackedById.get(r.mappingId);
          if (
            !cur ||
            (r.expectedReferenceId && cur.frameworkReferenceId !== r.expectedReferenceId) ||
            (r.expectedStatus && cur.status !== r.expectedStatus)
          ) {
            changedTrackedIds.add(r.mappingId);
          }
        }
        for (const p of promotions) {
          const cur = trackedById.get(p.targetMappingId);
          if (!cur || cur.status !== p.targetStatus) {
            changedTrackedIds.add(p.targetMappingId);
          }
        }

        const targetRefIds = (targetVersion.references || []).map((r: any) => r.id).filter(Boolean);
        const mappingsOnNewRefs =
          targetRefIds.length > 0
            ? ((await tx.controlFrameworkMapping.findMany({
                where: { frameworkReferenceId: { in: targetRefIds } },
                select: { id: true, createdAt: true },
              })) || [])
            : [];
        const knownFromPublish = new Set<string>([
          ...repoints.map((r) => r.mappingId),
          ...promotions.map((p) => p.targetMappingId),
          ...Array.from(preExistingTargetMappingIds),
        ]);
        const newlyCreatedOnTarget = mappingsOnNewRefs.filter((m: any) => !knownFromPublish.has(m.id));

        const postPublishChanges = {
          resolvedOrEditedMappingsCount: changedTrackedIds.size,
          newlyCreatedMappingsCount: newlyCreatedOnTarget.length,
          totalAffectedCount: changedTrackedIds.size + newlyCreatedOnTarget.length,
        };

        if (postPublishChanges.totalAffectedCount > 0 && !force) {
          throw new ConflictException(
            `Rollback refused: ${postPublishChanges.resolvedOrEditedMappingsCount} mapping(s) from this publish were resolved or edited and ${postPublishChanges.newlyCreatedMappingsCount} new mapping(s) were created on "${targetVersion.version}" since publish. Re-run with force=true to override.`,
          );
        }

        const orgBuckets = new Map<
          string,
          { restoredCount: number; clearedFlagsCount: number; revokedEntitlementsCount: number }
        >();
        const getOrg = (orgId?: string | null) => {
          if (!orgId) return null;
          const cur = orgBuckets.get(orgId) || {
            restoredCount: 0,
            clearedFlagsCount: 0,
            revokedEntitlementsCount: 0,
          };
          orgBuckets.set(orgId, cur);
          return cur;
        };

        // 1. Restore re-pointed mappings back to previousReferenceId (NEVER touch REJECTED mappings)
        let restoredCount = 0;
        const repointByPrevRef = new Map<string, string[]>();
        for (const r of repoints) {
          const cur = trackedById.get(r.mappingId);
          if (cur?.status === MappingStatus.REJECTED) {
            continue;
          }
          const list = repointByPrevRef.get(r.previousReferenceId) || [];
          list.push(r.mappingId);
          repointByPrevRef.set(r.previousReferenceId, list);
          const b = getOrg(r.organizationId);
          if (b) b.restoredCount++;
        }
        for (const [prevRefId, mappingIds] of repointByPrevRef.entries()) {
          if (mappingIds.length > 0) {
            const res = await tx.controlFrameworkMapping.updateMany({
              where: { id: { in: mappingIds }, status: { not: MappingStatus.REJECTED } },
              data: { frameworkReferenceId: prevRefId },
            });
            restoredCount += res?.count ?? mappingIds.length;
          }
        }

        // 2. Restore promoted duplicate mappings back to their prior status (NEVER touch REJECTED mappings)
        for (const p of promotions) {
          const cur = trackedById.get(p.targetMappingId);
          if (cur?.status === MappingStatus.REJECTED) {
            continue;
          }
          const res = await tx.controlFrameworkMapping.updateMany({
            where: { id: p.targetMappingId, status: { not: MappingStatus.REJECTED } },
            data: {
              status: p.previousStatus,
              reviewedById: p.previousReviewedById,
              reviewedAt: p.previousReviewedAt ? new Date(p.previousReviewedAt) : null,
              reviewReason: p.previousReviewReason ?? null,
              reviewFlaggedAt: p.previousReviewFlaggedAt ? new Date(p.previousReviewFlaggedAt) : null,
            },
          });
          const count = res?.count ?? 1;
          restoredCount += count;
          if (count > 0) {
            const b = getOrg(p.organizationId);
            if (b) b.restoredCount++;
          }
        }

        // 3. Clear ONLY NEEDS_REVIEW flags created by this publish (never touches REJECTED or resolved rows)
        let clearedFlagsCount = 0;
        for (const f of flags) {
          const res = await tx.controlFrameworkMapping.updateMany({
            where: { id: f.mappingId, status: MappingStatus.NEEDS_REVIEW },
            data: {
              status: f.previousStatus,
              reviewReason: f.previousReviewReason ?? null,
              reviewFlaggedAt: f.previousReviewFlaggedAt ? new Date(f.previousReviewFlaggedAt) : null,
            },
          });
          const count = res?.count ?? 0;
          clearedFlagsCount += count;
          if (count > 0) {
            const b = getOrg(f.organizationId);
            if (b) b.clearedFlagsCount++;
          }
        }

        // 4. Delete entitlements carried forward by this publish, NEVER deleting renewed entitlements
        let revokedEntitlementsCount = 0;
        let skippedRenewedEntitlementsCount = 0;
        const deletableEntIds: string[] = [];
        const entIds = createdEntitlements.map((e) => e.entitlementId);
        if (entIds.length > 0 && tx.organizationFrameworkEntitlement) {
          const existingEnts = tx.organizationFrameworkEntitlement.findMany
            ? await tx.organizationFrameworkEntitlement.findMany({
                where: { id: { in: entIds } },
              })
            : [];
          const entById = new Map<string, any>((existingEnts || []).map((ent: any) => [ent.id, ent]));

          for (const e of createdEntitlements) {
            const currentEnt = entById.get(e.entitlementId);
            if (!currentEnt) continue;

            const currentExpiresIso = currentEnt.expiresAt
              ? new Date(currentEnt.expiresAt).toISOString()
              : null;
            const currentUpdatedMs = currentEnt.updatedAt
              ? new Date(currentEnt.updatedAt).getTime()
              : null;
            const currentCreatedMs = currentEnt.createdAt
              ? new Date(currentEnt.createdAt).getTime()
              : null;
            const carriedUpdatedMs = e.carriedUpdatedAt
              ? new Date(e.carriedUpdatedAt).getTime()
              : null;

            const isRenewed =
              (e.carriedExpiresAt ?? null) !== currentExpiresIso ||
              (e.carriedLicenseId ?? null) !== (currentEnt.licenseId ?? null) ||
              Boolean((currentEnt.provenance as any)?.renewed) ||
              (currentUpdatedMs !== null &&
                currentCreatedMs !== null &&
                currentUpdatedMs > currentCreatedMs) ||
              (currentUpdatedMs !== null &&
                carriedUpdatedMs !== null &&
                currentUpdatedMs > carriedUpdatedMs);

            if (isRenewed) {
              skippedRenewedEntitlementsCount++;
              continue;
            }

            deletableEntIds.push(e.entitlementId);
            const b = getOrg(e.organizationId);
            if (b) b.revokedEntitlementsCount++;
          }

          if (deletableEntIds.length > 0 && tx.organizationFrameworkEntitlement.deleteMany) {
            const delRes = await tx.organizationFrameworkEntitlement.deleteMany({
              where: { id: { in: deletableEntIds } },
            });
            revokedEntitlementsCount = delRes?.count ?? deletableEntIds.length;
          }
        }

        // 5. Return previous version to ACTIVE and published version to DRAFT
        const prevVersionId: string | null = impactRecord.previousVersionId ?? targetVersion.supersedesVersionId ?? null;
        let previousVersion: any = null;
        if (prevVersionId) {
          previousVersion = await tx.frameworkVersion.update({
            where: { id: prevVersionId },
            data: { status: FrameworkVersionStatus.ACTIVE },
          });
        }

        const revertedVersion = await tx.frameworkVersion.update({
          where: { id: targetVersion.id },
          data: {
            status: FrameworkVersionStatus.DRAFT,
            supersedesVersionId: null,
          },
          include: { _count: { select: { references: true } } },
        });

        await impactDelegate.deleteMany({
          where: { frameworkVersionId: targetVersion.id, status: 'ROLLED_BACK' },
        });
        await impactDelegate.update({
          where: { id: impactRecord.id },
          data: {
            status: 'ROLLED_BACK',
            rolledBackAt: now,
          },
        });

        // 6. Metadata-only per-org rollback audit logs (counts & version identifiers only)
        if (this.auditLogsService) {
          const actorId = operatorMeta?.operatorId || 'PLATFORM_OPERATOR';
          for (const [orgId, counts] of orgBuckets.entries()) {
            await this.auditLogsService.log(
              {
                organizationId: orgId,
                actorId,
                action: 'FRAMEWORK_VERSION_PUBLISH_ROLLED_BACK',
                entityType: 'FrameworkVersion',
                entityId: revertedVersion.id,
                metadata: {
                  code: targetVersion.framework.code,
                  rolledBackVersionId: revertedVersion.id,
                  rolledBackVersion: revertedVersion.version,
                  restoredActiveVersionId: prevVersionId,
                  restoredActiveVersion: previousVersion?.version || null,
                  restoredMappingsCount: counts.restoredCount,
                  clearedFlagsCount: counts.clearedFlagsCount,
                  revokedEntitlementsCount: counts.revokedEntitlementsCount,
                  forced: force,
                },
              },
              tx,
            );
          }
        }

        return {
          frameworkCode: targetVersion.framework.code,
          revertedVersion,
          restoredActiveVersionId: prevVersionId,
          restoredMappingsCount: restoredCount,
          clearedFlagsCount,
          revokedEntitlementsCount,
          skippedRenewedEntitlementsCount,
          forced: force,
          postPublishChanges,
          affectedOrganizationIds: Array.from(orgBuckets.keys()).sort(),
        };
      });
    });

    await this.writePlatformAuditLog(
      'FRAMEWORK_VERSION_PUBLISH_ROLLED_BACK',
      'FrameworkVersion',
      txResult.revertedVersion.id,
      {
        code: txResult.frameworkCode,
        version: txResult.revertedVersion.version,
        restoredActiveVersionId: txResult.restoredActiveVersionId,
        restoredMappingsCount: txResult.restoredMappingsCount,
        clearedFlagsCount: txResult.clearedFlagsCount,
        revokedEntitlementsCount: txResult.revokedEntitlementsCount,
        skippedRenewedEntitlementsCount: txResult.skippedRenewedEntitlementsCount,
        forced: txResult.forced,
      },
      operatorMeta,
    );

    return {
      rolledBackVersion: this.mapVersionDto(txResult.revertedVersion),
      restoredActiveVersionId: txResult.restoredActiveVersionId,
      restoredMappingsCount: txResult.restoredMappingsCount,
      clearedFlagsCount: txResult.clearedFlagsCount,
      revokedEntitlementsCount: txResult.revokedEntitlementsCount,
      skippedRenewedEntitlementsCount: txResult.skippedRenewedEntitlementsCount,
      forced: txResult.forced,
      postPublishChanges: txResult.postPublishChanges,
      affectedOrganizationIds: txResult.affectedOrganizationIds,
    };
  }

  /**
   * Platform-operator only: Retires a FrameworkVersion and writes metadata-only audit entry.
   */
  async retireVersion(
    frameworkIdOrCode: string,
    versionId: string,
    operatorMeta?: PlatformOperatorContext,
  ): Promise<FrameworkVersionDto> {
    const fw = await this.resolveFrameworkByIdOrCode(frameworkIdOrCode);
    const version = await this.prisma.frameworkVersion.findUnique({
      where: { id: versionId },
      include: { _count: { select: { references: true } } },
    });

    if (!version || version.frameworkId !== fw.id) {
      throw new NotFoundException(`Framework Version "${versionId}" not found for ${fw.code}.`);
    }

    if (version.status === FrameworkVersionStatus.RETIRED) {
      throw new BadRequestException(`Framework Version "${version.version}" is already retired.`);
    }

    const updated = await this.prisma.frameworkVersion.update({
      where: { id: version.id },
      data: { status: FrameworkVersionStatus.RETIRED },
      include: { _count: { select: { references: true } } },
    });

    await this.writePlatformAuditLog(
      'FRAMEWORK_VERSION_RETIRED',
      'FrameworkVersion',
      updated.id,
      {
        code: fw.code,
        version: updated.version,
        previousStatus: version.status,
        referenceCount: updated._count?.references || 0,
      },
      operatorMeta,
    );

    return this.mapVersionDto(updated);
  }

  /**
   * Tenant-scoped review queue: lists ControlFrameworkMapping rows in NEEDS_REVIEW (or requested status)
   * bounded strictly by ResourceAuthorizationService scope and organizationId.
   */
  async getMappingReviewQueue(
    authCtx: ResourceAuthContext,
    query?: { status?: MappingStatus; frameworkIdOrCode?: string },
  ): Promise<MappingReviewQueueItemDto[]> {
    const scopeWhere = this.resourceAuthService
      ? await this.resourceAuthService.getScopeWhereClause(authCtx)
      : { organizationId: authCtx.organizationId };

    const targetStatus = query?.status || MappingStatus.NEEDS_REVIEW;
    const where: any = {
      control: { ...scopeWhere, deletedAt: null },
      status: targetStatus,
    };

    if (query?.frameworkIdOrCode) {
      const fw = await this.resolveFrameworkByIdOrCode(query.frameworkIdOrCode);
      await this.frameworkEntitlementsService.assertEntitled(authCtx.organizationId, fw.id);
      where.OR = [
        { frameworkReference: { frameworkVersion: { frameworkId: fw.id } } },
        { frameworkClause: { frameworkId: fw.id } },
      ];
    }

    const mappings = await this.prisma.controlFrameworkMapping.findMany({
      where,
      include: {
        control: {
          select: { id: true, name: true, category: true },
        },
        frameworkClause: {
          include: { framework: { select: { id: true, code: true, name: true } } },
        },
        frameworkReference: {
          include: {
            frameworkVersion: {
              include: { framework: { select: { id: true, code: true, name: true } } },
            },
          },
        },
      },
      orderBy: [{ reviewFlaggedAt: 'desc' }, { createdAt: 'desc' }],
    });

    const frameworkIds = Array.from(
      new Set(
        mappings
          .map((m: any) => m.frameworkReference?.frameworkVersion?.framework?.id || m.frameworkClause?.framework?.id)
          .filter(Boolean),
      ),
    ) as string[];

    const activeVersions = frameworkIds.length > 0
      ? await this.prisma.frameworkVersion.findMany({
          where: { frameworkId: { in: frameworkIds }, status: FrameworkVersionStatus.ACTIVE },
          include: {
            references: { select: { id: true, identifier: true, title: true } },
          },
          orderBy: { createdAt: 'desc' },
        })
      : [];

    const activeVersionByFwId = new Map<string, any>();
    for (const v of activeVersions) {
      if (!activeVersionByFwId.has(v.frameworkId)) {
        activeVersionByFwId.set(v.frameworkId, v);
      }
    }

    return mappings.map((m: any) => {
      const fw = m.frameworkReference?.frameworkVersion?.framework || m.frameworkClause?.framework || null;
      const ver = m.frameworkReference?.frameworkVersion || null;
      const identifier = m.frameworkReference?.identifier || m.frameworkClause?.code || null;
      const activeVer = fw?.id ? activeVersionByFwId.get(fw.id) : null;
      const matchedActiveRef =
        activeVer && identifier
          ? activeVer.references?.find((r: any) => r.identifier === identifier) || null
          : null;

      return {
        id: m.id,
        controlId: m.controlId,
        controlName: m.control?.name || 'Control',
        controlCategory: m.control?.category ?? null,
        frameworkCode: fw?.code ?? null,
        frameworkName: fw?.name ?? null,
        frameworkVersionId: ver?.id ?? null,
        frameworkVersion: ver?.version ?? null,
        frameworkReferenceId: m.frameworkReferenceId ?? null,
        referenceIdentifier: identifier,
        referenceTitle: m.frameworkReference?.title || m.frameworkClause?.title || null,
        activeVersionId: activeVer?.id ?? null,
        activeVersion: activeVer?.version ?? null,
        suggestedTargetReferenceId: matchedActiveRef?.id ?? null,
        suggestedTargetReferenceTitle: matchedActiveRef?.title ?? null,
        status: m.status as MappingStatus,
        reviewReason: m.reviewReason ?? null,
        reviewFlaggedAt: m.reviewFlaggedAt ? m.reviewFlaggedAt.toISOString() : null,
        reviewedById: m.reviewedById ?? null,
        reviewedAt: m.reviewedAt ? m.reviewedAt.toISOString() : null,
        createdAt: m.createdAt.toISOString(),
      };
    });
  }

  /**
   * Resolves a flagged mapping in the tenant's review queue (CONFIRM / REMAP / REJECT).
   * Enforces tenant isolation via ResourceAuthorizationService scope.
   */
  async resolveMappingReview(
    authCtx: ResourceAuthContext,
    mappingId: string,
    dto: ResolveMappingReviewDto,
  ): Promise<MappingReviewQueueItemDto> {
    const scopeWhere = this.resourceAuthService
      ? await this.resourceAuthService.getScopeWhereClause(authCtx)
      : { organizationId: authCtx.organizationId };

    const mapping = await this.prisma.controlFrameworkMapping.findFirst({
      where: {
        id: mappingId,
        control: { ...scopeWhere, deletedAt: null },
      },
      include: {
        control: { select: { id: true, name: true, category: true, organizationId: true } },
        frameworkReference: {
          include: { frameworkVersion: { include: { framework: { select: { id: true, code: true, name: true } } } } },
        },
        frameworkClause: {
          include: { framework: { select: { id: true, code: true, name: true } } },
        },
      },
    });

    if (!mapping) {
      throw new NotFoundException(`Mapping "${mappingId}" not found in organization review queue.`);
    }

    const now = new Date();
    let updated: any;
    let auditAction = 'MAPPING_REVIEW_CONFIRMED';

    if (dto.action === 'CONFIRM') {
      updated = await this.prisma.controlFrameworkMapping.update({
        where: { id: mapping.id },
        data: {
          status: MappingStatus.APPROVED,
          reviewedById: authCtx.userId,
          reviewedAt: now,
          reviewReason: dto.note?.trim() || 'Confirmed by human reviewer',
          reviewFlaggedAt: null,
        },
        include: {
          control: { select: { id: true, name: true, category: true } },
          frameworkReference: {
            include: { frameworkVersion: { include: { framework: { select: { id: true, code: true, name: true } } } } },
          },
          frameworkClause: {
            include: { framework: { select: { id: true, code: true, name: true } } },
          },
        },
      });
    } else if (dto.action === 'REMAP') {
      if (!dto.newFrameworkReferenceId) {
        throw new BadRequestException('newFrameworkReferenceId is required when action is REMAP.');
      }

      const targetRef = await this.prisma.frameworkReference.findUnique({
        where: { id: dto.newFrameworkReferenceId },
        include: {
          frameworkVersion: { include: { framework: { select: { id: true, code: true, name: true } } } },
        },
      });

      if (!targetRef || targetRef.frameworkVersion.status === FrameworkVersionStatus.DRAFT) {
        throw new NotFoundException(`Target framework reference "${dto.newFrameworkReferenceId}" not found.`);
      }

      await this.frameworkEntitlementsService.assertEntitled(
        authCtx.organizationId,
        targetRef.frameworkVersion.frameworkId,
        targetRef.frameworkVersionId,
      );

      auditAction = 'MAPPING_REVIEW_REMAPPED';
      updated = await this.prisma.controlFrameworkMapping.update({
        where: { id: mapping.id },
        data: {
          frameworkReferenceId: targetRef.id,
          frameworkClauseId: null,
          status: MappingStatus.OVERRIDDEN,
          confidenceScore: null,
          reviewedById: authCtx.userId,
          reviewedAt: now,
          reviewReason: dto.note?.trim() || `Re-mapped to ${targetRef.identifier} (v${targetRef.frameworkVersion.version})`,
          reviewFlaggedAt: null,
        },
        include: {
          control: { select: { id: true, name: true, category: true } },
          frameworkReference: {
            include: { frameworkVersion: { include: { framework: { select: { id: true, code: true, name: true } } } } },
          },
          frameworkClause: {
            include: { framework: { select: { id: true, code: true, name: true } } },
          },
        },
      });
    } else if (dto.action === 'REJECT') {
      auditAction = 'MAPPING_REVIEW_REJECTED';
      updated = await this.prisma.controlFrameworkMapping.update({
        where: { id: mapping.id },
        data: {
          status: MappingStatus.REJECTED,
          reviewedById: authCtx.userId,
          reviewedAt: now,
          reviewReason: dto.note?.trim() || 'Rejected during version change review',
          reviewFlaggedAt: null,
        },
        include: {
          control: { select: { id: true, name: true, category: true } },
          frameworkReference: {
            include: { frameworkVersion: { include: { framework: { select: { id: true, code: true, name: true } } } } },
          },
          frameworkClause: {
            include: { framework: { select: { id: true, code: true, name: true } } },
          },
        },
      });
    } else {
      throw new BadRequestException(`Unsupported review action: "${(dto as any).action}"`);
    }

    if (this.auditLogsService) {
      await this.auditLogsService.log({
        organizationId: authCtx.organizationId,
        actorId: authCtx.userId,
        action: auditAction,
        entityType: 'ControlFrameworkMapping',
        entityId: mapping.id,
        metadata: {
          mappingId: mapping.id,
          controlId: mapping.controlId,
          previousStatus: mapping.status,
          newStatus: updated.status,
          newFrameworkReferenceId: updated.frameworkReferenceId || null,
          action: dto.action,
        },
      });
    }

    const fw = updated.frameworkReference?.frameworkVersion?.framework || updated.frameworkClause?.framework || null;
    const ver = updated.frameworkReference?.frameworkVersion || null;

    return {
      id: updated.id,
      controlId: updated.controlId,
      controlName: updated.control?.name || 'Control',
      controlCategory: updated.control?.category ?? null,
      frameworkCode: fw?.code ?? null,
      frameworkName: fw?.name ?? null,
      frameworkVersionId: ver?.id ?? null,
      frameworkVersion: ver?.version ?? null,
      frameworkReferenceId: updated.frameworkReferenceId ?? null,
      referenceIdentifier: updated.frameworkReference?.identifier || updated.frameworkClause?.code || null,
      referenceTitle: updated.frameworkReference?.title || updated.frameworkClause?.title || null,
      status: updated.status as MappingStatus,
      reviewReason: updated.reviewReason ?? null,
      reviewFlaggedAt: updated.reviewFlaggedAt ? updated.reviewFlaggedAt.toISOString() : null,
      reviewedById: updated.reviewedById ?? null,
      reviewedAt: updated.reviewedAt ? updated.reviewedAt.toISOString() : null,
      createdAt: updated.createdAt.toISOString(),
    };
  }

  /**
   * Platform-operator only: Imports a custom framework definition and writes metadata-only AuditLogEntry.
   */
  async importCustomFramework(
    dto: CustomFrameworkImportDto,
    operatorMeta?: PlatformOperatorContext,
  ): Promise<FrameworkItemDto> {
    const refCount = Array.isArray(dto?.clauses) ? dto.clauses.length : 0;
    const versionStr = dto?.version || '1.0';

    if (!dto.code || !dto.name || !Array.isArray(dto.clauses) || dto.clauses.length === 0) {
      await this.writePlatformAuditLog(
        'FRAMEWORK_IMPORT_FAILED',
        'Framework',
        dto?.code || 'UNKNOWN',
        { code: dto?.code || null, version: versionStr, referenceCount: refCount, outcome: 'FAILED', reason: 'INVALID_PAYLOAD' },
        operatorMeta,
      );
      throw new BadRequestException('Framework import payload must contain code, name, and at least one clause.');
    }

    // Check if framework code exists
    const existing = await this.prisma.framework.findFirst({
      where: { code: dto.code as any },
    });

    if (existing) {
      await this.writePlatformAuditLog(
        'FRAMEWORK_IMPORT_FAILED',
        'Framework',
        existing.id,
        { code: dto.code, version: versionStr, referenceCount: refCount, outcome: 'FAILED', reason: 'ALREADY_EXISTS' },
        operatorMeta,
      );
      throw new BadRequestException(`Framework with code ${dto.code} already exists.`);
    }

    // Validate clause code uniqueness
    const codes = new Set<string>();
    for (const c of dto.clauses) {
      if (!c.code || !c.title) {
        await this.writePlatformAuditLog(
          'FRAMEWORK_IMPORT_FAILED',
          'Framework',
          dto.code,
          { code: dto.code, version: versionStr, referenceCount: refCount, outcome: 'FAILED', reason: 'INVALID_CLAUSE' },
          operatorMeta,
        );
        throw new BadRequestException('Each clause must contain a non-empty code and title.');
      }
      if (codes.has(c.code)) {
        await this.writePlatformAuditLog(
          'FRAMEWORK_IMPORT_FAILED',
          'Framework',
          dto.code,
          { code: dto.code, version: versionStr, referenceCount: refCount, outcome: 'FAILED', reason: 'DUPLICATE_CLAUSE' },
          operatorMeta,
        );
        throw new BadRequestException(`Duplicate clause code ${c.code} in import payload.`);
      }
      codes.add(c.code);
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const fw = await tx.framework.create({
        data: {
          code: dto.code as any,
          name: dto.name,
          clauses: {
            create: dto.clauses.map((c) => ({
              code: c.code,
              title: c.title,
            })),
          },
          versions: {
            create: {
              version: versionStr,
              name: `${dto.name} v${versionStr}`,
              status: 'ACTIVE',
              publisher: 'Platform Import',
              retrievedAt: new Date(),
              verifiedById: null,
              verifiedAt: null,
              checksum: crypto
                .createHash('sha256')
                .update(JSON.stringify(dto.clauses.map((c) => ({ code: c.code, title: c.title }))))
                .digest('hex'),
              provenance: { source: 'Platform Operator Import' },
              references: {
                create: dto.clauses.map((c) => ({
                  type: 'CLAUSE',
                  identifier: c.code,
                  title: c.title,
                  description: c.description || c.title,
                })),
              },
            },
          },
        },
        include: {
          clauses: true,
          _count: { select: { clauses: true } },
        },
      });
      return fw;
    });

    await this.writePlatformAuditLog(
      'FRAMEWORK_IMPORTED',
      'Framework',
      created.id,
      {
        code: created.code,
        version: versionStr,
        referenceCount: created._count.clauses,
        outcome: 'SUCCESS',
      },
      operatorMeta,
    );

    return {
      id: created.id,
      code: created.code,
      name: created.name,
      description: dto.description || `Custom framework (${created.code}).`,
      isSystem: false,
      clausesCount: created._count.clauses,
      clauses: created.clauses.map((c) => ({
        id: c.id,
        frameworkId: c.frameworkId,
        code: c.code,
        title: c.title,
        description: null,
      })),
      createdAt: created.createdAt.toISOString(),
    };
  }
}
