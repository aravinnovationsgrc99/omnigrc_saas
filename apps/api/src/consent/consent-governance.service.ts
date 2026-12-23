import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import {
  IncidentSeverity,
  IncidentStatus,
  ObligationCadence,
  Role,
  TaskStatus,
} from '@omnigrc/shared';
import { ConsentPrismaService } from './consent-prisma.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { EvidenceService } from '../evidence/evidence.service';
import { IncidentsService } from '../incidents/incidents.service';
import { ComplianceTasksService } from '../compliance-tasks/compliance-tasks.service';
import { ConsentService } from './consent.service';
import { ConsentStandaloneService } from './consent-standalone.service';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import { TenantContext } from '../tenant/tenant.context';
import {
  computeConsentEventHash,
  hmacTenantValue,
  verifySubjectToken,
} from './consent-crypto.util';
import {
  CreateDsrRequestDto,
  DsrStatusDto,
  ReportViolationIncidentDto,
  UpdateConsentOrgSettingsDto,
  UpdateDsrRequestDto,
} from './dto/consent.dto';

function escapeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const VALID_TEMPLATE_PACKS = ['healthcare', 'finance', 'generic'] as const;

@Injectable()
export class ConsentGovernanceService {
  private readonly logger = new Logger(ConsentGovernanceService.name);

  constructor(
    private readonly consentPrisma: ConsentPrismaService,
    private readonly mainPrisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly complianceTasksService: ComplianceTasksService,
    @Optional() private readonly evidenceService?: EvidenceService,
    @Optional() private readonly incidentsService?: IncidentsService,
    @Optional() private readonly consentService?: ConsentService,
    @Optional() private readonly standaloneService?: ConsentStandaloneService,
  ) {}

  private runWithOrgContext<T>(
    organizationId: string,
    userId: string | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const current = TenantContext.getStore();
    if (
      current &&
      !current.isSystemContext &&
      current.organizationId === organizationId
    ) {
      return TenantContext.run(
        {
          ...current,
          ...(userId ? { userId } : {}),
        },
        fn,
      ) as Promise<T>;
    }
    return TenantContext.run(
      { organizationId, ...(userId ? { userId } : {}) },
      fn,
    ) as Promise<T>;
  }

  private async resolveAuthContext(
    organizationId: string,
    actorId?: string,
    role?: Role,
  ): Promise<ResourceAuthContext> {
    if (actorId && actorId !== 'SUBJECT_PREFERENCE_CENTRE' && actorId !== 'PUBLISHABLE_API_KEY') {
      const existing = await TenantContext.run({ isSystemContext: true }, () =>
        this.mainPrisma.user.findFirst({
          where: { id: actorId, organizationId },
          select: { id: true, role: true },
        }),
      );
      if (existing) {
        return {
          userId: existing.id,
          organizationId,
          role: (existing.role as Role) || role || Role.ADMIN,
        };
      }
    }

    const admin = await TenantContext.run({ isSystemContext: true }, () =>
      this.mainPrisma.user.findFirst({
        where: { organizationId, role: Role.ADMIN },
        orderBy: { createdAt: 'asc' },
        select: { id: true, role: true },
      }),
    );
    if (admin) {
      return {
        userId: admin.id,
        organizationId,
        role: (admin.role as Role) || Role.ADMIN,
      };
    }

    const anyUser = await TenantContext.run({ isSystemContext: true }, () =>
      this.mainPrisma.user.findFirst({
        where: { organizationId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, role: true },
      }),
    );
    if (!anyUser) {
      throw new BadRequestException('No active user exists in organization to assign workflow.');
    }
    return {
      userId: anyUser.id,
      organizationId,
      role: (anyUser.role as Role) || Role.ADMIN,
    };
  }

  private resolveTemplatesDir(): string {
    const candidates = [
      path.resolve(process.cwd(), 'docs/cmp-templates'),
      path.resolve(process.cwd(), '../../docs/cmp-templates'),
      path.resolve(__dirname, '../../../../docs/cmp-templates'),
      path.resolve(__dirname, '../../../../../docs/cmp-templates'),
    ];
    for (const dir of candidates) {
      if (fs.existsSync(dir)) {
        return dir;
      }
    }
    throw new NotFoundException('Template packs directory docs/cmp-templates not found.');
  }

