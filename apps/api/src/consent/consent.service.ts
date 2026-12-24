import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
  UnprocessableEntityException,
  Optional,
  OnModuleInit,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as crypto from 'crypto';
import { ConsentPrismaService } from './consent-prisma.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { SchedulerLockService } from '../notifications/cron/scheduler-lock.service';
import {
  ConsentIntegrationsService,
  mapActionToEventType,
} from './consent-integrations.service';
import { TenantContext } from '../tenant/tenant.context';
import { ApprovalEngineService } from '../approval/approval-engine.service';
import { ComplianceTasksService } from '../compliance-tasks/compliance-tasks.service';
import { DecisionAction, ObligationCadence, Role, TaskStatus } from '@omnigrc/shared';
import {
  computeConsentEventHash,
  detectExternalRefPii,
  getRequiredConsentHmacKey,
  getRequiredConsentSecretEncKey,
  hmacTenantValue,
  hmacTaggedIdentifier,
  generateApiKeyPair,
  signSubjectToken,
  verifySubjectToken,
} from './consent-crypto.util';
import {
  CreatePurposeDto,
  UpdatePurposeDto,
  CreateNoticeDto,
  UpdateNoticeDto,
  RecordConsentEventDto,
  NoticeStatusDto,
  CreateConsentApiKeyDto,
  CheckConsentDto,
  MintSubjectTokenDto,
  CaptureConsentDto,
} from './dto/consent.dto';

export { computeConsentEventHash };

function escapeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function isRetryableSeqConflict(err: any): boolean {
  const code = err?.code;
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'P2002' ||
    code === 'P2034' ||
    msg.includes('unique constraint') ||
    msg.includes('deadlock') ||
    msg.includes('could not serialize')
  );
}

@Injectable()
export class ConsentService implements OnModuleInit {
  private readonly logger = new Logger(ConsentService.name);

  constructor(
    private readonly consentPrisma: ConsentPrismaService,
    private readonly mainPrisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    @Optional() private readonly integrationsService?: ConsentIntegrationsService,
    @Optional() private readonly schedulerLock?: SchedulerLockService,
    @Optional() private readonly approvalEngine?: ApprovalEngineService,
    @Optional() private readonly complianceTasksService?: ComplianceTasksService,
  ) {}

  onModuleInit() {
    getRequiredConsentHmacKey();
    getRequiredConsentSecretEncKey();
  }

  private async runPostEventIntegrationHooks(
    organizationId: string,
    events: Array<{
      deduplicated?: boolean;
      eventId?: string;
      action?: string;
      purposeCode?: string;
      purposeName?: string;
      requiredAction?: string | null;
      processorVendorIds?: string[];
      subjectExternalRef?: string;
    }>,
  ) {
    if (!this.integrationsService) return;
    for (const item of events) {
      if (item.deduplicated) continue;
      if (
        item.action === 'WITHDRAW' &&
        item.eventId &&
        item.processorVendorIds &&
        item.processorVendorIds.length > 0 &&
        item.purposeCode &&
        item.subjectExternalRef
      ) {
        try {
          await this.integrationsService.handlePostWithdrawProcessorTasks(organizationId, {
            consentEventId: item.eventId,
            purposeCode: item.purposeCode,
            purposeName: item.purposeName || item.purposeCode,
            requiredAction: item.requiredAction || 'STOP_PROCESSING',
            processorVendorIds: item.processorVendorIds,
            subjectRef: item.subjectExternalRef,
          });
        } catch (err: any) {
          this.logger.warn(`Processor withdrawal task creation warning: ${err?.message}`);
        }
      }
      if ((item.action === 'WITHDRAW' || item.action === 'EXPIRE') && item.eventId) {
        try {
          await this.integrationsService.notifyManualAssignees(organizationId, item.eventId);
        } catch (err: any) {
          this.logger.warn(`Manual integration notification warning: ${err?.message}`);
        }
      }
    }
    try {
      await this.integrationsService.dispatchPendingDeliveries(organizationId, {
        forceImmediate: true,
      });
    } catch (err: any) {
      this.logger.warn(`Post-commit webhook dispatch warning: ${err?.message}`);
    }
  }

  // ==========================================
  // 1. PURPOSES CRUD
  // ==========================================

  async listPurposes(organizationId: string) {
    return this.consentPrisma.purpose.findMany({
      where: { organizationId },
      orderBy: [{ status: 'asc' }, { code: 'asc' }],
    });
  }

