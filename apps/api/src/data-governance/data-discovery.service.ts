import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ApprovalEngineService } from '../approval/approval-engine.service';
import { ComplianceTasksService } from '../compliance-tasks/compliance-tasks.service';
import { ConsentIntegrationsService } from '../consent/consent-integrations.service';
import { detectExternalRefPii } from '../consent/consent-crypto.util';
import { TenantContext } from '../tenant/tenant.context';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import { DecisionAction, ObligationCadence, Role, TaskStatus } from '@omnigrc/shared';

const ALLOWED_CATEGORIES = new Set([
  'IDENTITY',
  'CONTACT',
  'HEALTH',
  'FINANCIAL',
  'BIOMETRIC',
  'CHILDREN',
  'OTHER',
]);
const ALLOWED_SENSITIVITIES = new Set(['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED']);
const ALLOWED_FINDING_TYPES = new Set([
  'STALE_DATA',
  'DUPLICATE_COPY',
  'CLASSIFICATION_SUGGESTION',
  'UNLABELLED_REPOSITORY',
]);

const DISALLOWED_PII_FIELDS = [
  'email',
  'phone',
  'mobile',
  'ssn',
  'aadhaar',
  'pan',
  'patientname',
  'customername',
  'fullname',
  'firstname',
  'lastname',
  'dob',
  'dateofbirth',
  'address',
  'cardnumber',
];

function assertNoPiiText(label: string, value: unknown): void {
  if (typeof value !== 'string' || !value.trim()) return;
  const trimmed = value.trim();
  const reasons = new Set<string>(detectExternalRefPii(trimmed) || []);
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(trimmed)) reasons.add('EMAIL_EMBEDDED');
  if (/\b\d{3}-\d{2}-\d{4}\b/.test(trimmed)) reasons.add('SSN_FORMAT');
  if (/\b[A-Z]{5}\d{4}[A-Z]\b/.test(trimmed)) reasons.add('PAN_FORMAT');
  if (/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/.test(trimmed)) reasons.add('AADHAAR_FORMAT');
  if (/\b(?:\+?\d{1,3}[\s-]?)?\(?\d{3,5}\)?[\s.-]\d{3,4}[\s.-]\d{4}\b/.test(trimmed)) reasons.add('PHONE_FORMAT');
  if (reasons.size > 0) {
    throw new BadRequestException(
      `Personal data rejected in "${label}" (${Array.from(reasons).join(', ')}). Submit system/element metadata and hashes only.`,
    );
  }
}

function assertNoPiiKeys(obj: Record<string, any>): void {
  for (const k of Object.keys(obj || {})) {
    const norm = k.toLowerCase().replace(/[^a-z]/g, '');
    if (DISALLOWED_PII_FIELDS.includes(norm)) {
      throw new BadRequestException(
        `Disallowed personal-data field "${k}". Only metadata fields are accepted.`,
      );
    }
  }
}