  // ==========================================
  // B. OMNiGRC METRICS & ATTACH EVIDENCE
  // ==========================================

  async getConsentMetrics(organizationId: string) {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);

    const [
      activeSubjects,
      erasedSubjects,
      minorSubjects,
      purposes,
      states,
      withdrawalsLast30Days,
      deliveries,
      events,
      openDsrCount,
    ] = await Promise.all([
      this.consentPrisma.subject.count({
        where: { organizationId, erasedAt: null },
      }),
      this.consentPrisma.subject.count({
        where: { organizationId, erasedAt: { not: null } },
      }),
      this.consentPrisma.subject.count({
        where: { organizationId, isMinor: true },
      }),
      this.consentPrisma.purpose.findMany({
        where: { organizationId },
        orderBy: [{ status: 'asc' }, { code: 'asc' }],
        select: { id: true, code: true, name: true, legalBasis: true, status: true },
      }),
      this.consentPrisma.consentState.findMany({
        where: { organizationId },
        select: { purposeId: true, status: true, requiresReconsent: true },
      }),
      this.consentPrisma.consentEvent.count({
        where: {
          organizationId,
          action: 'WITHDRAW',
          occurredAt: { gte: thirtyDaysAgo },
        },
      }),
      this.consentPrisma.consentDelivery.findMany({
        where: { organizationId },
        select: {
          status: true,
          eventType: true,
          slaDueAt: true,
          slaTaskId: true,
          slaRiskId: true,
        },
      }),
      this.consentPrisma.consentEvent.findMany({
        where: { organizationId },
        orderBy: [{ subjectId: 'asc' }, { seq: 'asc' }],
        select: {
          id: true,
          organizationId: true,
          subjectId: true,
          purposeId: true,
          seq: true,
          noticeVersion: true,
          action: true,
          channel: true,
          actorType: true,
          actorUserId: true,
          source: true,
          batchId: true,
          proofEvidenceId: true,
          proofEvidenceHash: true,
          guardianSubjectId: true,
          guardianVerificationMethod: true,
          guardianAssertedAt: true,
          occurredAt: true,
          recordedAt: true,
          proofTextHash: true,
          proofPayloadHash: true,
          prevHash: true,
          hash: true,
        },
      }),
      this.consentPrisma.consentDsrRequest.count({
        where: { organizationId, status: { in: ['OPEN', 'RECEIVED', 'VERIFYING', 'IN_PROGRESS'] } },
      }),
    ]);

    const statesByPurpose = new Map<string, { granted: number; total: number }>();
    for (const st of states) {
      const bucket = statesByPurpose.get(st.purposeId) || { granted: 0, total: 0 };
      bucket.total += 1;
      if (st.status === 'GRANT') {
        bucket.granted += 1;
      }
      statesByPurpose.set(st.purposeId, bucket);
    }

    const grantRatePerPurpose = purposes.map((p) => {
      const stats = statesByPurpose.get(p.id) || { granted: 0, total: 0 };
      const grantRatePct =
        stats.total > 0 ? Math.round((stats.granted / stats.total) * 1000) / 10 : 0;
      return {
        purposeId: p.id,
        code: p.code,
        name: p.name,
        legalBasis: p.legalBasis,
        status: p.status,
        grantedCount: stats.granted,
        totalSubjectsDecided: stats.total,
        grantRatePct,
      };
    });

    let pending = 0;
    let delivered = 0;
    let acknowledged = 0;
    let failed = 0;
    let deadLettered = 0;
    let overdue = 0;
    let slaTasksOpened = 0;
    let slaRisksOpened = 0;

    for (const d of deliveries) {
      if (d.status === 'PENDING') pending++;
      else if (d.status === 'DELIVERED') delivered++;
      else if (d.status === 'ACKNOWLEDGED') acknowledged++;
      else if (d.status === 'FAILED') failed++;
      else if (d.status === 'DEAD_LETTERED') deadLettered++;

      if (
        d.eventType === 'consent.withdrawn' &&
        d.status !== 'ACKNOWLEDGED' &&
        d.slaDueAt &&
        d.slaDueAt <= now
      ) {
        overdue++;
      }
      if (d.slaTaskId) slaTasksOpened++;
      if (d.slaRiskId) slaRisksOpened++;
    }

