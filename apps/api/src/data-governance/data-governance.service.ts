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
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { EffectiveServiceStateResolver } from '../service-control/effective-service-state-resolver.service';
import { ApprovalEngineService } from '../approval/approval-engine.service';
import { EvidenceService } from '../evidence/evidence.service';
import {
  SchedulerLockService,
  SCHEDULER_LOCKS,
} from '../notifications/cron/scheduler-lock.service';
import { ConsentPrismaService } from '../consent/consent-prisma.service';
import { ConsentIntegrationsService } from '../consent/consent-integrations.service';
import { detectExternalRefPii } from '../consent/consent-crypto.util';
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
  CompleteRetentionReviewDto,
  CreateDataElementDto,
  CreatePurposeReuseRequestDto,
  CreateRetentionScheduleDto,
  DataElementCategoryDto,
  DataElementSourceDto,
  DataSensitivityDto,
  DecideDataGovApprovalDto,
  RetentionActionDto,
  RetentionTriggerDto,
  UpdateDataElementDto,
  UpdateRetentionScheduleDto,
} from './dto/data-governance.dto';

const ALLOWED_CSV_CATEGORIES = new Set(Object.values(DataElementCategoryDto));
const ALLOWED_CSV_SENSITIVITIES = new Set(Object.values(DataSensitivityDto));
const ALLOWED_CSV_SOURCES = new Set(Object.values(DataElementSourceDto));

const DISALLOWED_PII_HEADERS = new Set([
  'email',
  'phone',
  'mobile',
  'ssn',
  'aadhaar',
  'pan',
  'patient_name',
  'customer_name',
  'full_name',
  'first_name',
  'last_name',
  'dob',
  'date_of_birth',
  'home_address',
  'address',
  'subject_email',
  'subject_phone',
  'subject_id',
  'patient_id',
  'customer_id',
  'card_number',
]);

export const DOCUMENTED_IMPORT_COLUMNS = [
  'name',
  'category (IDENTITY|CONTACT|HEALTH|FINANCIAL|BIOMETRIC|CHILDREN|OTHER)',
  'sensitivity (PUBLIC|INTERNAL|CONFIDENTIAL|RESTRICTED)',
  'assetName (or assetId)',
  'ownerEmail (internal org user email, optional)',
  'purposeCodes (semicolon or pipe separated, e.g. CARE_COMMUNICATIONS;BILLING_PAYMENTS)',
  'legalBasisNote',
  'retentionScheduleName (or retentionScheduleId)',
  'retentionReferenceDate (ISO YYYY-MM-DD optional)',
  'crossBorder (true|false)',
  'crossBorderRegions (region/country metadata, no PII)',
  'processorVendorNames (semicolon or pipe separated vendor names/IDs)',
  'source (MANUAL|IMPORT|TOOL)',
  'description',
];

function escapeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const text = csvText.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