@Injectable()
export class DataDiscoveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly approvalEngineService: ApprovalEngineService,
    private readonly complianceTasksService: ComplianceTasksService,
    @Optional() private readonly consentIntegrationsService?: ConsentIntegrationsService,
  ) {}

  // ==========================================
  // 1. MINIMAL SYSTEM REGISTER (J0.4)
  // ==========================================

  async listSystems(organizationId: string) {
    return TenantContext.run({ organizationId }, async () => {
      const [registeredSystems, assets] = await Promise.all([
        this.prisma.registeredSystem.findMany({
          where: { organizationId, deletedAt: null },
          orderBy: { name: 'asc' },
        }),
        this.prisma.asset.findMany({
          where: { organizationId, deletedAt: null },
          select: { id: true, name: true, owner: true, type: true },
          orderBy: { name: 'asc' },
        }),
      ]);
      return { registeredSystems, assets };
    });
  }

  async createSystem(
    organizationId: string,
    actorId: string,
    dto: { name: string; owner?: string; type?: string; environment?: string; assetId?: string },
  ) {
    if (!dto?.name?.trim()) {
      throw new BadRequestException('System name is required.');
    }
    return TenantContext.run({ organizationId }, async () => {
      const created = await this.prisma.registeredSystem.create({
        data: {
          organizationId,
          name: dto.name.trim(),
          owner: dto.owner?.trim() || null,
          type: dto.type?.trim().toUpperCase() || 'APPLICATION',
          environment: dto.environment?.trim().toUpperCase() || 'PRODUCTION',
          assetId: dto.assetId || null,
        },
      });
      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'REGISTERED_SYSTEM_CREATED',
        entityType: 'REGISTERED_SYSTEM',
        entityId: created.id,
        metadata: { name: created.name, type: created.type, environment: created.environment },
      });
      return created;
    });
  }

  async deleteSystem(organizationId: string, actorId: string, id: string) {
    return TenantContext.run({ organizationId }, async () => {
      const existing = await this.prisma.registeredSystem.findFirst({
        where: { id, organizationId, deletedAt: null },
      });
      if (!existing) throw new NotFoundException(`Registered system "${id}" not found.`);
      await this.prisma.registeredSystem.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'REGISTERED_SYSTEM_DELETED',
        entityType: 'REGISTERED_SYSTEM',
        entityId: id,
        metadata: { name: existing.name },
      });
      return { deleted: true, id };
    });
  }

  // ==========================================
  // 2. INBOUND DISCOVERY API (J1)
  // ==========================================

  async batchUpsertElements(
    organizationId: string,
    actorId: string,
    sourceSystemName: string,
    body: { elements?: any[]; dryRun?: boolean },
  ) {
    const elements = Array.isArray(body?.elements) ? body.elements : [];
    if (elements.length === 0) {
      throw new BadRequestException('elements array must contain at least 1 item.');
    }
    if (elements.length > 500) {
      throw new BadRequestException(`Batch size ${elements.length} exceeds maximum of 500.`);
    }
    const dryRun = Boolean(body?.dryRun);

    return TenantContext.run({ organizationId }, async () => {
      const [assets, regSystems] = await Promise.all([
        this.prisma.asset.findMany({
          where: { organizationId, deletedAt: null },
          select: { id: true, name: true },
        }),
        this.prisma.registeredSystem.findMany({
          where: { organizationId, deletedAt: null },
          select: { id: true, name: true },
        }),
      ]);
      const assetById = new Map(assets.map((a) => [a.id, a]));
      const assetByName = new Map(assets.map((a) => [a.name.toLowerCase(), a]));
      const regById = new Map(regSystems.map((r) => [r.id, r]));
      const regByName = new Map(regSystems.map((r) => [r.name.toLowerCase(), r]));

      const results: Array<{ externalId: string; action: 'CREATE' | 'UPDATE'; id?: string }> = [];
      let created = 0;
      let updated = 0;

      for (const item of elements) {
        assertNoPiiKeys(item || {});
        const externalId = String(item?.externalId || '').trim();
        const name = String(item?.name || '').trim();
        if (!externalId) {
          throw new BadRequestException('Each element requires a non-empty externalId.');
        }
        if (!name) {
          throw new BadRequestException(`Element "${externalId}" requires a name.`);
        }
        assertNoPiiText('externalId', externalId);
        assertNoPiiText('name', name);
        assertNoPiiText('description', item?.description);

        const category = String(item?.category || 'OTHER').toUpperCase();
        const sensitivity = String(item?.sensitivity || 'INTERNAL').toUpperCase();
        if (!ALLOWED_CATEGORIES.has(category)) {
          throw new BadRequestException(`Invalid category "${category}" for "${externalId}".`);
        }
        if (!ALLOWED_SENSITIVITIES.has(sensitivity)) {
          throw new BadRequestException(
            `Invalid sensitivity "${sensitivity}" for "${externalId}".`,
          );
        }

        const sysRef = String(item?.systemRef || item?.assetName || '').trim();
        const matchedAsset = sysRef
          ? assetById.get(sysRef) || assetByName.get(sysRef.toLowerCase())
          : null;
        const matchedReg = !matchedAsset && sysRef
          ? regById.get(sysRef) || regByName.get(sysRef.toLowerCase())
          : null;

        const existing = await this.prisma.dataElement.findFirst({
          where: { organizationId, externalId },
          select: { id: true },
        });

        const purposeCodes: string[] = Array.isArray(item?.purposeCodes)
          ? Array.from(
              new Set<string>(
                item.purposeCodes
                  .map((p: unknown) => String(p || '').trim().toUpperCase())
                  .filter(Boolean),
              ),
            )
          : [];

        if (dryRun) {
          results.push({ externalId, action: existing ? 'UPDATE' : 'CREATE', id: existing?.id });
          if (existing) updated++;
          else created++;
          continue;
        }

        if (existing) {
          const row = await this.prisma.dataElement.update({
            where: { id: existing.id },
            data: {
              name,
              description: item?.description ? String(item.description).trim() : null,
              category: category as any,
              sensitivity: sensitivity as any,
              assetId: matchedAsset?.id ?? undefined,
              registeredSystemId: matchedReg?.id ?? undefined,
              purposeCodes,
              crossBorder: Boolean(item?.crossBorder),
              source: 'TOOL' as any,
              externalToolRef: sourceSystemName,
              deletedAt: null,
            },
          });
          results.push({ externalId, action: 'UPDATE', id: row.id });
          updated++;
        } else {
          const row = await this.prisma.dataElement.create({
            data: {
              organizationId,
              externalId,
              name,
              description: item?.description ? String(item.description).trim() : null,
              category: category as any,
              sensitivity: sensitivity as any,
              assetId: matchedAsset?.id || null,
              registeredSystemId: matchedReg?.id || null,
              purposeCodes,
              crossBorder: Boolean(item?.crossBorder),
              source: 'TOOL' as any,
              externalToolRef: sourceSystemName,
              createdById: actorId,
            },
          });
          results.push({ externalId, action: 'CREATE', id: row.id });
          created++;
        }
      }

      if (!dryRun) {
        await this.auditLogsService.log({
          organizationId,
          actorId,
          action: 'DATA_DISCOVERY_BATCH_UPSERT',
          entityType: 'DATA_ELEMENT',
          entityId: organizationId,
          metadata: { sourceSystemName, total: elements.length, created, updated },
        });
      }

      return {
        dryRun,
        total: elements.length,
        created,
        updated,
        results,
      };
    });
  }

  async ingestFinding(
    organizationId: string,
    actorId: string,
    sourceKeyId: string,
    sourceSystemName: string,
    body: any,
  ) {
    assertNoPiiKeys(body || {});
    const type = String(body?.type || '').trim().toUpperCase();
    if (!ALLOWED_FINDING_TYPES.has(type)) {
      throw new BadRequestException(
        `Invalid finding type "${type}". Must be one of: ${Array.from(ALLOWED_FINDING_TYPES).join(', ')}`,
      );
    }
    const detail = String(body?.detail || '').trim();
    if (!detail) {
      throw new BadRequestException('detail is required.');
    }
    assertNoPiiText('systemRef', body?.systemRef);
    assertNoPiiText('elementRef', body?.elementRef);
    assertNoPiiText('detail', detail);
    assertNoPiiText('evidenceHash', body?.evidenceHash);

    const systemRef = body?.systemRef ? String(body.systemRef).trim() : null;
    const elementRef = body?.elementRef ? String(body.elementRef).trim() : null;
    const evidenceHash = body?.evidenceHash ? String(body.evidenceHash).trim() : null;
    const suggestedCategory = body?.suggestedCategory
      ? String(body.suggestedCategory).trim().toUpperCase()
      : null;
    const suggestedSensitivity = body?.suggestedSensitivity
      ? String(body.suggestedSensitivity).trim().toUpperCase()
      : null;

    if (suggestedCategory && !ALLOWED_CATEGORIES.has(suggestedCategory)) {
      throw new BadRequestException(`Invalid suggestedCategory "${suggestedCategory}".`);
    }
    if (suggestedSensitivity && !ALLOWED_SENSITIVITIES.has(suggestedSensitivity)) {
      throw new BadRequestException(`Invalid suggestedSensitivity "${suggestedSensitivity}".`);
    }

    const explicitKey = body?.idempotencyKey ? String(body.idempotencyKey).trim() : '';
    const idempotencyKey =
      explicitKey ||
      crypto
        .createHash('sha256')
        .update(`${organizationId}|${type}|${systemRef || ''}|${elementRef || ''}|${evidenceHash || ''}|${detail}`)
        .digest('hex')
        .slice(0, 40);

    return TenantContext.run({ organizationId }, async () => {
      const existing = await this.prisma.dataDiscoveryFinding.findFirst({
        where: { organizationId, idempotencyKey },
      });
      if (existing) {
        return { finding: existing, deduplicated: true };
      }

      // Resolve optional linked elementId (never auto-modifies element classification!)
      let elementId: string | null = null;
      if (elementRef) {
        const el = await this.prisma.dataElement.findFirst({
          where: {
            organizationId,
            deletedAt: null,
            OR: [{ externalId: elementRef }, { id: elementRef }, { name: elementRef }],
          },
          select: { id: true },
        });
        elementId = el?.id || null;
      }

      // J2: STALE_DATA -> ARCHIVE_REVIEW, DUPLICATE_COPY -> DEDUPE_REVIEW
      const actionType =
        type === 'STALE_DATA'
          ? 'ARCHIVE_REVIEW'
          : type === 'DUPLICATE_COPY'
            ? 'DEDUPE_REVIEW'
            : 'NONE';

      const created = await this.prisma.dataDiscoveryFinding.create({
        data: {
          organizationId,
          type: type as any,
          systemRef,
          elementRef,
          elementId,
          detail,
          suggestedCategory,
          suggestedSensitivity,
          evidenceHash,
          idempotencyKey,
          sourceKeyId,
          sourceSystemName,
          reviewStatus: 'PENDING' as any,
          actionType: actionType as any,
        },
      });

      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'DATA_DISCOVERY_FINDING_CREATED',
        entityType: 'DATA_DISCOVERY_FINDING',
        entityId: created.id,
        metadata: { type, actionType, systemRef, elementRef, hasEvidenceHash: Boolean(evidenceHash) },
      });

      return { finding: created, deduplicated: false };
    });
  }

  // ==========================================
  // 3. FINDINGS REVIEW QUEUE & ACTIONS (J1 & J2)
  // ==========================================

  async listFindings(
    organizationId: string,
    filters: { type?: string; reviewStatus?: string; actionType?: string },
  ) {
    return TenantContext.run({ organizationId }, async () => {
      const where: any = { organizationId };
      if (filters.type && ALLOWED_FINDING_TYPES.has(filters.type.toUpperCase())) {
        where.type = filters.type.toUpperCase();
      }
      if (filters.reviewStatus) {
        where.reviewStatus = filters.reviewStatus.toUpperCase();
      }
      if (filters.actionType) {
        where.actionType = filters.actionType.toUpperCase();
      }

      const items = await this.prisma.dataDiscoveryFinding.findMany({
        where,
        orderBy: [{ reviewStatus: 'asc' }, { createdAt: 'desc' }],
      });

      const countsByType: Record<string, number> = {};
      const countsByStatus: Record<string, number> = {};
      const all = await this.prisma.dataDiscoveryFinding.findMany({
        where: { organizationId },
        select: { type: true, reviewStatus: true, actionType: true },
      });
      for (const r of all) {
        countsByType[r.type] = (countsByType[r.type] || 0) + 1;
        countsByStatus[r.reviewStatus] = (countsByStatus[r.reviewStatus] || 0) + 1;
      }

      return {
        items,
        summary: {
          total: all.length,
          pending: countsByStatus.PENDING || 0,
          archiveReviews: all.filter((x) => x.actionType === 'ARCHIVE_REVIEW').length,
          dedupeReviews: all.filter((x) => x.actionType === 'DEDUPE_REVIEW').length,
          countsByType,
          countsByStatus,
        },
        note: 'OMNiGRC records review decisions and approvals only. It never deletes, moves, or auto-reclassifies client data.',
      };
    });
  }

  async reviewFinding(
    organizationId: string,
    authCtx: ResourceAuthContext,
    findingId: string,
    dto: {
      decision: 'ACCEPT' | 'EDIT' | 'REJECT';
      note?: string;
      category?: string;
      sensitivity?: string;
    },
  ) {
    if (authCtx.role === Role.EXTERNAL_AUDITOR) {
      throw new ForbiddenException('Auditors are read-only on discovery findings.');
    }
    return TenantContext.run({ organizationId }, async () => {
      const finding = await this.prisma.dataDiscoveryFinding.findFirst({
        where: { id: findingId, organizationId },
      });
      if (!finding) {
        throw new NotFoundException(`Discovery finding "${findingId}" not found.`);
      }

      const reviewStatus =
        dto.decision === 'ACCEPT'
          ? 'ACCEPTED'
          : dto.decision === 'EDIT'
            ? 'EDITED'
            : 'REJECTED';

      const finalCategory = (dto.category || finding.suggestedCategory || '').toUpperCase() || null;
      const finalSensitivity =
        (dto.sensitivity || finding.suggestedSensitivity || '').toUpperCase() || null;

      if (finalCategory && !ALLOWED_CATEGORIES.has(finalCategory)) {
        throw new BadRequestException(`Invalid category "${finalCategory}".`);
      }
      if (finalSensitivity && !ALLOWED_SENSITIVITIES.has(finalSensitivity)) {
        throw new BadRequestException(`Invalid sensitivity "${finalSensitivity}".`);
      }

      // Only apply classification change on explicit human ACCEPT or EDIT review decision
      if (
        (dto.decision === 'ACCEPT' || dto.decision === 'EDIT') &&
        finding.type === 'CLASSIFICATION_SUGGESTION' &&
        finding.elementId
      ) {
        const updateData: any = {};
        if (finalCategory) updateData.category = finalCategory;
        if (finalSensitivity) updateData.sensitivity = finalSensitivity;
        if (Object.keys(updateData).length > 0) {
          await this.prisma.dataElement.updateMany({
            where: { id: finding.elementId, organizationId },
            data: updateData,
          });
        }
      }

      const updated = await this.prisma.dataDiscoveryFinding.update({
        where: { id: finding.id },
        data: {
          reviewStatus: reviewStatus as any,
          reviewNote: dto.note?.trim() || null,
          reviewerUserId: authCtx.userId,
          reviewedAt: new Date(),
          suggestedCategory: finalCategory,
          suggestedSensitivity: finalSensitivity,
        },
      });

      await this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: 'DATA_DISCOVERY_FINDING_REVIEWED',
        entityType: 'DATA_DISCOVERY_FINDING',
        entityId: finding.id,
        metadata: {
          decision: dto.decision,
          reviewStatus,
          elementId: finding.elementId,
          finalCategory,
          finalSensitivity,
        },
      });

      return updated;
    });
  }

  async requestFindingActionApproval(
    organizationId: string,
    authCtx: ResourceAuthContext,
    findingId: string,
    dto: { note?: string },
  ) {
    if (authCtx.role === Role.EXTERNAL_AUDITOR) {
      throw new ForbiddenException('Auditors are read-only.');
    }
    return TenantContext.run({ organizationId }, async () => {
      const finding = await this.prisma.dataDiscoveryFinding.findFirst({
        where: { id: findingId, organizationId },
      });
      if (!finding) {
        throw new NotFoundException(`Discovery finding "${findingId}" not found.`);
      }
      if (finding.actionType === 'NONE') {
        throw new BadRequestException(
          'Approval workflow applies to ARCHIVE_REVIEW (STALE_DATA) and DEDUPE_REVIEW (DUPLICATE_COPY) findings.',
        );
      }

      const task = await this.complianceTasksService.create(authCtx, {
        title: `${finding.actionType}: ${finding.elementRef || finding.systemRef || finding.id.slice(0, 8)}`,
        description: `${finding.detail}\nEvidence hash: ${finding.evidenceHash || 'none'}\nNote: OMNiGRC does not delete or move data; system owners perform manual hygiene actions.`,
        owner: authCtx.userId,
        dueDate: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        status: TaskStatus.NOT_STARTED,
        cadence: ObligationCadence.ONE_OFF,
        category: 'DATA_GOVERNANCE_HYGIENE',
        obligationReference: `finding:${finding.id}`,
      });

      const approval = await this.approvalEngineService.createApprovalInstance(
        organizationId,
        authCtx.userId,
        {
          title: `${finding.actionType} Approval: ${finding.elementRef || finding.systemRef || finding.id.slice(0, 8)}`,
          description: dto?.note?.trim() || finding.detail,
          resourceType: 'DATA_FINDING_ACTION',
          resourceId: finding.id,
          dueDays: 7,
        },
      );

      const updated = await this.prisma.dataDiscoveryFinding.update({
        where: { id: finding.id },
        data: {
          approvalInstanceId: approval.id,
          approvalStatus: 'PENDING',
          complianceTaskId: task.id,
        },
      });

      if (this.consentIntegrationsService) {
        await this.consentIntegrationsService
          .enqueuePlatformEvent({
            organizationId,
            eventType: 'retention.action_required',
            entityRef: finding.elementRef || finding.systemRef || finding.id,
            resourceName: finding.systemRef || finding.elementRef,
            requiredAction: finding.actionType,
            metadata: {
              findingId: finding.id,
              findingType: finding.type,
              evidenceHash: finding.evidenceHash,
              complianceTaskId: task.id,
            },
          })
          .catch(() => {});
      }

      return { finding: updated, approval, task };
    });
  }

  async decideFindingActionApproval(
    organizationId: string,
    authCtx: ResourceAuthContext,
    findingId: string,
    dto: { action: 'APPROVE' | 'REJECT'; comment?: string },
  ) {
    if (authCtx.role === Role.EXTERNAL_AUDITOR) {
      throw new ForbiddenException('Auditors are read-only.');
    }
    return TenantContext.run({ organizationId }, async () => {
      const finding = await this.prisma.dataDiscoveryFinding.findFirst({
        where: { id: findingId, organizationId },
      });
      if (!finding || !finding.approvalInstanceId) {
        throw new NotFoundException('Pending approval instance not found for finding.');
      }
      const result = await this.approvalEngineService.makeDecision(
        organizationId,
        authCtx.userId,
        {
          userId: authCtx.userId,
          role: authCtx.role as Role,
          departmentIds: [],
          projectIds: [],
        },
        finding.approvalInstanceId,
        {
          action:
            dto.action === 'APPROVE' ? DecisionAction.APPROVE : DecisionAction.REJECT,
          comment: dto.comment || `${dto.action} via Data Discovery Review Queue`,
        },
      );
      const updated = await this.prisma.dataDiscoveryFinding.findFirst({
        where: { id: finding.id, organizationId },
      });
      return { finding: updated, approval: result };
    });
  }
}
