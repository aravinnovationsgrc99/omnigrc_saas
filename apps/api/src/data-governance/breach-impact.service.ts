import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ComplianceTasksService } from '../compliance-tasks/compliance-tasks.service';
import { ApprovalEngineService } from '../approval/approval-engine.service';
import { EffectiveServiceStateResolver } from '../service-control/effective-service-state-resolver.service';
import { ConsentPrismaService } from '../consent/consent-prisma.service';
import { detectExternalRefPii } from '../consent/consent-crypto.util';
import { parseCsvRows } from '../consent/consent-standalone.service';
import { buildSimplePdf } from '../consent/consent-pdf.util';
import { TenantContext } from '../tenant/tenant.context';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import {
  DecisionAction,
  ObligationCadence,
  Role,
  TaskStatus,
} from '@omnigrc/shared';
import {
  CreateBreachDecisionDto,
  DecideDataGovApprovalDto,
  UpdateBreachChecklistItemDto,
  UpsertBreachAssessmentDto,
} from '../data-governance/dto/data-governance.dto';

export const DOCUMENTED_BREACH_SEVERITY_FORMULA =
  'rawScore = (maxElementWeight * subjectScaleFactor) + minorBonus + (crossBorderElementCount * 3) + min(20, affectedElementCount * 2); ' +
  'sensitivity weights: PUBLIC=1, INTERNAL=2, CONFIDENTIAL=3, RESTRICTED=4 (+2 for CHILDREN/HEALTH/BIOMETRIC, +1 if crossBorder); ' +
  'subjectScaleFactor: 0 subjects=1, 1-99=2, 100-999=3, 1000+=4 (+2 if minorCount>0); minorBonus=(minorCount>0 ? 10 : 0). ' +
  'Bands: CRITICAL>=35, HIGH>=20, MEDIUM>=10, LOW<10. Operational triage score only; counsel decides legal thresholds.';

export const COUNSEL_THRESHOLD_DISCLAIMER =
  'Legal counsel decides statutory notification thresholds and triggers; this tool records operational triage facts and does not make legal determinations.';

const FORBIDDEN_PII_HEADERS = new Set([
  'email',
  'name',
  'fullname',
  'firstname',
  'lastname',
  'phone',
  'mobile',
  'aadhaar',
  'pan',
  'ssn',
  'dob',
  'address',
  'patientname',
  'customername',
]);

function escapeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