    // Ledger chain integrity verification across all organization events
    let brokenSubjects = 0;
    const eventsBySubject = new Map<string, typeof events>();
    for (const ev of events) {
      const arr = eventsBySubject.get(ev.subjectId) || [];
      arr.push(ev);
      eventsBySubject.set(ev.subjectId, arr);
    }
    for (const [, subjEvents] of eventsBySubject) {
      let expectedPrev = 'GENESIS';
      let subjBroken = false;
      for (let i = 0; i < subjEvents.length; i++) {
        const ev = subjEvents[i];
        if (ev.seq !== i + 1 || ev.prevHash !== expectedPrev) {
          subjBroken = true;
          break;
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
          subjBroken = true;
          break;
        }
        expectedPrev = ev.hash;
      }
      if (subjBroken) brokenSubjects++;
    }

    let lastCheckpointAt: string | null = null;
    try {
      const latestCheckpoint = await TenantContext.run({ organizationId }, () =>
        this.mainPrisma.auditLogEntry.findFirst({
          where: {
            organizationId,
            action: 'CONSENT_CHAIN_CHECKPOINT',
            entityType: 'CONSENT_LEDGER',
          },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        }),
      );
      lastCheckpointAt = latestCheckpoint?.createdAt
        ? latestCheckpoint.createdAt.toISOString()
        : null;
    } catch {
      lastCheckpointAt = null;
    }

    const chainVerificationStatus =
      events.length === 0
        ? 'EMPTY'
        : brokenSubjects === 0
          ? 'VERIFIED'
          : 'TAMPERED';

    const reconsentRequiredCount = states.filter(
      (st) => st.status === 'GRANT' && Boolean((st as any).requiresReconsent),
    ).length;