  async createPurpose(organizationId: string, actorId: string, dto: CreatePurposeDto) {
    const code = dto.code.trim().toUpperCase();
    const existing = await this.consentPrisma.purpose.findFirst({
      where: { organizationId, code },
    });
    if (existing) {
      throw new ConflictException(`Purpose with code "${code}" already exists.`);
    }

    const created = await this.consentPrisma.$transaction(async (tx: any) => {
      const p = await tx.purpose.create({
        data: {
          organizationId,
          code,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          legalBasis: dto.legalBasis.trim(),
          dataCategories: dto.dataCategories || [],
          retentionDays: dto.retentionDays ?? 365,
          consentValidityDays:
            dto.consentValidityDays === undefined ? null : dto.consentValidityDays,
          required: dto.required ?? false,
          withdrawalAction: (dto.withdrawalAction as any) || 'STOP_PROCESSING',
          exceptionNote: dto.exceptionNote?.trim() || null,
          processorVendorIds: dto.processorVendorIds || [],
          status: dto.status || 'ACTIVE',
        },
      });
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_PURPOSE_CREATED',
        entityType: 'CONSENT_PURPOSE',
        entityId: p.id,
        metadata: {
          code: p.code,
          legalBasis: p.legalBasis,
          retentionDays: p.retentionDays,
          required: p.required,
          withdrawalAction: p.withdrawalAction,
          version: p.version,
          status: p.status,
        },
      });
      return p;
    });

    await this.flushAuditOutbox(organizationId);
    return created;
  }

  async updatePurpose(
    organizationId: string,
    actorId: string,
    id: string,
    dto: UpdatePurposeDto,
  ) {
    const existing = await this.consentPrisma.purpose.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Purpose "${id}" not found.`);
    }

    const updated = await this.consentPrisma.$transaction(async (tx: any) => {
      const p = await tx.purpose.update({
        where: { id: existing.id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
          ...(dto.legalBasis !== undefined ? { legalBasis: dto.legalBasis.trim() } : {}),
          ...(dto.dataCategories !== undefined ? { dataCategories: dto.dataCategories } : {}),
          ...(dto.retentionDays !== undefined ? { retentionDays: dto.retentionDays } : {}),
          ...(dto.consentValidityDays !== undefined
            ? { consentValidityDays: dto.consentValidityDays }
            : {}),
          ...(dto.required !== undefined ? { required: dto.required } : {}),
          ...(dto.withdrawalAction !== undefined
            ? { withdrawalAction: dto.withdrawalAction as any }
            : {}),
          ...(dto.exceptionNote !== undefined
            ? { exceptionNote: dto.exceptionNote ? dto.exceptionNote.trim() : null }
            : {}),
          ...(dto.processorVendorIds !== undefined
            ? { processorVendorIds: dto.processorVendorIds }
            : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          version: dto.version ?? existing.version + 1,
        },
      });
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_PURPOSE_UPDATED',
        entityType: 'CONSENT_PURPOSE',
        entityId: p.id,
        metadata: {
          code: p.code,
          version: p.version,
          status: p.status,
          updatedFields: Object.keys(dto),
        },
      });
      return p;
    });

    await this.flushAuditOutbox(organizationId);
    return updated;
  }

  async deletePurpose(organizationId: string, actorId: string, id: string) {
    const existing = await this.consentPrisma.purpose.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Purpose "${id}" not found.`);
    }

    const eventCount = await this.consentPrisma.consentEvent.count({
      where: { organizationId, purposeId: existing.id },
    });

    if (eventCount > 0) {
      const retired = await this.consentPrisma.$transaction(async (tx: any) => {
        const p = await tx.purpose.update({
          where: { id: existing.id },
          data: { status: 'RETIRED' },
        });
        await this.enqueueOutboxTx(tx, {
          organizationId,
          actorId,
          action: 'CONSENT_PURPOSE_RETIRED',
          entityType: 'CONSENT_PURPOSE',
          entityId: p.id,
          metadata: { code: p.code, reason: 'HAS_EXISTING_EVENTS', eventCount },
        });
        return p;
      });
      await this.flushAuditOutbox(organizationId);
      return retired;
    }

    await this.consentPrisma.$transaction(async (tx: any) => {
      await tx.purpose.delete({ where: { id: existing.id } });
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_PURPOSE_DELETED',
        entityType: 'CONSENT_PURPOSE',
        entityId: existing.id,
        metadata: { code: existing.code },
      });
    });

    await this.flushAuditOutbox(organizationId);
    return { deleted: true, id: existing.id };
  }

  // ==========================================
  // 2. NOTICES CRUD
  // ==========================================

  async listNotices(organizationId: string) {
    return this.consentPrisma.notice.findMany({
      where: { organizationId },
      orderBy: [{ status: 'asc' }, { version: 'desc' }, { updatedAt: 'desc' }],
    });
  }

  async isNoticeApprovalRequired(organizationId: string): Promise<boolean> {
    if (process.env.CONSENT_NOTICE_APPROVAL === 'true') {
      return true;
    }
    const settings = await this.consentPrisma.consentOrgSettings.findFirst({
      where: { organizationId },
      select: { noticeApprovalRequired: true },
    });
    return Boolean(settings?.noticeApprovalRequired);
  }

  private async applyMaterialChangeReconsentTx(
    tx: any,
    organizationId: string,
    notice: {
      id: string;
      version: number;
      purposeIds: string[];
      materialChange: boolean;
      reconsentGraceDays: number;
      publishedAt?: Date | null;
    },
  ): Promise<{ affectedCount: number; reconsentEffectiveAt: Date | null }> {
    if (!notice.materialChange || !notice.purposeIds || notice.purposeIds.length === 0) {
      return { affectedCount: 0, reconsentEffectiveAt: null };
    }
    const baseTime = notice.publishedAt ? new Date(notice.publishedAt).getTime() : Date.now();
    const graceDays = Math.max(0, Number(notice.reconsentGraceDays || 0));
    const effectiveAt = new Date(baseTime + graceDays * 86_400_000);

    const updated = await tx.consentState.updateMany({
      where: {
        organizationId,
        purposeId: { in: notice.purposeIds },
        status: 'GRANT',
        noticeVersion: { lt: notice.version },
      },
      data: {
        requiresReconsent: true,
        reconsentDueAt: effectiveAt,
        reconsentNoticeId: notice.id,
        reconsentNoticeVersion: notice.version,
      },
    });
    await tx.notice.update({
      where: { id: notice.id },
      data: { reconsentEffectiveAt: effectiveAt },
    });
    return { affectedCount: updated.count || 0, reconsentEffectiveAt: effectiveAt };
  }

  async createNotice(organizationId: string, actorId: string, dto: CreateNoticeDto) {
    const status = dto.status || NoticeStatusDto.DRAFT;
    if (status === NoticeStatusDto.ACTIVE && (await this.isNoticeApprovalRequired(organizationId))) {
      throw new BadRequestException(
        'Notice approval is enabled: create the notice as DRAFT, request approval, and have a different approver approve it before publishing.',
      );
    }

    const materialChange = Boolean(dto.materialChange);
    const reconsentGraceDays = Math.max(0, Number(dto.reconsentGraceDays ?? 0));
    const publishedAt = status === NoticeStatusDto.ACTIVE ? new Date() : null;
    let affectedReconsentCount = 0;

    const created = await this.consentPrisma.$transaction(async (tx: any) => {
      const normalizedLang = (dto.language || 'en').trim().toLowerCase();
      let nextVersion = dto.version;
      if (!nextVersion) {
        const latestNotice = await tx.notice.findFirst({
          where: { organizationId, language: normalizedLang },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        nextVersion = latestNotice ? latestNotice.version + 1 : 1;
      }
      const n = await tx.notice.create({
        data: {
          organizationId,
          title: dto.title?.trim() || null,
          purposeIds: dto.purposeIds || [],
          language: normalizedLang,
          text: dto.text,
          version: nextVersion,
          status,
          materialChange,
          reconsentGraceDays,
          publishedAt,
        },
      });
      if (n.status === 'ACTIVE' && materialChange) {
        const res = await this.applyMaterialChangeReconsentTx(tx, organizationId, n);
        affectedReconsentCount = res.affectedCount;
      }
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_NOTICE_CREATED',
        entityType: 'CONSENT_NOTICE',
        entityId: n.id,
        metadata: {
          language: n.language,
          version: n.version,
          status: n.status,
          purposeCount: n.purposeIds.length,
          materialChange,
          reconsentGraceDays,
          affectedReconsentCount,
        },
      });
      if (n.status === 'ACTIVE' && this.integrationsService) {
        await this.integrationsService.enqueueIntegrationEventsTx(tx, {
          organizationId,
          eventType: 'notice.updated',
          action: 'NOTICE_UPDATED',
          noticeVersion: n.version,
          occurredAt: n.publishedAt || new Date(),
        });
      }
      return n;
    });

    await this.flushAuditOutbox(organizationId);
    if (created.status === 'ACTIVE') {
      await this.runPostEventIntegrationHooks(organizationId, []);
    }
    return { ...created, affectedReconsentCount };
  }

  async updateNotice(
    organizationId: string,
    actorId: string,
    id: string,
    dto: UpdateNoticeDto,
  ) {
    const existing = await this.consentPrisma.notice.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Notice "${id}" not found.`);
    }

    const nextStatus = dto.status || existing.status;
    if (
      nextStatus === 'ACTIVE' &&
      existing.status !== 'ACTIVE' &&
      (await this.isNoticeApprovalRequired(organizationId))
    ) {
      const approved = await this.isNoticeApprovalApproved(organizationId, existing);
      if (!approved) {
        throw new BadRequestException(
          'Notice approval is enabled: this notice must be approved by another user in the Approval Center before publishing.',
        );
      }
    }

    const materialChange =
      dto.materialChange !== undefined ? Boolean(dto.materialChange) : Boolean(existing.materialChange);
    const reconsentGraceDays =
      dto.reconsentGraceDays !== undefined
        ? Math.max(0, Number(dto.reconsentGraceDays))
        : Number(existing.reconsentGraceDays || 0);
    let affectedReconsentCount = 0;

    const updated = await this.consentPrisma.$transaction(async (tx: any) => {
      const n = await tx.notice.update({
        where: { id: existing.id },
        data: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.purposeIds !== undefined ? { purposeIds: dto.purposeIds } : {}),
          ...(dto.language !== undefined ? { language: dto.language.trim().toLowerCase() } : {}),
          ...(dto.text !== undefined ? { text: dto.text } : {}),
          ...(dto.version !== undefined ? { version: dto.version } : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          materialChange,
          reconsentGraceDays,
          ...(nextStatus === 'ACTIVE' && !existing.publishedAt ? { publishedAt: new Date() } : {}),
        },
      });
      if (n.status === 'ACTIVE' && materialChange && (existing.status !== 'ACTIVE' || dto.materialChange)) {
        const res = await this.applyMaterialChangeReconsentTx(tx, organizationId, n);
        affectedReconsentCount = res.affectedCount;
      }
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_NOTICE_UPDATED',
        entityType: 'CONSENT_NOTICE',
        entityId: n.id,
        metadata: {
          language: n.language,
          version: n.version,
          status: n.status,
          materialChange,
          reconsentGraceDays,
          affectedReconsentCount,
          updatedFields: Object.keys(dto),
        },
      });
      if (n.status === 'ACTIVE' && this.integrationsService) {
        await this.integrationsService.enqueueIntegrationEventsTx(tx, {
          organizationId,
          eventType: 'notice.updated',
          action: 'NOTICE_UPDATED',
          noticeVersion: n.version,
          occurredAt: new Date(),
        });
      }
      return n;
    });

    await this.flushAuditOutbox(organizationId);
    if (updated.status === 'ACTIVE') {
      await this.runPostEventIntegrationHooks(organizationId, []);
    }
    return { ...updated, affectedReconsentCount };
  }

  private async isNoticeApprovalApproved(
    organizationId: string,
    notice: { approvalInstanceId?: string | null; approvalStatus?: string | null },
  ): Promise<boolean> {
    if (notice.approvalStatus === 'APPROVED') return true;
    if (!notice.approvalInstanceId) return false;
    const inst = await TenantContext.run({ organizationId }, () =>
      this.mainPrisma.approvalInstance.findFirst({
        where: { id: notice.approvalInstanceId!, organizationId },
        select: { status: true },
      }),
    );
    return inst?.status === 'APPROVED';
  }

  async requestNoticeApproval(organizationId: string, requesterId: string, noticeId: string) {
    if (!this.approvalEngine) {
      throw new BadRequestException('Approval Center service is unavailable.');
    }
    const notice = await this.consentPrisma.notice.findFirst({
      where: { id: noticeId, organizationId },
    });
    if (!notice) {
      throw new NotFoundException(`Notice "${noticeId}" not found.`);
    }

    const instance = await TenantContext.run({ organizationId, userId: requesterId }, () =>
      this.approvalEngine!.createApprovalInstance(organizationId, requesterId, {
        title: `Publish Consent Notice v${notice.version}: ${notice.title || notice.language.toUpperCase()}`,
        description: `Approval required before publishing consent notice (${notice.language}, v${notice.version}, materialChange=${notice.materialChange}). Requester cannot approve their own request.`,
        resourceType: 'CONSENT_NOTICE',
        resourceId: notice.id,
      }),
    );

    const updated = await this.consentPrisma.notice.update({
      where: { id: notice.id },
      data: {
        approvalInstanceId: instance.id,
        approvalStatus: 'PENDING',
      },
    });

    await this.auditLogsService.log({
      organizationId,
      actorId: requesterId,
      action: 'CONSENT_NOTICE_APPROVAL_REQUESTED',
      entityType: 'CONSENT_NOTICE',
      entityId: notice.id,
      metadata: { approvalInstanceId: instance.id, version: notice.version },
    });

    return { notice: updated, approvalInstance: instance };
  }

  async decideNoticeApproval(
    organizationId: string,
    actorId: string,
    role: Role,
    noticeId: string,
    action: DecisionAction,
    comment?: string,
  ) {
    if (!this.approvalEngine) {
      throw new BadRequestException('Approval Center service is unavailable.');
    }
    const notice = await this.consentPrisma.notice.findFirst({
      where: { id: noticeId, organizationId },
    });
    if (!notice) {
      throw new NotFoundException(`Notice "${noticeId}" not found.`);
    }
    if (!notice.approvalInstanceId) {
      throw new BadRequestException('Notice has no pending approval request.');
    }

    const decided = await TenantContext.run({ organizationId, userId: actorId }, () =>
      this.approvalEngine!.makeDecision(
        organizationId,
        actorId,
        { userId: actorId, role, departmentIds: [], projectIds: [] },
        notice.approvalInstanceId!,
        { action, comment },
      ),
    );

    const nextApprovalStatus =
      decided.status === 'APPROVED'
        ? 'APPROVED'
        : decided.status === 'REJECTED'
          ? 'REJECTED'
          : 'PENDING';
    const updated = await this.consentPrisma.notice.update({
      where: { id: notice.id },
      data: { approvalStatus: nextApprovalStatus },
    });
    return { notice: updated, approvalInstance: decided };
  }

  async publishNotice(
    organizationId: string,
    actorId: string,
    noticeId: string,
    opts?: { materialChange?: boolean; reconsentGraceDays?: number },
  ) {
    return this.updateNotice(organizationId, actorId, noticeId, {
      status: NoticeStatusDto.ACTIVE,
      ...(opts?.materialChange !== undefined ? { materialChange: opts.materialChange } : {}),
      ...(opts?.reconsentGraceDays !== undefined
        ? { reconsentGraceDays: opts.reconsentGraceDays }
        : {}),
    });
  }

  async deleteNotice(organizationId: string, actorId: string, id: string) {
    const existing = await this.consentPrisma.notice.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Notice "${id}" not found.`);
    }

    await this.consentPrisma.$transaction(async (tx: any) => {
      await tx.notice.delete({ where: { id: existing.id } });
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_NOTICE_DELETED',
        entityType: 'CONSENT_NOTICE',
        entityId: existing.id,
        metadata: { version: existing.version, language: existing.language },
      });
    });

    await this.flushAuditOutbox(organizationId);
    return { deleted: true, id: existing.id };
  }

  // ==========================================
  // 3. SUBJECTS, EVENTS (HMAC + SEQ + OUTBOX)
  // ==========================================

  async listSubjects(organizationId: string, search?: string) {
    const where: any = { organizationId };
    if (search && search.trim()) {
      where.externalRef = { contains: search.trim(), mode: 'insensitive' };
    }

    return this.consentPrisma.subject.findMany({
      where,
      take: 50,
      orderBy: { updatedAt: 'desc' },
      include: {
        states: {
          include: {
            purpose: { select: { id: true, code: true, name: true } },
          },
        },
        _count: { select: { events: true } },
      },
    });
  }

  async recordEvent(
    organizationId: string,
    actorId: string,
    dto: RecordConsentEventDto,
    options?: { externalTx?: any; skipFlush?: boolean },
  ) {
    const externalRef = dto.subjectExternalRef?.trim();
    if (!externalRef) {
      throw new BadRequestException('subjectExternalRef is required.');
    }
    if (!dto.purposeId && !dto.purposeCode) {
      throw new BadRequestException('purposeId or purposeCode is required.');
    }

    // F5: Tenant-configurable PII guard on externalRef (OFF | WARN | REJECT)
    let piiWarnings: string[] = [];
    const piiSetting = await this.consentPrisma.consentOrgSettings.findFirst({
      where: { organizationId },
      select: { externalRefPiiMode: true },
    });
    const piiMode = (piiSetting?.externalRefPiiMode || 'WARN') as 'OFF' | 'WARN' | 'REJECT';
    if (piiMode !== 'OFF') {
      const patterns = detectExternalRefPii(externalRef);
      if (patterns.length > 0) {
        if (piiMode === 'REJECT') {
          throw new BadRequestException(
            `subjectExternalRef looks like personal data (${patterns.join(', ')}) and tenant PII guard is set to REJECT.`,
          );
        }
        piiWarnings = patterns;
      }
    }

    const executeAttempt = async (tx: any) => {
      // 1. Idempotency check
      if (dto.idempotencyKey) {
        const existing = await tx.consentEvent.findFirst({
          where: { organizationId, idempotencyKey: dto.idempotencyKey },
        });
        if (existing) {
          const existingState = await tx.consentState.findFirst({
            where: {
              organizationId,
              subjectId: existing.subjectId,
              purposeId: existing.purposeId,
            },
          });
          return { deduplicated: true, event: existing, state: existingState };
        }
      }

      // 2. Resolve Purpose
      const purpose = await tx.purpose.findFirst({
        where: dto.purposeId
          ? { id: dto.purposeId, organizationId }
          : { code: dto.purposeCode!.trim().toUpperCase(), organizationId },
      });
      if (!purpose) {
        throw new NotFoundException(
          `Consent purpose "${dto.purposeId || dto.purposeCode}" not found.`,
        );
      }

      // 3. Resolve optional Guardian Subject
      let guardianSubjectId: string | undefined;
      if (dto.guardianSubjectExternalRef?.trim()) {
        const gRef = dto.guardianSubjectExternalRef.trim();
        let guardian = await tx.subject.findFirst({
          where: { organizationId, externalRef: gRef },
        });
        if (!guardian) {
          guardian = await tx.subject.create({
            data: {
              organizationId,
              externalRef: gRef,
              identifierHashes: [],
              language: dto.subjectLanguage || 'en',
            },
          });
        }
        guardianSubjectId = guardian.id;
      }

      // 4. Find or create Subject with per-tenant HMAC identifier hashes
      const isMinorFlag = Boolean(dto.isMinor || guardianSubjectId);
      const hmacIds = (dto.identifierHashes || []).map((v) =>
        hmacTaggedIdentifier(organizationId, v),
      );
      let subject = await tx.subject.findFirst({
        where: { organizationId, externalRef },
      });
      if (!subject) {
        subject = await tx.subject.create({
          data: {
            organizationId,
            externalRef,
            identifierHashes: Array.from(new Set(hmacIds)),
            language: (dto.subjectLanguage || 'en').trim().toLowerCase(),
            isMinor: isMinorFlag,
            guardianSubjectId: guardianSubjectId || null,
          },
        });
      } else if (hmacIds.length > 0 || guardianSubjectId || (isMinorFlag && !subject.isMinor)) {
        subject = await tx.subject.update({
          where: { id: subject.id },
          data: {
            ...(hmacIds.length > 0
              ? { identifierHashes: Array.from(new Set([...subject.identifierHashes, ...hmacIds])) }
              : {}),
            ...(isMinorFlag && !subject.isMinor ? { isMinor: true } : {}),
            ...(guardianSubjectId ? { guardianSubjectId } : {}),
          },
        });
      }

      // 5. Determine Notice version
      let rawNoticeVersion = dto.noticeVersion;
      let resolvedNoticeText: string | null = dto.proofText || null;
      if (!rawNoticeVersion && dto.noticeId) {
        const notice = await tx.notice.findFirst({
          where: { id: dto.noticeId, organizationId },
        });
        rawNoticeVersion = notice?.version;
        if (!resolvedNoticeText && notice?.text) resolvedNoticeText = notice.text;
      }
      if (!rawNoticeVersion) {
        const activeNotice = await tx.notice.findFirst({
          where: { organizationId, status: 'ACTIVE' },
          orderBy: { version: 'desc' },
        });
        rawNoticeVersion = activeNotice?.version ?? 1;
        if (!resolvedNoticeText && activeNotice?.text) resolvedNoticeText = activeNotice.text;
      }
      const noticeVersion: number = rawNoticeVersion ?? 1;

      // 6. Fetch latest sequence & hash for this subject
      const latestEvent = await tx.consentEvent.findFirst({
        where: { organizationId, subjectId: subject.id },
        orderBy: [{ seq: 'desc' }],
      });

      const seq = latestEvent ? latestEvent.seq + 1 : 1;
      const prevHash = latestEvent ? latestEvent.hash : 'GENESIS';
      const occurredAt = dto.occurredAt ? new Date(dto.occurredAt) : new Date();
      const nowMs = Date.now();
      const recordedAt = new Date(
        latestEvent ? Math.max(nowMs, latestEvent.recordedAt.getTime() + 1) : nowMs,
      );

      // Per-tenant HMAC proof hashes
      const proofTextHash = dto.proofTextHash
        ? hmacTenantValue(organizationId, dto.proofTextHash)
        : resolvedNoticeText
          ? hmacTenantValue(organizationId, resolvedNoticeText)
          : null;

      const proofPayloadHash = dto.proofPayloadHash
        ? hmacTenantValue(organizationId, dto.proofPayloadHash)
        : dto.proofMetadata
          ? hmacTenantValue(organizationId, JSON.stringify(dto.proofMetadata))
          : null;

      const effectiveGuardianSubjectId = guardianSubjectId || subject.guardianSubjectId || null;
      const actorType: 'SUBJECT' | 'GUARDIAN' | 'SYSTEM' | 'STAFF' =
        (dto.actorType as any) || (guardianSubjectId ? 'GUARDIAN' : 'SUBJECT');
      const source: 'API' | 'PORTAL' | 'STAFF' | 'IMPORTED' =
        (dto.source as any) || (actorType === 'STAFF' ? 'STAFF' : 'API');
      const actorUserId = dto.actorUserId || (actorType === 'STAFF' ? actorId : null);
      const batchId = dto.batchId || null;
      const proofEvidenceId = dto.proofEvidenceId || null;
      const proofEvidenceHash = dto.proofEvidenceHash || null;
      const guardianVerificationMethod =
        dto.guardianVerificationMethod?.trim() ||
        (actorType === 'GUARDIAN' ? 'CLIENT_ASSERTED' : null);
      const guardianAssertedAt = dto.guardianAssertedAt
        ? new Date(dto.guardianAssertedAt)
        : actorType === 'GUARDIAN'
          ? occurredAt
          : null;
      const eventGuardianSubjectId = actorType === 'GUARDIAN' ? effectiveGuardianSubjectId : null;

      const hash = computeConsentEventHash({
        organizationId,
        subjectId: subject.id,
        purposeId: purpose.id,
        seq,
        noticeVersion,
        action: dto.action,
        channel: dto.channel.trim(),
        actorType,
        actorUserId,
        source,
        batchId,
        proofEvidenceId,
        proofEvidenceHash,
        guardianSubjectId: eventGuardianSubjectId,
        guardianVerificationMethod,
        guardianAssertedAtIso: guardianAssertedAt ? guardianAssertedAt.toISOString() : null,
        occurredAtIso: occurredAt.toISOString(),
        recordedAtIso: recordedAt.toISOString(),
        proofTextHash,
        proofPayloadHash,
        prevHash,
      });

      // 7. Append ConsentEvent (unique [subjectId, seq] guarantees strict ordering)
      const event = await tx.consentEvent.create({
        data: {
          organizationId,
          subjectId: subject.id,
          purposeId: purpose.id,
          seq,
          noticeId: dto.noticeId || null,
          noticeVersion,
          action: dto.action,
          channel: dto.channel.trim(),
          actorType,
          actorUserId,
          source,
          batchId,
          proofEvidenceId,
          proofEvidenceHash,
          guardianSubjectId: eventGuardianSubjectId,
          guardianVerificationMethod,
          guardianAssertedAt,
          occurredAt,
          recordedAt,
          idempotencyKey: dto.idempotencyKey || null,
          proofTextHash,
          proofPayloadHash,
          proofMetadata: dto.proofMetadata || undefined,
          prevHash,
          hash,
        },
      });

      // 8. Upsert current ConsentState in the same transaction
      const clearsReconsent = dto.action === 'GRANT' || dto.action === 'WITHDRAW' || dto.action === 'DENY' || dto.action === 'EXPIRE';
      const state = await tx.consentState.upsert({
        where: {
          organizationId_subjectId_purposeId: {
            organizationId,
            subjectId: subject.id,
            purposeId: purpose.id,
          },
        },
        update: {
          status: dto.action,
          noticeVersion,
          lastEventId: event.id,
          lastEventHash: event.hash,
          channel: dto.channel.trim(),
          ...(clearsReconsent
            ? {
                requiresReconsent: false,
                reconsentDueAt: null,
                reconsentNoticeId: null,
                reconsentNoticeVersion: null,
              }
            : {}),
        },
        create: {
          organizationId,
          subjectId: subject.id,
          purposeId: purpose.id,
          status: dto.action,
          noticeVersion,
          lastEventId: event.id,
          lastEventHash: event.hash,
          channel: dto.channel.trim(),
          requiresReconsent: false,
        },
      });

      // 9. Queue metadata-only AuditLogEntry inside transactional outbox
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_EVENT_RECORDED',
        entityType: 'CONSENT_EVENT',
        entityId: event.id,
        metadata: {
          subjectId: event.subjectId,
          purposeId: event.purposeId,
          purposeCode: purpose.code,
          seq: event.seq,
          action: event.action,
          actorType: event.actorType,
          hasGuardian: Boolean(event.guardianSubjectId),
          noticeVersion: event.noticeVersion,
          channel: event.channel,
          prevHash: event.prevHash,
          hash: event.hash,
        },
      });

      // 10. Enqueue minimal-payload integration event & deliveries from outbox transaction
      const integrationEventType = mapActionToEventType(event.action);
      const requiredAction =
        event.action === 'WITHDRAW' || event.action === 'EXPIRE'
          ? (purpose as any).withdrawalAction || 'STOP_PROCESSING'
          : null;
      if (integrationEventType && this.integrationsService) {
        await this.integrationsService.enqueueIntegrationEventsTx(tx, {
          organizationId,
          eventType: integrationEventType,
          consentEventId: event.id,
          subjectId: subject.id,
          subjectRef: subject.externalRef,
          subjectSeq: seq,
          purposeCode: purpose.code,
          action: event.action,
          requiredAction,
          noticeVersion,
          occurredAt,
        });
      }

      return {
        deduplicated: false,
        event,
        state,
        purposeCode: purpose.code,
        purposeName: purpose.name,
        requiredAction,
        processorVendorIds: purpose.processorVendorIds || [],
        subjectExternalRef: subject.externalRef,
        ...(piiWarnings.length > 0 ? { piiWarnings } : {}),
      };
    };

    if (options?.externalTx) {
      return executeAttempt(options.externalTx);
    }

    const maxRetries = 25;
    let result: any;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        result = await this.consentPrisma.$transaction(executeAttempt);
        break;
      } catch (err: any) {
        if (attempt < maxRetries - 1 && isRetryableSeqConflict(err)) {
          await new Promise((r) => setTimeout(r, 5 + Math.floor(Math.random() * 20)));
          continue;
        }
        throw err;
      }
    }

    if (!result.deduplicated && !options?.skipFlush) {
      await this.flushAuditOutbox(organizationId);
      await this.runPostEventIntegrationHooks(organizationId, [
        {
          deduplicated: result.deduplicated,
          eventId: result.event?.id,
          action: result.event?.action,
          purposeCode: result.purposeCode,
          purposeName: result.purposeName,
          requiredAction: result.requiredAction,
          processorVendorIds: result.processorVendorIds,
          subjectExternalRef: result.subjectExternalRef,
        },
      ]);
    }

    return result;
  }

  // ==========================================
  // 4. HASH CHAIN & CHECKPOINT VERIFICATION
  // ==========================================

  async verifyChain(organizationId: string, subjectRefOrId: string) {
    const subject = await this.consentPrisma.subject.findFirst({
      where: {
        organizationId,
        OR: [{ externalRef: subjectRefOrId }, { id: subjectRefOrId }],
      },
    });
    if (!subject) {
      throw new NotFoundException(`Subject "${subjectRefOrId}" not found.`);
    }

    const events = await this.consentPrisma.consentEvent.findMany({
      where: { organizationId, subjectId: subject.id },
      orderBy: [{ seq: 'asc' }],
    });

    let expectedPrevHash = 'GENESIS';
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.seq !== i + 1) {
        return {
          valid: false,
          subjectId: subject.id,
          externalRef: subject.externalRef,
          eventCount: events.length,
          brokenAtIndex: i,
          brokenAtEventId: ev.id,
          reason: `Sequence gap at index ${i}: expected seq ${i + 1}, got ${ev.seq}`,
        };
      }
      if (ev.prevHash !== expectedPrevHash) {
        return {
          valid: false,
          subjectId: subject.id,
          externalRef: subject.externalRef,
          eventCount: events.length,
          brokenAtIndex: i,
          brokenAtEventId: ev.id,
          reason: `prevHash mismatch at index ${i}: expected ${expectedPrevHash}, got ${ev.prevHash}`,
        };
      }

      const recomputed = computeConsentEventHash({
        organizationId: ev.organizationId,
        subjectId: ev.subjectId,
        purposeId: ev.purposeId,
        seq: ev.seq,
        noticeVersion: ev.noticeVersion,
        action: ev.action,
        channel: ev.channel,
        actorType: ev.actorType,
        actorUserId: (ev as any).actorUserId,
        source: (ev as any).source,
        batchId: (ev as any).batchId,
        proofEvidenceId: (ev as any).proofEvidenceId,
        proofEvidenceHash: (ev as any).proofEvidenceHash,
        guardianSubjectId: ev.guardianSubjectId,
        guardianVerificationMethod: ev.guardianVerificationMethod,
        guardianAssertedAtIso: ev.guardianAssertedAt
          ? new Date(ev.guardianAssertedAt).toISOString()
          : null,
        occurredAtIso: new Date(ev.occurredAt).toISOString(),
        recordedAtIso: new Date(ev.recordedAt).toISOString(),
        proofTextHash: ev.proofTextHash,
        proofPayloadHash: ev.proofPayloadHash,
        prevHash: ev.prevHash,
      });

      if (recomputed !== ev.hash) {
        return {
          valid: false,
          subjectId: subject.id,
          externalRef: subject.externalRef,
          eventCount: events.length,
          brokenAtIndex: i,
          brokenAtEventId: ev.id,
          reason: `hash mismatch at index ${i}: expected ${recomputed}, stored ${ev.hash}`,
        };
      }

      expectedPrevHash = ev.hash;
    }

    // Compare against latest main-DB chain-head checkpoint if present
    try {
      const checkpoint = await TenantContext.run({ isSystemContext: true }, async () => {
        return await this.mainPrisma.auditLogEntry.findFirst({
          where: {
            organizationId,
            action: 'CONSENT_CHAIN_CHECKPOINT',
            entityType: 'CONSENT_LEDGER',
          },
          orderBy: { createdAt: 'desc' },
        });
      });

      const meta = (checkpoint?.metadata as Record<string, any>) || null;
      const cpHead = meta?.subjectHeads?.[subject.id];
      if (cpHead) {
        if (events.length < cpHead.seq) {
          return {
            valid: false,
            subjectId: subject.id,
            externalRef: subject.externalRef,
            eventCount: events.length,
            reason: `Checkpoint mismatch: last checkpoint recorded seq ${cpHead.seq}, but only ${events.length} events exist`,
          };
        }
        const evAtCheckpoint = events[cpHead.seq - 1];
        if (!evAtCheckpoint || evAtCheckpoint.hash !== cpHead.hash) {
          return {
            valid: false,
            subjectId: subject.id,
            externalRef: subject.externalRef,
            eventCount: events.length,
            brokenAtIndex: cpHead.seq - 1,
            brokenAtEventId: evAtCheckpoint?.id,
            reason: `Checkpoint mismatch at seq ${cpHead.seq}: expected checkpoint hash ${cpHead.hash}, got ${evAtCheckpoint?.hash || 'missing'}`,
          };
        }
      }
    } catch {
      // Non-fatal if main DB audit checkpoint unavailable in isolated unit tests
    }

    return {
      valid: true,
      subjectId: subject.id,
      externalRef: subject.externalRef,
      eventCount: events.length,
      headHash: expectedPrevHash,
    };
  }

  @Cron('5 0 * * *')
  async runScheduledChainCheckpoint() {
    if (process.env.SCHEDULER_ENABLED === 'false') {
      return;
    }
    if (this.schedulerLock) {
      await this.schedulerLock.withLock(
        BigInt('80103003'),
        'ConsentChainCheckpoint',
        async () => this.createChainCheckpoint(),
      );
      return;
    }
    await this.createChainCheckpoint();
  }

  async createChainCheckpoint(targetOrganizationId?: string) {
    const orgIds = targetOrganizationId
      ? [targetOrganizationId]
      : await TenantContext.run({ isSystemContext: true }, async () => {
          const orgs = await this.mainPrisma.organization.findMany({
            select: { id: true },
          });
          return orgs.map((o) => o.id);
        });

    const checkpoints: Array<{
      organizationId: string;
      checkpointDate: string;
      eventCount: number;
      headHash: string;
      auditLogCount: number;
      auditLogDigest: string;
    }> = [];

    const now = new Date();
    const checkpointDate = now.toISOString().slice(0, 10);
    const dayStart = new Date(`${checkpointDate}T00:00:00.000Z`);
    const dayEnd = new Date(`${checkpointDate}T23:59:59.999Z`);

    for (const orgId of orgIds) {
      const events = await TenantContext.run({ organizationId: orgId }, async () => {
        return await this.consentPrisma.consentEvent.findMany({
          where: { organizationId: orgId },
          orderBy: [{ subjectId: 'asc' }, { seq: 'asc' }],
          select: { subjectId: true, seq: true, hash: true },
        });
      });

      const auditEntries = await TenantContext.run({ organizationId: orgId }, async () => {
        return await this.mainPrisma.auditLogEntry.findMany({
          where: {
            organizationId: orgId,
            createdAt: { gte: dayStart, lte: dayEnd },
            NOT: { action: 'CONSENT_CHAIN_CHECKPOINT', entityType: 'CONSENT_LEDGER' },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, createdAt: true },
        });
      });

      if (!targetOrganizationId && events.length === 0 && auditEntries.length === 0) {
        continue;
      }

      const subjectHeads: Record<string, { seq: number; hash: string }> = {};
      for (const ev of events) {
        subjectHeads[ev.subjectId] = { seq: ev.seq, hash: ev.hash };
      }

      const canonicalHeads = Object.keys(subjectHeads)
        .sort()
        .map((sid) => `${sid}:${subjectHeads[sid].seq}:${subjectHeads[sid].hash}`)
        .join('|');
      const headHash = crypto
        .createHash('sha256')
        .update(canonicalHeads || 'EMPTY', 'utf8')
        .digest('hex');

      const canonicalAuditDigestInput = auditEntries
        .map((e) => `${e.id}:${e.createdAt.toISOString()}`)
        .join('\n');
      const auditLogDigest = crypto
        .createHash('sha256')
        .update(canonicalAuditDigestInput, 'utf8')
        .digest('hex');

      await TenantContext.run({ organizationId: orgId }, async () => {
        await this.consentPrisma.consentCheckpoint.upsert({
          where: {
            organizationId_checkpointDate: {
              organizationId: orgId,
              checkpointDate,
            },
          },
          update: {
            eventCount: events.length,
            subjectCount: Object.keys(subjectHeads).length,
            headHash,
            auditLogCount: auditEntries.length,
            auditLogDigest,
            auditLogFrom: dayStart,
            auditLogTo: dayEnd,
            checkpointedAt: now,
          },
          create: {
            organizationId: orgId,
            checkpointDate,
            eventCount: events.length,
            subjectCount: Object.keys(subjectHeads).length,
            headHash,
            auditLogCount: auditEntries.length,
            auditLogDigest,
            auditLogFrom: dayStart,
            auditLogTo: dayEnd,
            checkpointedAt: now,
          },
        });

        await this.auditLogsService.log({
          organizationId: orgId,
          actorId: 'SYSTEM_CHECKPOINT',
          action: 'CONSENT_CHAIN_CHECKPOINT',
          entityType: 'CONSENT_LEDGER',
          entityId: orgId,
          metadata: {
            checkpointDate,
            eventCount: events.length,
            subjectCount: Object.keys(subjectHeads).length,
            headHash,
            subjectHeads,
            auditLogCount: auditEntries.length,
            auditLogDigest,
            checkpointedAt: now.toISOString(),
          },
        });
      });

      checkpoints.push({
        organizationId: orgId,
        checkpointDate,
        eventCount: events.length,
        headHash,
        auditLogCount: auditEntries.length,
        auditLogDigest,
      });
    }

    return checkpoints;
  }

  // ==========================================
  // 5. AUDIT OUTBOX & RETRY
  // ==========================================

  private async enqueueOutboxTx(
    tx: any,
    params: {
      organizationId: string;
      actorId: string;
      action: string;
      entityType: string;
      entityId: string;
      metadata: Record<string, any>;
    },
  ) {
    return tx.consentAuditOutbox.create({
      data: {
        organizationId: params.organizationId,
        actorId: params.actorId || 'SYSTEM',
        action: params.action,
        entityType: params.entityType,
        entityId: params.entityId,
        metadata: params.metadata || {},
        status: 'PENDING',
      },
    });
  }

  async flushAuditOutbox(organizationId?: string): Promise<{ delivered: number; failed: number }> {
    let delivered = 0;
    let failed = 0;

    try {
      const orgIds = organizationId
        ? [organizationId]
        : await TenantContext.run({ isSystemContext: true }, async () => {
            const orgs = await this.mainPrisma.organization.findMany({
              select: { id: true },
            });
            return orgs.map((o) => o.id);
          });

      const pending: any[] = [];
      for (const orgId of orgIds) {
        const rows = await TenantContext.run({ organizationId: orgId }, async () => {
          return await this.consentPrisma.consentAuditOutbox.findMany({
            where: {
              organizationId: orgId,
              status: 'PENDING',
              nextAttemptAt: { lte: new Date() },
            },
            orderBy: { createdAt: 'asc' },
            take: 100,
          });
        });
        pending.push(...rows);
      }

      for (const item of pending) {
        try {
          await TenantContext.run({ organizationId: item.organizationId }, async () => {
            await this.auditLogsService.log({
              organizationId: item.organizationId,
              actorId: item.actorId,
              action: item.action,
              entityType: item.entityType,
              entityId: item.entityId,
              metadata: (item.metadata as Record<string, any>) || {},
            });
          });

          await TenantContext.run({ organizationId: item.organizationId }, async () => {
            await this.consentPrisma.consentAuditOutbox.update({
              where: { id: item.id },
              data: {
                status: 'SENT',
                processedAt: new Date(),
                attempts: item.attempts + 1,
                lastError: null,
              },
            });
          });
          delivered++;
        } catch (err: any) {
          failed++;
          const nextAttempts = item.attempts + 1;
          const nextDelayMs = Math.min(300_000, 1000 * Math.pow(2, nextAttempts));
          try {
            await TenantContext.run({ organizationId: item.organizationId }, async () => {
              await this.consentPrisma.consentAuditOutbox.update({
                where: { id: item.id },
                data: {
                  attempts: nextAttempts,
                  status: nextAttempts >= 10 ? 'FAILED' : 'PENDING',
                  lastError: String(err?.message || 'Audit write failed').slice(0, 500),
                  nextAttemptAt: new Date(Date.now() + nextDelayMs),
                },
              });
            });
          } catch {
            // Non-fatal
          }
        }
      }
    } catch (err: any) {
      this.logger.warn(`Outbox flush skipped: ${err?.message}`);
    }

    return { delivered, failed };
  }

  @Cron('*/1 * * * *')
  async scheduledOutboxRetry() {
    if (process.env.SCHEDULER_ENABLED === 'false') {
      return;
    }
    if (this.schedulerLock) {
      await this.schedulerLock.withLock(
        BigInt('80103004'),
        'ConsentOutboxRetry',
        async () => this.retryAuditOutbox(),
      );
      return;
    }
    await this.retryAuditOutbox();
  }

  async retryAuditOutbox(organizationId?: string, forceImmediate = false) {
    if (forceImmediate) {
      await TenantContext.run(
        organizationId ? { organizationId } : { isSystemContext: true },
        async () => {
          await this.consentPrisma.consentAuditOutbox.updateMany({
            where: {
              ...(organizationId ? { organizationId } : {}),
              status: 'PENDING',
            },
            data: { nextAttemptAt: new Date() },
          });
        },
      );
    }
    return this.flushAuditOutbox(organizationId);
  }

  async getOutboxStatus(organizationId: string) {
    const [pending, sent, failed] = await Promise.all([
      this.consentPrisma.consentAuditOutbox.count({ where: { organizationId, status: 'PENDING' } }),
      this.consentPrisma.consentAuditOutbox.count({ where: { organizationId, status: 'SENT' } }),
      this.consentPrisma.consentAuditOutbox.count({ where: { organizationId, status: 'FAILED' } }),
    ]);
    return { pending, sent, failed };
  }

  // ==========================================
  // 6. API KEYS (PUBLISHABLE & SECRET)
  // ==========================================

  async listApiKeys(organizationId: string) {
    return this.consentPrisma.consentApiKey.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        type: true,
        prefix: true,
        allowedOrigins: true,
        registeredPurposes: true,
        scopes: true,
        rateLimitPerMin: true,
        status: true,
        lastUsedAt: true,
        revokedAt: true,
        createdAt: true,
      },
    });
  }

  async createApiKey(organizationId: string, actorId: string, dto: CreateConsentApiKeyDto) {
    const pair = generateApiKeyPair(dto.type);
    const allowedOrigins = (dto.allowedOrigins || []).map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
    const registeredPurposes = Array.from(
      new Set((dto.registeredPurposes || []).map((p) => p.trim().toUpperCase()).filter(Boolean)),
    );
    const scopes = Array.from(
      new Set((dto.scopes || []).map((s) => s.trim().toUpperCase()).filter(Boolean)),
    );
    const rateLimitPerMin = dto.rateLimitPerMin ?? (dto.type === 'PUBLISHABLE' ? 120 : 600);

    const apiKey = await this.consentPrisma.$transaction(async (tx: any) => {
      const created = await tx.consentApiKey.create({
        data: {
          organizationId,
          name: dto.name.trim(),
          type: dto.type,
          prefix: pair.prefix,
          keyHash: pair.keyHash,
          allowedOrigins,
          registeredPurposes,
          scopes,
          rateLimitPerMin,
          status: 'ACTIVE',
          createdById: actorId,
        },
        select: {
          id: true,
          name: true,
          type: true,
          prefix: true,
          allowedOrigins: true,
          registeredPurposes: true,
          scopes: true,
          rateLimitPerMin: true,
          status: true,
          createdAt: true,
        },
      });
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_API_KEY_CREATED',
        entityType: 'CONSENT_API_KEY',
        entityId: created.id,
        metadata: {
          type: created.type,
          prefix: created.prefix,
          allowedOriginsCount: allowedOrigins.length,
          registeredPurposesCount: registeredPurposes.length,
          scopes,
          rateLimitPerMin,
        },
      });
      return created;
    });

    await this.flushAuditOutbox(organizationId);
    return { apiKey, plaintextKey: pair.plaintextKey };
  }

  async rotateApiKey(organizationId: string, actorId: string, id: string) {
    const existing = await this.consentPrisma.consentApiKey.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`API key "${id}" not found.`);
    }

    const pair = generateApiKeyPair(existing.type);
    const nextKey = await this.consentPrisma.$transaction(async (tx: any) => {
      await tx.consentApiKey.update({
        where: { id: existing.id },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      const created = await tx.consentApiKey.create({
        data: {
          organizationId,
          name: existing.name,
          type: existing.type,
          prefix: pair.prefix,
          keyHash: pair.keyHash,
          allowedOrigins: existing.allowedOrigins,
          registeredPurposes: existing.registeredPurposes || [],
          scopes: existing.scopes || [],
          rateLimitPerMin: existing.rateLimitPerMin,
          status: 'ACTIVE',
          createdById: actorId,
        },
        select: {
          id: true,
          name: true,
          type: true,
          prefix: true,
          allowedOrigins: true,
          registeredPurposes: true,
          scopes: true,
          rateLimitPerMin: true,
          status: true,
          createdAt: true,
        },
      });
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_API_KEY_ROTATED',
        entityType: 'CONSENT_API_KEY',
        entityId: created.id,
        metadata: {
          previousKeyId: existing.id,
          type: created.type,
          prefix: created.prefix,
        },
      });
      return created;
    });

    await this.flushAuditOutbox(organizationId);
    return { apiKey: nextKey, plaintextKey: pair.plaintextKey };
  }

  async revokeApiKey(organizationId: string, actorId: string, id: string) {
    const existing = await this.consentPrisma.consentApiKey.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`API key "${id}" not found.`);
    }

    const revoked = await this.consentPrisma.$transaction(async (tx: any) => {
      const k = await tx.consentApiKey.update({
        where: { id: existing.id },
        data: { status: 'REVOKED', revokedAt: new Date() },
        select: {
          id: true,
          name: true,
          type: true,
          prefix: true,
          status: true,
          revokedAt: true,
        },
      });
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_API_KEY_REVOKED',
        entityType: 'CONSENT_API_KEY',
        entityId: k.id,
        metadata: { type: k.type, prefix: k.prefix },
      });
      return k;
    });

    await this.flushAuditOutbox(organizationId);
    return revoked;
  }

  // ==========================================
  // 7. CHECK API (SECRET KEY, INDEXED LOOKUP)
  // ==========================================

  private evaluateSingleCheck(
    purpose: any,
    state: any,
    subject?: { isMinor?: boolean; guardianSubjectId?: string | null } | null,
    lastEvent?: { actorType?: string | null; guardianSubjectId?: string | null } | null,
  ) {
    const isManagedByGuardian = Boolean(
      subject && (subject.isMinor || subject.guardianSubjectId),
    );

    if (!purpose) {
      return {
        allowed: false,
        state: 'UNKNOWN_PURPOSE',
        legalBasis: null,
        noticeVersion: null,
        decidedAt: null,
        reason: 'PURPOSE_NOT_FOUND',
        managedByGuardian: isManagedByGuardian,
      };
    }

    if (String(purpose.legalBasis).toUpperCase() !== 'CONSENT') {
      return {
        allowed: true,
        state: 'NOT_REQUIRED',
        legalBasis: purpose.legalBasis,
        noticeVersion: null,
        decidedAt: null,
        reason: 'LEGAL_BASIS_NOT_CONSENT',
        managedByGuardian: isManagedByGuardian,
      };
    }

    if (!state) {
      return {
        allowed: false,
        state: 'NONE',
        legalBasis: purpose.legalBasis,
        noticeVersion: null,
        decidedAt: null,
        reason: 'NO_CONSENT_RECORD',
        managedByGuardian: isManagedByGuardian,
      };
    }

    if (state.status === 'GRANT') {
      const validityDays =
        purpose.consentValidityDays != null && purpose.consentValidityDays > 0
          ? purpose.consentValidityDays
          : purpose.retentionDays || 365;
      const validityMs = validityDays * 86_400_000;
      if (Date.now() - new Date(state.updatedAt).getTime() > validityMs) {
        return {
          allowed: false,
          state: 'EXPIRED',
          legalBasis: purpose.legalBasis,
          noticeVersion: state.noticeVersion,
          decidedAt: state.updatedAt,
          reason: 'CONSENT_EXPIRED',
          managedByGuardian: isManagedByGuardian,
          actorType: lastEvent?.actorType || 'SUBJECT',
        };
      }
      if (state.requiresReconsent) {
        const dueAtMs = state.reconsentDueAt ? new Date(state.reconsentDueAt).getTime() : 0;
        if (!state.reconsentDueAt || Date.now() >= dueAtMs) {
          return {
            allowed: false,
            state: 'REQUIRES_RECONSENT',
            legalBasis: purpose.legalBasis,
            noticeVersion: state.noticeVersion,
            requiredNoticeVersion: state.reconsentNoticeVersion || null,
            reconsentDueAt: state.reconsentDueAt || null,
            reconsentRequired: true,
            decidedAt: state.updatedAt,
            reason: 'NOTICE_CHANGED',
            managedByGuardian: isManagedByGuardian,
            actorType: lastEvent?.actorType || 'SUBJECT',
          };
        }
      }
      if (isManagedByGuardian && (!lastEvent || lastEvent.actorType !== 'GUARDIAN')) {
        return {
          allowed: false,
          state: 'GUARDIAN_REQUIRED',
          legalBasis: purpose.legalBasis,
          noticeVersion: state.noticeVersion,
          decidedAt: state.updatedAt,
          reason: 'GUARDIAN_CONSENT_REQUIRED',
          managedByGuardian: true,
          actorType: lastEvent?.actorType || null,
        };
      }
      return {
        allowed: true,
        state: 'GRANT',
        legalBasis: purpose.legalBasis,
        noticeVersion: state.noticeVersion,
        decidedAt: state.updatedAt,
        ...(state.requiresReconsent
          ? {
              reconsentRequired: true,
              reconsentDueAt: state.reconsentDueAt,
              requiredNoticeVersion: state.reconsentNoticeVersion,
              reason: 'CONSENT_GRANTED_RECONSENT_GRACE',
            }
          : { reason: 'CONSENT_GRANTED' }),
        managedByGuardian: isManagedByGuardian,
        actorType: lastEvent?.actorType || 'SUBJECT',
      };
    }

    const reasonMap: Record<string, string> = {
      WITHDRAW: 'CONSENT_WITHDRAWN',
      DENY: 'CONSENT_DENIED',
      EXPIRE: 'CONSENT_EXPIRED',
    };
    return {
      allowed: false,
      state: state.status === 'EXPIRE' ? 'EXPIRED' : state.status,
      legalBasis: purpose.legalBasis,
      noticeVersion: state.noticeVersion,
      decidedAt: state.updatedAt,
      reason: reasonMap[state.status] || 'CONSENT_NOT_GRANTED',
      managedByGuardian: isManagedByGuardian,
      actorType: lastEvent?.actorType || null,
    };
  }

  // D1: Scheduled expiry job (advisory lock + SCHEDULER_ENABLED)
  @Cron('*/5 * * * *')
  async scheduledConsentExpiry() {
    if (process.env.SCHEDULER_ENABLED === 'false') {
      return;
    }
    if (this.schedulerLock) {
      await this.schedulerLock.withLock(
        BigInt('80103005'),
        'ConsentExpiryJob',
        async () => this.expireLapsedConsents(),
      );
      return;
    }
    await this.expireLapsedConsents();
  }

  async expireLapsedConsents(
    targetOrganizationId?: string,
    nowOverride?: Date,
  ): Promise<{ expiredCount: number; skippedCount: number }> {
    const now = nowOverride || new Date();
    let expiredCount = 0;
    let skippedCount = 0;

    const orgIds = targetOrganizationId
      ? [targetOrganizationId]
      : await TenantContext.run({ isSystemContext: true }, async () => {
          const orgs = await this.mainPrisma.organization.findMany({ select: { id: true } });
          return orgs.map((o) => o.id);
        });

    for (const orgId of orgIds) {
      await TenantContext.run({ organizationId: orgId }, async () => {
        const purposes = await this.consentPrisma.purpose.findMany({
          where: { organizationId: orgId, consentValidityDays: { not: null, gt: 0 } },
        });
        for (const purpose of purposes) {
          const cutoff = new Date(now.getTime() - purpose.consentValidityDays! * 86_400_000);
          const lapsedStates = await this.consentPrisma.consentState.findMany({
            where: {
              organizationId: orgId,
              purposeId: purpose.id,
              status: 'GRANT',
              updatedAt: { lte: cutoff },
            },
            include: { subject: { select: { externalRef: true } } },
          });
          for (const st of lapsedStates) {
            const res = await this.recordEvent(orgId, 'SYSTEM_EXPIRY_JOB', {
              subjectExternalRef: st.subject.externalRef,
              purposeId: purpose.id,
              action: 'EXPIRE' as any,
              channel: 'SYSTEM_EXPIRY',
              actorType: 'SYSTEM' as any,
              source: 'API',
              occurredAt: now.toISOString(),
              idempotencyKey: `expiry:${st.lastEventId}`,
              proofMetadata: {
                reason: 'CONSENT_VALIDITY_EXPIRED',
                consentValidityDays: purpose.consentValidityDays,
                priorEventId: st.lastEventId,
              },
            });
            if (res.deduplicated) skippedCount++;
            else expiredCount++;
          }
        }
      });
    }

    return { expiredCount, skippedCount };
  }

  async listPurposeDeviations(organizationId: string) {
    return this.consentPrisma.consentPurposeDeviation.findMany({
      where: { organizationId },
      orderBy: [{ lastSeenAt: 'desc' }],
      take: 200,
      select: {
        id: true,
        systemName: true,
        purposeCode: true,
        reason: true,
        count: true,
        firstSeenAt: true,
        lastSeenAt: true,
      },
    });
  }

  private async recordPurposeDeviation(
    organizationId: string,
    params: {
      apiKeyId?: string;
      systemName: string;
      purposeCode: string;
      reason: 'UNREGISTERED_FOR_SYSTEM' | 'UNKNOWN_PURPOSE';
    },
  ) {
    const now = new Date();
    const dayKey = now.toISOString().slice(0, 10);
    const systemName = (params.systemName || 'UNKNOWN_SYSTEM').trim().slice(0, 120);
    const purposeCode = (params.purposeCode || 'UNKNOWN').trim().toUpperCase().slice(0, 64);

    await TenantContext.run({ organizationId }, async () => {
      await this.consentPrisma.consentPurposeDeviation.upsert({
        where: {
          organizationId_systemName_purposeCode: {
            organizationId,
            systemName,
            purposeCode,
          },
        },
        update: {
          count: { increment: 1 },
          lastSeenAt: now,
          reason: params.reason,
          ...(params.apiKeyId ? { apiKeyId: params.apiKeyId } : {}),
        },
        create: {
          organizationId,
          apiKeyId: params.apiKeyId || null,
          systemName,
          purposeCode,
          reason: params.reason,
          count: 1,
          firstSeenAt: now,
          lastSeenAt: now,
        },
      });
    });

    // Deduplicated compliance task per system + purpose + day (zero PII)
    if (this.complianceTasksService) {
      try {
        await TenantContext.run({ organizationId }, async () => {
          const admin =
            (await this.mainPrisma.user.findFirst({
              where: { organizationId, role: Role.ADMIN },
              orderBy: { createdAt: 'asc' },
              select: { id: true, name: true, email: true, role: true },
            })) ||
            (await this.mainPrisma.user.findFirst({
              where: { organizationId },
              orderBy: { createdAt: 'asc' },
              select: { id: true, name: true, email: true, role: true },
            }));
          if (!admin) return;

          const obligationRef = `consent-purpose-deviation:${dayKey}:${systemName}:${purposeCode}`;
          await TenantContext.run({ organizationId, userId: admin.id }, async () => {
            const existing = await this.mainPrisma.complianceTask.findFirst({
              where: { organizationId, obligationReference: obligationRef, deletedAt: null },
              select: { id: true },
            });
            if (existing) return;

            const task = await this.complianceTasksService!.create(
              {
                userId: admin.id,
                organizationId,
                role: (admin.role as Role) || Role.ADMIN,
              },
              {
                title: `Purpose deviation: "${systemName}" used "${purposeCode}"`,
                description: `Source system "${systemName}" invoked the Consent API with purposeCode "${purposeCode}" (${params.reason}) on ${dayKey}. Review registered purposes for this API key.`,
                owner: admin.name || admin.email,
                dueDate: new Date(now.getTime() + 86_400_000).toISOString(),
                status: TaskStatus.NOT_STARTED,
                cadence: ObligationCadence.ONE_OFF,
                category: 'CONSENT_PURPOSE_DEVIATION',
                obligationReference: obligationRef,
              },
            );

            await this.auditLogsService.log({
              organizationId,
              actorId: admin.id,
              action: 'CONSENT_PURPOSE_DEVIATION_DETECTED',
              entityType: 'ComplianceTask',
              entityId: task.id,
              metadata: {
                systemName,
                purposeCode,
                reason: params.reason,
                dayKey,
              },
            });
          });
        });
      } catch (err: any) {
        this.logger.warn(`Purpose deviation task warning: ${err?.message}`);
      }
    }
  }

  private detectDeviationReason(
    purpose: any,
    code: string,
    keyContext?: { registeredPurposes?: string[] },
  ): 'UNKNOWN_PURPOSE' | 'UNREGISTERED_FOR_SYSTEM' | null {
    if (!purpose) {
      return 'UNKNOWN_PURPOSE';
    }
    const registered = (keyContext?.registeredPurposes || [])
      .map((p) => p.trim().toUpperCase())
      .filter(Boolean);
    if (registered.length > 0 && !registered.includes('*') && !registered.includes(code)) {
      return 'UNREGISTERED_FOR_SYSTEM';
    }
    return null;
  }

  async checkConsent(
    organizationId: string,
    dto: CheckConsentDto,
    keyContext?: { id?: string; name?: string; registeredPurposes?: string[] },
  ) {
    if (dto.checks && Array.isArray(dto.checks)) {
      if (dto.checks.length > 100) {
        throw new BadRequestException('Bulk check supports at most 100 items per request.');
      }
      if (dto.checks.length === 0) {
        return { results: [] };
      }

      const codes = Array.from(
        new Set(dto.checks.map((c) => c.purposeCode.trim().toUpperCase())),
      );
      const refs = Array.from(new Set(dto.checks.map((c) => c.subjectRef.trim())));

      const [purposes, subjects] = await Promise.all([
        this.consentPrisma.purpose.findMany({
          where: { organizationId, code: { in: codes } },
        }),
        this.consentPrisma.subject.findMany({
          where: { organizationId, externalRef: { in: refs } },
          select: { id: true, externalRef: true, isMinor: true, guardianSubjectId: true },
        }),
      ]);

      const purposeByCode = new Map(purposes.map((p) => [p.code, p]));
      const subjectByRef = new Map(subjects.map((s) => [s.externalRef, s]));

      const subjectIds = subjects.map((s) => s.id);
      const purposeIds = purposes.map((p) => p.id);
      const states =
        subjectIds.length > 0 && purposeIds.length > 0
          ? await this.consentPrisma.consentState.findMany({
              where: {
                organizationId,
                subjectId: { in: subjectIds },
                purposeId: { in: purposeIds },
              },
            })
          : [];

      const minorSubjectIds = new Set(
        subjects.filter((s) => s.isMinor || s.guardianSubjectId).map((s) => s.id),
      );
      const lastEventIdsToFetch = states
        .filter((st) => minorSubjectIds.has(st.subjectId) && st.lastEventId)
        .map((st) => st.lastEventId);
      const lastEvents =
        lastEventIdsToFetch.length > 0
          ? await this.consentPrisma.consentEvent.findMany({
              where: { organizationId, id: { in: lastEventIdsToFetch } },
              select: { id: true, actorType: true, guardianSubjectId: true },
            })
          : [];
      const eventById = new Map(lastEvents.map((e) => [e.id, e]));

      const stateByKey = new Map(
        states.map((st) => [`${st.subjectId}::${st.purposeId}`, st]),
      );

      for (const code of codes) {
        const purpose = purposeByCode.get(code);
        const devReason = this.detectDeviationReason(purpose, code, keyContext);
        if (devReason && keyContext) {
          await this.recordPurposeDeviation(organizationId, {
            apiKeyId: keyContext.id,
            systemName: keyContext.name || 'UNKNOWN_SYSTEM',
            purposeCode: code,
            reason: devReason,
          });
        }
      }

      const results = dto.checks.map((item) => {
        const ref = item.subjectRef.trim();
        const code = item.purposeCode.trim().toUpperCase();
        const purpose = purposeByCode.get(code);
        const subj = subjectByRef.get(ref);
        const st =
          purpose && subj ? stateByKey.get(`${subj.id}::${purpose.id}`) : null;
        const lastEv = st?.lastEventId ? eventById.get(st.lastEventId) : null;
        return {
          subjectRef: ref,
          purposeCode: code,
          ...this.evaluateSingleCheck(purpose, st, subj, lastEv),
        };
      });

      return { results };
    }

    if (!dto.subjectRef || !dto.purposeCode) {
      throw new BadRequestException('subjectRef and purposeCode (or checks array) are required.');
    }

    const ref = dto.subjectRef.trim();
    const code = dto.purposeCode.trim().toUpperCase();
    const [purpose, subject] = await Promise.all([
      this.consentPrisma.purpose.findFirst({ where: { organizationId, code } }),
      this.consentPrisma.subject.findFirst({
        where: { organizationId, externalRef: ref },
        select: { id: true, isMinor: true, guardianSubjectId: true },
      }),
    ]);

    const devReason = this.detectDeviationReason(purpose, code, keyContext);
    if (devReason && keyContext) {
      await this.recordPurposeDeviation(organizationId, {
        apiKeyId: keyContext.id,
        systemName: keyContext.name || 'UNKNOWN_SYSTEM',
        purposeCode: code,
        reason: devReason,
      });
    }

    const state =
      purpose && subject
        ? await this.consentPrisma.consentState.findFirst({
            where: { organizationId, subjectId: subject.id, purposeId: purpose.id },
          })
        : null;

    const lastEvent =
      state?.lastEventId && subject && (subject.isMinor || subject.guardianSubjectId)
        ? await this.consentPrisma.consentEvent.findFirst({
            where: { organizationId, id: state.lastEventId },
            select: { id: true, actorType: true, guardianSubjectId: true },
          })
        : null;

    return {
      subjectRef: ref,
      purposeCode: code,
      ...this.evaluateSingleCheck(purpose, state, subject, lastEvent),
    };
  }

  // ==========================================
  // 8. SUBJECT TOKEN, CAPTURE API & PREFERENCE CENTRE
  // ==========================================

  mintSubjectToken(organizationId: string, dto: MintSubjectTokenDto) {
    const ref = dto.subjectRef?.trim();
    if (!ref) {
      throw new BadRequestException('subjectRef is required.');
    }
    return signSubjectToken({
      organizationId,
      subjectRef: ref,
      guardianRef: dto.guardianRef?.trim() || undefined,
      ttlSeconds: dto.ttlSeconds,
      scope: dto.scope || 'CAPTURE',
    });
  }

  async assertSubjectTokenNotRevoked(
    organizationId: string,
    payload: { subjectRef: string; iat: number; ver?: number },
  ) {
    const subject = await this.consentPrisma.subject.findFirst({
      where: { organizationId, externalRef: payload.subjectRef },
      select: { id: true, linkTokenVersion: true, linksRevokedBefore: true },
    });
    if (!subject) {
      return;
    }
    if (payload.ver !== undefined) {
      if (payload.ver < subject.linkTokenVersion) {
        throw new UnauthorizedException('Preference link has been revoked.');
      }
      return;
    }
    if (
      subject.linksRevokedBefore &&
      payload.iat * 1000 <= new Date(subject.linksRevokedBefore).getTime()
    ) {
      throw new UnauthorizedException('Preference link has been revoked.');
    }
  }

  async captureConsent(
    organizationId: string,
    actorId: string,
    dto: CaptureConsentDto,
    keyContext?: { id?: string; name?: string; registeredPurposes?: string[] },
  ) {
    const payload = verifySubjectToken(dto.subjectToken, organizationId);
    if (dto.subjectRef && dto.subjectRef.trim() !== payload.subjectRef) {
      throw new ForbiddenException('Subject token does not match requested subjectRef.');
    }
    await this.assertSubjectTokenNotRevoked(organizationId, payload);
    if (!dto.purposes || dto.purposes.length === 0) {
      throw new BadRequestException('At least one purpose action is required.');
    }

    const requestedCodes = dto.purposes.map((p) => p.code.trim().toUpperCase());
    const purposes = await this.consentPrisma.purpose.findMany({
      where: { organizationId, code: { in: requestedCodes }, status: 'ACTIVE' },
    });
    const purposeByCode = new Map(purposes.map((p) => [p.code, p]));

    for (const code of requestedCodes) {
      const purpose = purposeByCode.get(code);
      const devReason = this.detectDeviationReason(purpose, code, keyContext);
      if (devReason && keyContext) {
        await this.recordPurposeDeviation(organizationId, {
          apiKeyId: keyContext.id,
          systemName: keyContext.name || 'UNKNOWN_SYSTEM',
          purposeCode: code,
          reason: devReason,
        });
      }
    }

    const notice = await this.consentPrisma.notice.findFirst({
      where: {
        organizationId,
        version: dto.noticeVersion,
        status: 'ACTIVE',
      },
    });
    if (!notice) {
      throw new UnprocessableEntityException(
        `No ACTIVE consent notice found for version ${dto.noticeVersion}.`,
      );
    }

    for (const code of requestedCodes) {
      const purpose = purposeByCode.get(code);
      if (!purpose) {
        throw new BadRequestException(`Unknown or inactive consent purpose code "${code}".`);
      }
      if (!notice.purposeIds.includes(purpose.id)) {
        throw new UnprocessableEntityException(
          `Active notice v${dto.noticeVersion} does not cover purpose "${code}".`,
        );
      }
    }

    const results = await this.consentPrisma.$transaction(async (tx: any) => {
      // Single-use nonce replay rejection
      const existingNonce = await tx.consentTokenNonce.findFirst({
        where: { organizationId, nonce: payload.nonce },
      });
      if (existingNonce) {
        throw new UnauthorizedException('Subject token replay detected.');
      }

      await tx.consentTokenNonce.create({
        data: {
          organizationId,
          nonce: payload.nonce,
          subjectRef: payload.subjectRef,
          expiresAt: new Date(payload.exp * 1000),
        },
      });

      const recorded: any[] = [];
      const hookItems: any[] = [];
      const isGuardianFlow = Boolean(payload.guardianRef);
      for (const item of dto.purposes) {
        const code = item.code.trim().toUpperCase();
        const purpose = purposeByCode.get(code)!;
        const r = await this.recordEvent(
          organizationId,
          actorId,
          {
            subjectExternalRef: payload.subjectRef,
            isMinor: Boolean(dto.isMinor || isGuardianFlow),
            guardianSubjectExternalRef: payload.guardianRef,
            actorType: isGuardianFlow ? ('GUARDIAN' as any) : undefined,
            guardianVerificationMethod: dto.guardianVerificationMethod,
            guardianAssertedAt: dto.guardianAssertedAt,
            purposeId: purpose.id,
            noticeId: notice.id,
            noticeVersion: notice.version,
            action: item.action,
            channel: dto.channel,
            subjectLanguage: dto.subjectLanguage,
            identifierHashes: dto.identifierHashes,
            proofText: notice.text,
            idempotencyKey: dto.idempotencyKey ? `${dto.idempotencyKey}:${code}` : undefined,
          },
          { externalTx: tx, skipFlush: true },
        );
        recorded.push({
          code,
          deduplicated: r.deduplicated,
          status: r.state.status,
          eventId: r.event.id,
          actorType: r.event.actorType,
        });
        hookItems.push({
          deduplicated: r.deduplicated,
          eventId: r.event?.id,
          action: r.event?.action,
          purposeCode: code,
          purposeName: purpose.name,
          processorVendorIds: purpose.processorVendorIds || [],
          subjectExternalRef: payload.subjectRef,
        });
      }
      return { recorded, hookItems };
    });

    await this.flushAuditOutbox(organizationId);
    await this.runPostEventIntegrationHooks(organizationId, results.hookItems);
    return {
      subjectRef: payload.subjectRef,
      guardianRef: payload.guardianRef || null,
      noticeVersion: notice.version,
      recorded: results.recorded,
    };
  }

  async getOwnStateByToken(organizationId: string, token: string) {
    const payload = verifySubjectToken(token, organizationId);
    await this.assertSubjectTokenNotRevoked(organizationId, payload);
    const subject = await this.consentPrisma.subject.findFirst({
      where: { organizationId, externalRef: payload.subjectRef },
    });
    if (!subject) {
      return { subjectRef: payload.subjectRef, states: [] };
    }
    const states = await this.consentPrisma.consentState.findMany({
      where: { organizationId, subjectId: subject.id },
      include: { purpose: { select: { id: true, code: true, name: true, legalBasis: true, required: true } } },
    });
    return { subjectRef: payload.subjectRef, states };
  }

  async getActiveNoticesAndPurposes(organizationId: string, lang?: string) {
    const [notices, purposes, settings] = await Promise.all([
      this.consentPrisma.notice.findMany({
        where: { organizationId, status: 'ACTIVE' },
        orderBy: [{ version: 'desc' }],
      }),
      this.consentPrisma.purpose.findMany({
        where: { organizationId, status: 'ACTIVE' },
        orderBy: [{ required: 'desc' }, { code: 'asc' }],
      }),
      this.consentPrisma.consentOrgSettings.findFirst({
        where: { organizationId },
        select: { branding: true, supportedLanguages: true },
      }),
    ]);

    const normalizedLang = (lang || 'en').trim().toLowerCase();
    const activeNotice =
      notices.find((n) => n.language.toLowerCase() === normalizedLang) || notices[0] || null;
    const rawBranding = (settings?.branding as Record<string, any>) || {};
    const branding = {
      logoDataUri:
        typeof rawBranding.logoDataUri === 'string' &&
        /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(rawBranding.logoDataUri)
          ? rawBranding.logoDataUri
          : null,
      primaryColor:
        typeof rawBranding.primaryColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawBranding.primaryColor)
          ? rawBranding.primaryColor
          : '#0f6e6a',
      contactText: typeof rawBranding.contactText === 'string' ? rawBranding.contactText : null,
      grievanceText: typeof rawBranding.grievanceText === 'string' ? rawBranding.grievanceText : null,
      footerLinks: Array.isArray(rawBranding.footerLinks)
        ? rawBranding.footerLinks.filter(
            (l: any) =>
              l &&
              typeof l.label === 'string' &&
              typeof l.url === 'string' &&
              /^(https?:\/\/|mailto:)/i.test(l.url),
          )
        : [],
    };
    const supportedLanguages =
      settings?.supportedLanguages && settings.supportedLanguages.length > 0
        ? settings.supportedLanguages
        : ['en', 'hi'];

    return { activeNotice, notices, purposes, branding, supportedLanguages };
  }

  async getPreferenceCentreData(token: string, lang?: string) {
    const payload = verifySubjectToken(token);
    const organizationId = payload.tenant;
    await this.assertSubjectTokenNotRevoked(organizationId, payload);

    const [{ activeNotice, notices, purposes, branding, supportedLanguages }, subject] =
      await Promise.all([
        this.getActiveNoticesAndPurposes(organizationId, lang),
        this.consentPrisma.subject.findFirst({
          where: { organizationId, externalRef: payload.subjectRef },
        }),
      ]);

    const states = subject
      ? await this.consentPrisma.consentState.findMany({
          where: { organizationId, subjectId: subject.id },
        })
      : [];

    const events = subject
      ? await this.consentPrisma.consentEvent.findMany({
          where: { organizationId, subjectId: subject.id },
          include: { purpose: { select: { code: true, name: true } } },
          orderBy: [{ seq: 'desc' }],
          take: 50,
        })
      : [];

    const guardianSubject = subject?.guardianSubjectId
      ? await this.consentPrisma.subject.findFirst({
          where: { organizationId, id: subject.guardianSubjectId },
          select: { id: true, externalRef: true },
        })
      : null;

    const managedByGuardian = Boolean(
      payload.guardianRef || subject?.isMinor || subject?.guardianSubjectId,
    );

    const reconsentStates = states.filter((st: any) => st.status === 'GRANT' && st.requiresReconsent);
    const reconsentBanner =
      reconsentStates.length > 0
        ? `Our privacy notice has been materially updated. Please review and re-confirm consent for ${reconsentStates.length} purpose(s) to continue processing.`
        : null;

    return {
      subjectRef: payload.subjectRef,
      guardianRef: payload.guardianRef || guardianSubject?.externalRef || null,
      isMinor: Boolean(subject?.isMinor || payload.guardianRef || subject?.guardianSubjectId),
      managedByGuardian,
      guardianVerificationDisclaimer: managedByGuardian
        ? 'Guardian identity verification is the integrating client system’s responsibility; OMNiGRC records the asserted guardian reference, verification label, and timestamp.'
        : null,
      reconsentRequiredCount: reconsentStates.length,
      reconsentBanner,
      language: lang || subject?.language || activeNotice?.language || 'en',
      activeNotice,
      availableLanguages: Array.from(
        new Set([...supportedLanguages, ...notices.map((n) => n.language)]),
      ),
      supportedLanguages,
      branding,
      purposes,
      states,
      events,
    };
  }

  async submitPreferenceCentre(
    token: string,
    body: {
      subjectRef?: string;
      purposes?: Array<{ code: string; action: 'GRANT' | 'DENY' | 'WITHDRAW' }>;
      withdrawAll?: boolean;
      channel?: string;
      guardianVerificationMethod?: string;
    },
  ) {
    const payload = verifySubjectToken(token);
    const organizationId = payload.tenant;
    if (body.subjectRef && body.subjectRef.trim() !== payload.subjectRef) {
      throw new ForbiddenException('Subject token does not match requested subjectRef.');
    }
    await this.assertSubjectTokenNotRevoked(organizationId, payload);

    const [{ activeNotice, purposes }, existingSubject] = await Promise.all([
      this.getActiveNoticesAndPurposes(organizationId),
      this.consentPrisma.subject.findFirst({
        where: { organizationId, externalRef: payload.subjectRef },
      }),
    ]);
    if (!activeNotice) {
      throw new UnprocessableEntityException('No ACTIVE privacy notice configured.');
    }

    let items: Array<{ code: string; action: 'GRANT' | 'DENY' | 'WITHDRAW' }> = [];
    if (body.withdrawAll) {
      const currentStates = existingSubject
        ? await this.consentPrisma.consentState.findMany({
            where: { organizationId, subjectId: existingSubject.id, status: 'GRANT' },
            include: { purpose: true },
          })
        : [];
      const targetPurposes =
        currentStates.length > 0
          ? currentStates.map((s) => s.purpose)
          : purposes.filter((p) => p.legalBasis.toUpperCase() === 'CONSENT');
      items = targetPurposes
        .filter((p) => p && activeNotice.purposeIds.includes(p.id))
        .map((p) => ({ code: p.code, action: 'WITHDRAW' as const }));
    } else {
      items = body.purposes || [];
    }

    const guardianSubject =
      !payload.guardianRef && existingSubject?.guardianSubjectId
        ? await this.consentPrisma.subject.findFirst({
            where: { organizationId, id: existingSubject.guardianSubjectId },
            select: { externalRef: true },
          })
        : null;
    const isGuardianSession = Boolean(payload.guardianRef);

    const purposeByCode = new Map(purposes.map((p) => [p.code, p]));
    const recorded: any[] = [];
    const hookItems: any[] = [];
    await this.consentPrisma.$transaction(async (tx: any) => {
      if (payload.singleUse || payload.scope === 'CAPTURE') {
        const existingNonce = await tx.consentTokenNonce.findFirst({
          where: { organizationId, nonce: payload.nonce },
        });
        if (existingNonce) {
          throw new UnauthorizedException('Subject token replay detected.');
        }
        await tx.consentTokenNonce.create({
          data: {
            organizationId,
            nonce: payload.nonce,
            subjectRef: payload.subjectRef,
            expiresAt: new Date(payload.exp * 1000),
          },
        });
      }
      for (const item of items) {
        const code = item.code.trim().toUpperCase();
        const purpose = purposeByCode.get(code);
        if (!purpose || !activeNotice.purposeIds.includes(purpose.id)) {
          continue;
        }
        const r = await this.recordEvent(
          organizationId,
          isGuardianSession ? 'GUARDIAN_PREFERENCE_CENTRE' : 'SUBJECT_PREFERENCE_CENTRE',
          {
            subjectExternalRef: payload.subjectRef,
            isMinor: Boolean(isGuardianSession || existingSubject?.isMinor),
            guardianSubjectExternalRef: payload.guardianRef || guardianSubject?.externalRef,
            actorType: isGuardianSession ? ('GUARDIAN' as any) : undefined,
            source: 'PORTAL',
            guardianVerificationMethod: isGuardianSession
              ? body.guardianVerificationMethod || 'CLIENT_ASSERTED_TOKEN'
              : undefined,
            guardianAssertedAt: isGuardianSession ? new Date().toISOString() : undefined,
            purposeId: purpose.id,
            noticeId: activeNotice.id,
            noticeVersion: activeNotice.version,
            action: item.action as any,
            channel: body.channel || 'PREFERENCE_CENTRE',
            proofText: activeNotice.text,
          },
          { externalTx: tx, skipFlush: true },
        );
        recorded.push({
          code,
          status: r.state.status,
          eventId: r.event.id,
          actorType: r.event.actorType,
        });
        hookItems.push({
          deduplicated: r.deduplicated,
          eventId: r.event?.id,
          action: r.event?.action,
          purposeCode: code,
          purposeName: purpose.name,
          processorVendorIds: purpose.processorVendorIds || [],
          subjectExternalRef: payload.subjectRef,
        });
      }
    });

    await this.flushAuditOutbox(organizationId);
    await this.runPostEventIntegrationHooks(organizationId, hookItems);
    return { subjectRef: payload.subjectRef, recorded };
  }

  // ==========================================
  // 9. SUBJECT STATE VIEW & CSV EXPORT
  // ==========================================

  async getSubjectState(organizationId: string, ref: string) {
    const subject = await this.consentPrisma.subject.findFirst({
      where: {
        organizationId,
        OR: [{ externalRef: ref }, { id: ref }],
      },
    });
    if (!subject) {
      throw new NotFoundException(`Subject "${ref}" not found.`);
    }

    const [states, events, chainVerification] = await Promise.all([
      this.consentPrisma.consentState.findMany({
        where: { organizationId, subjectId: subject.id },
        include: {
          purpose: {
            select: {
              id: true,
              code: true,
              name: true,
              legalBasis: true,
              required: true,
              retentionDays: true,
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
      }),
      this.consentPrisma.consentEvent.findMany({
        where: { organizationId, subjectId: subject.id },
        include: {
          purpose: { select: { id: true, code: true, name: true } },
        },
        orderBy: [{ seq: 'asc' }],
      }),
      this.verifyChain(organizationId, subject.id),
    ]);

    return {
      subject,
      states,
      events,
      chainVerification,
    };
  }

  async exportSubjectCsv(organizationId: string, actorId: string, ref: string) {
    const data = await this.getSubjectState(organizationId, ref);
    const headers = [
      'SubjectRef',
      'Seq',
      'EventId',
      'PurposeCode',
      'PurposeName',
      'Action',
      'NoticeVersion',
      'Channel',
      'OccurredAt',
      'RecordedAt',
      'PrevHash',
      'Hash',
      'ChainValid',
    ];

    const lines = [headers.join(',')];
    for (const ev of data.events) {
      lines.push(
        [
          escapeCsvCell(data.subject.externalRef),
          escapeCsvCell(ev.seq),
          escapeCsvCell(ev.id),
          escapeCsvCell(ev.purpose?.code || ev.purposeId),
          escapeCsvCell(ev.purpose?.name || ''),
          escapeCsvCell(ev.action),
          escapeCsvCell(ev.noticeVersion),
          escapeCsvCell(ev.channel),
          escapeCsvCell(new Date(ev.occurredAt).toISOString()),
          escapeCsvCell(new Date(ev.recordedAt).toISOString()),
          escapeCsvCell(ev.prevHash),
          escapeCsvCell(ev.hash),
          escapeCsvCell(data.chainVerification.valid ? 'VALID' : 'TAMPERED'),
        ].join(','),
      );
    }

    await this.consentPrisma.$transaction(async (tx: any) => {
      await this.enqueueOutboxTx(tx, {
        organizationId,
        actorId,
        action: 'CONSENT_SUBJECT_EXPORTED',
        entityType: 'CONSENT_SUBJECT',
        entityId: data.subject.id,
        metadata: {
          eventCount: data.events.length,
          chainValid: data.chainVerification.valid,
          format: 'CSV',
        },
      });
    });
    await this.flushAuditOutbox(organizationId);

    const safeRef = data.subject.externalRef.replace(/[^a-zA-Z0-9._-]/g, '_');
    return {
      filename: `consent-${safeRef}.csv`,
      csv: lines.join('\n'),
    };
  }
}