@Injectable()
export class BreachImpactService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly complianceTasksService: ComplianceTasksService,
    private readonly approvalEngine: ApprovalEngineService,
    private readonly serviceStateResolver: EffectiveServiceStateResolver,
    @Optional() private readonly consentPrisma?: ConsentPrismaService,
  ) {}

  private isPrivacyBreachCategory(category?: string | null): boolean {
    return /breach|privacy|pii|disclosure|leak/i.test(String(category || ''));
  }

  private async assertPrivacyBreachIncident(organizationId: string, incidentId: string) {
    const incident = await this.prisma.incident.findFirst({
      where: { id: incidentId, organizationId, deletedAt: null },
      include: { affectedAsset: { select: { id: true, name: true, criticality: true } } },
    });
    if (!incident) {
      throw new NotFoundException(`Incident "${incidentId}" not found.`);
    }
    if (!this.isPrivacyBreachCategory(incident.category)) {
      throw new BadRequestException(
        `Breach impact assessment applies only to privacy-breach incidents (current category: "${incident.category || 'Unspecified'}").`,
      );
    }
    return incident;
  }

  private async isConsentLicensed(organizationId: string): Promise<boolean> {
    if (!this.consentPrisma) return false;
    const state = await this.serviceStateResolver.resolveEffectiveState(
      organizationId,
      'CONSENT_MANAGEMENT',
    );
    return Boolean(state?.isAvailable);
  }

  private async computeMetrics(
    organizationId: string,
    affectedElementIds: string[],
    affectedSubjectRefs: string[],
  ) {
    const elements =
      affectedElementIds.length > 0
        ? await this.prisma.dataElement.findMany({
            where: {
              organizationId,
              deletedAt: null,
              id: { in: affectedElementIds },
            },
            select: {
              id: true,
              name: true,
              category: true,
              sensitivity: true,
              crossBorder: true,
              purposeCodes: true,
              assetId: true,
            },
          })
        : [];

    const sensitivityWeights: Record<string, number> = {
      PUBLIC: 1,
      INTERNAL: 2,
      CONFIDENTIAL: 3,
      RESTRICTED: 4,
    };

    const bySensitivity: Record<string, number> = {
      PUBLIC: 0,
      INTERNAL: 0,
      CONFIDENTIAL: 0,
      RESTRICTED: 0,
    };
    const byPurpose: Record<string, number> = {};
    const byConsentState: Record<string, number> = {
      GRANT: 0,
      DENY: 0,
      WITHDRAW: 0,
      EXPIRE: 0,
    };

    let crossBorderElementCount = 0;
    let maxElementWeight = elements.length > 0 ? 1 : 0;

    for (const el of elements) {
      bySensitivity[el.sensitivity] = (bySensitivity[el.sensitivity] || 0) + 1;
      if (el.crossBorder) crossBorderElementCount++;
      for (const pc of el.purposeCodes || []) {
        byPurpose[pc] = (byPurpose[pc] || 0) + 1;
      }
      let w = sensitivityWeights[el.sensitivity] || 1;
      if (['CHILDREN', 'HEALTH', 'BIOMETRIC'].includes(el.category)) w += 2;
      if (el.crossBorder) w += 1;
      if (w > maxElementWeight) maxElementWeight = w;
    }

    let matchedSubjectCount = 0;
    let minorCount = 0;
    const consentLicensed = await this.isConsentLicensed(organizationId);

    if (consentLicensed && this.consentPrisma && affectedSubjectRefs.length > 0) {
      const subjects = await TenantContext.run({ organizationId }, () =>
        this.consentPrisma!.subject.findMany({
          where: {
            organizationId,
            externalRef: { in: affectedSubjectRefs },
          },
          select: { id: true, isMinor: true },
        }),
      );
      matchedSubjectCount = subjects.length;
      minorCount = subjects.filter((s) => s.isMinor).length;

      if (subjects.length > 0) {
        const states = await TenantContext.run({ organizationId }, () =>
          this.consentPrisma!.consentState.findMany({
            where: {
              organizationId,
              subjectId: { in: subjects.map((s) => s.id) },
            },
            include: { purpose: { select: { code: true } } },
          }),
        );
        for (const st of states) {
          byConsentState[st.status] = (byConsentState[st.status] || 0) + 1;
          const pCode = st.purpose?.code;
          if (pCode) {
            byPurpose[pCode] = (byPurpose[pCode] || 0) + 1;
          }
        }
      }
    }

    const totalRefs = affectedSubjectRefs.length;
    const baseScale =
      totalRefs === 0 ? 1 : totalRefs < 100 ? 2 : totalRefs < 1000 ? 3 : 4;
    const subjectScaleFactor = baseScale + (minorCount > 0 ? 2 : 0);
    const minorBonus = minorCount > 0 ? 10 : 0;

    const severityScore =
      maxElementWeight * subjectScaleFactor +
      minorBonus +
      crossBorderElementCount * 3 +
      Math.min(20, elements.length * 2);

    const severityBand =
      severityScore >= 35
        ? 'CRITICAL'
        : severityScore >= 20
          ? 'HIGH'
          : severityScore >= 10
            ? 'MEDIUM'
            : 'LOW';

    return {
      subjectCount: totalRefs,
      matchedSubjectCount,
      minorCount,
      crossBorderElementCount,
      byPurpose,
      byConsentState,
      bySensitivity,
      severityScore,
      severityBand,
    };
  }

  private async ensureChecklistItems(
    authCtx: ResourceAuthContext,
    assessmentId: string,
    incident: { id: string; title: string; detectedAt: Date },
    boardDetailedHours: number,
  ) {
    const existing = await this.prisma.breachNotificationChecklistItem.findMany({
      where: { organizationId: authCtx.organizationId, assessmentId },
    });
    const byType = new Map(existing.map((i) => [i.itemType, i]));

    const detected = incident.detectedAt || new Date();
    const detailedDeadline = new Date(detected.getTime() + boardDetailedHours * 3600_000);

    const defs = [
      {
        itemType: 'BOARD_INTIMATION_IMMEDIATE',
        title: 'Board Intimation — Without Delay',
        deadlineAt: detected,
        description: `Submit immediate privacy incident intimation to the Board for "${incident.title}". Counsel confirms statutory trigger.`,
      },
      {
        itemType: 'BOARD_DETAILED_72H',
        title: `Board Detailed Report — Within ${boardDetailedHours}h`,
        deadlineAt: detailedDeadline,
        description: `File detailed breach report with the Board within ${boardDetailedHours} hours of detection (${detailedDeadline.toISOString()}).`,
      },
      {
        itemType: 'DATA_PRINCIPAL_NOTICE',
        title: 'Notification to Affected Data Principals',
        deadlineAt: detailedDeadline,
        description: `Notify impacted Data Principals (per counsel legal threshold decision) for "${incident.title}".`,
      },
    ];

    for (const def of defs) {
      const existingItem = byType.get(def.itemType);
      if (!existingItem) {
        const task = await this.complianceTasksService.create(authCtx, {
          title: `[Breach Checklist] ${def.title}: ${incident.title}`,
          description: `${def.description}\n${COUNSEL_THRESHOLD_DISCLAIMER}`,
          owner: authCtx.userId,
          dueDate: def.deadlineAt.toISOString(),
          status: TaskStatus.NOT_STARTED,
          cadence: ObligationCadence.ONE_OFF,
          category: 'PRIVACY_BREACH_NOTIFICATION',
          obligationReference: `breach-checklist:${incident.id}:${def.itemType}`,
        });

        await this.prisma.breachNotificationChecklistItem.create({
          data: {
            organizationId: authCtx.organizationId,
            assessmentId,
            itemType: def.itemType,
            title: def.title,
            deadlineAt: def.deadlineAt,
            status: 'PENDING',
            complianceTaskId: task.id,
          },
        });
      } else if (
        def.itemType === 'BOARD_DETAILED_72H' &&
        existingItem.deadlineAt?.getTime() !== detailedDeadline.getTime()
      ) {
        await this.prisma.breachNotificationChecklistItem.update({
          where: { id: existingItem.id },
          data: { title: def.title, deadlineAt: detailedDeadline },
        });
        if (existingItem.complianceTaskId) {
          await this.prisma.complianceTask.updateMany({
            where: {
              id: existingItem.complianceTaskId,
              organizationId: authCtx.organizationId,
            },
            data: { dueDate: detailedDeadline, title: `[Breach Checklist] ${def.title}: ${incident.title}` },
          });
        }
      }
    }
  }

  async getAssessment(organizationId: string, incidentId: string) {
    const incident = await this.assertPrivacyBreachIncident(organizationId, incidentId);
    const assessment = await this.prisma.incidentBreachAssessment.findFirst({
      where: { organizationId, incidentId },
      include: {
        checklist: { orderBy: { createdAt: 'asc' } },
        decisions: { orderBy: { createdAt: 'desc' } },
      },
    });

    const [assets, elements] = await Promise.all([
      this.prisma.asset.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true, name: true, criticality: true, type: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.dataElement.findMany({
        where: { organizationId, deletedAt: null },
        select: {
          id: true,
          name: true,
          category: true,
          sensitivity: true,
          assetId: true,
          crossBorder: true,
          purposeCodes: true,
        },
        orderBy: { name: 'asc' },
      }),
    ]);

    return {
      incident: {
        id: incident.id,
        title: incident.title,
        category: incident.category,
        severity: incident.severity,
        status: incident.status,
        detectedAt: incident.detectedAt.toISOString(),
        affectedAssetId: incident.affectedAssetId,
      },
      counselDisclaimer: COUNSEL_THRESHOLD_DISCLAIMER,
      documentedFormula: DOCUMENTED_BREACH_SEVERITY_FORMULA,
      assessment,
      availableAssets: assets,
      availableElements: elements,
    };
  }

  async upsertAssessment(
    authCtx: ResourceAuthContext,
    incidentId: string,
    dto: UpsertBreachAssessmentDto,
  ) {
    const incident = await this.assertPrivacyBreachIncident(authCtx.organizationId, incidentId);
    const existing = await this.prisma.incidentBreachAssessment.findFirst({
      where: { organizationId: authCtx.organizationId, incidentId },
    });

    const affectedAssetIds =
      dto.affectedAssetIds !== undefined
        ? Array.from(new Set(dto.affectedAssetIds.filter(Boolean)))
        : existing?.affectedAssetIds ||
          (incident.affectedAssetId ? [incident.affectedAssetId] : []);

    if (affectedAssetIds.length > 0) {
      const foundAssets = await this.prisma.asset.findMany({
        where: {
          organizationId: authCtx.organizationId,
          id: { in: affectedAssetIds },
          deletedAt: null,
        },
        select: { id: true },
      });
      if (foundAssets.length !== affectedAssetIds.length) {
        throw new BadRequestException('One or more affectedAssetIds were not found in tenant.');
      }
    }

    let affectedElementIds =
      dto.affectedElementIds !== undefined
        ? Array.from(new Set(dto.affectedElementIds.filter(Boolean)))
        : existing?.affectedElementIds || [];

    if (
      dto.affectedElementIds === undefined &&
      affectedElementIds.length === 0 &&
      affectedAssetIds.length > 0
    ) {
      const autoElements = await this.prisma.dataElement.findMany({
        where: {
          organizationId: authCtx.organizationId,
          assetId: { in: affectedAssetIds },
          deletedAt: null,
        },
        select: { id: true },
      });
      affectedElementIds = autoElements.map((e) => e.id);
    }

    const affectedSubjectRefs =
      dto.affectedSubjectRefs !== undefined
        ? Array.from(
            new Set(
              dto.affectedSubjectRefs.map((s) => String(s || '').trim()).filter(Boolean),
            ),
          )
        : existing?.affectedSubjectRefs || [];

    for (const ref of affectedSubjectRefs) {
      const pii = detectExternalRefPii(ref);
      if (pii.length > 0) {
        throw new BadRequestException(
          `Affected subject ref "${ref}" appears to carry personal data (${pii.join(', ')}). Only opaque externalRef identifiers are accepted.`,
        );
      }
    }

    const boardDetailedHours =
      dto.boardDetailedHours ?? existing?.boardDetailedHours ?? 72;

    const metrics = await this.computeMetrics(
      authCtx.organizationId,
      affectedElementIds,
      affectedSubjectRefs,
    );

    const saved = existing
      ? await this.prisma.incidentBreachAssessment.update({
          where: { id: existing.id },
          data: {
            affectedAssetIds,
            affectedElementIds,
            affectedSubjectRefs,
            subjectCount: metrics.subjectCount,
            matchedSubjectCount: metrics.matchedSubjectCount,
            minorCount: metrics.minorCount,
            crossBorderElementCount: metrics.crossBorderElementCount,
            byPurpose: metrics.byPurpose as any,
            byConsentState: metrics.byConsentState as any,
            bySensitivity: metrics.bySensitivity as any,
            severityScore: metrics.severityScore,
            severityBand: metrics.severityBand,
            severityFormula: DOCUMENTED_BREACH_SEVERITY_FORMULA,
            boardDetailedHours,
            ...(dto.notes !== undefined ? { notes: dto.notes?.trim() || null } : {}),
            assessedAt: new Date(),
          },
        })
      : await this.prisma.incidentBreachAssessment.create({
          data: {
            organizationId: authCtx.organizationId,
            incidentId,
            affectedAssetIds,
            affectedElementIds,
            affectedSubjectRefs,
            subjectCount: metrics.subjectCount,
            matchedSubjectCount: metrics.matchedSubjectCount,
            minorCount: metrics.minorCount,
            crossBorderElementCount: metrics.crossBorderElementCount,
            byPurpose: metrics.byPurpose as any,
            byConsentState: metrics.byConsentState as any,
            bySensitivity: metrics.bySensitivity as any,
            severityScore: metrics.severityScore,
            severityBand: metrics.severityBand,
            severityFormula: DOCUMENTED_BREACH_SEVERITY_FORMULA,
            boardDetailedHours,
            notes: dto.notes?.trim() || null,
            createdById: authCtx.userId,
          },
        });

    await this.ensureChecklistItems(authCtx, saved.id, incident, boardDetailedHours);

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'INCIDENT_BREACH_ASSESSMENT_UPDATED',
      entityType: 'IncidentBreachAssessment',
      entityId: saved.id,
      metadata: {
        incidentId,
        affectedAssetsCount: affectedAssetIds.length,
        affectedElementsCount: affectedElementIds.length,
        subjectCount: metrics.subjectCount,
        matchedSubjectCount: metrics.matchedSubjectCount,
        minorCount: metrics.minorCount,
        severityScore: metrics.severityScore,
        severityBand: metrics.severityBand,
      },
    });

    return this.getAssessment(authCtx.organizationId, incidentId);
  }

  async importAffectedSubjectsCsv(
    authCtx: ResourceAuthContext,
    incidentId: string,
    csvText: string,
  ) {
    await this.assertPrivacyBreachIncident(authCtx.organizationId, incidentId);
    const { headers, rows } = parseCsvRows(csvText);
    if (headers.length === 0 || rows.length === 0) {
      throw new BadRequestException('CSV must contain a header row and at least one subject reference.');
    }

    const norm = headers.map((h) => h.trim().toLowerCase().replace(/[\s_-]+/g, ''));
    const piiCols = headers.filter((_, idx) => FORBIDDEN_PII_HEADERS.has(norm[idx]));
    if (piiCols.length > 0) {
      throw new BadRequestException(
        `Personal data columns rejected (${piiCols.join(', ')}). Only opaque externalRef/subjectRef identifiers are accepted.`,
      );
    }

    const idxRef = norm.findIndex((h) => h === 'externalref' || h === 'subjectref');
    if (idxRef === -1) {
      throw new BadRequestException('CSV missing required column: externalRef (or subjectRef).');
    }

    const refs: string[] = [];
    for (let i = 0; i < rows.length; i++) {
      const ref = (rows[i][idxRef] || '').trim();
      if (!ref) continue;
      const piiHits = detectExternalRefPii(ref);
      if (piiHits.length > 0) {
        throw new BadRequestException(
          `Row ${i + 2}: Rejected personal data pattern (${piiHits.join(', ')}). Only opaque subject references are accepted.`,
        );
      }
      refs.push(ref);
    }

    const existing = await this.prisma.incidentBreachAssessment.findFirst({
      where: { organizationId: authCtx.organizationId, incidentId },
    });
    const mergedRefs = Array.from(new Set([...(existing?.affectedSubjectRefs || []), ...refs]));
    return this.upsertAssessment(authCtx, incidentId, { affectedSubjectRefs: mergedRefs });
  }

  async updateChecklistItem(
    authCtx: ResourceAuthContext,
    incidentId: string,
    itemId: string,
    dto: UpdateBreachChecklistItemDto,
  ) {
    await this.assertPrivacyBreachIncident(authCtx.organizationId, incidentId);
    const assessment = await this.prisma.incidentBreachAssessment.findFirst({
      where: { organizationId: authCtx.organizationId, incidentId },
    });
    if (!assessment) {
      throw new NotFoundException('Breach impact assessment not initialized for this incident.');
    }

    const item = await this.prisma.breachNotificationChecklistItem.findFirst({
      where: { id: itemId, organizationId: authCtx.organizationId, assessmentId: assessment.id },
    });
    if (!item) {
      throw new NotFoundException(`Checklist item "${itemId}" not found.`);
    }

    const isDone = dto.status === 'COMPLETED' || dto.status === 'NOT_REQUIRED';
    const updated = await this.prisma.breachNotificationChecklistItem.update({
      where: { id: item.id },
      data: {
        status: dto.status,
        ...(dto.notes !== undefined ? { notes: dto.notes?.trim() || null } : {}),
        ...(isDone ? { completedAt: new Date(), completedById: authCtx.userId } : { completedAt: null }),
      },
    });

    if (item.complianceTaskId) {
      await this.prisma.complianceTask.updateMany({
        where: { id: item.complianceTaskId, organizationId: authCtx.organizationId },
        data: {
          status: isDone
            ? TaskStatus.COMPLETE
            : dto.status === 'IN_PROGRESS'
              ? TaskStatus.IN_PROGRESS
              : TaskStatus.NOT_STARTED,
          ...(isDone ? { lastCompletedAt: new Date() } : {}),
        },
      });
    }

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'BREACH_CHECKLIST_ITEM_UPDATED',
      entityType: 'BreachNotificationChecklistItem',
      entityId: item.id,
      metadata: { incidentId, itemType: item.itemType, status: updated.status },
    });

    return updated;
  }

  async createDecisionLog(
    authCtx: ResourceAuthContext,
    incidentId: string,
    dto: CreateBreachDecisionDto,
  ) {
    const incident = await this.assertPrivacyBreachIncident(authCtx.organizationId, incidentId);
    let assessment = await this.prisma.incidentBreachAssessment.findFirst({
      where: { organizationId: authCtx.organizationId, incidentId },
    });
    if (!assessment) {
      await this.upsertAssessment(authCtx, incidentId, {});
      assessment = await this.prisma.incidentBreachAssessment.findFirst({
        where: { organizationId: authCtx.organizationId, incidentId },
      });
    }

    const logEntry = await this.prisma.breachDecisionLog.create({
      data: {
        organizationId: authCtx.organizationId,
        assessmentId: assessment!.id,
        notifyDecision: dto.notifyDecision,
        reason: dto.reason.trim(),
        counselName: dto.counselName?.trim() || null,
        requesterId: authCtx.userId,
        approvalStatus: 'PENDING',
      },
    });

    const instance = await this.approvalEngine.createApprovalInstance(
      authCtx.organizationId,
      authCtx.userId,
      {
        title: `Breach Notification Decision (${dto.notifyDecision}): ${incident.title}`,
        description: `Counsel / Privacy decision: ${dto.notifyDecision}. Reason: ${dto.reason.trim()}. Requester cannot self-approve.`,
        resourceType: 'BREACH_DECISION',
        resourceId: logEntry.id,
      },
    );

    const updated = await this.prisma.breachDecisionLog.update({
      where: { id: logEntry.id },
      data: { approvalInstanceId: instance.id },
    });

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'BREACH_NOTIFICATION_DECISION_LOGGED',
      entityType: 'BreachDecisionLog',
      entityId: updated.id,
      metadata: {
        incidentId,
        notifyDecision: updated.notifyDecision,
        approvalInstanceId: instance.id,
      },
    });

    return { decision: updated, approvalInstance: instance };
  }

  async decideDecisionLog(
    authCtx: ResourceAuthContext,
    incidentId: string,
    decisionId: string,
    dto: DecideDataGovApprovalDto,
  ) {
    await this.assertPrivacyBreachIncident(authCtx.organizationId, incidentId);
    const assessment = await this.prisma.incidentBreachAssessment.findFirst({
      where: { organizationId: authCtx.organizationId, incidentId },
    });
    if (!assessment) {
      throw new NotFoundException('Breach impact assessment not found.');
    }
    const entry = await this.prisma.breachDecisionLog.findFirst({
      where: { id: decisionId, organizationId: authCtx.organizationId, assessmentId: assessment.id },
    });
    if (!entry) {
      throw new NotFoundException(`Breach decision log "${decisionId}" not found.`);
    }
    if (!entry.approvalInstanceId) {
      throw new BadRequestException('Decision log has no linked approval instance.');
    }

    const approval = await this.approvalEngine.makeDecision(
      authCtx.organizationId,
      authCtx.userId,
      {
        userId: authCtx.userId,
        role: authCtx.role as Role,
        departmentIds: [],
        projectIds: [],
      },
      entry.approvalInstanceId,
      { action: dto.action as unknown as DecisionAction, comment: dto.comment },
    );

    const refreshed = await this.prisma.breachDecisionLog.findFirst({
      where: { id: entry.id, organizationId: authCtx.organizationId },
    });

    return { decision: refreshed, approvalInstance: approval };
  }

  async generateReport(
    authCtx: ResourceAuthContext,
    incidentId: string,
    format: 'pdf' | 'csv' = 'pdf',
  ): Promise<{ filename: string; contentType: string; data: Buffer | string }> {
    const view = await this.getAssessment(authCtx.organizationId, incidentId);
    const ass = view.assessment;
    if (!ass) {
      throw new NotFoundException('Breach impact assessment has not been created for this incident yet.');
    }

    const affectedAssets = view.availableAssets.filter((a) => ass.affectedAssetIds.includes(a.id));
    const affectedElements = view.availableElements.filter((e) => ass.affectedElementIds.includes(e.id));

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'BREACH_IMPACT_REPORT_EXPORTED',
      entityType: 'IncidentBreachAssessment',
      entityId: ass.id,
      metadata: { incidentId, format },
    });

    if (format === 'csv') {
      const rows = [
        ['Section', 'Key', 'Value'].join(','),
        ['Summary', 'Incident', view.incident.title].map(escapeCsvCell).join(','),
        ['Summary', 'Severity Band / Score', `${ass.severityBand} (${ass.severityScore})`].map(escapeCsvCell).join(','),
        ['Summary', 'Severity Formula', ass.severityFormula].map(escapeCsvCell).join(','),
        ['Summary', 'Counsel Notice', COUNSEL_THRESHOLD_DISCLAIMER].map(escapeCsvCell).join(','),
        ['Counts', 'Affected Subject Refs Imported', String(ass.subjectCount)].map(escapeCsvCell).join(','),
        ['Counts', 'Matched Subjects in Consent Service', String(ass.matchedSubjectCount)].map(escapeCsvCell).join(','),
        ['Counts', 'Minors Matched', String(ass.minorCount)].map(escapeCsvCell).join(','),
        ['Counts', 'Cross-Border Elements', String(ass.crossBorderElementCount)].map(escapeCsvCell).join(','),
        ['Counts', 'By Sensitivity', JSON.stringify(ass.bySensitivity)].map(escapeCsvCell).join(','),
        ['Counts', 'By Purpose', JSON.stringify(ass.byPurpose)].map(escapeCsvCell).join(','),
        ['Counts', 'By Consent State', JSON.stringify(ass.byConsentState)].map(escapeCsvCell).join(','),
        ...affectedAssets.map((a) => ['Affected System', a.name, a.criticality].map(escapeCsvCell).join(',')),
        ...affectedElements.map((e) => ['Affected Data Element', e.name, `${e.category} / ${e.sensitivity}`].map(escapeCsvCell).join(',')),
        ...ass.checklist.map((c: any) =>
          ['Notification Checklist', c.title, `Status=${c.status}; Deadline=${c.deadlineAt ? new Date(c.deadlineAt).toISOString() : ''}`]
            .map(escapeCsvCell)
            .join(','),
        ),
        ...ass.decisions.map((d: any) =>
          ['Decision Log', d.notifyDecision, `Approval=${d.approvalStatus}; Counsel=${d.counselName || 'N/A'}; Reason=${d.reason}`]
            .map(escapeCsvCell)
            .join(','),
        ),
      ];
      return {
        filename: `breach-impact-${incidentId.slice(0, 8)}.csv`,
        contentType: 'text/csv; charset=utf-8',
        data: rows.join('\n'),
      };
    }

    const lines = [
      `Incident: ${view.incident.title} (${view.incident.category})`,
      `Detected At: ${view.incident.detectedAt} | Status: ${view.incident.status}`,
      `DISCLAIMER: ${COUNSEL_THRESHOLD_DISCLAIMER}`,
      '',
      `Operational Severity: ${ass.severityBand} (Score: ${ass.severityScore})`,
      `Formula: ${ass.severityFormula}`,
      '',
      `Subject Counts (No PII): Imported=${ass.subjectCount}, Matched=${ass.matchedSubjectCount}, Minors=${ass.minorCount}`,
      `Cross-Border Elements: ${ass.crossBorderElementCount}`,
      `By Sensitivity: ${JSON.stringify(ass.bySensitivity)}`,
      `By Purpose: ${JSON.stringify(ass.byPurpose)}`,
      `By Consent State: ${JSON.stringify(ass.byConsentState)}`,
      '',
      `Affected Systems (${affectedAssets.length}): ${affectedAssets.map((a) => a.name).join(', ') || 'None'}`,
      `Affected Data Elements (${affectedElements.length}): ${affectedElements.map((e) => `${e.name} [${e.sensitivity}]`).join(', ') || 'None'}`,
      '',
      'Notification Checklist:',
      ...ass.checklist.map(
        (c: any) =>
          ` - [${c.status}] ${c.title} (Deadline: ${c.deadlineAt ? new Date(c.deadlineAt).toISOString() : 'N/A'})`,
      ),
      '',
      'Decision Log (Approval Engine Governed):',
      ...(ass.decisions.length > 0
        ? ass.decisions.map(
            (d: any) =>
              ` - ${d.notifyDecision} [${d.approvalStatus}] | Counsel=${d.counselName || 'N/A'} | Approver=${d.approverName || 'Pending'} | Reason: ${d.reason}`,
          )
        : [' - No notification decisions logged yet.']),
    ];

    return {
      filename: `breach-impact-${incidentId.slice(0, 8)}.pdf`,
      contentType: 'application/pdf',
      data: buildSimplePdf(`OMNiGRC Privacy Breach Impact Report`, lines),
    };
  }
}