function normalizeSystemToken(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function systemsMatch(assetName: string | null | undefined, externalToolRef: string | null | undefined, systemName: string): boolean {
  const target = normalizeSystemToken(systemName);
  if (!target) return false;
  const candidates = [normalizeSystemToken(assetName), normalizeSystemToken(externalToolRef)].filter(Boolean);
  for (const cand of candidates) {
    if (cand === target || cand.includes(target) || target.includes(cand)) {
      return true;
    }
  }
  return false;
}

@Injectable()
export class DataGovernanceService {
  private readonly logger = new Logger(DataGovernanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly serviceStateResolver: EffectiveServiceStateResolver,
    private readonly approvalEngine: ApprovalEngineService,
    private readonly evidenceService: EvidenceService,
    @Optional() private readonly schedulerLock?: SchedulerLockService,
    @Optional() private readonly consentPrisma?: ConsentPrismaService,
    @Optional() private readonly consentIntegrationsService?: ConsentIntegrationsService,
  ) {}

  private detectMetadataPii(fields: Record<string, string | null | undefined>): string[] {
    const reasons = new Set<string>();
    for (const [key, value] of Object.entries(fields)) {
      if (!value) continue;
      const trimmed = value.trim();
      if (!trimmed) continue;
      for (const hit of detectExternalRefPii(trimmed)) {
        reasons.add(`${key}:${hit}`);
      }
      if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(trimmed)) {
        reasons.add(`${key}:EMAIL_EMBEDDED`);
      }
      if (/\b\d{3}-\d{2}-\d{4}\b/.test(trimmed)) {
        reasons.add(`${key}:SSN_FORMAT`);
      }
      if (/\b(?:\+?\d{1,3}[\s-]?)?\(?\d{3,5}\)?[\s.-]\d{3,4}[\s.-]\d{4}\b/.test(trimmed) || /\b\d{10,15}\b/.test(trimmed)) {
        reasons.add(`${key}:PHONE_OR_ID_NUMBER`);
      }
      if (/\b[A-Z]{5}\d{4}[A-Z]\b/.test(trimmed)) {
        reasons.add(`${key}:PAN_FORMAT`);
      }
      if (/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/.test(trimmed)) {
        reasons.add(`${key}:AADHAAR_FORMAT`);
      }
      if (/\b(?:\d[ -]*?){13,19}\b/.test(trimmed)) {
        reasons.add(`${key}:PAYMENT_CARD_FORMAT`);
      }
    }
    return Array.from(reasons);
  }

  private assertNoPii(fields: Record<string, string | null | undefined>) {
    const hits = this.detectMetadataPii(fields);
    if (hits.length > 0) {
      throw new BadRequestException(
        `Personal data is not permitted in Data Inventory metadata (${hits.join(', ')}). Record system/element metadata only.`,
      );
    }
  }

  private normalizePurposeCodes(codes?: string[] | null): string[] {
    if (!Array.isArray(codes)) return [];
    const out = new Set<string>();
    for (const raw of codes) {
      const code = String(raw || '').trim().toUpperCase();
      if (code) out.add(code);
    }
    return Array.from(out);
  }

  async isConsentLicensed(organizationId: string): Promise<boolean> {
    if (!this.consentPrisma) return false;
    const state = await this.serviceStateResolver.resolveEffectiveState(
      organizationId,
      'CONSENT_MANAGEMENT',
    );
    return Boolean(state?.isAvailable);
  }

  private async validatePurposeCodes(organizationId: string, codes: string[]): Promise<void> {
    if (codes.length === 0) return;
    const licensed = await this.isConsentLicensed(organizationId);
    if (!licensed || !this.consentPrisma) {
      return;
    }

    const found = await TenantContext.run({ organizationId }, () =>
      this.consentPrisma!.purpose.findMany({
        where: {
          organizationId,
          code: { in: codes },
        },
        select: { code: true, status: true },
      }),
    );

    const byCode = new Map(found.map((p) => [p.code, p.status]));
    const unknown = codes.filter((c) => !byCode.has(c));
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Unknown consent purpose code(s): ${unknown.join(', ')}. Register purposes in Consent Management first.`,
      );
    }
    const retired = codes.filter((c) => byCode.get(c) === 'RETIRED');
    if (retired.length > 0) {
      throw new BadRequestException(
        `Retired consent purpose code(s) cannot be newly bound: ${retired.join(', ')}.`,
      );
    }
  }

  private async validateReferences(
    organizationId: string,
    params: {
      assetId?: string | null;
      ownerUserId?: string | null;
      processorVendorIds?: string[];
      retentionScheduleId?: string | null;
    },
  ): Promise<void> {
    if (params.assetId) {
      const asset = await this.prisma.asset.findFirst({
        where: { id: params.assetId, organizationId, deletedAt: null },
        select: { id: true },
      });
      if (!asset) {
        throw new BadRequestException(`Holding system asset "${params.assetId}" not found.`);
      }
    }

    if (params.ownerUserId) {
      const owner = await this.prisma.user.findFirst({
        where: { id: params.ownerUserId, organizationId },
        select: { id: true },
      });
      if (!owner) {
        throw new BadRequestException(`Owner user "${params.ownerUserId}" not found.`);
      }
    }

    if (params.retentionScheduleId) {
      const sched = await this.prisma.retentionSchedule.findFirst({
        where: { id: params.retentionScheduleId, organizationId },
        select: { id: true },
      });
      if (!sched) {
        throw new BadRequestException(
          `Retention schedule "${params.retentionScheduleId}" not found.`,
        );
      }
    }

    if (params.processorVendorIds && params.processorVendorIds.length > 0) {
      const vendors = await this.prisma.vendor.findMany({
        where: {
          organizationId,
          id: { in: params.processorVendorIds },
          deletedAt: null,
        },
        select: { id: true },
      });
      const validIds = new Set(vendors.map((v) => v.id));
      const missing = params.processorVendorIds.filter((id) => !validIds.has(id));
      if (missing.length > 0) {
        throw new BadRequestException(`Processor vendor(s) not found: ${missing.join(', ')}.`);
      }
    }
  }

  async getOptions(organizationId: string) {
    const [assets, registeredSystems, vendors, users, schedules, consentLicensed] = await Promise.all([
      this.prisma.asset.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true, name: true, type: true, criticality: true, environment: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.registeredSystem.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true, name: true, owner: true, type: true, environment: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.vendor.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true, name: true, category: true, criticality: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.user.findMany({
        where: { organizationId },
        select: { id: true, name: true, email: true, role: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.retentionSchedule.findMany({
        where: { organizationId },
        orderBy: { name: 'asc' },
      }),
      this.isConsentLicensed(organizationId),
    ]);

    let consentPurposes: Array<{
      id: string;
      code: string;
      name: string;
      legalBasis: string;
      status: string;
    }> = [];
    if (consentLicensed && this.consentPrisma) {
      consentPurposes = await TenantContext.run({ organizationId }, () =>
        this.consentPrisma!.purpose.findMany({
          where: { organizationId },
          select: { id: true, code: true, name: true, legalBasis: true, status: true },
          orderBy: [{ status: 'asc' }, { code: 'asc' }],
        }),
      );
    }

    return {
      assets,
      registeredSystems,
      vendors,
      users,
      schedules,
      consentLicensed,
      consentPurposes,
      documentedImportColumns: DOCUMENTED_IMPORT_COLUMNS,
    };
  }

  private async getConsentContext(organizationId: string) {
    const consentLicensed = await this.isConsentLicensed(organizationId);
    if (!consentLicensed || !this.consentPrisma) {
      return {
        consentLicensed: false,
        purposeByCode: new Map<string, any>(),
        statsByPurposeCode: new Map<
          string,
          { grantedCount: number; deniedCount: number; withdrawnCount: number; totalSubjectsDecided: number; grantRatePct: number }
        >(),
        deviations: [] as Array<{
          id: string;
          systemName: string;
          purposeCode: string;
          reason: string;
          count: number;
          firstSeenAt: Date;
          lastSeenAt: Date;
        }>,
      };
    }

    const [purposes, states, deviations] = await TenantContext.run({ organizationId }, () =>
      Promise.all([
        this.consentPrisma!.purpose.findMany({
          where: { organizationId },
          select: { id: true, code: true, name: true, legalBasis: true, status: true },
        }),
        this.consentPrisma!.consentState.findMany({
          where: { organizationId },
          select: { purposeId: true, status: true },
        }),
        this.consentPrisma!.consentPurposeDeviation.findMany({
          where: { organizationId },
          orderBy: { lastSeenAt: 'desc' },
          select: {
            id: true,
            systemName: true,
            purposeCode: true,
            reason: true,
            count: true,
            firstSeenAt: true,
            lastSeenAt: true,
          },
        }),
      ]),
    );

    const purposeById = new Map(purposes.map((p) => [p.id, p]));
    const purposeByCode = new Map(purposes.map((p) => [p.code, p]));
    const statsByPurposeCode = new Map<
      string,
      { grantedCount: number; deniedCount: number; withdrawnCount: number; totalSubjectsDecided: number; grantRatePct: number }
    >();

    for (const p of purposes) {
      statsByPurposeCode.set(p.code, {
        grantedCount: 0,
        deniedCount: 0,
        withdrawnCount: 0,
        totalSubjectsDecided: 0,
        grantRatePct: 0,
      });
    }

    for (const st of states) {
      const p = purposeById.get(st.purposeId);
      if (!p) continue;
      const bucket = statsByPurposeCode.get(p.code) || {
        grantedCount: 0,
        deniedCount: 0,
        withdrawnCount: 0,
        totalSubjectsDecided: 0,
        grantRatePct: 0,
      };
      bucket.totalSubjectsDecided += 1;
      if (st.status === 'GRANT') bucket.grantedCount += 1;
      else if (st.status === 'DENY') bucket.deniedCount += 1;
      else if (st.status === 'WITHDRAW') bucket.withdrawnCount += 1;
      statsByPurposeCode.set(p.code, bucket);
    }

    for (const [code, bucket] of statsByPurposeCode.entries()) {
      bucket.grantRatePct =
        bucket.totalSubjectsDecided > 0
          ? Math.round((bucket.grantedCount / bucket.totalSubjectsDecided) * 1000) / 10
          : 0;
      statsByPurposeCode.set(code, bucket);
    }

    return {
      consentLicensed: true,
      purposeByCode,
      statsByPurposeCode,
      deviations,
    };
  }

  private async enrichElements(
    organizationId: string,
    elements: any[],
    vendorMap?: Map<string, { id: string; name: string; criticality: string }>,
  ) {
    const [consentCtx, vendorsList] = await Promise.all([
      this.getConsentContext(organizationId),
      vendorMap
        ? Promise.resolve(null)
        : this.prisma.vendor.findMany({
            where: { organizationId, deletedAt: null },
            select: { id: true, name: true, criticality: true },
          }),
    ]);

    const resolvedVendorMap =
      vendorMap ||
      new Map((vendorsList || []).map((v) => [v.id, v]));

    return elements.map((el) => {
      const openReview = (el.retentionReviews || []).find((r: any) =>
        ['PENDING', 'IN_REVIEW', 'OVERDUE'].includes(r.status),
      );
      const lastCompleted = (el.retentionReviews || []).find((r: any) => r.status === 'COMPLETED');
      let nextReviewAt: string | null = null;
      if (openReview) {
        nextReviewAt = openReview.dueAt.toISOString();
      } else if (el.retentionSchedule) {
        const baseline =
          (lastCompleted?.completedAt as Date | undefined) ||
          el.retentionReferenceDate ||
          el.createdAt;
        nextReviewAt = new Date(
          new Date(baseline).getTime() + el.retentionSchedule.periodDays * 86_400_000,
        ).toISOString();
      }

      const purposeSummaries = (el.purposeCodes || []).map((code: string) => {
        const p = consentCtx.purposeByCode.get(code);
        const stats = consentCtx.statsByPurposeCode.get(code);
        return {
          code,
          name: p?.name || null,
          legalBasis: p?.legalBasis || null,
          status: p?.status || null,
          registeredInConsent: Boolean(p),
          grantedCount: stats?.grantedCount ?? 0,
          deniedCount: stats?.deniedCount ?? 0,
          withdrawnCount: stats?.withdrawnCount ?? 0,
          totalSubjectsDecided: stats?.totalSubjectsDecided ?? 0,
          grantRatePct: stats?.grantRatePct ?? 0,
        };
      });

      const reuseRequestPurposeSet = new Set(
        (el.reuseRequests || []).map((rr: any) => rr.newPurposeCode),
      );

      const linkedDeviations = consentCtx.consentLicensed
        ? consentCtx.deviations
            .filter((dev) => {
              const systemMatched = systemsMatch(el.asset?.name, el.externalToolRef, dev.systemName);
              const purposeMatched =
                (el.purposeCodes || []).includes(dev.purposeCode) ||
                reuseRequestPurposeSet.has(dev.purposeCode);
              // Deviation is linked when the element sits on that holding system (and lacks that purpose or flagged there)
              // or when the unknown/unregistered purpose code references this element's declared purpose/reuse request
              return (
                (systemMatched && !(el.purposeCodes || []).includes(dev.purposeCode)) ||
                (purposeMatched && dev.reason === 'UNKNOWN_PURPOSE') ||
                (systemMatched && dev.reason === 'UNREGISTERED_FOR_SYSTEM')
              );
            })
            .map((dev) => ({
              id: dev.id,
              systemName: dev.systemName,
              purposeCode: dev.purposeCode,
              reason: dev.reason,
              count: dev.count,
              firstSeenAt: dev.firstSeenAt.toISOString(),
              lastSeenAt: dev.lastSeenAt.toISOString(),
            }))
        : [];

      const processorVendors = (el.processorVendorIds || [])
        .map((vid: string) => resolvedVendorMap.get(vid))
        .filter(Boolean);

      return {
        ...el,
        assetName: el.asset?.name || null,
        assetCriticality: el.asset?.criticality || null,
        ownerName: el.owner?.name || el.owner?.email || null,
        retentionScheduleName: el.retentionSchedule?.name || null,
        processorVendors,
        nextReviewAt,
        nextReviewStatus: openReview?.status || null,
        openReviewId: openReview?.id || null,
        linkedDeviations,
        consentSummary: {
          licensed: consentCtx.consentLicensed,
          purposes: purposeSummaries,
        },
      };
    });
  }

  async listElements(
    organizationId: string,
    query: {
      search?: string;
      category?: string;
      sensitivity?: string;
      assetId?: string;
      purposeCode?: string;
      crossBorder?: string;
      source?: string;
      filter?: string;
    },
  ) {
    const where: any = {
      organizationId,
      deletedAt: null,
    };

    if (query.category && ALLOWED_CSV_CATEGORIES.has(query.category as DataElementCategoryDto)) {
      where.category = query.category;
    }
    if (
      query.sensitivity &&
      ALLOWED_CSV_SENSITIVITIES.has(query.sensitivity as DataSensitivityDto)
    ) {
      where.sensitivity = query.sensitivity;
    }
    if (query.assetId) {
      where.assetId = query.assetId;
    }
    if (query.purposeCode) {
      where.purposeCodes = { has: query.purposeCode.trim().toUpperCase() };
    }
    if (query.crossBorder === 'true') {
      where.crossBorder = true;
    } else if (query.crossBorder === 'false') {
      where.crossBorder = false;
    }
    if (query.source && ALLOWED_CSV_SOURCES.has(query.source as DataElementSourceDto)) {
      where.source = query.source;
    }
    if (query.filter === 'NO_PURPOSE') {
      where.purposeCodes = { isEmpty: true };
    } else if (query.filter === 'NO_RETENTION') {
      where.retentionScheduleId = null;
    } else if (query.filter === 'CHILDREN') {
      where.category = 'CHILDREN';
    }
    if (query.search && query.search.trim()) {
      const s = query.search.trim();
      where.OR = [
        { name: { contains: s, mode: 'insensitive' } },
        { description: { contains: s, mode: 'insensitive' } },
        { legalBasisNote: { contains: s, mode: 'insensitive' } },
        { asset: { name: { contains: s, mode: 'insensitive' } } },
      ];
    }

    const rows = await this.prisma.dataElement.findMany({
      where,
      include: {
        asset: { select: { id: true, name: true, criticality: true, environment: true } },
        owner: { select: { id: true, name: true, email: true } },
        retentionSchedule: true,
        retentionReviews: {
          orderBy: { dueAt: 'desc' },
          take: 5,
          include: {
            evidence: { select: { id: true, title: true, fileName: true, status: true, scanStatus: true } },
            complianceTask: { select: { id: true, title: true, status: true, dueDate: true } },
          },
        },
        reuseRequests: {
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
      },
      orderBy: [{ createdAt: 'desc' }],
    });

    const items = await this.enrichElements(organizationId, rows);
    return {
      items,
      total: items.length,
    };
  }

  async getElement(organizationId: string, id: string) {
    const row = await this.prisma.dataElement.findFirst({
      where: { id, organizationId, deletedAt: null },
      include: {
        asset: { select: { id: true, name: true, criticality: true, environment: true } },
        owner: { select: { id: true, name: true, email: true } },
        retentionSchedule: true,
        retentionReviews: {
          orderBy: { dueAt: 'desc' },
          include: {
            evidence: { select: { id: true, title: true, fileName: true, status: true, scanStatus: true } },
            complianceTask: { select: { id: true, title: true, status: true, dueDate: true } },
          },
        },
        reuseRequests: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!row) {
      throw new NotFoundException(`Data element "${id}" not found.`);
    }
    const [enriched] = await this.enrichElements(organizationId, [row]);
    return enriched;
  }

  async createElement(
    authCtx: ResourceAuthContext,
    dto: CreateDataElementDto,
  ) {
    this.assertNoPii({
      name: dto.name,
      description: dto.description,
      legalBasisNote: dto.legalBasisNote,
      crossBorderRegions: dto.crossBorderRegions,
      externalToolRef: dto.externalToolRef,
    });

    const purposeCodes = this.normalizePurposeCodes(dto.purposeCodes);
    const processorVendorIds = Array.from(new Set(dto.processorVendorIds || [])).filter(Boolean);

    await Promise.all([
      this.validateReferences(authCtx.organizationId, {
        assetId: dto.assetId,
        ownerUserId: dto.ownerUserId,
        processorVendorIds,
        retentionScheduleId: dto.retentionScheduleId,
      }),
      this.validatePurposeCodes(authCtx.organizationId, purposeCodes),
    ]);

    const refDate = dto.retentionReferenceDate ? new Date(dto.retentionReferenceDate) : null;
    if (refDate && Number.isNaN(refDate.getTime())) {
      throw new BadRequestException('Invalid retentionReferenceDate.');
    }

    const created = await this.prisma.dataElement.create({
      data: {
        organizationId: authCtx.organizationId,
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        category: dto.category as any,
        sensitivity: dto.sensitivity as any,
        assetId: dto.assetId || null,
        ownerUserId: dto.ownerUserId || null,
        purposeCodes,
        legalBasisNote: dto.legalBasisNote?.trim() || null,
        retentionScheduleId: dto.retentionScheduleId || null,
        retentionReferenceDate: refDate,
        crossBorder: Boolean(dto.crossBorder),
        crossBorderRegions: dto.crossBorderRegions?.trim() || null,
        processorVendorIds,
        source: (dto.source || DataElementSourceDto.MANUAL) as any,
        externalToolRef: dto.externalToolRef?.trim() || null,
        createdById: authCtx.userId,
      },
    });

    // Audit metadata only (never log raw PII/descriptions)
    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'DATA_ELEMENT_CREATED',
      entityType: 'DataElement',
      entityId: created.id,
      metadata: {
        category: created.category,
        sensitivity: created.sensitivity,
        assetId: created.assetId,
        purposeCount: created.purposeCodes.length,
        hasRetentionSchedule: Boolean(created.retentionScheduleId),
        crossBorder: created.crossBorder,
        source: created.source,
      },
    });

    return this.getElement(authCtx.organizationId, created.id);
  }

  async updateElement(
    authCtx: ResourceAuthContext,
    id: string,
    dto: UpdateDataElementDto,
  ) {
    const existing = await this.prisma.dataElement.findFirst({
      where: { id, organizationId: authCtx.organizationId, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundException(`Data element "${id}" not found.`);
    }

    this.assertNoPii({
      name: dto.name,
      description: dto.description,
      legalBasisNote: dto.legalBasisNote,
      crossBorderRegions: dto.crossBorderRegions,
      externalToolRef: dto.externalToolRef,
    });

    let nextPurposeCodes: string[] | undefined;
    if (dto.purposeCodes !== undefined) {
      nextPurposeCodes = this.normalizePurposeCodes(dto.purposeCodes);
      await this.validatePurposeCodes(authCtx.organizationId, nextPurposeCodes);

      const existingSet = new Set(existing.purposeCodes || []);
      const newlyAdded = nextPurposeCodes.filter((c) => !existingSet.has(c));

      // H4 Purpose Reuse Enforcement: adding a new purpose requires an APPROVED PurposeReuseRequest
      for (const code of newlyAdded) {
        const approved = await this.prisma.purposeReuseRequest.findFirst({
          where: {
            organizationId: authCtx.organizationId,
            elementId: existing.id,
            newPurposeCode: code,
            outcome: 'APPROVED',
          },
          select: { id: true },
        });
        if (!approved) {
          throw new BadRequestException(
            `Purpose reuse blocked: binding new purpose code "${code}" to element "${existing.name}" requires an approved Purpose Reuse Request.`,
          );
        }
      }
    }

    const processorVendorIds =
      dto.processorVendorIds !== undefined
        ? Array.from(new Set(dto.processorVendorIds)).filter(Boolean)
        : undefined;

    await this.validateReferences(authCtx.organizationId, {
      assetId: dto.assetId,
      ownerUserId: dto.ownerUserId,
      processorVendorIds,
      retentionScheduleId: dto.retentionScheduleId,
    });

    let refDate: Date | null | undefined;
    if (dto.retentionReferenceDate !== undefined) {
      refDate = dto.retentionReferenceDate ? new Date(dto.retentionReferenceDate) : null;
      if (refDate && Number.isNaN(refDate.getTime())) {
        throw new BadRequestException('Invalid retentionReferenceDate.');
      }
    }

    const updated = await this.prisma.dataElement.update({
      where: { id: existing.id },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.description !== undefined && { description: dto.description?.trim() || null }),
        ...(dto.category !== undefined && { category: dto.category as any }),
        ...(dto.sensitivity !== undefined && { sensitivity: dto.sensitivity as any }),
        ...(dto.assetId !== undefined && { assetId: dto.assetId || null }),
        ...(dto.ownerUserId !== undefined && { ownerUserId: dto.ownerUserId || null }),
        ...(nextPurposeCodes !== undefined && { purposeCodes: nextPurposeCodes }),
        ...(dto.legalBasisNote !== undefined && { legalBasisNote: dto.legalBasisNote?.trim() || null }),
        ...(dto.retentionScheduleId !== undefined && { retentionScheduleId: dto.retentionScheduleId || null }),
        ...(refDate !== undefined && { retentionReferenceDate: refDate }),
        ...(dto.crossBorder !== undefined && { crossBorder: Boolean(dto.crossBorder) }),
        ...(dto.crossBorderRegions !== undefined && {
          crossBorderRegions: dto.crossBorderRegions?.trim() || null,
        }),
        ...(processorVendorIds !== undefined && { processorVendorIds }),
        ...(dto.source !== undefined && { source: dto.source as any }),
        ...(dto.externalToolRef !== undefined && { externalToolRef: dto.externalToolRef?.trim() || null }),
      },
    });

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'DATA_ELEMENT_UPDATED',
      entityType: 'DataElement',
      entityId: updated.id,
      metadata: {
        category: updated.category,
        sensitivity: updated.sensitivity,
        assetId: updated.assetId,
        purposeCount: updated.purposeCodes.length,
        hasRetentionSchedule: Boolean(updated.retentionScheduleId),
        crossBorder: updated.crossBorder,
      },
    });

    return this.getElement(authCtx.organizationId, updated.id);
  }

  async deleteElement(authCtx: ResourceAuthContext, id: string) {
    const existing = await this.prisma.dataElement.findFirst({
      where: { id, organizationId: authCtx.organizationId, deletedAt: null },
      select: { id: true, category: true },
    });
    if (!existing) {
      throw new NotFoundException(`Data element "${id}" not found.`);
    }

    await this.prisma.dataElement.update({
      where: { id: existing.id },
      data: { deletedAt: new Date() },
    });

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'DATA_ELEMENT_DELETED',
      entityType: 'DataElement',
      entityId: existing.id,
      metadata: { category: existing.category },
    });

    return { deleted: true, id: existing.id };
  }

  async importElementsCsv(
    authCtx: ResourceAuthContext,
    csvText: string,
    dryRun: boolean = false,
  ) {
    const rows = parseCsvRows(csvText);
    if (rows.length < 2) {
      throw new BadRequestException('CSV must include a header row and at least one data row.');
    }
    if (rows.length > 501) {
      throw new BadRequestException('CSV import is capped at 500 elements per batch.');
    }

    const rawHeaders = rows[0].map((h) => h.trim());
    const headersLower = rawHeaders.map((h) => h.toLowerCase());
    for (const h of headersLower) {
      if (DISALLOWED_PII_HEADERS.has(h)) {
        throw new BadRequestException(
          `CSV header "${h}" appears to carry personal data. Only structural metadata columns are permitted.`,
        );
      }
    }

    const [assets, vendors, users, schedules, existingElements] = await Promise.all([
      this.prisma.asset.findMany({
        where: { organizationId: authCtx.organizationId, deletedAt: null },
        select: { id: true, name: true },
      }),
      this.prisma.vendor.findMany({
        where: { organizationId: authCtx.organizationId, deletedAt: null },
        select: { id: true, name: true },
      }),
      this.prisma.user.findMany({
        where: { organizationId: authCtx.organizationId },
        select: { id: true, email: true },
      }),
      this.prisma.retentionSchedule.findMany({
        where: { organizationId: authCtx.organizationId },
        select: { id: true, name: true },
      }),
      this.prisma.dataElement.findMany({
        where: { organizationId: authCtx.organizationId, deletedAt: null },
        select: { id: true, name: true, assetId: true, purposeCodes: true },
      }),
    ]);

    const assetById = new Map(assets.map((a) => [a.id, a]));
    const assetByName = new Map(assets.map((a) => [a.name.trim().toLowerCase(), a]));
    const vendorById = new Map(vendors.map((v) => [v.id, v]));
    const vendorByName = new Map(vendors.map((v) => [v.name.trim().toLowerCase(), v]));
    const userByEmail = new Map(users.map((u) => [u.email.trim().toLowerCase(), u]));
    const schedById = new Map(schedules.map((s) => [s.id, s]));
    const schedByName = new Map(schedules.map((s) => [s.name.trim().toLowerCase(), s]));
    const existingByKey = new Map(
      existingElements.map((e) => [`${e.name.trim().toLowerCase()}::${e.assetId || ''}`, e]),
    );

    const consentLicensed = await this.isConsentLicensed(authCtx.organizationId);
    let knownPurposeStatuses: Map<string, string> | null = null;
    if (consentLicensed && this.consentPrisma) {
      const purposes = await TenantContext.run({ organizationId: authCtx.organizationId }, () =>
        this.consentPrisma!.purpose.findMany({
          where: { organizationId: authCtx.organizationId },
          select: { code: true, status: true },
        }),
      );
      knownPurposeStatuses = new Map(purposes.map((p) => [p.code, p.status]));
    }

    const errors: Array<{ row: number; error: string }> = [];
    const parsedItems: Array<{
      rowNumber: number;
      action: 'CREATE' | 'UPDATE';
      existingId?: string;
      name: string;
      category: DataElementCategoryDto;
      sensitivity: DataSensitivityDto;
      assetId: string | null;
      assetName: string | null;
      ownerUserId: string | null;
      purposeCodes: string[];
      legalBasisNote: string | null;
      retentionScheduleId: string | null;
      retentionReferenceDate: Date | null;
      crossBorder: boolean;
      crossBorderRegions: string | null;
      processorVendorIds: string[];
      source: DataElementSourceDto;
      description: string | null;
      externalToolRef: string | null;
    }> = [];

    const colIndex = (aliases: string[]): number => {
      for (const alias of aliases) {
        const idx = headersLower.indexOf(alias.toLowerCase());
        if (idx !== -1) return idx;
      }
      return -1;
    };

    const idxName = colIndex(['name', 'elementName', 'element']);
    const idxCat = colIndex(['category']);
    const idxSens = colIndex(['sensitivity', 'classification']);
    const idxAssetId = colIndex(['assetId']);
    const idxAssetName = colIndex(['assetName', 'system', 'holdingSystem']);
    const idxOwnerEmail = colIndex(['ownerEmail', 'owner']);
    const idxPurposes = colIndex(['purposeCodes', 'purposes']);
    const idxLegal = colIndex(['legalBasisNote', 'legalBasis']);
    const idxSchedId = colIndex(['retentionScheduleId']);
    const idxSchedName = colIndex(['retentionScheduleName', 'retentionSchedule', 'schedule']);
    const idxRefDate = colIndex(['retentionReferenceDate', 'referenceDate']);
    const idxCrossBorder = colIndex(['crossBorder']);
    const idxCrossBorderRegions = colIndex(['crossBorderRegions', 'regions']);
    const idxVendorIds = colIndex(['processorVendorIds']);
    const idxVendorNames = colIndex(['processorVendorNames', 'processorVendors', 'vendors']);
    const idxSource = colIndex(['source']);
    const idxDesc = colIndex(['description']);
    const idxToolRef = colIndex(['externalToolRef', 'toolRef']);

    if (idxName === -1 || idxCat === -1 || idxSens === -1) {
      throw new BadRequestException(
        'CSV missing required column headers: name, category, sensitivity.',
      );
    }

    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r];
      const get = (idx: number) => (idx >= 0 && idx < cells.length ? cells[idx] : '');
      const rowNum = r + 1;

      const name = get(idxName).trim();
      const catRaw = get(idxCat).trim().toUpperCase() as DataElementCategoryDto;
      const sensRaw = get(idxSens).trim().toUpperCase() as DataSensitivityDto;
      const srcRaw = (get(idxSource).trim().toUpperCase() || DataElementSourceDto.IMPORT) as DataElementSourceDto;
      const desc = get(idxDesc).trim() || null;
      const legalBasisNote = get(idxLegal).trim() || null;
      const crossBorderRegions = get(idxCrossBorderRegions).trim() || null;
      const externalToolRef = get(idxToolRef).trim() || null;

      if (!name) {
        errors.push({ row: rowNum, error: 'Missing element name.' });
        continue;
      }
      if (!ALLOWED_CSV_CATEGORIES.has(catRaw)) {
        errors.push({ row: rowNum, error: `Invalid category "${catRaw}".` });
        continue;
      }
      if (!ALLOWED_CSV_SENSITIVITIES.has(sensRaw)) {
        errors.push({ row: rowNum, error: `Invalid sensitivity "${sensRaw}".` });
        continue;
      }
      if (!ALLOWED_CSV_SOURCES.has(srcRaw)) {
        errors.push({ row: rowNum, error: `Invalid source "${srcRaw}".` });
        continue;
      }

      const piiHits = this.detectMetadataPii({
        name,
        description: desc,
        legalBasisNote,
        crossBorderRegions,
        externalToolRef,
      });
      if (piiHits.length > 0) {
        errors.push({ row: rowNum, error: `Rejected PII pattern (${piiHits.join(', ')}).` });
        continue;
      }

      let assetId: string | null = null;
      let assetName: string | null = null;
      const rawAssetId = get(idxAssetId).trim();
      const rawAssetName = get(idxAssetName).trim();
      if (rawAssetId) {
        const found = assetById.get(rawAssetId);
        if (!found) {
          errors.push({ row: rowNum, error: `Asset ID "${rawAssetId}" not found.` });
          continue;
        }
        assetId = found.id;
        assetName = found.name;
      } else if (rawAssetName) {
        const found = assetByName.get(rawAssetName.toLowerCase());
        if (!found) {
          errors.push({ row: rowNum, error: `Holding system asset "${rawAssetName}" not found.` });
          continue;
        }
        assetId = found.id;
        assetName = found.name;
      }

      let ownerUserId: string | null = null;
      const rawOwner = get(idxOwnerEmail).trim();
      if (rawOwner) {
        const u = userByEmail.get(rawOwner.toLowerCase());
        if (!u) {
          errors.push({ row: rowNum, error: `Owner user "${rawOwner}" not found in organization.` });
          continue;
        }
        ownerUserId = u.id;
      }

      let retentionScheduleId: string | null = null;
      const rawSchedId = get(idxSchedId).trim();
      const rawSchedName = get(idxSchedName).trim();
      if (rawSchedId) {
        const s = schedById.get(rawSchedId);
        if (!s) {
          errors.push({ row: rowNum, error: `Retention schedule ID "${rawSchedId}" not found.` });
          continue;
        }
        retentionScheduleId = s.id;
      } else if (rawSchedName) {
        const s = schedByName.get(rawSchedName.toLowerCase());
        if (!s) {
          errors.push({ row: rowNum, error: `Retention schedule "${rawSchedName}" not found.` });
          continue;
        }
        retentionScheduleId = s.id;
      }

      let refDate: Date | null = null;
      const rawRefDate = get(idxRefDate).trim();
      if (rawRefDate) {
        refDate = new Date(rawRefDate);
        if (Number.isNaN(refDate.getTime())) {
          errors.push({ row: rowNum, error: `Invalid retentionReferenceDate "${rawRefDate}".` });
          continue;
        }
      }

      const rawPurposes = get(idxPurposes).trim();
      const purposeCodes = rawPurposes
        ? this.normalizePurposeCodes(rawPurposes.split(/[;|]/))
        : [];
      if (knownPurposeStatuses && purposeCodes.length > 0) {
        const badCodes = purposeCodes.filter(
          (c) => !knownPurposeStatuses!.has(c) || knownPurposeStatuses!.get(c) === 'RETIRED',
        );
        if (badCodes.length > 0) {
          errors.push({
            row: rowNum,
            error: `Unknown or retired consent purpose code(s): ${badCodes.join(', ')}.`,
          });
          continue;
        }
      }

      const processorVendorIds: string[] = [];
      const rawVendorIds = get(idxVendorIds).trim();
      const rawVendorNames = get(idxVendorNames).trim();
      let vendorErr: string | null = null;
      if (rawVendorIds) {
        for (const vid of rawVendorIds.split(/[;|]/).map((x) => x.trim()).filter(Boolean)) {
          if (!vendorById.has(vid)) {
            vendorErr = `Vendor ID "${vid}" not found.`;
            break;
          }
          processorVendorIds.push(vid);
        }
      } else if (rawVendorNames) {
        for (const vname of rawVendorNames.split(/[;|]/).map((x) => x.trim()).filter(Boolean)) {
          const v = vendorByName.get(vname.toLowerCase()) || vendorById.get(vname);
          if (!v) {
            vendorErr = `Processor vendor "${vname}" not found.`;
            break;
          }
          processorVendorIds.push(v.id);
        }
      }
      if (vendorErr) {
        errors.push({ row: rowNum, error: vendorErr });
        continue;
      }

      const crossBorder = ['true', '1', 'yes', 'y'].includes(get(idxCrossBorder).trim().toLowerCase());
      const existingMatch = existingByKey.get(`${name.toLowerCase()}::${assetId || ''}`);

      if (existingMatch) {
        const existingSet = new Set(existingMatch.purposeCodes || []);
        const newPurposesOnUpdate = purposeCodes.filter((c) => !existingSet.has(c));
        let blockedCode: string | null = null;
        for (const c of newPurposesOnUpdate) {
          const approved = await this.prisma.purposeReuseRequest.findFirst({
            where: {
              organizationId: authCtx.organizationId,
              elementId: existingMatch.id,
              newPurposeCode: c,
              outcome: 'APPROVED',
            },
            select: { id: true },
          });
          if (!approved) {
            blockedCode = c;
            break;
          }
        }
        if (blockedCode) {
          errors.push({
            row: rowNum,
            error: `Purpose reuse blocked for existing element "${name}": new purpose "${blockedCode}" requires an approved Purpose Reuse Request.`,
          });
          continue;
        }
      }

      parsedItems.push({
        rowNumber: rowNum,
        action: existingMatch ? 'UPDATE' : 'CREATE',
        existingId: existingMatch?.id,
        name,
        category: catRaw,
        sensitivity: sensRaw,
        assetId,
        assetName,
        ownerUserId,
        purposeCodes,
        legalBasisNote,
        retentionScheduleId,
        retentionReferenceDate: refDate,
        crossBorder,
        crossBorderRegions,
        processorVendorIds: Array.from(new Set(processorVendorIds)),
        source: srcRaw,
        description: desc,
        externalToolRef,
      });
    }

    if (dryRun) {
      return {
        dryRun: true,
        totalRows: rows.length - 1,
        validCount: parsedItems.length,
        errorCount: errors.length,
        willCreate: parsedItems.filter((i) => i.action === 'CREATE').length,
        willUpdate: parsedItems.filter((i) => i.action === 'UPDATE').length,
        errors,
        preview: parsedItems.slice(0, 50).map((i) => ({
          row: i.rowNumber,
          action: i.action,
          name: i.name,
          category: i.category,
          sensitivity: i.sensitivity,
          assetName: i.assetName,
          purposeCodes: i.purposeCodes,
          crossBorder: i.crossBorder,
          source: i.source,
        })),
      };
    }

    if (errors.length > 0 && parsedItems.length === 0) {
      throw new BadRequestException(`CSV import failed validation: ${errors[0].error}`);
    }

    let createdCount = 0;
    let updatedCount = 0;
    for (const item of parsedItems) {
      if (item.action === 'UPDATE' && item.existingId) {
        await this.prisma.dataElement.update({
          where: { id: item.existingId },
          data: {
            category: item.category as any,
            sensitivity: item.sensitivity as any,
            ownerUserId: item.ownerUserId,
            purposeCodes: item.purposeCodes,
            legalBasisNote: item.legalBasisNote,
            retentionScheduleId: item.retentionScheduleId,
            retentionReferenceDate: item.retentionReferenceDate,
            crossBorder: item.crossBorder,
            crossBorderRegions: item.crossBorderRegions,
            processorVendorIds: item.processorVendorIds,
            source: item.source as any,
            description: item.description,
            externalToolRef: item.externalToolRef,
          },
        });
        updatedCount++;
      } else {
        await this.prisma.dataElement.create({
          data: {
            organizationId: authCtx.organizationId,
            name: item.name,
            description: item.description,
            category: item.category as any,
            sensitivity: item.sensitivity as any,
            assetId: item.assetId,
            ownerUserId: item.ownerUserId,
            purposeCodes: item.purposeCodes,
            legalBasisNote: item.legalBasisNote,
            retentionScheduleId: item.retentionScheduleId,
            retentionReferenceDate: item.retentionReferenceDate,
            crossBorder: item.crossBorder,
            crossBorderRegions: item.crossBorderRegions,
            processorVendorIds: item.processorVendorIds,
            source: item.source as any,
            externalToolRef: item.externalToolRef,
            createdById: authCtx.userId,
          },
        });
        createdCount++;
      }
    }

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'DATA_ELEMENTS_CSV_IMPORTED',
      entityType: 'DataElementBatch',
      entityId: authCtx.organizationId,
      metadata: {
        createdCount,
        updatedCount,
        errorCount: errors.length,
        totalRows: rows.length - 1,
      },
    });

    return {
      dryRun: false,
      totalRows: rows.length - 1,
      validCount: parsedItems.length,
      errorCount: errors.length,
      createdCount,
      updatedCount,
      errors,
    };
  }

  async exportElementsCsv(
    authCtx: ResourceAuthContext,
    query: Record<string, string | undefined>,
  ) {
    const { items } = await this.listElements(authCtx.organizationId, query);
    const headers = [
      'id',
      'name',
      'category',
      'sensitivity',
      'assetName',
      'ownerName',
      'purposeCodes',
      'legalBasisNote',
      'retentionScheduleName',
      'retentionReferenceDate',
      'crossBorder',
      'crossBorderRegions',
      'processorVendorIds',
      'source',
      'nextReviewAt',
    ];
    const lines = [
      headers.map(escapeCsvCell).join(','),
      ...items.map((el: any) =>
        [
          el.id,
          el.name,
          el.category,
          el.sensitivity,
          el.assetName || '',
          el.ownerName || '',
          (el.purposeCodes || []).join(';'),
          el.legalBasisNote || '',
          el.retentionScheduleName || '',
          el.retentionReferenceDate ? new Date(el.retentionReferenceDate).toISOString().slice(0, 10) : '',
          String(Boolean(el.crossBorder)),
          el.crossBorderRegions || '',
          (el.processorVendorIds || []).join(';'),
          el.source,
          el.nextReviewAt || '',
        ]
          .map(escapeCsvCell)
          .join(','),
      ),
    ];

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'DATA_ELEMENTS_CSV_EXPORTED',
      entityType: 'DataElementBatch',
      entityId: authCtx.organizationId,
      metadata: {
        exportedCount: items.length,
        filterKeys: Object.keys(query).filter((k) => Boolean(query[k])),
      },
    });

    return {
      filename: `data-inventory-${new Date().toISOString().slice(0, 10)}.csv`,
      csv: lines.join('\n'),
      count: items.length,
    };
  }

  // ------------------------------------------------------------------
  // RETENTION SCHEDULES & SCHEDULED REVIEW SWEEP (H3)
  // ------------------------------------------------------------------

  async listSchedules(organizationId: string) {
    return this.prisma.retentionSchedule.findMany({
      where: { organizationId },
      include: { _count: { select: { dataElements: true, reviews: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createSchedule(authCtx: ResourceAuthContext, dto: CreateRetentionScheduleDto) {
    this.assertNoPii({ name: dto.name, legalSource: dto.legalSource });
    const created = await this.prisma.retentionSchedule.create({
      data: {
        organizationId: authCtx.organizationId,
        name: dto.name.trim(),
        periodDays: dto.periodDays,
        trigger: dto.trigger as any,
        action: dto.action as any,
        legalSource: dto.legalSource?.trim() || null,
        requiresApproval: Boolean(dto.requiresApproval),
        createdById: authCtx.userId,
      },
    });

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'RETENTION_SCHEDULE_CREATED',
      entityType: 'RetentionSchedule',
      entityId: created.id,
      metadata: {
        periodDays: created.periodDays,
        trigger: created.trigger,
        action: created.action,
        requiresApproval: created.requiresApproval,
      },
    });

    return created;
  }

  async updateSchedule(
    authCtx: ResourceAuthContext,
    id: string,
    dto: UpdateRetentionScheduleDto,
  ) {
    const existing = await this.prisma.retentionSchedule.findFirst({
      where: { id, organizationId: authCtx.organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Retention schedule "${id}" not found.`);
    }
    this.assertNoPii({ name: dto.name, legalSource: dto.legalSource });
    const updated = await this.prisma.retentionSchedule.update({
      where: { id: existing.id },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.periodDays !== undefined && { periodDays: dto.periodDays }),
        ...(dto.trigger !== undefined && { trigger: dto.trigger as any }),
        ...(dto.action !== undefined && { action: dto.action as any }),
        ...(dto.legalSource !== undefined && { legalSource: dto.legalSource?.trim() || null }),
        ...(dto.requiresApproval !== undefined && {
          requiresApproval: Boolean(dto.requiresApproval),
        }),
      },
    });

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'RETENTION_SCHEDULE_UPDATED',
      entityType: 'RetentionSchedule',
      entityId: updated.id,
      metadata: {
        periodDays: updated.periodDays,
        trigger: updated.trigger,
        action: updated.action,
        requiresApproval: updated.requiresApproval,
      },
    });

    return updated;
  }

  async deleteSchedule(authCtx: ResourceAuthContext, id: string) {
    const existing = await this.prisma.retentionSchedule.findFirst({
      where: { id, organizationId: authCtx.organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Retention schedule "${id}" not found.`);
    }
    await this.prisma.retentionSchedule.delete({ where: { id: existing.id } });
    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'RETENTION_SCHEDULE_DELETED',
      entityType: 'RetentionSchedule',
      entityId: existing.id,
      metadata: { periodDays: existing.periodDays },
    });
    return { deleted: true, id: existing.id };
  }

  @Cron('0 2 * * *')
  async scheduledRetentionReviewSweep(): Promise<void> {
    if (process.env.SCHEDULER_ENABLED === 'false') {
      return;
    }
    await this.runRetentionReviewSweep();
  }

  async runRetentionReviewSweep(
    targetOrganizationId?: string,
    actorId?: string,
  ): Promise<{
    executed: boolean;
    reviewsCreated: number;
    tasksCreated: number;
  }> {
    const executeSweep = async () => {
      const now = new Date();
      let reviewsCreated = 0;
      let tasksCreated = 0;

      const orgIds: string[] = targetOrganizationId
        ? [targetOrganizationId]
        : await TenantContext.run({ isSystemContext: true }, async () => {
            const rows = await this.prisma.dataElement.findMany({
              where: { deletedAt: null, retentionScheduleId: { not: null } },
              select: { organizationId: true },
              distinct: ['organizationId'],
            });
            return rows.map((r) => r.organizationId);
          });

      for (const orgId of orgIds) {
        await TenantContext.run({ organizationId: orgId }, async () => {
          const elements = await this.prisma.dataElement.findMany({
            where: {
              organizationId: orgId,
              deletedAt: null,
              retentionScheduleId: { not: null },
            },
            include: {
              retentionSchedule: true,
              owner: { select: { id: true, name: true, email: true } },
              retentionReviews: {
                orderBy: { dueAt: 'desc' },
              },
            },
          });

          let fallbackCreatorId = actorId || '';
          if (!fallbackCreatorId) {
            const adminUser = await this.prisma.user.findFirst({
              where: { organizationId: orgId },
              select: { id: true },
            });
            fallbackCreatorId = adminUser?.id || 'system';
          }

          for (const el of elements) {
            const schedule = el.retentionSchedule;
            if (!schedule) continue;

            // Skip if an active review is already open
            const openReview = el.retentionReviews.find((r) =>
              ['PENDING', 'IN_REVIEW', 'OVERDUE'].includes(r.status),
            );
            if (openReview) continue;

            const latestCompleted = el.retentionReviews.find((r) => r.status === 'COMPLETED');
            const baseline =
              latestCompleted?.completedAt &&
              (!el.retentionReferenceDate || latestCompleted.completedAt > el.retentionReferenceDate)
                ? latestCompleted.completedAt
                : el.retentionReferenceDate || el.createdAt;

            const dueAt = new Date(baseline.getTime() + schedule.periodDays * 86_400_000);
            if (dueAt.getTime() > now.getTime()) continue;

            const cycleKey = `${schedule.id}:${dueAt.toISOString().slice(0, 10)}`;
            const duplicate = el.retentionReviews.find((r) => r.cycleKey === cycleKey);
            if (duplicate) continue;

            const ownerDisplay = el.owner?.name || el.owner?.email || 'Privacy Owner';
            const task = await this.prisma.complianceTask.create({
              data: {
                organizationId: orgId,
                title: `Retention review (${schedule.action}): ${el.name}`,
                description:
                  `Retention schedule "${schedule.name}" (${schedule.periodDays}d since ${schedule.trigger}) lapsed. ` +
                  `No automatic deletion is performed — attach scanned verification evidence` +
                  `${schedule.requiresApproval ? ' and obtain approval' : ''} to complete.`,
                status: TaskStatus.NOT_STARTED,
                owner: ownerDisplay,
                dueDate: dueAt,
                cadence: ObligationCadence.ONE_OFF,
                category: 'DATA_RETENTION',
                obligationReference: `data-retention-review:${el.id}:${cycleKey}`,
                createdById: el.ownerUserId || fallbackCreatorId,
              },
            });
            tasksCreated++;

            const createdReview = await this.prisma.retentionReview.create({
              data: {
                organizationId: orgId,
                elementId: el.id,
                retentionScheduleId: schedule.id,
                dueAt,
                cycleKey,
                status: dueAt.getTime() < now.getTime() - 86_400_000 ? 'OVERDUE' : 'PENDING',
                complianceTaskId: task.id,
              },
            });
            reviewsCreated++;

            if (this.consentIntegrationsService) {
              await this.consentIntegrationsService
                .enqueuePlatformEvent({
                  organizationId: orgId,
                  eventType: 'retention.action_required',
                  entityRef: el.externalId || el.id,
                  resourceName: el.name,
                  requiredAction: schedule.action,
                  metadata: {
                    reviewId: createdReview.id,
                    elementId: el.id,
                    scheduleId: schedule.id,
                    cycleKey,
                    complianceTaskId: task.id,
                    dueAt: dueAt.toISOString(),
                  },
                })
                .catch(() => {});
            }

            await this.auditLogsService.log({
              organizationId: orgId,
              actorId: actorId || 'SYSTEM_SCHEDULER',
              action: 'RETENTION_REVIEW_GENERATED',
              entityType: 'RetentionReview',
              entityId: el.id,
              metadata: {
                scheduleId: schedule.id,
                actionType: schedule.action,
                cycleKey,
                complianceTaskId: task.id,
              },
            });
          }
        });
      }

      return { reviewsCreated, tasksCreated };
    };

    if (this.schedulerLock) {
      const lockRes = await this.schedulerLock.withLock(
        SCHEDULER_LOCKS.RETENTION_REVIEW_SWEEP,
        'DataGovernanceRetentionReviewSweep',
        executeSweep,
      );
      return {
        executed: lockRes.executed,
        reviewsCreated: lockRes.result?.reviewsCreated ?? 0,
        tasksCreated: lockRes.result?.tasksCreated ?? 0,
      };
    }

    const res = await executeSweep();
    return { executed: true, ...res };
  }

  async listReviews(organizationId: string, status?: string) {
    const where: any = { organizationId };
    if (status) {
      where.status = status;
    }
    return this.prisma.retentionReview.findMany({
      where,
      include: {
        element: {
          select: {
            id: true,
            name: true,
            category: true,
            sensitivity: true,
            asset: { select: { id: true, name: true } },
          },
        },
        retentionSchedule: true,
        evidence: {
          select: { id: true, title: true, fileName: true, status: true, scanStatus: true },
        },
        complianceTask: {
          select: { id: true, title: true, status: true, dueDate: true, owner: true },
        },
      },
      orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
    });
  }

  async completeReview(
    authCtx: ResourceAuthContext,
    reviewId: string,
    dto: CompleteRetentionReviewDto,
    file?: { originalname: string; buffer: Buffer; mimetype: string },
  ) {
    const review = await this.prisma.retentionReview.findFirst({
      where: { id: reviewId, organizationId: authCtx.organizationId },
      include: {
        element: true,
        retentionSchedule: true,
      },
    });
    if (!review) {
      throw new NotFoundException(`Retention review "${reviewId}" not found.`);
    }
    if (review.status === 'COMPLETED') {
      throw new BadRequestException('Retention review is already completed.');
    }

    let resolvedEvidenceId = dto.evidenceId || review.evidenceId || null;
    if (file && file.buffer) {
      const uploaded = await this.evidenceService.createAndUpload(authCtx, file, {
        title: `Retention Review Proof — ${review.element.name}`,
        description: dto.notes?.trim() || 'Scanned retention verification proof (no auto-deletion).',
      });
      resolvedEvidenceId = uploaded.id;
    }

    if (!resolvedEvidenceId) {
      throw new BadRequestException(
        'Scanned clean evidence attachment (file or evidenceId) is required to complete a retention review.',
      );
    }

    const ev = await this.prisma.evidence.findFirst({
      where: { id: resolvedEvidenceId, organizationId: authCtx.organizationId, deletedAt: null },
      select: { id: true, status: true, scanStatus: true, fileName: true },
    });
    if (!ev) {
      throw new NotFoundException(`Evidence "${resolvedEvidenceId}" not found.`);
    }
    if (ev.scanStatus !== 'CLEAN' || ev.status !== 'ACTIVE') {
      throw new BadRequestException(
        `Evidence must be scanned CLEAN and ACTIVE before closing retention review (status=${ev.status}, scanStatus=${ev.scanStatus}).`,
      );
    }

    if (dto.notes) {
      this.assertNoPii({ notes: dto.notes });
    }

    const requiresApproval = Boolean(review.retentionSchedule?.requiresApproval);
    if (requiresApproval) {
      let approvalInstanceId = review.approvalInstanceId;
      let approvalInstance: any = null;

      if (approvalInstanceId) {
        approvalInstance = await this.prisma.approvalInstance.findFirst({
          where: { id: approvalInstanceId, organizationId: authCtx.organizationId },
        });
      }

      if (!approvalInstance || ['REJECTED', 'CANCELLED'].includes(approvalInstance.status)) {
        approvalInstance = await this.approvalEngine.createApprovalInstance(
          authCtx.organizationId,
          authCtx.userId,
          {
            title: `Retention Action Approval (${review.retentionSchedule?.action || 'REVIEW'}): ${review.element.name}`,
            description:
              `Approval required for retention schedule "${review.retentionSchedule?.name || 'Manual Review'}" ` +
              `backed by clean evidence "${ev.fileName}". No automatic deletion is performed.`,
            resourceType: 'RETENTION_REVIEW',
            resourceId: review.id,
          },
        );
        approvalInstanceId = approvalInstance.id;
      }

      const updated = await this.prisma.retentionReview.update({
        where: { id: review.id },
        data: {
          evidenceId: ev.id,
          approvalInstanceId,
          status: 'IN_REVIEW',
          notes: dto.notes?.trim() || review.notes,
        },
      });

      if (review.complianceTaskId) {
        await this.prisma.complianceTask.updateMany({
          where: { id: review.complianceTaskId, organizationId: authCtx.organizationId },
          data: { status: TaskStatus.UNDER_REVIEW },
        });
      }

      await this.auditLogsService.log({
        organizationId: authCtx.organizationId,
        actorId: authCtx.userId,
        action: 'RETENTION_REVIEW_SUBMITTED_FOR_APPROVAL',
        entityType: 'RetentionReview',
        entityId: review.id,
        metadata: {
          evidenceId: ev.id,
          approvalInstanceId,
          requiresApproval: true,
        },
      });

      return {
        review: updated,
        approvalInstance,
        requiresApproval: true,
      };
    }

    const updated = await this.prisma.retentionReview.update({
      where: { id: review.id },
      data: {
        evidenceId: ev.id,
        status: 'COMPLETED',
        completedAt: new Date(),
        completedById: authCtx.userId,
        notes: dto.notes?.trim() || review.notes,
      },
    });

    if (review.complianceTaskId) {
      await this.prisma.complianceTask.updateMany({
        where: { id: review.complianceTaskId, organizationId: authCtx.organizationId },
        data: { status: TaskStatus.COMPLETE, lastCompletedAt: new Date() },
      });
    }

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'RETENTION_REVIEW_COMPLETED',
      entityType: 'RetentionReview',
      entityId: review.id,
      metadata: {
        evidenceId: ev.id,
        requiresApproval: false,
      },
    });

    return {
      review: updated,
      requiresApproval: false,
    };
  }

  async decideRetentionReviewApproval(
    authCtx: ResourceAuthContext,
    reviewId: string,
    dto: DecideDataGovApprovalDto,
  ) {
    const review = await this.prisma.retentionReview.findFirst({
      where: { id: reviewId, organizationId: authCtx.organizationId },
    });
    if (!review) {
      throw new NotFoundException(`Retention review "${reviewId}" not found.`);
    }
    if (!review.approvalInstanceId) {
      throw new BadRequestException('Retention review has no pending approval instance.');
    }
    const decided = await this.approvalEngine.makeDecision(
      authCtx.organizationId,
      authCtx.userId,
      {
        userId: authCtx.userId,
        role: authCtx.role as Role,
        departmentIds: [],
        projectIds: [],
      },
      review.approvalInstanceId,
      { action: dto.action as unknown as DecisionAction, comment: dto.comment },
    );

    const updatedReview = await this.prisma.retentionReview.findFirst({
      where: { id: review.id, organizationId: authCtx.organizationId },
    });

    return { review: updatedReview, approvalInstance: decided };
  }

  // ------------------------------------------------------------------
  // PURPOSE REUSE REQUESTS & APPROVAL ENGINE INTEGRATION (H4)
  // ------------------------------------------------------------------

  async listReuseRequests(organizationId: string, elementId?: string) {
    return this.prisma.purposeReuseRequest.findMany({
      where: {
        organizationId,
        ...(elementId ? { elementId } : {}),
      },
      include: {
        element: {
          select: {
            id: true,
            name: true,
            category: true,
            sensitivity: true,
            purposeCodes: true,
            asset: { select: { id: true, name: true } },
          },
        },
        requester: { select: { id: true, name: true, email: true, role: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createReuseRequest(
    authCtx: ResourceAuthContext,
    elementId: string,
    dto: CreatePurposeReuseRequestDto,
  ) {
    const element = await this.prisma.dataElement.findFirst({
      where: { id: elementId, organizationId: authCtx.organizationId, deletedAt: null },
    });
    if (!element) {
      throw new NotFoundException(`Data element "${elementId}" not found.`);
    }

    this.assertNoPii({ justification: dto.justification });

    const newCode = dto.newPurposeCode.trim().toUpperCase();
    if (!newCode) {
      throw new BadRequestException('newPurposeCode is required.');
    }
    if ((element.purposeCodes || []).includes(newCode)) {
      throw new BadRequestException(
        `Purpose code "${newCode}" is already approved and bound to "${element.name}".`,
      );
    }

    await this.validatePurposeCodes(authCtx.organizationId, [newCode]);

    const pendingExisting = await this.prisma.purposeReuseRequest.findFirst({
      where: {
        organizationId: authCtx.organizationId,
        elementId: element.id,
        newPurposeCode: newCode,
        outcome: 'PENDING',
      },
    });
    if (pendingExisting) {
      throw new BadRequestException(
        `A pending purpose reuse request already exists for "${element.name}" -> "${newCode}".`,
      );
    }

    const requestRecord = await this.prisma.purposeReuseRequest.create({
      data: {
        organizationId: authCtx.organizationId,
        elementId: element.id,
        newPurposeCode: newCode,
        justification: dto.justification.trim(),
        requesterId: authCtx.userId,
        outcome: 'PENDING',
      },
    });

    const instance = await this.approvalEngine.createApprovalInstance(
      authCtx.organizationId,
      authCtx.userId,
      {
        title: `Purpose Reuse Approval: ${element.name} -> ${newCode}`,
        description: `Approve binding additional purpose "${newCode}" to data element "${element.name}". Requester cannot self-approve.`,
        resourceType: 'PURPOSE_REUSE',
        resourceId: requestRecord.id,
      },
    );

    const updated = await this.prisma.purposeReuseRequest.update({
      where: { id: requestRecord.id },
      data: { approvalInstanceId: instance.id },
      include: {
        element: { select: { id: true, name: true, purposeCodes: true } },
      },
    });

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'PURPOSE_REUSE_REQUESTED',
      entityType: 'PurposeReuseRequest',
      entityId: updated.id,
      metadata: {
        elementId: element.id,
        newPurposeCode: newCode,
        approvalInstanceId: instance.id,
      },
    });

    return { request: updated, approvalInstance: instance };
  }

  async decideReuseRequest(
    authCtx: ResourceAuthContext,
    requestId: string,
    dto: DecideDataGovApprovalDto,
  ) {
    const reqRecord = await this.prisma.purposeReuseRequest.findFirst({
      where: { id: requestId, organizationId: authCtx.organizationId },
    });
    if (!reqRecord) {
      throw new NotFoundException(`Purpose reuse request "${requestId}" not found.`);
    }
    if (!reqRecord.approvalInstanceId) {
      throw new BadRequestException('Purpose reuse request has no linked approval instance.');
    }

    const decided = await this.approvalEngine.makeDecision(
      authCtx.organizationId,
      authCtx.userId,
      {
        userId: authCtx.userId,
        role: authCtx.role as Role,
        departmentIds: [],
        projectIds: [],
      },
      reqRecord.approvalInstanceId,
      { action: dto.action as unknown as DecisionAction, comment: dto.comment },
    );

    if (dto.comment) {
      await this.prisma.purposeReuseRequest.updateMany({
        where: { id: reqRecord.id, organizationId: authCtx.organizationId },
        data: { decisionNote: dto.comment.trim() },
      });
    }

    const refreshed = await this.prisma.purposeReuseRequest.findFirst({
      where: { id: reqRecord.id, organizationId: authCtx.organizationId },
      include: { element: { select: { id: true, name: true, purposeCodes: true } } },
    });

    return { request: refreshed, approvalInstance: decided };
  }

  // ------------------------------------------------------------------
  // DATA GOVERNANCE DASHBOARD AGGREGATION (H6)
  // ------------------------------------------------------------------

  async getDashboard(organizationId: string) {
    const [elements, assets, reviews, pendingReuseCount, consentCtx] = await Promise.all([
      this.prisma.dataElement.findMany({
        where: { organizationId, deletedAt: null },
        select: {
          id: true,
          name: true,
          category: true,
          sensitivity: true,
          assetId: true,
          purposeCodes: true,
          retentionScheduleId: true,
          crossBorder: true,
        },
      }),
      this.prisma.asset.findMany({
        where: { organizationId, deletedAt: null },
        select: {
          id: true,
          name: true,
          criticality: true,
          type: true,
          environment: true,
          risks: {
            where: { deletedAt: null, status: { in: ['OPEN', 'IN_TREATMENT'] } },
            select: { id: true, score: true },
          },
        },
      }),
      this.prisma.retentionReview.findMany({
        where: { organizationId, status: { in: ['PENDING', 'IN_REVIEW', 'OVERDUE'] } },
        select: { id: true, status: true },
      }),
      this.prisma.purposeReuseRequest.count({
        where: { organizationId, outcome: 'PENDING' },
      }),
      this.getConsentContext(organizationId),
    ]);

    const byCategory: Record<string, number> = {
      IDENTITY: 0,
      CONTACT: 0,
      HEALTH: 0,
      FINANCIAL: 0,
      BIOMETRIC: 0,
      CHILDREN: 0,
      OTHER: 0,
    };
    const bySensitivity: Record<string, number> = {
      PUBLIC: 0,
      INTERNAL: 0,
      CONFIDENTIAL: 0,
      RESTRICTED: 0,
    };

    let elementsWithoutPurposeCount = 0;
    let elementsWithoutRetentionCount = 0;
    let crossBorderCount = 0;
    const elementsByPurposeCode = new Map<string, number>();
    const elementsByAssetId = new Map<string, typeof elements>();

    for (const el of elements) {
      byCategory[el.category] = (byCategory[el.category] || 0) + 1;
      bySensitivity[el.sensitivity] = (bySensitivity[el.sensitivity] || 0) + 1;
      if (el.crossBorder) crossBorderCount++;
      if (!el.purposeCodes || el.purposeCodes.length === 0) {
        elementsWithoutPurposeCount++;
      } else {
        for (const code of el.purposeCodes) {
          elementsByPurposeCode.set(code, (elementsByPurposeCode.get(code) || 0) + 1);
        }
      }
      if (!el.retentionScheduleId) {
        elementsWithoutRetentionCount++;
      }
      if (el.assetId) {
        const list = elementsByAssetId.get(el.assetId) || [];
        list.push(el);
        elementsByAssetId.set(el.assetId, list);
      }
    }

    const purposesWithNoElements: Array<{
      code: string;
      name: string;
      legalBasis: string;
      status: string;
    }> = [];
    const consentCoverageGaps: Array<{
      purposeCode: string;
      elementCount: number;
      grantedCount: number;
      totalSubjectsDecided: number;
      grantRatePct: number;
      gapReason: 'UNREGISTERED_IN_CONSENT' | 'NO_ACTIVE_GRANTS' | 'RETIRED_PURPOSE';
    }> = [];

    if (consentCtx.consentLicensed) {
      for (const [code, purpose] of consentCtx.purposeByCode.entries()) {
        if (purpose.status !== 'RETIRED' && !elementsByPurposeCode.has(code)) {
          purposesWithNoElements.push({
            code: purpose.code,
            name: purpose.name,
            legalBasis: purpose.legalBasis,
            status: purpose.status,
          });
        }
      }

      for (const [code, elemCount] of elementsByPurposeCode.entries()) {
        const p = consentCtx.purposeByCode.get(code);
        const stats = consentCtx.statsByPurposeCode.get(code);
        if (!p) {
          consentCoverageGaps.push({
            purposeCode: code,
            elementCount: elemCount,
            grantedCount: 0,
            totalSubjectsDecided: 0,
            grantRatePct: 0,
            gapReason: 'UNREGISTERED_IN_CONSENT',
          });
        } else if (p.status === 'RETIRED') {
          consentCoverageGaps.push({
            purposeCode: code,
            elementCount: elemCount,
            grantedCount: stats?.grantedCount ?? 0,
            totalSubjectsDecided: stats?.totalSubjectsDecided ?? 0,
            grantRatePct: stats?.grantRatePct ?? 0,
            gapReason: 'RETIRED_PURPOSE',
          });
        } else if (!stats || stats.grantedCount === 0) {
          consentCoverageGaps.push({
            purposeCode: code,
            elementCount: elemCount,
            grantedCount: 0,
            totalSubjectsDecided: stats?.totalSubjectsDecided ?? 0,
            grantRatePct: stats?.grantRatePct ?? 0,
            gapReason: 'NO_ACTIVE_GRANTS',
          });
        }
      }
    }

    const criticalityWeight: Record<string, number> = {
      CRITICAL: 4,
      HIGH: 3,
      MEDIUM: 2,
      LOW: 1,
    };

    const highRiskRepositories = assets
      .map((asset) => {
        const assetElements = elementsByAssetId.get(asset.id) || [];
        if (assetElements.length === 0) return null;
        const sensitiveElementsCount = assetElements.filter(
          (e) =>
            e.sensitivity === 'RESTRICTED' ||
            e.sensitivity === 'CONFIDENTIAL' ||
            e.category === 'CHILDREN' ||
            e.category === 'HEALTH' ||
            e.category === 'BIOMETRIC',
        ).length;
        const weight = criticalityWeight[asset.criticality] || 1;
        const openRisksCount = asset.risks.length;
        const riskScore =
          weight * Math.max(1, openRisksCount) * Math.max(1, sensitiveElementsCount);
        return {
          assetId: asset.id,
          assetName: asset.name,
          assetType: asset.type,
          criticality: asset.criticality,
          environment: asset.environment,
          openRisksCount,
          sensitiveElementsCount,
          totalElementsCount: assetElements.length,
          riskScore,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .sort((a, b) => b.riskScore - a.riskScore || b.sensitiveElementsCount - a.sensitiveElementsCount)
      .slice(0, 8);

    const allFindings = await this.prisma.dataDiscoveryFinding.findMany({
      where: { organizationId },
      select: { type: true, reviewStatus: true, actionType: true },
    });
    const findingsByType: Record<string, number> = {};
    for (const f of allFindings) {
      findingsByType[f.type] = (findingsByType[f.type] || 0) + 1;
    }

    return {
      totalElements: elements.length,
      byCategory,
      bySensitivity,
      childrensDataCount: byCategory.CHILDREN || 0,
      crossBorderCount,
      elementsWithoutPurposeCount,
      elementsWithoutRetentionCount,
      openRetentionReviewsCount: reviews.length,
      overdueRetentionReviewsCount: reviews.filter((r) => r.status === 'OVERDUE').length,
      pendingReuseRequestsCount: pendingReuseCount,
      consentLicensed: consentCtx.consentLicensed,
      purposesWithNoElements,
      consentCoverageGaps,
      deviationsCount: consentCtx.deviations.length,
      highRiskRepositories,
      discoveryFindings: {
        total: allFindings.length,
        pending: allFindings.filter((f) => f.reviewStatus === 'PENDING').length,
        archiveReviews: allFindings.filter((f) => f.actionType === 'ARCHIVE_REVIEW').length,
        dedupeReviews: allFindings.filter((f) => f.actionType === 'DEDUPE_REVIEW').length,
        countsByType: findingsByType,
      },
    };
  }

  // ------------------------------------------------------------------
  // TEMPLATE PACK LOADER (H7)
  // ------------------------------------------------------------------

  async applyTemplatePack(authCtx: ResourceAuthContext, packCode: string) {
    const cleanCode = String(packCode || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    if (!cleanCode) {
      throw new BadRequestException('Template pack code is required.');
    }

    const candidates = [
      path.resolve(process.cwd(), 'docs/cmp-templates', `${cleanCode}.json`),
      path.resolve(__dirname, '../../../../docs/cmp-templates', `${cleanCode}.json`),
    ];
    const templatePath = candidates.find((p) => fs.existsSync(p));
    if (!templatePath) {
      throw new NotFoundException(`Template pack "${cleanCode}" not found.`);
    }

    const pack = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
    const dataGovPack = pack.dataGovernance || {};
    const templateSchedules: any[] = Array.isArray(dataGovPack.retentionSchedules)
      ? dataGovPack.retentionSchedules
      : [];
    const templateElements: any[] = Array.isArray(dataGovPack.dataElements)
      ? dataGovPack.dataElements
      : [];

    const existingSchedules = await this.prisma.retentionSchedule.findMany({
      where: { organizationId: authCtx.organizationId },
    });
    const scheduleByName = new Map(existingSchedules.map((s) => [s.name.toLowerCase(), s]));

    let schedulesCreated = 0;
    for (const s of templateSchedules) {
      if (!scheduleByName.has(String(s.name).trim().toLowerCase())) {
        const created = await this.prisma.retentionSchedule.create({
          data: {
            organizationId: authCtx.organizationId,
            name: String(s.name).trim(),
            periodDays: Number(s.periodDays) || 365,
            trigger: (s.trigger || RetentionTriggerDto.COLLECTION) as any,
            action: (s.action || RetentionActionDto.REVIEW) as any,
            legalSource: s.legalSource || null,
            requiresApproval: Boolean(s.requiresApproval),
            createdById: authCtx.userId,
          },
        });
        scheduleByName.set(created.name.toLowerCase(), created);
        schedulesCreated++;
      }
    }

    const consentLicensed = await this.isConsentLicensed(authCtx.organizationId);
    let knownPurposes: Set<string> | null = null;
    if (consentLicensed && this.consentPrisma) {
      const pRows = await TenantContext.run({ organizationId: authCtx.organizationId }, () =>
        this.consentPrisma!.purpose.findMany({
          where: { organizationId: authCtx.organizationId, status: { in: ['DRAFT', 'ACTIVE'] } },
          select: { code: true },
        }),
      );
      knownPurposes = new Set(pRows.map((p) => p.code));
    }

    const existingElements = await this.prisma.dataElement.findMany({
      where: { organizationId: authCtx.organizationId, deletedAt: null },
      select: { name: true },
    });
    const existingNames = new Set(existingElements.map((e) => e.name.toLowerCase()));

    let elementsCreated = 0;
    for (const el of templateElements) {
      const name = String(el.name || '').trim();
      if (!name || existingNames.has(name.toLowerCase())) continue;

      const rawCodes = this.normalizePurposeCodes(el.purposeCodes || []);
      const filteredCodes = knownPurposes
        ? rawCodes.filter((c) => knownPurposes!.has(c))
        : rawCodes;
      const sched = el.retentionScheduleName
        ? scheduleByName.get(String(el.retentionScheduleName).trim().toLowerCase())
        : undefined;

      await this.prisma.dataElement.create({
        data: {
          organizationId: authCtx.organizationId,
          name,
          description: el.description || null,
          category: (el.category || DataElementCategoryDto.OTHER) as any,
          sensitivity: (el.sensitivity || DataSensitivityDto.CONFIDENTIAL) as any,
          purposeCodes: filteredCodes,
          legalBasisNote: el.legalBasisNote || null,
          retentionScheduleId: sched?.id || null,
          crossBorder: Boolean(el.crossBorder),
          crossBorderRegions: el.crossBorderRegions || null,
          source: DataElementSourceDto.IMPORT as any,
          createdById: authCtx.userId,
        },
      });
      existingNames.add(name.toLowerCase());
      elementsCreated++;
    }

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'DATA_GOVERNANCE_TEMPLATE_APPLIED',
      entityType: 'TemplatePack',
      entityId: cleanCode,
      metadata: {
        packCode: cleanCode,
        schedulesCreated,
        elementsCreated,
      },
    });

    return {
      packCode: cleanCode,
      schedulesCreated,
      elementsCreated,
    };
  }

  // ------------------------------------------------------------------
  // I2: WHERE IS THE DATA (PER-SUBJECT INVENTORY MAP)
  // ------------------------------------------------------------------

  async getSubjectDataMap(organizationId: string, subjectRef: string) {
    const cleanRef = String(subjectRef || '').trim();
    if (!cleanRef) {
      throw new BadRequestException('subjectRef is required.');
    }

    const consentLicensed = await this.isConsentLicensed(organizationId);
    let subjectRecord: any = null;
    let consentPurposes: Array<{
      purposeCode: string;
      purposeName: string;
      legalBasis: string;
      consentStatus: string;
      noticeVersion: number;
      channel: string;
      updatedAt: string;
    }> = [];

    if (consentLicensed && this.consentPrisma) {
      subjectRecord = await TenantContext.run({ organizationId }, () =>
        this.consentPrisma!.subject.findFirst({
          where: { organizationId, externalRef: cleanRef },
          select: { id: true, externalRef: true, isMinor: true, erasedAt: true },
        }),
      );

      if (subjectRecord) {
        const states = await TenantContext.run({ organizationId }, () =>
          this.consentPrisma!.consentState.findMany({
            where: { organizationId, subjectId: subjectRecord.id },
            include: { purpose: { select: { code: true, name: true, legalBasis: true } } },
            orderBy: { updatedAt: 'desc' },
          }),
        );
        consentPurposes = states.map((s) => ({
          purposeCode: s.purpose.code,
          purposeName: s.purpose.name,
          legalBasis: s.purpose.legalBasis,
          consentStatus: s.status,
          noticeVersion: s.noticeVersion,
          channel: s.channel,
          updatedAt: s.updatedAt.toISOString(),
        }));
      }
    }

    const activeOrWithdrawnCodes = Array.from(
      new Set(
        consentPurposes
          .filter((p) => ['GRANT', 'WITHDRAW', 'DENY', 'EXPIRE'].includes(p.consentStatus))
          .map((p) => p.purposeCode),
      ),
    );

    const allElements = await this.prisma.dataElement.findMany({
      where: { organizationId, deletedAt: null },
      include: {
        asset: { select: { id: true, name: true, criticality: true, environment: true } },
        retentionSchedule: true,
        retentionReviews: { orderBy: { dueAt: 'desc' }, take: 3 },
      },
      orderBy: { name: 'asc' },
    });

    const matchingElements =
      activeOrWithdrawnCodes.length > 0
        ? allElements.filter((el) =>
            (el.purposeCodes || []).some((pc) => activeOrWithdrawnCodes.includes(pc)),
          )
        : allElements;

    const vendors = await this.prisma.vendor.findMany({
      where: { organizationId, deletedAt: null },
      select: { id: true, name: true, category: true, criticality: true },
    });
    const vendorMap = new Map(vendors.map((v) => [v.id, v]));

    const systemMap = new Map<
      string,
      { assetId: string; assetName: string; criticality: string; environment: string; elementsCount: number }
    >();
    const processorMap = new Map<
      string,
      { id: string; name: string; category: string | null; criticality: string }
    >();

    const mappedElements = matchingElements.map((el) => {
      if (el.asset) {
        const cur = systemMap.get(el.asset.id) || {
          assetId: el.asset.id,
          assetName: el.asset.name,
          criticality: el.asset.criticality,
          environment: el.asset.environment,
          elementsCount: 0,
        };
        cur.elementsCount++;
        systemMap.set(el.asset.id, cur);
      }

      const procs = (el.processorVendorIds || [])
        .map((vid) => vendorMap.get(vid))
        .filter((v): v is NonNullable<typeof v> => Boolean(v));
      for (const p of procs) {
        processorMap.set(p.id, p);
      }

      const openReview = (el.retentionReviews || []).find((r) =>
        ['PENDING', 'IN_REVIEW', 'OVERDUE'].includes(r.status),
      );
      const lastCompleted = (el.retentionReviews || []).find((r) => r.status === 'COMPLETED');
      let nextReviewAt: string | null = null;
      if (openReview) {
        nextReviewAt = openReview.dueAt.toISOString();
      } else if (el.retentionSchedule) {
        const baseline =
          lastCompleted?.completedAt || el.retentionReferenceDate || el.createdAt;
        nextReviewAt = new Date(
          baseline.getTime() + el.retentionSchedule.periodDays * 86_400_000,
        ).toISOString();
      }

      return {
        id: el.id,
        name: el.name,
        category: el.category,
        sensitivity: el.sensitivity,
        purposeCodes: el.purposeCodes,
        crossBorder: el.crossBorder,
        asset: el.asset,
        processors: procs,
        retentionSchedule: el.retentionSchedule
          ? {
              name: el.retentionSchedule.name,
              periodDays: el.retentionSchedule.periodDays,
              action: el.retentionSchedule.action,
              trigger: el.retentionSchedule.trigger,
            }
          : null,
        nextReviewAt,
        nextReviewStatus: openReview?.status || null,
      };
    });

    return {
      subjectRef: cleanRef,
      consentLicensed,
      subjectExists: Boolean(subjectRecord),
      isMinor: Boolean(subjectRecord?.isMinor),
      erasedAt: subjectRecord?.erasedAt ? subjectRecord.erasedAt.toISOString() : null,
      inventoryBased: true,
      automatedScan: false,
      disclaimer:
        'Inventory-based view (not scanned): Systems, processors, and retention review dates shown here are derived from the declared Data Inventory and Consent ledger, not automated scanning of production datastores.',
      purposes: consentPurposes,
      matchedToSubjectPurposes: activeOrWithdrawnCodes.length > 0,
      systems: Array.from(systemMap.values()),
      processors: Array.from(processorMap.values()),
      elements: mappedElements,
    };
  }

  // ------------------------------------------------------------------
  // I4: DPIA INPUT PACK EXPORT (NO LEGAL CONCLUSIONS)
  // ------------------------------------------------------------------

  async generateDpiaInputPack(
    authCtx: ResourceAuthContext,
    opts: { purposeCode?: string; assetId?: string; format?: 'json' | 'csv' | 'pdf' },
  ): Promise<{
    pack?: any;
    filename?: string;
    contentType?: string;
    data?: Buffer | string;
  }> {
    const cleanPurpose = opts.purposeCode?.trim().toUpperCase() || undefined;
    const cleanAssetId = opts.assetId?.trim() || undefined;

    const where: any = {
      organizationId: authCtx.organizationId,
      deletedAt: null,
    };
    if (cleanPurpose) {
      where.purposeCodes = { has: cleanPurpose };
    }
    if (cleanAssetId) {
      where.assetId = cleanAssetId;
    }

    const elements = await this.prisma.dataElement.findMany({
      where,
      include: {
        asset: {
          include: {
            risks: {
              where: { deletedAt: null },
              select: { id: true, title: true, score: true, status: true },
            },
          },
        },
        retentionSchedule: true,
        retentionReviews: { orderBy: { dueAt: 'desc' }, take: 3 },
      },
      orderBy: { name: 'asc' },
    });

    const allRiskIds = Array.from(
      new Set(
        elements.flatMap((e) => (e.asset?.risks || []).map((r) => r.id)),
      ),
    );
    const riskControlLinks =
      allRiskIds.length > 0
        ? await this.prisma.riskControl.findMany({
            where: { organizationId: authCtx.organizationId, riskId: { in: allRiskIds } },
            include: { control: { select: { id: true, name: true, category: true } } },
          })
        : [];
    const controlsByRiskId = new Map<string, Array<{ id: string; name: string; category: string | null }>>();
    for (const link of riskControlLinks) {
      const arr = controlsByRiskId.get(link.riskId) || [];
      if (link.control) arr.push(link.control);
      controlsByRiskId.set(link.riskId, arr);
    }

    const enriched = await this.enrichElements(authCtx.organizationId, elements);

    const risksMap = new Map<string, any>();
    const controlsMap = new Map<string, any>();
    const vendorsMap = new Map<string, any>();
    const consentStatsByPurpose = new Map<string, any>();

    for (let i = 0; i < elements.length; i++) {
      const rawEl = elements[i];
      const enEl = enriched[i];
      for (const p of enEl.consentSummary?.purposes || []) {
        consentStatsByPurpose.set(p.code, p);
      }
      for (const v of enEl.processorVendors || []) {
        vendorsMap.set(v.id, v);
      }
      if (rawEl.asset) {
        for (const r of rawEl.asset.risks || []) {
          risksMap.set(r.id, {
            id: r.id,
            title: r.title,
            score: r.score,
            status: r.status,
            assetName: rawEl.asset.name,
          });
          for (const ctrl of controlsByRiskId.get(r.id) || []) {
            controlsMap.set(ctrl.id, ctrl);
          }
        }
      }
    }

    const pack = {
      generatedAt: new Date().toISOString(),
      filter: { purposeCode: cleanPurpose || null, assetId: cleanAssetId || null },
      notice:
        'DPIA input pack containing factual inventory elements, bound purposes, retention schedules, processor vendors, cross-border indicators, linked risks, controls, and consent counts. Contains no legal conclusions.',
      elements: enriched.map((e: any) => ({
        id: e.id,
        name: e.name,
        category: e.category,
        sensitivity: e.sensitivity,
        assetName: e.assetName,
        purposeCodes: e.purposeCodes,
        retentionScheduleName: e.retentionScheduleName,
        nextReviewAt: e.nextReviewAt,
        crossBorder: e.crossBorder,
        crossBorderRegions: e.crossBorderRegions,
        processors: (e.processorVendors || []).map((v: any) => v.name),
      })),
      processors: Array.from(vendorsMap.values()),
      linkedRisks: Array.from(risksMap.values()),
      linkedControls: Array.from(controlsMap.values()),
      consentStats: Array.from(consentStatsByPurpose.values()),
    };

    await this.auditLogsService.log({
      organizationId: authCtx.organizationId,
      actorId: authCtx.userId,
      action: 'DPIA_INPUT_PACK_GENERATED',
      entityType: 'DpiaInputPack',
      entityId: cleanAssetId || cleanPurpose || authCtx.organizationId,
      metadata: {
        format: opts.format || 'json',
        elementCount: pack.elements.length,
        riskCount: pack.linkedRisks.length,
        controlCount: pack.linkedControls.length,
      },
    });

    if (opts.format === 'csv') {
      const rows = [
        [
          'elementName',
          'category',
          'sensitivity',
          'system',
          'purposeCodes',
          'retentionSchedule',
          'nextReviewAt',
          'crossBorder',
          'processors',
        ].join(','),
        ...pack.elements.map((e: any) =>
          [
            e.name,
            e.category,
            e.sensitivity,
            e.assetName || '',
            (e.purposeCodes || []).join(';'),
            e.retentionScheduleName || '',
            e.nextReviewAt || '',
            String(Boolean(e.crossBorder)),
            (e.processors || []).join(';'),
          ]
            .map(escapeCsvCell)
            .join(','),
        ),
        '',
        ['linkedType', 'identifierOrTitle', 'detail'].join(','),
        ...pack.linkedRisks.map((r: any) =>
          ['RISK', r.title, `score=${r.score}; status=${r.status}`].map(escapeCsvCell).join(','),
        ),
        ...pack.linkedControls.map((c: any) =>
          ['CONTROL', c.name, `category=${c.category || ''}`].map(escapeCsvCell).join(','),
        ),
        ...pack.consentStats.map((cs: any) =>
          [
            'CONSENT_STAT',
            cs.code,
            `granted=${cs.grantedCount}; denied=${cs.deniedCount}; withdrawn=${cs.withdrawnCount}; rate=${cs.grantRatePct}%`,
          ]
            .map(escapeCsvCell)
            .join(','),
        ),
      ];
      return {
        filename: `dpia-input-pack-${(cleanPurpose || cleanAssetId || 'all').slice(0, 16)}.csv`,
        contentType: 'text/csv; charset=utf-8',
        data: rows.join('\n'),
      };
    }

    if (opts.format === 'pdf') {
      const lines = [
        `Scope: Purpose=${cleanPurpose || 'ALL'} | SystemAsset=${cleanAssetId || 'ALL'}`,
        `Note: ${pack.notice}`,
        '',
        `Elements (${pack.elements.length}):`,
        ...pack.elements.map(
          (e: any) =>
            ` - ${e.name} [${e.category}/${e.sensitivity}] | Asset=${e.assetName || 'N/A'} | CrossBorder=${e.crossBorder} | Purposes=${(e.purposeCodes || []).join(',') || 'None'}`,
        ),
        '',
        `Processors (${pack.processors.length}): ${pack.processors.map((v: any) => v.name).join(', ') || 'None'}`,
        `Linked Risks (${pack.linkedRisks.length}): ${pack.linkedRisks.map((r: any) => `${r.title} (${r.score})`).join('; ') || 'None'}`,
        `Linked Controls (${pack.linkedControls.length}): ${pack.linkedControls.map((c: any) => c.name).join('; ') || 'None'}`,
        `Consent Stats: ${pack.consentStats.map((s: any) => `${s.code}: ${s.grantRatePct}% (${s.grantedCount}/${s.totalSubjectsDecided})`).join('; ') || 'N/A'}`,
      ];
      return {
        filename: `dpia-input-pack-${(cleanPurpose || cleanAssetId || 'all').slice(0, 16)}.pdf`,
        contentType: 'application/pdf',
        data: buildSimplePdf('OMNiGRC DPIA Input Pack (Structural Metadata)', lines),
      };
    }

    return { pack };
  }

  // ------------------------------------------------------------------
  // I5: SDF CHECKLIST (DPO APPOINTED, DPIA DONE, INDEPENDENT AUDIT DONE)
  // ------------------------------------------------------------------

  async getSdfChecklist(organizationId: string) {
    const [users, controls, tasks, assessments] = await Promise.all([
      this.prisma.user.findMany({
        where: { organizationId },
        select: { id: true, name: true, email: true, role: true, jobTitle: true, status: true },
      }),
      this.prisma.control.findMany({
        where: { organizationId, deletedAt: null },
        select: {
          id: true,
          name: true,
          category: true,
          mappings: { select: { status: true } },
        },
      }),
      this.prisma.complianceTask.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true, title: true, status: true, category: true, dueDate: true, lastCompletedAt: true },
      }),
      this.prisma.auditAssessment.findMany({
        where: { organizationId },
        include: { auditPlan: { select: { id: true, title: true, status: true } } },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const dpoUsers = users.filter((u) =>
      /dpo|data protection officer|privacy/i.test(`${u.jobTitle || ''} ${u.name || ''}`),
    );
    const dpoControls = controls.filter((c) =>
      /dpo|data protection officer|grievance/i.test(`${c.category || ''} ${c.name}`),
    );
    const dpoTasks = tasks.filter((t) =>
      /dpo|data protection officer|appoint/i.test(`${t.category || ''} ${t.title}`),
    );

    const dpiaControls = controls.filter((c) =>
      /dpia|impact assessment|privacy risk/i.test(`${c.category || ''} ${c.name}`),
    );
    const dpiaTasks = tasks.filter((t) =>
      /dpia|impact assessment|data retention/i.test(`${t.category || ''} ${t.title}`),
    );

    const auditControls = controls.filter((c) =>
      /independent.*audit|data audit|dpdp.*audit|audit readiness/i.test(`${c.category || ''} ${c.name}`),
    );
    const auditTasks = tasks.filter((t) =>
      /independent.*audit|data audit|audit/i.test(`${t.category || ''} ${t.title}`),
    );
    const completedAssessments = assessments.filter((a) => a.status === 'COMPLETED');

    const hasApprovedMapping = (ctrl: (typeof controls)[number]) =>
      (ctrl.mappings || []).some((m) => m.status === 'APPROVED' || m.status === 'OVERRIDDEN');

    const dpoComplete =
      dpoUsers.length > 0 &&
      (dpoControls.some(hasApprovedMapping) ||
        dpoTasks.some((t) => t.status === 'COMPLETE'));
    const dpiaComplete =
      dpiaControls.some(hasApprovedMapping) ||
      dpiaTasks.some((t) => t.status === 'COMPLETE');
    const auditComplete = completedAssessments.length > 0;

    return {
      disclaimer:
        'Significant Data Fiduciary readiness indicators synthesized from existing Controls, Compliance Tasks, and Audit Assessments. Not a legal determination of SDF designation.',
      items: [
        {
          key: 'DPO_APPOINTED',
          title: 'Data Protection Officer (DPO) Appointed',
          status: dpoComplete ? 'EVIDENCED' : dpoUsers.length > 0 ? 'IN_PROGRESS' : 'NOT_STARTED',
          summary: `${dpoUsers.length} privacy/DPO user(s), ${dpoControls.length} control(s), ${dpoTasks.length} task(s)`,
          users: dpoUsers.map((u) => ({ id: u.id, name: u.name, jobTitle: u.jobTitle, email: u.email })),
          controls: dpoControls,
          tasks: dpoTasks,
        },
        {
          key: 'DPIA_DONE',
          title: 'Data Protection Impact Assessment (DPIA) Completed',
          status: dpiaComplete
            ? 'EVIDENCED'
            : dpiaControls.length + dpiaTasks.length > 0
              ? 'IN_PROGRESS'
              : 'NOT_STARTED',
          summary: `${dpiaControls.length} control(s), ${dpiaTasks.length} task(s)`,
          controls: dpiaControls,
          tasks: dpiaTasks,
        },
        {
          key: 'INDEPENDENT_AUDIT_DONE',
          title: 'Periodic Independent Data Audit Completed',
          status: auditComplete
            ? 'EVIDENCED'
            : assessments.length + auditControls.length > 0
              ? 'IN_PROGRESS'
              : 'NOT_STARTED',
          summary: `${completedAssessments.length} completed audit assessment(s) / ${assessments.length} total, ${auditControls.length} control(s), ${auditTasks.length} task(s)`,
          audits: assessments.slice(0, 10).map((a) => ({
            id: a.id,
            title: a.auditPlan?.title || a.id,
            status: a.status,
            score: a.score,
          })),
          controls: auditControls,
          tasks: auditTasks,
        },
      ],
    };
  }
}
