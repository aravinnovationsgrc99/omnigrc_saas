import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { buildSimplePdf } from './consent-pdf.util';
import { signExportDownloadToken } from './consent-crypto.util';
import {
  IncidentSeverity,
  IncidentStatus,
  ObligationCadence,
  RiskStatus,
  Role,
  TaskStatus,
} from '@omnigrc/shared';
import { ConsentPrismaService } from './consent-prisma.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { EvidenceService } from '../evidence/evidence.service';
import { IncidentsService } from '../incidents/incidents.service';
import { ComplianceTasksService } from '../compliance-tasks/compliance-tasks.service';
import { RisksService } from '../risks/risks.service';
import {
  SchedulerLockService,
  SCHEDULER_LOCKS,
} from '../notifications/cron/scheduler-lock.service';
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
  DsrSystemActionStatusDto,
  ReportViolationIncidentDto,
  UpdateConsentOrgSettingsDto,
  UpdateDsrRequestDto,
  UpdateDsrSystemActionDto,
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
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_DATA_URI_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_LOGO_BYTES = 256 * 1024;
const LANG_CODE_RE = /^[a-z]{2}(-[a-z0-9]{2,8})?$/;

export function computeContrastRatioAgainstWhite(hex: string): number {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  const L = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return Number(((1.0 + 0.05) / (L + 0.05)).toFixed(2));
}

export function sanitizePlainText(raw: string | null | undefined, maxLen: number): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(/[<>]/g, '');
  return stripped.slice(0, maxLen);
}