    return {
      generatedAt: now.toISOString(),
      activeSubjects,
      erasedSubjects,
      minorSubjects,
      reconsentRequiredCount,
      totalEvents: events.length,
      withdrawalsLast30Days,
      openDsrCount,
      grantRatePerPurpose,
      deliveries: {
        total: deliveries.length,
        pending,
        delivered,
        acknowledged,
        failed,
        deadLettered,
        overdue,
      },
      slaBreaches: {
        overdueWithdrawals: overdue,
        tasksOpened: slaTasksOpened,
        risksEscalated: slaRisksOpened,
      },
      chainVerificationStatus,
      chainDetails: {
        checkedSubjects: eventsBySubject.size,
        brokenSubjects,
        lastCheckpointAt,
      },
    };
  }

  async attachConsentEvidenceToControl(
    organizationId: string,
    authCtx: ResourceAuthContext,
    controlId: string,
  ) {
    if (!this.evidenceService) {
      throw new BadRequestException('EvidenceVault service is unavailable.');
    }

    const metrics = await this.getConsentMetrics(organizationId);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const lines = [
      'Section,Metric,Value,Detail',
      `${escapeCsvCell('Summary')},${escapeCsvCell('GeneratedAt')},${escapeCsvCell(metrics.generatedAt)},`,
      `${escapeCsvCell('Summary')},${escapeCsvCell('ActiveSubjects')},${escapeCsvCell(metrics.activeSubjects)},${escapeCsvCell(`Erased: ${metrics.erasedSubjects}; Minors: ${metrics.minorSubjects}`)}`,
      `${escapeCsvCell('Summary')},${escapeCsvCell('WithdrawalsLast30Days')},${escapeCsvCell(metrics.withdrawalsLast30Days)},`,
      `${escapeCsvCell('Summary')},${escapeCsvCell('DeliveriesPending')},${escapeCsvCell(metrics.deliveries.pending)},${escapeCsvCell(`Overdue: ${metrics.deliveries.overdue}; Acknowledged: ${metrics.deliveries.acknowledged}`)}`,
      `${escapeCsvCell('Summary')},${escapeCsvCell('SlaBreachesOverdue')},${escapeCsvCell(metrics.slaBreaches.overdueWithdrawals)},${escapeCsvCell(`Tasks: ${metrics.slaBreaches.tasksOpened}; Risks: ${metrics.slaBreaches.risksEscalated}`)}`,
      `${escapeCsvCell('Summary')},${escapeCsvCell('ChainVerificationStatus')},${escapeCsvCell(metrics.chainVerificationStatus)},${escapeCsvCell(`Checked subjects: ${metrics.chainDetails.checkedSubjects}; Broken: ${metrics.chainDetails.brokenSubjects}`)}`,
    ];

    for (const p of metrics.grantRatePerPurpose) {
      lines.push(
        `${escapeCsvCell('GrantRatePerPurpose')},${escapeCsvCell(p.code)},${escapeCsvCell(`${p.grantRatePct}%`)},${escapeCsvCell(`${p.grantedCount}/${p.totalSubjectsDecided} granted (${p.name})`)}`,
      );
    }

    const csvContent = lines.join('\n');
    const filename = `consent-health-snapshot-${dateStamp}.csv`;

    const evidence = await this.runWithOrgContext(
      organizationId,
      authCtx.userId,
      () =>
        this.evidenceService!.createAndUpload(
          authCtx,
          {
            originalname: filename,
            buffer: Buffer.from(csvContent, 'utf8'),
            mimetype: 'text/csv',
          },
          {
            title: `Consent Health Snapshot (${dateStamp})`,
            description: `Dated consent metrics snapshot attached from Consent Management (${metrics.activeSubjects} active subjects, ${metrics.withdrawalsLast30Days} withdrawals in 30d, chain ${metrics.chainVerificationStatus}).`,
            targetResourceType: 'CONTROL',
            targetResourceId: controlId,
          },
        ),
    );

    await this.runWithOrgContext(organizationId, authCtx.userId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: 'CONSENT_EVIDENCE_ATTACHED_TO_CONTROL',
        entityType: 'Control',
        entityId: controlId,
        metadata: {
          evidenceId: evidence.id,
          evidenceStatus: evidence.status,
          scanStatus: evidence.scanStatus,
          activeSubjects: metrics.activeSubjects,
          chainVerificationStatus: metrics.chainVerificationStatus,
        },
      }),
    );

    return { evidence, metrics };
  }

  // ==========================================
  // C. VIOLATION REPORTING -> INCIDENTS MODULE
  // ==========================================

  async reportProcessingWithoutConsent(
    organizationId: string,
    authCtx: ResourceAuthContext,
    dto: ReportViolationIncidentDto,
  ) {
    if (!this.incidentsService) {
      throw new BadRequestException('Incidents service is unavailable.');
    }

    const subjectRef = dto.subjectRef.trim();
    const purposeCode = dto.purposeCode.trim().toUpperCase();
    const purpose = await this.consentPrisma.purpose.findFirst({
      where: { organizationId, code: purposeCode },
      select: { id: true, code: true, name: true },
    });
    if (!purpose) {
      throw new NotFoundException(`Consent purpose "${purposeCode}" not found.`);
    }

    const consentLink = `/?view=consent&tab=records&subject=${encodeURIComponent(subjectRef)}`;
    const title = `Processing without valid consent [${purpose.code}] (${subjectRef})`;
    const description = [
      `Reported potential unauthorized data processing without valid consent.`,
      `Subject reference: ${subjectRef}`,
      `Purpose: ${purpose.code} — ${purpose.name}`,
      `Consent Record Link: ${consentLink}`,
      dto.description?.trim() ? `Notes: ${dto.description.trim()}` : null,
    ]
      .filter(Boolean)
      .join('\n');

    const incident = await this.runWithOrgContext(
      organizationId,
      authCtx.userId,
      () =>
        this.incidentsService!.create(authCtx, {
          title,
          description,
          category: 'PRIVACY_CONSENT_VIOLATION',
          severity: (dto.severity || IncidentSeverity.HIGH) as any,
          status: IncidentStatus.OPEN,
          owner: authCtx.userId,
          investigationDetails: JSON.stringify({
            sourceModule: 'CONSENT_MANAGEMENT',
            subjectRef,
            purposeCode: purpose.code,
            consentRecordPath: consentLink,
          }),
        }),
    );

    await this.runWithOrgContext(organizationId, authCtx.userId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: 'CONSENT_VIOLATION_INCIDENT_REPORTED',
        entityType: 'Incident',
        entityId: incident.id,
        metadata: {
          purposeCode: purpose.code,
          subjectRef,
          severity: incident.severity,
        },
      }),
    );

    return {
      incident,
      consentRecordPath: consentLink,
      purposeCode: purpose.code,
      subjectRef,
    };
  }

  // ==========================================
  // E. DSR & POST-ERASURE RETENTION SETTINGS
  // ==========================================

  async getConsentSettings(organizationId: string) {
    const existing = await this.consentPrisma.consentOrgSettings.findFirst({
      where: { organizationId },
    });
    const envNoticeApproval = process.env.CONSENT_NOTICE_APPROVAL === 'true';
    return {
      organizationId,
      dsrDefaultDueDays: existing?.dsrDefaultDueDays ?? 30,
      dsrDueDaysByType: (existing?.dsrDueDaysByType as Record<string, number>) || {},
      dsrResponseTemplates: (existing?.dsrResponseTemplates as Record<string, string>) || {},
      postErasureRetentionDays: existing?.postErasureRetentionDays ?? 1095,
      noticeApprovalRequired: envNoticeApproval || Boolean(existing?.noticeApprovalRequired),
      noticeApprovalEnvForced: envNoticeApproval,
      updatedById: existing?.updatedById || null,
      updatedAt: existing?.updatedAt || null,
      legalGuidanceNote:
        'Configured by your organization administrator based on applicable statutory retention requirements. Completed erasure requests pseudonymise subject identifiers in place while retaining the tamper-evident consent event ledger; they do not automatically delete records in downstream client systems.',
    };
  }

  async updateConsentSettings(
    organizationId: string,
    actorId: string,
    dto: UpdateConsentOrgSettingsDto,
  ) {
    const existing = await this.consentPrisma.consentOrgSettings.findFirst({
      where: { organizationId },
    });

    const next = existing
      ? await this.consentPrisma.consentOrgSettings.update({
          where: { id: existing.id },
          data: {
            ...(dto.dsrDefaultDueDays !== undefined
              ? { dsrDefaultDueDays: dto.dsrDefaultDueDays }
              : {}),
            ...(dto.dsrDueDaysByType !== undefined
              ? { dsrDueDaysByType: dto.dsrDueDaysByType }
              : {}),
            ...(dto.dsrResponseTemplates !== undefined
              ? { dsrResponseTemplates: dto.dsrResponseTemplates }
              : {}),
            ...(dto.postErasureRetentionDays !== undefined
              ? { postErasureRetentionDays: dto.postErasureRetentionDays }
              : {}),
            ...(dto.noticeApprovalRequired !== undefined
              ? { noticeApprovalRequired: Boolean(dto.noticeApprovalRequired) }
              : {}),
            updatedById: actorId,
          },
        })
      : await this.consentPrisma.consentOrgSettings.create({
          data: {
            organizationId,
            dsrDefaultDueDays: dto.dsrDefaultDueDays ?? 30,
            dsrDueDaysByType: dto.dsrDueDaysByType ?? {},
            dsrResponseTemplates: dto.dsrResponseTemplates ?? {},
            postErasureRetentionDays: dto.postErasureRetentionDays ?? 1095,
            noticeApprovalRequired: Boolean(dto.noticeApprovalRequired),
            updatedById: actorId,
          },
        });

    await TenantContext.run({ organizationId }, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_ORG_SETTINGS_UPDATED',
        entityType: 'CONSENT_SETTINGS',
        entityId: next.id,
        metadata: {
          dsrDefaultDueDays: next.dsrDefaultDueDays,
          postErasureRetentionDays: next.postErasureRetentionDays,
          noticeApprovalRequired: next.noticeApprovalRequired,
          configuredDueTypes: Object.keys((next.dsrDueDaysByType as Record<string, any>) || {}),
          configuredTemplateTypes: Object.keys((next.dsrResponseTemplates as Record<string, any>) || {}),
        },
      }),
    );

    return this.getConsentSettings(organizationId);
  }

  async listDsrRequests(
    organizationId: string,
    filters?: { type?: string; status?: string; search?: string },
  ) {
    const where: any = { organizationId };
    if (filters?.type && filters.type !== 'ALL') {
      where.type = filters.type.toUpperCase();
    }
    if (filters?.status && filters.status !== 'ALL') {
      where.status = filters.status.toUpperCase();
    }
    if (filters?.search && filters.search.trim()) {
      where.subjectRef = { contains: filters.search.trim(), mode: 'insensitive' };
    }

    return this.consentPrisma.consentDsrRequest.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      take: 200,
    });
  }

  async createDsrRequest(
    organizationId: string,
    actorId: string,
    dto: CreateDsrRequestDto,
  ) {
    let resolvedRef = dto.subjectRef?.trim();
    if (!resolvedRef && dto.subjectToken) {
      const payload = verifySubjectToken(dto.subjectToken, organizationId);
      resolvedRef = payload.subjectRef;
    }
    if (!resolvedRef) {
      throw new BadRequestException('subjectRef or valid subjectToken is required.');
    }

    const settings = await this.getConsentSettings(organizationId);
    const perTypeDays = Number(settings.dsrDueDaysByType?.[dto.type]);
    const effectiveDueDays =
      Number.isFinite(perTypeDays) && perTypeDays > 0 ? perTypeDays : settings.dsrDefaultDueDays;
    const dueAt = dto.dueAt
      ? new Date(dto.dueAt)
      : new Date(Date.now() + effectiveDueDays * 86_400_000);

    const authCtx = await this.resolveAuthContext(organizationId, actorId);
    const task = await this.runWithOrgContext(
      organizationId,
      authCtx.userId,
      () =>
        this.complianceTasksService.create(authCtx, {
          title: `DSR [${dto.type}]: ${resolvedRef}`,
          description: [
            `Data Subject Request (${dto.type}) for reference "${resolvedRef}".`,
            dto.details?.trim() ? `Details: ${dto.details.trim()}` : null,
            dto.type === 'ERASURE'
              ? 'Note: Completing erasure pseudonymises subject identifiers while keeping the consent ledger; client downstream systems remain responsible for record removal unless separately integrated.'
              : null,
          ]
            .filter(Boolean)
            .join('\n'),
          owner: dto.assignee?.trim() || authCtx.userId,
          dueDate: dueAt.toISOString(),
          status: TaskStatus.NOT_STARTED,
          cadence: ObligationCadence.ONE_OFF,
          category: 'CONSENT_DSR',
          obligationReference: `dsr:${dto.type}:${resolvedRef}`,
        }),
    );

    const created = await this.consentPrisma.consentDsrRequest.create({
      data: {
        organizationId,
        type: dto.type,
        subjectRef: resolvedRef,
        status: 'RECEIVED',
        details: dto.details?.trim() || null,
        dueAt,
        assignee: dto.assignee?.trim() || null,
        complianceTaskId: task.id,
        createdById: actorId,
      },
    });

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_DSR_CREATED',
        entityType: 'CONSENT_DSR',
        entityId: created.id,
        metadata: {
          type: created.type,
          status: created.status,
          dueAt: created.dueAt.toISOString(),
          complianceTaskId: task.id,
        },
      }),
    );

    return created;
  }

  async updateDsrRequest(
    organizationId: string,
    actorId: string,
    id: string,
    dto: UpdateDsrRequestDto,
  ) {
    const existing = await this.consentPrisma.consentDsrRequest.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`DSR request "${id}" not found.`);
    }

    const isClosing =
      dto.status === DsrStatusDto.CLOSED ||
      dto.status === DsrStatusDto.COMPLETED ||
      dto.status === DsrStatusDto.REJECTED;
    const note = dto.resolutionNote?.trim();
    if (isClosing && !note) {
      throw new BadRequestException(
        'A resolutionNote is required when closing a DSR request as CLOSED, COMPLETED, or REJECTED.',
      );
    }

    const producedEventIds: string[] = Array.from(
      new Set([...(existing.linkedEventIds || []), ...(dto.linkedEventIds || [])]),
    );

    // D3: On WITHDRAWAL or ERASURE completion, optionally record WITHDRAW consent events for active GRANTs & link them
    const shouldAutoWithdraw =
      (existing.type === 'WITHDRAWAL' || existing.type === 'ERASURE') &&
      (dto.status === DsrStatusDto.RESPONDED ||
        dto.status === DsrStatusDto.CLOSED ||
        dto.status === DsrStatusDto.COMPLETED) &&
      dto.recordWithdrawal !== false &&
      this.consentService;

    if (shouldAutoWithdraw) {
      const subject = await this.consentPrisma.subject.findFirst({
        where: { organizationId, externalRef: existing.subjectRef },
      });
      if (subject) {
        const activeGrants = await this.consentPrisma.consentState.findMany({
          where: { organizationId, subjectId: subject.id, status: 'GRANT' },
          include: { purpose: { select: { code: true } } },
        });
        for (const grant of activeGrants) {
          const evRes = await this.consentService!.recordEvent(organizationId, actorId, {
            subjectExternalRef: existing.subjectRef,
            purposeId: grant.purposeId,
            action: 'WITHDRAW' as any,
            channel: existing.type === 'ERASURE' ? 'DSR_ERASURE' : 'DSR_WITHDRAWAL',
            actorType: 'STAFF' as any,
            actorUserId: actorId,
            source: 'API',
            idempotencyKey: `dsr:${existing.id}:${grant.purposeId}:withdraw`,
            proofMetadata: { dsrRequestId: existing.id, dsrType: existing.type },
          });
          if (evRes?.event?.id && !producedEventIds.includes(evRes.event.id)) {
            producedEventIds.push(evRes.event.id);
          }
        }
      }
    }

    const updated = await this.consentPrisma.consentDsrRequest.update({
      where: { id: existing.id },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.assignee !== undefined ? { assignee: dto.assignee?.trim() || null } : {}),
        ...(dto.resolutionNote !== undefined ? { resolutionNote: note || null } : {}),
        ...(dto.verificationMethod
          ? {
              verificationMethod: dto.verificationMethod,
              verifiedByUserId: actorId,
              verifiedAt: new Date(),
            }
          : {}),
        linkedEventIds: producedEventIds,
        ...(isClosing ? { closedAt: new Date() } : {}),
      },
    });

    let pseudonymised = false;
    if (
      existing.type === 'ERASURE' &&
      (dto.status === DsrStatusDto.CLOSED || dto.status === DsrStatusDto.COMPLETED)
    ) {
      const subject = await this.consentPrisma.subject.findFirst({
        where: { organizationId, externalRef: existing.subjectRef },
      });
      if (subject) {
        const pseudoHash = `erased:${hmacTenantValue(organizationId, `erased:${subject.id}:${existing.subjectRef}`)}`;
        await this.consentPrisma.subject.update({
          where: { id: subject.id },
          data: {
            identifierHashes: [pseudoHash],
            erasedAt: new Date(),
          },
        });
        pseudonymised = true;
      }
    }

    if (existing.complianceTaskId && dto.status) {
      try {
        const authCtx = await this.resolveAuthContext(organizationId, actorId);
        const mappedTaskStatus =
          dto.status === DsrStatusDto.CLOSED || dto.status === DsrStatusDto.COMPLETED
            ? TaskStatus.COMPLETE
            : dto.status === DsrStatusDto.IN_PROGRESS || dto.status === DsrStatusDto.VERIFYING
              ? TaskStatus.IN_PROGRESS
              : undefined;
        if (mappedTaskStatus) {
          await this.runWithOrgContext(
            organizationId,
            authCtx.userId,
            () =>
              this.complianceTasksService.update(authCtx, existing.complianceTaskId!, {
                status: mappedTaskStatus,
              }),
          );
        }
      } catch (err: any) {
        this.logger.warn(`Failed syncing DSR compliance task status: ${err?.message}`);
      }
    }

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: pseudonymised ? 'CONSENT_DSR_ERASURE_COMPLETED' : 'CONSENT_DSR_UPDATED',
        entityType: 'CONSENT_DSR',
        entityId: updated.id,
        metadata: {
          type: updated.type,
          status: updated.status,
          pseudonymised,
          verificationMethod: updated.verificationMethod,
          linkedEventCount: producedEventIds.length,
          hasResolutionNote: Boolean(updated.resolutionNote),
        },
      }),
    );

    const erasureSummary = pseudonymised
      ? 'Erasure completed: subject identifiers were pseudonymised in place and stamped erasedAt, while retaining the tamper-evident consent event ledger. This did NOT automatically delete records from downstream client systems or third-party processors.'
      : null;

    return { ...updated, pseudonymised, erasureSummary };
  }

  async createDsrAccessExport(
    organizationId: string,
    actorId: string,
    dsrId: string,
    format: 'CSV' | 'JSON' = 'JSON',
  ) {
    if (!this.standaloneService) {
      throw new BadRequestException('Consent export service is unavailable.');
    }
    const dsr = await this.consentPrisma.consentDsrRequest.findFirst({
      where: { id: dsrId, organizationId },
    });
    if (!dsr) {
      throw new NotFoundException(`DSR request "${dsrId}" not found.`);
    }
    const exp = await this.standaloneService.createExport(organizationId, actorId, {
      exportType: 'DSR_ACCESS_SUMMARY',
      format,
      subjectRef: dsr.subjectRef,
    });
    await this.consentPrisma.consentDsrRequest.update({
      where: { id: dsr.id },
      data: { responseExportId: exp.export.id },
    });
    return { dsrId: dsr.id, ...exp };
  }

  // ==========================================
  // F. TEMPLATE PACKS (HEALTHCARE, FINANCE, GENERIC)
  // ==========================================

  listTemplatePacks() {
    const dir = this.resolveTemplatesDir();
    return VALID_TEMPLATE_PACKS.map((code) => {
      const filePath = path.join(dir, `${code}.json`);
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return {
        code: parsed.code || code,
        name: parsed.name,
        description: parsed.description,
        purposeCount: Array.isArray(parsed.purposes) ? parsed.purposes.length : 0,
        noticeCount: Array.isArray(parsed.notices) ? parsed.notices.length : 0,
        purposes: parsed.purposes || [],
        notices: parsed.notices || [],
      };
    });
  }

  async applyTemplatePack(organizationId: string, actorId: string, packCode: string) {
    const normalized = packCode.trim().toLowerCase();
    if (!(VALID_TEMPLATE_PACKS as readonly string[]).includes(normalized)) {
      throw new BadRequestException(
        `Invalid template pack "${packCode}". Expected one of: ${VALID_TEMPLATE_PACKS.join(', ')}.`,
      );
    }

    const dir = this.resolveTemplatesDir();
    const pack = JSON.parse(fs.readFileSync(path.join(dir, `${normalized}.json`), 'utf8'));

    let purposesCreated = 0;
    let purposesSkipped = 0;
    let noticesCreated = 0;
    let noticesSkipped = 0;

    const existingPurposes = await this.consentPrisma.purpose.findMany({
      where: { organizationId },
    });
    const purposeMap = new Map<string, any>(
      existingPurposes.map((p) => [p.code.toUpperCase(), p]),
    );

    for (const item of pack.purposes || []) {
      const code = String(item.code).trim().toUpperCase();
      if (purposeMap.has(code)) {
        purposesSkipped++;
        continue;
      }
      const created = await this.consentPrisma.purpose.create({
        data: {
          organizationId,
          code,
          name: item.name,
          description: item.description || null,
          legalBasis: item.legalBasis || 'TO_BE_CONFIGURED_BY_ORG_ADMIN',
          dataCategories: Array.isArray(item.dataCategories) ? item.dataCategories : [],
          retentionDays: item.retentionDays || 365,
          required: Boolean(item.required),
          processorVendorIds: [],
          version: 1,
          status: 'DRAFT',
        },
      });
      purposeMap.set(code, created);
      purposesCreated++;
    }

    const existingNotices = await this.consentPrisma.notice.findMany({
      where: { organizationId },
    });

    for (const noticeItem of pack.notices || []) {
      const lang = String(noticeItem.language || 'en').trim().toLowerCase();
      const title = noticeItem.title ? String(noticeItem.title).trim() : null;
      const version = Number(noticeItem.version || 1);
      const duplicate = existingNotices.find(
        (n) =>
          n.language.toLowerCase() === lang &&
          ((title && n.title === title) || n.text === noticeItem.text),
      );
      if (duplicate) {
        noticesSkipped++;
        continue;
      }

      const purposeIds = (noticeItem.purposeCodes || [])
        .map((c: string) => purposeMap.get(String(c).trim().toUpperCase())?.id)
        .filter((id: string | undefined): id is string => Boolean(id));

      const createdNotice = await this.consentPrisma.notice.create({
        data: {
          organizationId,
          title,
          purposeIds,
          language: lang,
          text: noticeItem.text,
          version,
          status: 'DRAFT',
        },
      });
      existingNotices.push(createdNotice);
      noticesCreated++;
    }

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_TEMPLATE_PACK_APPLIED',
        entityType: 'CONSENT_TEMPLATE_PACK',
        entityId: normalized,
        metadata: {
          pack: normalized,
          purposesCreated,
          purposesSkipped,
          noticesCreated,
          noticesSkipped,
        },
      }),
    );

    return {
      pack: normalized,
      purposesCreated,
      purposesSkipped,
      noticesCreated,
      noticesSkipped,
      statusCreated: 'DRAFT',
    };
  }
}