export function sanitizeFooterLinks(
  links: Array<{ label: string; url: string }> | undefined,
): Array<{ label: string; url: string }> {
  if (!Array.isArray(links)) return [];
  if (links.length > 8) {
    throw new BadRequestException('A maximum of 8 footer links is supported.');
  }
  return links.map((item, idx) => {
    const label = sanitizePlainText(item?.label, 80);
    const url = String(item?.url || '').trim();
    if (!label) {
      throw new BadRequestException(`Footer link #${idx + 1} requires a label.`);
    }
    if (!/^(https?:\/\/|mailto:)/i.test(url)) {
      throw new BadRequestException(
        `Footer link "${label}" URL must start with https://, http://, or mailto:.`,
      );
    }
    if (/[\s<>"]/.test(url)) {
      throw new BadRequestException(`Footer link "${label}" contains invalid URL characters.`);
    }
    return { label, url: url.slice(0, 500) };
  });
}

export function validateBrandingInput(input: any, existing?: any) {
  const prev = (existing && typeof existing === 'object' ? existing : {}) as Record<string, any>;
  const primaryColorRaw =
    input?.primaryColor !== undefined ? String(input.primaryColor || '').trim() : prev.primaryColor || '#0f6e6a';
  const primaryColor = primaryColorRaw || '#0f6e6a';
  if (!HEX_COLOR_RE.test(primaryColor)) {
    throw new BadRequestException('primaryColor must be a 6-digit hex color like #0f6e6a.');
  }
  const contrastRatio = computeContrastRatioAgainstWhite(primaryColor);
  if (contrastRatio < 4.5) {
    throw new BadRequestException(
      `primaryColor ${primaryColor} has contrast ratio ${contrastRatio}:1 against white, below WCAG AA minimum 4.5:1.`,
    );
  }

  let logoDataUri: string | null = prev.logoDataUri ?? null;
  if (input?.logoDataUri !== undefined) {
    if (input.logoDataUri === null || String(input.logoDataUri).trim() === '') {
      logoDataUri = null;
    } else {
      const candidate = String(input.logoDataUri).trim();
      if (!SAFE_DATA_URI_RE.test(candidate)) {
        throw new BadRequestException(
          'logoDataUri must be a base64 data URI for image/png, image/jpeg, or image/webp (SVG is rejected for XSS safety).',
        );
      }
      const b64 = candidate.split(',')[1] || '';
      const approxBytes = Math.floor((b64.length * 3) / 4);
      if (approxBytes > MAX_LOGO_BYTES) {
        throw new BadRequestException(
          `Logo exceeds maximum size of ${MAX_LOGO_BYTES / 1024} KB.`,
        );
      }
      logoDataUri = candidate;
    }
  }

  const logoEvidenceId =
    input?.logoEvidenceId !== undefined
      ? input.logoEvidenceId
        ? String(input.logoEvidenceId).trim()
        : null
      : prev.logoEvidenceId ?? null;

  const contactText =
    input?.contactText !== undefined
      ? sanitizePlainText(input.contactText, 500)
      : prev.contactText ?? null;

  const grievanceText =
    input?.grievanceText !== undefined
      ? sanitizePlainText(input.grievanceText, 1000)
      : prev.grievanceText ?? null;

  const footerLinks =
    input?.footerLinks !== undefined
      ? sanitizeFooterLinks(input.footerLinks)
      : Array.isArray(prev.footerLinks)
        ? sanitizeFooterLinks(prev.footerLinks)
        : [];

  return {
    logoDataUri,
    logoEvidenceId,
    primaryColor: primaryColor.toLowerCase(),
    contrastRatio,
    meetsWcagAA: contrastRatio >= 4.5,
    contactText,
    grievanceText,
    footerLinks,
  };
}

export function normalizeSupportedLanguages(langs: string[] | undefined): string[] {
  const input = Array.isArray(langs) && langs.length > 0 ? langs : ['en', 'hi'];
  const unique: string[] = [];
  for (const raw of input) {
    const code = String(raw || '').trim().toLowerCase();
    if (!code) continue;
    if (!LANG_CODE_RE.test(code)) {
      throw new BadRequestException(`Invalid language code "${raw}". Use BCP-47 like en, hi, ta, en-in.`);
    }
    if (!unique.includes(code)) unique.push(code);
  }
  if (unique.length === 0) {
    return ['en', 'hi'];
  }
  return unique.slice(0, 30);
}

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
    @Optional() private readonly risksService?: RisksService,
    @Optional() private readonly schedulerLock?: SchedulerLockService,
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
      const existing = await TenantContext.run({ organizationId }, () =>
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

    const admin = await TenantContext.run({ organizationId }, () =>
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

    const anyUser = await TenantContext.run({ organizationId }, () =>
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
      deviations,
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
      this.consentPrisma.consentPurposeDeviation.findMany({
        where: { organizationId },
        select: { count: true },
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

    // F2: 30-day chronological trend (grants, withdrawals, expiries)
    const trendBuckets = new Map<string, { date: string; grants: number; withdrawals: number; expiries: number }>();
    for (let d = 29; d >= 0; d--) {
      const day = new Date(now.getTime() - d * 86_400_000).toISOString().slice(0, 10);
      trendBuckets.set(day, { date: day, grants: 0, withdrawals: 0, expiries: 0 });
    }
    for (const ev of events) {
      const day = new Date(ev.occurredAt).toISOString().slice(0, 10);
      const b = trendBuckets.get(day);
      if (!b) continue;
      if (ev.action === 'GRANT') b.grants += 1;
      else if (ev.action === 'WITHDRAW') b.withdrawals += 1;
      else if (ev.action === 'EXPIRE') b.expiries += 1;
    }
    const trend30d = Array.from(trendBuckets.values());

    return {
      generatedAt: now.toISOString(),
      activeSubjects,
      erasedSubjects,
      minorSubjects,
      reconsentRequiredCount,
      totalEvents: events.length,
      withdrawalsLast30Days,
      openDsrCount,
      purposeDeviations: {
        alertCount: deviations.length,
        totalOccurrences: deviations.reduce((acc, d) => acc + (d.count || 0), 0),
      },
      grantRatePerPurpose,
      trend30d,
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
    const rawBranding = (existing?.branding as Record<string, any>) || null;
    const primaryColor = rawBranding?.primaryColor || '#0f6e6a';
    const contrastRatio = HEX_COLOR_RE.test(primaryColor)
      ? computeContrastRatioAgainstWhite(primaryColor)
      : computeContrastRatioAgainstWhite('#0f6e6a');
    return {
      organizationId,
      dsrDefaultDueDays: existing?.dsrDefaultDueDays ?? 30,
      dsrDueDaysByType: (existing?.dsrDueDaysByType as Record<string, number>) || {},
      dsrResponseTemplates: (existing?.dsrResponseTemplates as Record<string, string>) || {},
      postErasureRetentionDays: existing?.postErasureRetentionDays ?? 1095,
      noticeApprovalRequired: envNoticeApproval || Boolean(existing?.noticeApprovalRequired),
      noticeApprovalEnvForced: envNoticeApproval,
      defaultLinkTtlDays: existing?.defaultLinkTtlDays ?? 30,
      externalRefPiiMode: (existing?.externalRefPiiMode || 'WARN') as 'OFF' | 'WARN' | 'REJECT',
      supportedLanguages:
        existing?.supportedLanguages && existing.supportedLanguages.length > 0
          ? existing.supportedLanguages
          : ['en', 'hi'],
      branding: {
        logoDataUri: rawBranding?.logoDataUri ?? null,
        logoEvidenceId: rawBranding?.logoEvidenceId ?? null,
        primaryColor,
        contrastRatio,
        meetsWcagAA: contrastRatio >= 4.5,
        contactText: rawBranding?.contactText ?? null,
        grievanceText: rawBranding?.grievanceText ?? null,
        footerLinks: Array.isArray(rawBranding?.footerLinks) ? rawBranding!.footerLinks : [],
      },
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

    const nextBranding =
      dto.branding !== undefined
        ? validateBrandingInput(dto.branding, existing?.branding)
        : undefined;
    const nextLanguages =
      dto.supportedLanguages !== undefined
        ? normalizeSupportedLanguages(dto.supportedLanguages)
        : undefined;
    if (
      dto.defaultLinkTtlDays !== undefined &&
      (!Number.isInteger(dto.defaultLinkTtlDays) || dto.defaultLinkTtlDays < 1 || dto.defaultLinkTtlDays > 365)
    ) {
      throw new BadRequestException('defaultLinkTtlDays must be an integer between 1 and 365.');
    }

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
            ...(dto.defaultLinkTtlDays !== undefined
              ? { defaultLinkTtlDays: dto.defaultLinkTtlDays }
              : {}),
            ...(dto.externalRefPiiMode !== undefined
              ? { externalRefPiiMode: dto.externalRefPiiMode }
              : {}),
            ...(nextLanguages !== undefined ? { supportedLanguages: nextLanguages } : {}),
            ...(nextBranding !== undefined ? { branding: nextBranding } : {}),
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
            defaultLinkTtlDays: dto.defaultLinkTtlDays ?? 30,
            externalRefPiiMode: dto.externalRefPiiMode ?? 'WARN',
            supportedLanguages: nextLanguages ?? ['en', 'hi'],
            branding: nextBranding ?? validateBrandingInput({}),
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
          defaultLinkTtlDays: next.defaultLinkTtlDays,
          supportedLanguages: next.supportedLanguages,
          brandingUpdated: nextBranding !== undefined,
          configuredDueTypes: Object.keys((next.dsrDueDaysByType as Record<string, any>) || {}),
          configuredTemplateTypes: Object.keys((next.dsrResponseTemplates as Record<string, any>) || {}),
        },
      }),
    );

    return this.getConsentSettings(organizationId);
  }

  async uploadBrandingLogo(
    organizationId: string,
    authCtx: ResourceAuthContext,
    file: { originalname: string; buffer: Buffer; mimetype: string },
  ) {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Logo image file is required.');
    }
    const allowedMime = new Set(['image/png', 'image/jpeg', 'image/webp']);
    if (!allowedMime.has(file.mimetype)) {
      throw new BadRequestException(
        'Logo must be PNG, JPEG, or WebP (SVG is rejected for XSS safety).',
      );
    }
    if (file.buffer.length > MAX_LOGO_BYTES) {
      throw new BadRequestException(`Logo exceeds maximum size of ${MAX_LOGO_BYTES / 1024} KB.`);
    }
    if (!this.evidenceService) {
      throw new BadRequestException('Evidence service unavailable for logo upload.');
    }
    const evidence = await this.runWithOrgContext(organizationId, authCtx.userId, () =>
      this.evidenceService!.createAndUpload(authCtx, file, {
        title: `Consent Branding Logo (${file.originalname})`,
        description: 'Tenant preference-centre and banner logo uploaded via Consent Settings.',
      }),
    );
    if (
      process.env.ENABLE_MALWARE_SCANNER === 'true' &&
      evidence.scanStatus !== 'CLEAN'
    ) {
      throw new BadRequestException(
        `Uploaded logo failed malware scan (scanStatus=${evidence.scanStatus}) and was quarantined.`,
      );
    }
    const dataUri = `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
    const updatedSettings = await this.updateConsentSettings(organizationId, authCtx.userId, {
      branding: {
        logoEvidenceId: evidence.id,
        logoDataUri: dataUri,
      },
    });
    return {
      ...updatedSettings,
      logoEvidence: {
        id: evidence.id,
        status: evidence.status,
        scanStatus: evidence.scanStatus,
        checksum: evidence.checksum,
      },
    };
  }

  // ==========================================
  // F1. CONSENT COMPLIANCE AUDIT REPORT (CSV & PDF)
  // ==========================================

  async generateComplianceReport(
    organizationId: string,
    actorId: string,
    input: { from?: string; to?: string; format?: 'CSV' | 'PDF' },
  ) {
    const format: 'CSV' | 'PDF' = input.format === 'PDF' ? 'PDF' : 'CSV';
    const now = new Date();
    const toDate = input.to ? new Date(input.to) : now;
    const fromDate = input.from
      ? new Date(input.from)
      : new Date(toDate.getTime() - 30 * 86_400_000);
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate > toDate) {
      throw new BadRequestException('Invalid date range (from must be <= to).');
    }

    const [metrics, purposes, notices, rangeEvents, rangeDeliveries, rangeDsrs, checkpoints, consentCheckpoints] =
      await Promise.all([
        this.getConsentMetrics(organizationId),
        this.consentPrisma.purpose.findMany({
          where: { organizationId },
          orderBy: [{ code: 'asc' }],
          select: { code: true, name: true, legalBasis: true, status: true, version: true, consentValidityDays: true },
        }),
        this.consentPrisma.notice.findMany({
          where: { organizationId },
          orderBy: [{ version: 'desc' }, { language: 'asc' }],
          select: { title: true, language: true, version: true, status: true, materialChange: true, publishedAt: true },
        }),
        this.consentPrisma.consentEvent.findMany({
          where: { organizationId, occurredAt: { gte: fromDate, lte: toDate } },
          select: { action: true, occurredAt: true },
        }),
        this.consentPrisma.consentDelivery.findMany({
          where: { organizationId, createdAt: { gte: fromDate, lte: toDate } },
          select: { eventType: true, status: true, slaDueAt: true, acknowledgedAt: true, slaTaskId: true, slaRiskId: true },
        }),
        this.consentPrisma.consentDsrRequest.findMany({
          where: { organizationId, createdAt: { gte: fromDate, lte: toDate } },
          select: { type: true, status: true },
        }),
        TenantContext.run({ organizationId }, () =>
          this.mainPrisma.auditLogEntry.findMany({
            where: {
              organizationId,
              action: 'CONSENT_CHAIN_CHECKPOINT',
              entityType: 'CONSENT_LEDGER',
              createdAt: { gte: fromDate, lte: toDate },
            },
            orderBy: { createdAt: 'desc' },
            take: 25,
            select: { createdAt: true, metadata: true },
          }),
        ),
        this.consentPrisma.consentCheckpoint.findMany({
          where: { organizationId, checkpointedAt: { gte: fromDate, lte: toDate } },
          orderBy: { checkpointedAt: 'desc' },
          take: 31,
        }),
      ]);

    const grants = rangeEvents.filter((e) => e.action === 'GRANT').length;
    const denials = rangeEvents.filter((e) => e.action === 'DENY').length;
    const withdrawals = rangeEvents.filter((e) => e.action === 'WITHDRAW').length;
    const expiries = rangeEvents.filter((e) => e.action === 'EXPIRE').length;

    const withdrawalDels = rangeDeliveries.filter((d) => d.eventType === 'consent.withdrawn');
    const withdrawalAcked = withdrawalDels.filter((d) => d.status === 'ACKNOWLEDGED').length;
    const withdrawalOverdue = withdrawalDels.filter(
      (d) => d.status !== 'ACKNOWLEDGED' && d.slaDueAt && d.slaDueAt <= now,
    ).length;
    const slaTasks = withdrawalDels.filter((d) => Boolean(d.slaTaskId)).length;
    const slaRisks = withdrawalDels.filter((d) => Boolean(d.slaRiskId)).length;

    const dsrByStatus: Record<string, number> = {};
    const dsrByType: Record<string, number> = {};
    for (const d of rangeDsrs) {
      dsrByStatus[d.status] = (dsrByStatus[d.status] || 0) + 1;
      dsrByType[d.type] = (dsrByType[d.type] || 0) + 1;
    }

    const fromIso = fromDate.toISOString().slice(0, 10);
    const toIso = toDate.toISOString().slice(0, 10);

    let sha256 = '';
    let contentText = '';
    let filename = '';
    let rowCount = 0;

    if (format === 'PDF') {
      const lines = [
        `Organization: ${organizationId}`,
        `Period: ${fromIso} to ${toIso}`,
        `Generated At: ${now.toISOString()}`,
        '',
        '--- LEDGER INTEGRITY ---',
        `Chain Verification Status: ${metrics.chainVerificationStatus}`,
        `Checked Subjects: ${metrics.chainDetails.checkedSubjects} | Broken Subjects: ${metrics.chainDetails.brokenSubjects}`,
        `Checkpoints in Period: ${checkpoints.length} (Latest overall: ${metrics.chainDetails.lastCheckpointAt || 'none'})`,
        '',
        '--- CONSENT EVENTS IN PERIOD ---',
        `Grants: ${grants} | Denials: ${denials} | Withdrawals: ${withdrawals} | Expiries: ${expiries}`,
        `Active Subjects: ${metrics.activeSubjects} | Erased Subjects: ${metrics.erasedSubjects} | Minors: ${metrics.minorSubjects}`,
        '',
        '--- WITHDRAWAL SLA STATS ---',
        `Withdrawal Deliveries: ${withdrawalDels.length} | Acknowledged: ${withdrawalAcked} | Overdue: ${withdrawalOverdue}`,
        `SLA Tasks Opened: ${slaTasks} | 2x SLA Risks Opened: ${slaRisks}`,
        '',
        '--- DSR STATS ---',
        `Total DSRs in Period: ${rangeDsrs.length}`,
        `By Type: ${Object.entries(dsrByType).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}`,
        `By Status: ${Object.entries(dsrByStatus).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}`,
        '',
        `--- PURPOSES (${purposes.length}) ---`,
        ...purposes.map(
          (p) => `${p.code} | ${p.name} | basis=${p.legalBasis} | status=${p.status} | v${p.version} | validityDays=${p.consentValidityDays ?? 'none'}`,
        ),
        '',
        `--- NOTICES (${notices.length}) ---`,
        ...notices.map(
          (n) => `v${n.version} (${n.language}) | ${n.title || 'Untitled'} | status=${n.status} | material=${n.materialChange} | published=${n.publishedAt ? new Date(n.publishedAt).toISOString().slice(0, 10) : 'draft'}`,
        ),
        '',
        `--- CHECKPOINTS & DAILY AUDIT DIGEST (${Math.max(consentCheckpoints.length, checkpoints.length)}) ---`,
        ...(consentCheckpoints.length > 0
          ? consentCheckpoints.map(
              (cp) =>
                `${cp.checkpointDate} | ledgerHead=${cp.headHash} | auditLogCount=${cp.auditLogCount} | auditLogDigest=${cp.auditLogDigest}`,
            )
          : checkpoints.map((cp) => {
              const meta = (cp.metadata as Record<string, any>) || {};
              return `${new Date(cp.createdAt).toISOString()} | head=${meta.headHash || meta.checkpointDigest || 'recorded'} | auditLogCount=${meta.auditLogCount ?? 0} | auditLogDigest=${meta.auditLogDigest || 'n/a'}`;
            })),
      ];
      const pdfBuf = buildSimplePdf('OMNiGRC Consent Compliance Audit Report', lines);
      sha256 = crypto.createHash('sha256').update(pdfBuf).digest('hex');
      contentText = `base64:${pdfBuf.toString('base64')}`;
      filename = `consent-compliance-report-${fromIso}-to-${toIso}.pdf`;
      rowCount = lines.length;
    } else {
      const csvRows: string[] = ['section,key,value,details'];
      csvRows.push(`summary,organizationId,${escapeCsvCell(organizationId)},`);
      csvRows.push(`summary,period,${escapeCsvCell(`${fromIso} to ${toIso}`)},`);
      csvRows.push(`summary,generatedAt,${escapeCsvCell(now.toISOString())},`);
      csvRows.push(`chain,status,${escapeCsvCell(metrics.chainVerificationStatus)},checked=${metrics.chainDetails.checkedSubjects};broken=${metrics.chainDetails.brokenSubjects}`);
      csvRows.push(`chain,checkpointsInPeriod,${checkpoints.length},latest=${metrics.chainDetails.lastCheckpointAt || 'none'}`);
      csvRows.push(`events,grants,${grants},`);
      csvRows.push(`events,denials,${denials},`);
      csvRows.push(`events,withdrawals,${withdrawals},`);
      csvRows.push(`events,expiries,${expiries},`);
      csvRows.push(`sla,withdrawalDeliveries,${withdrawalDels.length},acknowledged=${withdrawalAcked};overdue=${withdrawalOverdue}`);
      csvRows.push(`sla,tasksOpened,${slaTasks},risksOpened=${slaRisks}`);
      csvRows.push(`dsr,totalInPeriod,${rangeDsrs.length},${escapeCsvCell(JSON.stringify({ byType: dsrByType, byStatus: dsrByStatus }))}`);
      for (const p of purposes) {
        csvRows.push(`purpose,${escapeCsvCell(p.code)},${escapeCsvCell(p.status)},${escapeCsvCell(`${p.name} | basis=${p.legalBasis} | v${p.version} | validityDays=${p.consentValidityDays ?? 'none'}`)}`);
      }
      for (const n of notices) {
        csvRows.push(`notice,${escapeCsvCell(`${n.language}:v${n.version}`)},${escapeCsvCell(n.status)},${escapeCsvCell(`${n.title || 'Untitled'} | material=${n.materialChange}`)}`);
      }
      for (const cp of consentCheckpoints) {
        csvRows.push(
          `auditDigest,${escapeCsvCell(cp.checkpointDate)},${escapeCsvCell(cp.auditLogDigest)},${escapeCsvCell(`auditLogCount=${cp.auditLogCount};ledgerHead=${cp.headHash}`)}`,
        );
      }
      for (const cp of checkpoints) {
        const meta = (cp.metadata as Record<string, any>) || {};
        csvRows.push(`checkpoint,${escapeCsvCell(new Date(cp.createdAt).toISOString())},${escapeCsvCell(meta.headHash || meta.checkpointDigest || 'recorded')},${escapeCsvCell(`auditLogCount=${meta.auditLogCount ?? 0};auditLogDigest=${meta.auditLogDigest || ''}`)}`);
      }
      contentText = csvRows.join('\n');
      sha256 = crypto.createHash('sha256').update(contentText, 'utf8').digest('hex');
      filename = `consent-compliance-report-${fromIso}-to-${toIso}.csv`;
      rowCount = csvRows.length - 1;
    }

    const ttlHours = Math.max(1, Number(process.env.CONSENT_EXPORT_TTL_HOURS || 24));
    const expiresAt = new Date(now.getTime() + ttlHours * 3_600_000);
    const created = await this.consentPrisma.consentExport.create({
      data: {
        organizationId,
        exportedById: actorId,
        exportType: 'COMPLIANCE_REPORT',
        format,
        filtersJson: { from: fromDate.toISOString(), to: toDate.toISOString() },
        rowCount,
        sha256,
        filename,
        contentText,
        expiresAt,
      },
    });
    const downloadToken = signExportDownloadToken({ organizationId, exportId: created.id, expiresAt });

    await TenantContext.run({ organizationId }, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_COMPLIANCE_REPORT_GENERATED',
        entityType: 'CONSENT_EXPORT',
        entityId: created.id,
        metadata: {
          format,
          from: fromIso,
          to: toIso,
          sha256,
          rowCount,
          chainVerificationStatus: metrics.chainVerificationStatus,
        },
      }),
    );

    return {
      id: created.id,
      exportType: created.exportType,
      format,
      filename,
      sha256,
      rowCount,
      from: fromDate.toISOString(),
      to: toDate.toISOString(),
      expiresAt: expiresAt.toISOString(),
      downloadToken,
      downloadUrl: `/consent/exports/${created.id}/download?token=${encodeURIComponent(downloadToken)}`,
      summary: {
        grants,
        denials,
        withdrawals,
        expiries,
        withdrawalDeliveries: withdrawalDels.length,
        withdrawalAcked,
        withdrawalOverdue,
        slaTasks,
        slaRisks,
        dsrTotal: rangeDsrs.length,
        dsrByType,
        dsrByStatus,
        chainVerificationStatus: metrics.chainVerificationStatus,
        checkpointsCount: checkpoints.length,
        purposesCount: purposes.length,
        noticesCount: notices.length,
      },
    };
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
      include: {
        systemActions: {
          orderBy: [{ createdAt: 'asc' }],
        },
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 200,
    });
  }

  private getDsrFanOutCap(): number {
    const raw = Number.parseInt(String(process.env.DSR_FANOUT_MAX_ACTIONS || '50'), 10);
    return Number.isFinite(raw) && raw > 0 ? raw : 50;
  }

  private async resolveFanOutSystemsForDsr(
    organizationId: string,
    subjectRef: string,
    defaultAssignee: string,
  ): Promise<{
    targets: Array<{
      assetId: string | null;
      systemRef: string | null;
      systemName: string;
      purposeCodes: string[];
      assignee: string;
    }>;
    purposeCodes: string[];
    needsSystemSelection: boolean;
    warningNote: string | null;
  }> {
    // 1. Discover subject's purpose codes from Consent state (if known)
    const subject = await this.consentPrisma.subject.findFirst({
      where: { organizationId, externalRef: subjectRef },
      select: { id: true },
    });

    let subjectPurposeCodes: string[] = [];
    if (subject) {
      const states = await this.consentPrisma.consentState.findMany({
        where: { organizationId, subjectId: subject.id },
        include: { purpose: { select: { code: true } } },
      });
      const grants = states.filter((s) => s.status === 'GRANT').map((s) => s.purpose.code);
      subjectPurposeCodes = grants.length > 0 ? grants : states.map((s) => s.purpose.code);
      subjectPurposeCodes = Array.from(new Set(subjectPurposeCodes));
    }

    // 2. Match systems from Data Inventory (DataElement -> Asset OR RegisteredSystem)
    const cap = this.getDsrFanOutCap();
    const inventoryTargets = await TenantContext.run({ organizationId }, async () => {
      const elements = await this.mainPrisma.dataElement.findMany({
        where: {
          organizationId,
          deletedAt: null,
          OR: [{ assetId: { not: null } }, { registeredSystemId: { not: null } }],
        },
        include: {
          asset: { select: { id: true, name: true, owner: true } },
          registeredSystem: { select: { id: true, name: true, owner: true } },
          owner: { select: { id: true, name: true, email: true } },
        },
      });

      // Strictly match elements linked to the subject's purposes; NEVER fall back to all elements/assets
      const matchedElements =
        subjectPurposeCodes.length > 0
          ? elements.filter((el) =>
              (el.purposeCodes || []).some((pc) => subjectPurposeCodes.includes(pc)),
            )
          : [];

      const bySystemKey = new Map<
        string,
        {
          assetId: string | null;
          systemRef: string | null;
          systemName: string;
          purposeCodes: Set<string>;
          assignee: string;
        }
      >();

      for (const el of matchedElements) {
        if (el.asset) {
          const key = `asset:${el.asset.id}`;
          const entry = bySystemKey.get(key) || {
            assetId: el.asset.id,
            systemRef: null,
            systemName: el.asset.name,
            purposeCodes: new Set<string>(),
            assignee: el.owner?.name || el.owner?.email || el.asset.owner || defaultAssignee,
          };
          for (const pc of el.purposeCodes || []) {
            if (subjectPurposeCodes.includes(pc)) entry.purposeCodes.add(pc);
          }
          bySystemKey.set(key, entry);
        } else if (el.registeredSystem) {
          const key = `reg:${el.registeredSystem.id}`;
          const entry = bySystemKey.get(key) || {
            assetId: null,
            systemRef: el.registeredSystem.id,
            systemName: el.registeredSystem.name,
            purposeCodes: new Set<string>(),
            assignee:
              el.owner?.name ||
              el.owner?.email ||
              el.registeredSystem.owner ||
              defaultAssignee,
          };
          for (const pc of el.purposeCodes || []) {
            if (subjectPurposeCodes.includes(pc)) entry.purposeCodes.add(pc);
          }
          bySystemKey.set(key, entry);
        }
      }

      return Array.from(bySystemKey.values()).map((x) => ({
        assetId: x.assetId,
        systemRef: x.systemRef,
        systemName: x.systemName,
        purposeCodes: Array.from(x.purposeCodes),
        assignee: x.assignee,
      }));
    });

    if (inventoryTargets.length > 0) {
      const truncated = inventoryTargets.length > cap;
      return {
        targets: truncated ? inventoryTargets.slice(0, cap) : inventoryTargets,
        purposeCodes: subjectPurposeCodes,
        needsSystemSelection: false,
        warningNote: truncated
          ? `Fan-out capped at ${cap} actions (matched ${inventoryTargets.length} systems). Review remaining systems manually.`
          : null,
      };
    }

    // 3. Check remembered privacy-officer choices per purpose
    if (subjectPurposeCodes.length > 0) {
      const prefs = await this.consentPrisma.dsrPurposeSystemPreference.findMany({
        where: {
          organizationId,
          purposeCode: { in: subjectPurposeCodes },
        },
      });
      const rememberedIds = Array.from(new Set(prefs.flatMap((p) => p.systemRefs || [])));
      if (rememberedIds.length > 0) {
        const resolvedPrefs = await this.resolveSystemsByIds(
          organizationId,
          rememberedIds,
          subjectPurposeCodes,
          defaultAssignee,
        );
        if (resolvedPrefs.length > 0) {
          const truncated = resolvedPrefs.length > cap;
          return {
            targets: truncated ? resolvedPrefs.slice(0, cap) : resolvedPrefs,
            purposeCodes: subjectPurposeCodes,
            needsSystemSelection: false,
            warningNote: truncated
              ? `Fan-out capped at ${cap} actions (remembered ${resolvedPrefs.length} systems).`
              : null,
          };
        }
      }
    }

    // 4. J0.1: Do NOT fan out to every asset; pause in NEEDS_SYSTEM_SELECTION
    return {
      targets: [],
      purposeCodes: subjectPurposeCodes,
      needsSystemSelection: true,
      warningNote:
        'No inventory systems matched the subject purposes. Privacy officer must select target systems.',
    };
  }

  private async resolveSystemsByIds(
    organizationId: string,
    rawIds: string[],
    purposeCodes: string[],
    defaultAssignee: string,
  ): Promise<
    Array<{
      assetId: string | null;
      systemRef: string | null;
      systemName: string;
      purposeCodes: string[];
      assignee: string;
    }>
  > {
    const cleanIds = Array.from(new Set(rawIds.map((s) => s.trim()).filter(Boolean)));
    if (cleanIds.length === 0) return [];
    const bareAssetIds = cleanIds.map((id) => (id.startsWith('asset:') ? id.slice(6) : id));
    const bareRegIds = cleanIds.map((id) => (id.startsWith('reg:') ? id.slice(4) : id));

    return TenantContext.run({ organizationId }, async () => {
      const [assets, regSystems] = await Promise.all([
        this.mainPrisma.asset.findMany({
          where: { organizationId, deletedAt: null, id: { in: bareAssetIds } },
          select: { id: true, name: true, owner: true },
        }),
        this.mainPrisma.registeredSystem.findMany({
          where: { organizationId, deletedAt: null, id: { in: bareRegIds } },
          select: { id: true, name: true, owner: true },
        }),
      ]);

      const out: Array<{
        assetId: string | null;
        systemRef: string | null;
        systemName: string;
        purposeCodes: string[];
        assignee: string;
      }> = [];

      for (const a of assets) {
        out.push({
          assetId: a.id,
          systemRef: null,
          systemName: a.name,
          purposeCodes,
          assignee: a.owner || defaultAssignee,
        });
      }
      for (const r of regSystems) {
        out.push({
          assetId: null,
          systemRef: r.id,
          systemName: r.name,
          purposeCodes,
          assignee: r.owner || defaultAssignee,
        });
      }
      return out;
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

    const needsFanOut = ['ACCESS', 'CORRECTION', 'ERASURE', 'WITHDRAWAL'].includes(dto.type);
    const fanOut = needsFanOut
      ? await this.resolveFanOutSystemsForDsr(
          organizationId,
          resolvedRef,
          dto.assignee?.trim() || authCtx.userId,
        )
      : { targets: [], purposeCodes: [], needsSystemSelection: false, warningNote: null };

    const initialStatus = fanOut.needsSystemSelection ? 'NEEDS_SYSTEM_SELECTION' : 'RECEIVED';

    const created = await this.consentPrisma.consentDsrRequest.create({
      data: {
        organizationId,
        type: dto.type,
        subjectRef: resolvedRef,
        status: initialStatus as any,
        details: dto.details?.trim() || null,
        dueAt,
        assignee: dto.assignee?.trim() || null,
        complianceTaskId: task.id,
        warningNote: fanOut.warningNote,
        createdById: actorId,
      },
    });

    // I1/J0.1 DSR Fan-Out for ACCESS, CORRECTION, ERASURE, WITHDRAWAL
    let systemActions: any[] = [];
    if (fanOut.targets.length > 0) {
      const manualIntegration = await this.consentPrisma.consentIntegration.findFirst({
        where: { organizationId, type: 'MANUAL', status: 'ACTIVE' },
        select: { slaHours: true },
        orderBy: { createdAt: 'asc' },
      });
      const slaHours = dto.slaHours || manualIntegration?.slaHours || 24;
      const slaDueAt = new Date(Date.now() + slaHours * 3600_000);

      for (const target of fanOut.targets) {
        const act = await this.consentPrisma.consentDsrSystemAction.create({
          data: {
            organizationId,
            dsrId: created.id,
            assetId: target.assetId,
            systemRef: target.systemRef,
            systemName: target.systemName,
            purposeCodes: target.purposeCodes,
            assignee: target.assignee,
            slaHours,
            slaDueAt,
            status: 'PENDING',
          },
        });
        systemActions.push(act);
      }
    }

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
          fanOutActionCount: systemActions.length,
          needsSystemSelection: fanOut.needsSystemSelection,
          warningNote: fanOut.warningNote,
        },
      }),
    );

    return {
      ...created,
      systemActions,
      needsSystemSelection: fanOut.needsSystemSelection,
      warning: fanOut.warningNote,
    };
  }

  async selectDsrSystems(
    organizationId: string,
    actorId: string,
    dsrId: string,
    dto: { systemIds: string[]; rememberForPurposes?: boolean; slaHours?: number },
  ) {
    const dsr = await this.consentPrisma.consentDsrRequest.findFirst({
      where: { id: dsrId, organizationId },
    });
    if (!dsr) {
      throw new NotFoundException(`DSR request "${dsrId}" not found.`);
    }
    if (!dto.systemIds || dto.systemIds.length === 0) {
      throw new BadRequestException('Select at least one system.');
    }

    const subject = await this.consentPrisma.subject.findFirst({
      where: { organizationId, externalRef: dsr.subjectRef },
      select: { id: true },
    });
    let purposeCodes: string[] = [];
    if (subject) {
      const states = await this.consentPrisma.consentState.findMany({
        where: { organizationId, subjectId: subject.id },
        include: { purpose: { select: { code: true } } },
      });
      purposeCodes = Array.from(new Set(states.map((s) => s.purpose.code)));
    }

    const allResolved = await this.resolveSystemsByIds(
      organizationId,
      dto.systemIds,
      purposeCodes,
      dsr.assignee || actorId,
    );
    if (allResolved.length === 0) {
      throw new BadRequestException('None of the selected systems exist in this organization.');
    }

    const cap = this.getDsrFanOutCap();
    const truncated = allResolved.length > cap;
    const targets = truncated ? allResolved.slice(0, cap) : allResolved;
    const warningNote = truncated
      ? `Fan-out capped at ${cap} actions (selected ${allResolved.length} systems).`
      : null;

    const manualIntegration = await this.consentPrisma.consentIntegration.findFirst({
      where: { organizationId, type: 'MANUAL', status: 'ACTIVE' },
      select: { slaHours: true },
      orderBy: { createdAt: 'asc' },
    });
    const slaHours = dto.slaHours || manualIntegration?.slaHours || 24;
    const slaDueAt = new Date(Date.now() + slaHours * 3600_000);

    const existingActions = await this.consentPrisma.consentDsrSystemAction.findMany({
      where: { organizationId, dsrId },
      select: { assetId: true, systemRef: true },
    });
    const existingKeys = new Set(
      existingActions.map((a) => (a.assetId ? `asset:${a.assetId}` : `reg:${a.systemRef}`)),
    );

    const createdActions: any[] = [];
    for (const target of targets) {
      const key = target.assetId ? `asset:${target.assetId}` : `reg:${target.systemRef}`;
      if (existingKeys.has(key)) continue;
      const act = await this.consentPrisma.consentDsrSystemAction.create({
        data: {
          organizationId,
          dsrId,
          assetId: target.assetId,
          systemRef: target.systemRef,
          systemName: target.systemName,
          purposeCodes: target.purposeCodes,
          assignee: target.assignee,
          slaHours,
          slaDueAt,
          status: 'PENDING',
        },
      });
      createdActions.push(act);
    }

    if (dto.rememberForPurposes !== false && purposeCodes.length > 0) {
      const savedRefs = targets.map((t) =>
        t.assetId ? `asset:${t.assetId}` : `reg:${t.systemRef}`,
      );
      for (const pc of purposeCodes) {
        await this.consentPrisma.dsrPurposeSystemPreference.upsert({
          where: { organizationId_purposeCode: { organizationId, purposeCode: pc } },
          update: { systemRefs: savedRefs, updatedById: actorId },
          create: {
            organizationId,
            purposeCode: pc,
            systemRefs: savedRefs,
            updatedById: actorId,
          },
        });
      }
    }

    const updatedDsr = await this.consentPrisma.consentDsrRequest.update({
      where: { id: dsrId },
      data: {
        status: 'IN_PROGRESS',
        warningNote,
      },
    });

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_DSR_SYSTEMS_SELECTED',
        entityType: 'CONSENT_DSR',
        entityId: dsrId,
        metadata: {
          createdActionsCount: createdActions.length,
          rememberedPurposes: dto.rememberForPurposes !== false ? purposeCodes : [],
          warningNote,
        },
      }),
    );

    return {
      dsr: updatedDsr,
      createdActions,
      warning: warningNote,
    };
  }

  async listAvailableSystems(organizationId: string) {
    return TenantContext.run({ organizationId }, async () => {
      const [assets, registeredSystems] = await Promise.all([
        this.mainPrisma.asset.findMany({
          where: { organizationId, deletedAt: null },
          select: { id: true, name: true, owner: true, type: true },
          orderBy: { name: 'asc' },
        }),
        this.mainPrisma.registeredSystem.findMany({
          where: { organizationId, deletedAt: null },
          select: { id: true, name: true, owner: true, type: true, environment: true },
          orderBy: { name: 'asc' },
        }),
      ]);
      return [
        ...registeredSystems.map((r) => ({
          id: `reg:${r.id}`,
          rawId: r.id,
          source: 'REGISTERED_SYSTEM' as const,
          name: r.name,
          owner: r.owner,
          type: r.type,
          environment: r.environment,
        })),
        ...assets.map((a) => ({
          id: `asset:${a.id}`,
          rawId: a.id,
          source: 'ASSET' as const,
          name: a.name,
          owner: a.owner,
          type: a.type,
          environment: 'PRODUCTION',
        })),
      ];
    });
  }

  async createRegisteredSystem(
    organizationId: string,
    actorId: string,
    dto: { name: string; owner?: string; type?: string; environment?: string },
  ) {
    return TenantContext.run({ organizationId }, async () => {
      const created = await this.mainPrisma.registeredSystem.create({
        data: {
          organizationId,
          name: dto.name.trim(),
          owner: dto.owner?.trim() || null,
          type: dto.type?.trim().toUpperCase() || 'APPLICATION',
          environment: dto.environment?.trim().toUpperCase() || 'PRODUCTION',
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

  async deleteRegisteredSystem(organizationId: string, actorId: string, id: string) {
    return TenantContext.run({ organizationId }, async () => {
      const existing = await this.mainPrisma.registeredSystem.findFirst({
        where: { id, organizationId, deletedAt: null },
      });
      if (!existing) throw new NotFoundException(`Registered system "${id}" not found.`);
      await this.mainPrisma.registeredSystem.update({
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

    if (dto.status === DsrStatusDto.RESPONDED) {
      const openActionsCount = await this.consentPrisma.consentDsrSystemAction.count({
        where: {
          organizationId,
          dsrId: id,
          status: { notIn: ['APPLIED', 'NOT_APPLICABLE', 'CLOSED'] },
        },
      });
      if (openActionsCount > 0) {
        throw new BadRequestException(
          `Cannot move DSR request to RESPONDED while ${openActionsCount} system fan-out action(s) remain open. Close every system action first.`,
        );
      }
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
  // E2. I1 DSR FAN-OUT ACTIONS, SLA & TIMELINE EXPORT
  // ==========================================

  async listDsrActions(organizationId: string, dsrId: string) {
    const dsr = await this.consentPrisma.consentDsrRequest.findFirst({
      where: { id: dsrId, organizationId },
      select: { id: true, type: true, status: true, subjectRef: true },
    });
    if (!dsr) {
      throw new NotFoundException(`DSR request "${dsrId}" not found.`);
    }
    const actions = await this.consentPrisma.consentDsrSystemAction.findMany({
      where: { organizationId, dsrId },
      orderBy: [{ createdAt: 'asc' }],
    });
    return { dsr, actions };
  }

  async updateDsrAction(
    organizationId: string,
    actorId: string,
    dsrId: string,
    actionId: string,
    dto: UpdateDsrSystemActionDto,
  ) {
    const action = await this.consentPrisma.consentDsrSystemAction.findFirst({
      where: { id: actionId, dsrId, organizationId },
    });
    if (!action) {
      throw new NotFoundException(`DSR system action "${actionId}" not found.`);
    }

    const nextStatus = dto.status || action.status;
    const isClosing = ['APPLIED', 'NOT_APPLICABLE', 'CLOSED'].includes(nextStatus);
    const ackNote =
      dto.acknowledgementNote !== undefined
        ? dto.acknowledgementNote.trim()
        : action.acknowledgementNote || '';

    if (isClosing && !ackNote) {
      throw new BadRequestException(
        'An acknowledgementNote is required when closing a DSR system action.',
      );
    }

    let verifiedEvidenceId = action.evidenceId;
    if (dto.evidenceId) {
      const ev = await TenantContext.run({ organizationId }, () =>
        this.mainPrisma.evidence.findFirst({
          where: { id: dto.evidenceId, organizationId, deletedAt: null },
          select: { id: true, status: true, scanStatus: true },
        }),
      );
      if (!ev) {
        throw new NotFoundException(`Evidence "${dto.evidenceId}" not found.`);
      }
      if (ev.status !== 'ACTIVE' || ev.scanStatus !== 'CLEAN') {
        throw new BadRequestException(
          `Evidence must be ACTIVE and CLEAN before attaching to a DSR action (status=${ev.status}, scanStatus=${ev.scanStatus}).`,
        );
      }
      verifiedEvidenceId = ev.id;
    }

    const updated = await this.consentPrisma.consentDsrSystemAction.update({
      where: { id: action.id },
      data: {
        status: nextStatus,
        ...(dto.assignee !== undefined ? { assignee: dto.assignee.trim() || null } : {}),
        ...(dto.acknowledgementNote !== undefined ? { acknowledgementNote: ackNote || null } : {}),
        evidenceId: verifiedEvidenceId,
        ...(isClosing ? { acknowledgedAt: new Date(), acknowledgedById: actorId } : {}),
      },
    });

    if (isClosing && action.slaTaskId) {
      try {
        const authCtx = await this.resolveAuthContext(organizationId, actorId);
        await this.runWithOrgContext(organizationId, authCtx.userId, () =>
          this.complianceTasksService.update(authCtx, action.slaTaskId!, {
            status: TaskStatus.COMPLETE,
          }),
        );
      } catch (err: any) {
        this.logger.warn(`Failed completing DSR action SLA task: ${err?.message}`);
      }
    }

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_DSR_SYSTEM_ACTION_UPDATED',
        entityType: 'CONSENT_DSR_SYSTEM_ACTION',
        entityId: updated.id,
        metadata: {
          dsrId,
          assetId: updated.assetId,
          status: updated.status,
          hasEvidence: Boolean(updated.evidenceId),
          hasNote: Boolean(updated.acknowledgementNote),
        },
      }),
    );

    return updated;
  }

  @Cron('*/5 * * * *')
  async scheduledDsrActionSlaCheck(): Promise<void> {
    if (process.env.SCHEDULER_ENABLED === 'false') {
      return;
    }
    if (this.schedulerLock) {
      await this.schedulerLock.withLock(
        SCHEDULER_LOCKS.DSR_ACTION_SLA_EVALUATION,
        'ConsentDsrActionSlaEvaluation',
        async () => this.evaluateDsrActionSlaBreaches(),
      );
      return;
    }
    await this.evaluateDsrActionSlaBreaches();
  }

  async evaluateDsrActionSlaBreaches(
    targetOrganizationId?: string,
    nowOverride?: Date,
  ): Promise<{ tasksCreated: number; risksCreated: number }> {
    const now = nowOverride || new Date();
    let tasksCreated = 0;
    let risksCreated = 0;

    const orgIds = targetOrganizationId
      ? [targetOrganizationId]
      : await TenantContext.run({ isSystemContext: true }, async () => {
          const orgs = await this.mainPrisma.organization.findMany({ select: { id: true } });
          return orgs.map((o) => o.id);
        });

    for (const orgId of orgIds) {
      const overdue = await TenantContext.run({ organizationId: orgId }, () =>
        this.consentPrisma.consentDsrSystemAction.findMany({
          where: {
            organizationId: orgId,
            status: { notIn: ['APPLIED', 'NOT_APPLICABLE', 'CLOSED'] },
            slaDueAt: { lte: now },
            OR: [{ slaTaskId: null }, { slaRiskId: null }],
          },
          include: { dsr: { select: { id: true, type: true, subjectRef: true } } },
          take: 100,
        }),
      );
      if (overdue.length === 0) continue;

      let authCtx: ResourceAuthContext;
      let ownerName = 'Privacy Lead';
      try {
        authCtx = await this.resolveAuthContext(orgId);
        const ownerUser = await TenantContext.run({ organizationId: orgId }, () =>
          this.mainPrisma.user.findFirst({
            where: { id: authCtx.userId },
            select: { name: true, email: true },
          }),
        );
        ownerName = ownerUser?.name || ownerUser?.email || 'Privacy Lead';
      } catch {
        continue;
      }

      for (const act of overdue) {
        await this.runWithOrgContext(orgId, authCtx.userId, async () => {
          const slaHours = act.slaHours || 24;
          const twoXSlaAt = new Date(
            new Date(act.createdAt).getTime() + 2 * slaHours * 3600_000,
          );

          // 1x SLA -> ComplianceTask
          if (!act.slaTaskId) {
            const task = await this.complianceTasksService.create(authCtx, {
              title: `Overdue DSR [${act.dsr.type}] action: ${act.systemName}`,
              description: `DSR system action ${act.id} for "${act.dsr.subjectRef}" on ${act.systemName} missed its ${slaHours}h SLA.`,
              owner: act.assignee || ownerName,
              dueDate: new Date(now.getTime() + 86_400_000).toISOString(),
              status: TaskStatus.NOT_STARTED,
              cadence: ObligationCadence.ONE_OFF,
              category: 'CONSENT_DSR_SYSTEM_SLA',
              obligationReference: `consent-dsr-action-sla:${act.id}`,
            });
            await this.consentPrisma.consentDsrSystemAction.update({
              where: { id: act.id },
              data: { slaTaskId: task.id },
            });
            await this.auditLogsService.log({
              organizationId: orgId,
              actorId: authCtx.userId,
              action: 'CONSENT_DSR_ACTION_SLA_BREACH',
              entityType: 'CONSENT_DSR_SYSTEM_ACTION',
              entityId: act.id,
              metadata: { dsrId: act.dsrId, slaHours, taskId: task.id },
            });
            tasksCreated++;
          }

          // 2x SLA -> Risk
          if (!act.slaRiskId && now >= twoXSlaAt && this.risksService) {
            const risk = await this.risksService.create(authCtx, {
              title: `DSR action overdue >2x SLA: ${act.systemName} (${act.dsr.type})`,
              description: `System action ${act.id} on ${act.systemName} for subject "${act.dsr.subjectRef}" remains open past ${2 * slaHours}h (2x SLA).`,
              category: 'Privacy & DSR Compliance',
              likelihood: 4,
              impact: 4,
              owner: act.assignee || ownerName,
              status: RiskStatus.OPEN,
              treatmentPlan: `Complete DSR fan-out action ${act.id} and record acknowledgement.`,
            });
            await this.consentPrisma.consentDsrSystemAction.update({
              where: { id: act.id },
              data: { slaRiskId: risk.id },
            });
            await this.auditLogsService.log({
              organizationId: orgId,
              actorId: authCtx.userId,
              action: 'CONSENT_DSR_ACTION_2X_SLA_RISK',
              entityType: 'Risk',
              entityId: risk.id,
              metadata: { dsrId: act.dsrId, actionId: act.id, slaHours },
            });
            risksCreated++;
          }
        });
      }
    }

    return { tasksCreated, risksCreated };
  }

  async exportDsrTimeline(
    organizationId: string,
    actorId: string,
    dsrId: string,
    format: 'csv' | 'pdf' = 'pdf',
  ): Promise<{ filename: string; contentType: string; data: Buffer | string }> {
    const dsr = await this.consentPrisma.consentDsrRequest.findFirst({
      where: { id: dsrId, organizationId },
      include: { systemActions: { orderBy: [{ createdAt: 'asc' }] } },
    });
    if (!dsr) {
      throw new NotFoundException(`DSR request "${dsrId}" not found.`);
    }

    const events =
      dsr.linkedEventIds && dsr.linkedEventIds.length > 0
        ? await this.consentPrisma.consentEvent.findMany({
            where: { organizationId, id: { in: dsr.linkedEventIds } },
            include: { purpose: { select: { code: true } } },
            orderBy: { occurredAt: 'asc' },
          })
        : [];

    const timeline: Array<{
      timestamp: string;
      event: string;
      actorOrSystem: string;
      status: string;
      detail: string;
    }> = [];

    timeline.push({
      timestamp: dsr.createdAt.toISOString(),
      event: 'DSR_CREATED',
      actorOrSystem: dsr.createdById || 'SUBJECT_OR_STAFF',
      status: 'RECEIVED',
      detail: `Type=${dsr.type}; DueAt=${dsr.dueAt.toISOString()}; SubjectRef=${dsr.subjectRef}`,
    });

    if (dsr.verifiedAt) {
      timeline.push({
        timestamp: dsr.verifiedAt.toISOString(),
        event: 'IDENTITY_VERIFIED',
        actorOrSystem: dsr.verifiedByUserId || 'STAFF',
        status: dsr.verificationMethod || 'VERIFIED',
        detail: `Method=${dsr.verificationMethod || 'VERIFIED'}`,
      });
    }

    for (const act of dsr.systemActions) {
      timeline.push({
        timestamp: act.createdAt.toISOString(),
        event: 'SYSTEM_ACTION_CREATED',
        actorOrSystem: act.systemName,
        status: 'PENDING',
        detail: `Assignee=${act.assignee || 'Unassigned'}; SLA=${act.slaHours}h; SlaDueAt=${act.slaDueAt.toISOString()}`,
      });
      if (act.acknowledgedAt) {
        timeline.push({
          timestamp: act.acknowledgedAt.toISOString(),
          event: 'SYSTEM_ACTION_CLOSED',
          actorOrSystem: act.systemName,
          status: act.status,
          detail: `Note=${act.acknowledgementNote || ''}${act.evidenceId ? `; EvidenceId=${act.evidenceId}` : ''}`,
        });
      }
    }

    for (const ev of events) {
      timeline.push({
        timestamp: ev.recordedAt.toISOString(),
        event: 'CONSENT_LEDGER_EVENT',
        actorOrSystem: ev.purpose?.code || ev.purposeId,
        status: ev.action,
        detail: `EventId=${ev.id}; OccurredAt=${ev.occurredAt.toISOString()}; Seq=${ev.seq}`,
      });
    }

    if (dsr.closedAt) {
      timeline.push({
        timestamp: dsr.closedAt.toISOString(),
        event: 'DSR_CLOSED',
        actorOrSystem: dsr.assignee || 'STAFF',
        status: dsr.status,
        detail: dsr.resolutionNote || '',
      });
    }

    timeline.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_DSR_TIMELINE_EXPORTED',
        entityType: 'CONSENT_DSR',
        entityId: dsr.id,
        metadata: { format, entryCount: timeline.length },
      }),
    );

    if (format === 'csv') {
      const headers = ['timestamp', 'event', 'actorOrSystem', 'status', 'detail'];
      const rows = [
        headers.join(','),
        ...timeline.map((t) =>
          [t.timestamp, t.event, t.actorOrSystem, t.status, t.detail]
            .map(escapeCsvCell)
            .join(','),
        ),
      ];
      return {
        filename: `dsr-timeline-${dsr.id.slice(0, 8)}.csv`,
        contentType: 'text/csv; charset=utf-8',
        data: rows.join('\n'),
      };
    }

    const lines = [
      `DSR ID: ${dsr.id}`,
      `Type: ${dsr.type} | Status: ${dsr.status} | Subject Ref: ${dsr.subjectRef}`,
      `Created: ${dsr.createdAt.toISOString()} | Due: ${dsr.dueAt.toISOString()}`,
      `System Fan-Out Actions: ${dsr.systemActions.length}`,
      '',
      'Timestamped Event Timeline:',
      ...timeline.map(
        (t) => `${t.timestamp} | ${t.event} | ${t.actorOrSystem} [${t.status}] ${t.detail}`,
      ),
    ];
    return {
      filename: `dsr-timeline-${dsr.id.slice(0, 8)}.pdf`,
      contentType: 'application/pdf',
      data: buildSimplePdf(`OMNiGRC DSR Timeline Report - ${dsr.type}`, lines),
    };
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
