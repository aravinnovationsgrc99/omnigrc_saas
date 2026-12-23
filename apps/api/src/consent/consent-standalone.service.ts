import {
  Injectable,
  BadRequestException,
  NotFoundException,
  GoneException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { ConsentPrismaService } from './consent-prisma.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { EvidenceService } from '../evidence/evidence.service';
import { ConsentService } from './consent.service';
import { TenantContext } from '../tenant/tenant.context';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import {
  signSubjectToken,
  signExportDownloadToken,
  verifyExportDownloadToken,
  detectExternalRefPii,
} from './consent-crypto.util';
import {
  ConsentActionDto,
  ConsentActorTypeDto,
  CreateConsentExportDto,
  GeneratePreferenceLinksDto,
} from './dto/consent.dto';

const SUBJECT_IMPORT_ALLOWED_COLS = ['externalref', 'language', 'isminor', 'guardianref'] as const;
const LEGACY_IMPORT_ALLOWED_COLS = [
  'externalref',
  'purposecode',
  'action',
  'occurredat',
  'sourcelabel',
] as const;

const FORBIDDEN_PII_COLS = new Set([
  'name',
  'fullname',
  'firstname',
  'lastname',
  'middlename',
  'surname',
  'patientname',
  'customername',
  'username',
  'email',
  'emailaddress',
  'mail',
  'phone',
  'phonenumber',
  'mobile',
  'mobilenumber',
  'cell',
  'telephone',
  'tel',
  'contact',
  'contactnumber',
  'address',
  'street',
  'city',
  'zipcode',
  'pincode',
  'postalcode',
  'dob',
  'dateofbirth',
  'birthdate',
  'aadhaar',
  'aadhar',
  'pan',
  'ssn',
  'passport',
  'mrn',
  'diagnosis',
  'medicalrecord',
]);

const VALID_ACTIONS = new Set(['GRANT', 'DENY', 'WITHDRAW', 'EXPIRE']);
const VALID_STAFF_CHANNELS = new Set(['IN_PERSON', 'PAPER', 'PHONE']);
const MAX_LINK_TTL_SECONDS = 365 * 86_400; // Up to 365 days max per org link policy

function escapeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function normalizeHeader(h: string): string {
  return h
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

/**
 * Minimal RFC 4180 CSV parser supporting quoted fields, escaped quotes, CRLF/LF, and BOM.
 */
export function parseCsvRows(csvText: string): { headers: string[]; rows: string[][] } {
  const cleaned = (csvText || '').replace(/^\uFEFF/, '');
  if (!cleaned.trim()) {
    return { headers: [], rows: [] };
  }

  const allRows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) allRows.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) allRows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) allRows.push(row);
  }

  if (allRows.length === 0) {
    return { headers: [], rows: [] };
  }
  return {
    headers: allRows[0],
    rows: allRows.slice(1),
  };
}

function getMaxImportRows(): number {
  const raw = Number(process.env.CONSENT_IMPORT_MAX_ROWS || 1000);
  return Number.isFinite(raw) && raw > 0 ? Math.min(10000, Math.floor(raw)) : 1000;
}

@Injectable()
export class ConsentStandaloneService {
  constructor(
    private readonly consentPrisma: ConsentPrismaService,
    private readonly mainPrisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly consentService: ConsentService,
    @Optional() private readonly evidenceService?: EvidenceService,
  ) {}

  private runWithOrgContext<T>(
    organizationId: string,
    userId: string | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const current = TenantContext.getStore();
    if (current && !current.isSystemContext && current.organizationId === organizationId) {
      return TenantContext.run({ ...current, ...(userId ? { userId } : {}) }, fn) as Promise<T>;
    }
    return TenantContext.run({ organizationId, ...(userId ? { userId } : {}) }, fn) as Promise<T>;
  }

  private getExportTtlHours(): number {
    const raw = Number(process.env.CONSENT_EXPORT_TTL_HOURS || 24);
    return Number.isFinite(raw) && raw > 0 ? Math.min(720, raw) : 24;
  }

  // ==========================================
  // B2. SUBJECT CSV IMPORT (NO PII)
  // ==========================================

  getSubjectImportTemplateCsv(): string {
    return 'externalRef,language,isMinor,guardianRef\nSUBJ-1001,en,false,\nSUBJ-CHILD-1,en,true,SUBJ-1001\n';
  }

  async importSubjectsCsv(
    organizationId: string,
    actorId: string,
    csvText: string,
    dryRun = true,
  ) {
    const { headers, rows } = parseCsvRows(csvText);
    if (headers.length === 0) {
      throw new BadRequestException('CSV file is empty or missing a header row.');
    }

    const normalizedHeaders = headers.map(normalizeHeader);
    const piiCols = headers.filter((_, idx) => FORBIDDEN_PII_COLS.has(normalizedHeaders[idx]));
    if (piiCols.length > 0) {
      throw new BadRequestException(
        `Rejected: personal data columns are not accepted or stored (${piiCols.join(', ')}). Only externalRef, language, isMinor, guardianRef are allowed.`,
      );
    }

    const unknownCols = headers.filter(
      (_, idx) => !(SUBJECT_IMPORT_ALLOWED_COLS as readonly string[]).includes(normalizedHeaders[idx]),
    );
    if (unknownCols.length > 0) {
      throw new BadRequestException(
        `Unexpected CSV column(s): ${unknownCols.join(', ')}. Allowed columns: externalRef, language, isMinor, guardianRef.`,
      );
    }

    const colIdx = {
      externalRef: normalizedHeaders.indexOf('externalref'),
      language: normalizedHeaders.indexOf('language'),
      isMinor: normalizedHeaders.indexOf('isminor'),
      guardianRef: normalizedHeaders.indexOf('guardianref'),
    };
    if (colIdx.externalRef < 0) {
      throw new BadRequestException('Missing required column: externalRef.');
    }

    const maxRows = getMaxImportRows();
    if (rows.length > maxRows) {
      throw new BadRequestException(
        `CSV contains ${rows.length} rows, exceeding the maximum allowed limit of ${maxRows}.`,
      );
    }

    const existingSubjects = await this.consentPrisma.subject.findMany({
      where: { organizationId },
      select: { id: true, externalRef: true },
    });
    const existingRefs = new Set(existingSubjects.map((s) => s.externalRef));
    const seenInFile = new Set<string>();

    const errors: Array<{ row: number; externalRef: string; error: string }> = [];
    const parsedRows: Array<{
      row: number;
      externalRef: string;
      language: string;
      isMinor: boolean;
      guardianRef: string | null;
      action: 'create' | 'update';
    }> = [];

    const orgPiiSetting = await this.consentPrisma.consentOrgSettings.findFirst({
      where: { organizationId },
      select: { externalRefPiiMode: true },
    });
    const piiMode = (orgPiiSetting?.externalRefPiiMode || 'WARN') as 'OFF' | 'WARN' | 'REJECT';
    const piiWarnings: Array<{ row: number; externalRef: string; patterns: string[] }> = [];

    for (let i = 0; i < rows.length; i++) {
      const cols = rows[i];
      const rowNum = i + 2; // 1-indexed including header
      const externalRef = (cols[colIdx.externalRef] || '').trim();
      const rawLang = colIdx.language >= 0 ? (cols[colIdx.language] || '').trim().toLowerCase() : 'en';
      const language = rawLang || 'en';
      const rawMinor = colIdx.isMinor >= 0 ? (cols[colIdx.isMinor] || '').trim().toLowerCase() : '';
      const guardianRef =
        colIdx.guardianRef >= 0 ? (cols[colIdx.guardianRef] || '').trim() || null : null;

      if (!externalRef) {
        errors.push({ row: rowNum, externalRef: '', error: 'externalRef is required.' });
        continue;
      }
      if (piiMode !== 'OFF') {
        const patterns = detectExternalRefPii(externalRef);
        if (patterns.length > 0) {
          if (piiMode === 'REJECT') {
            errors.push({
              row: rowNum,
              externalRef,
              error: `externalRef looks like personal data (${patterns.join(', ')}) and tenant PII guard is REJECT.`,
            });
            continue;
          }
          piiWarnings.push({ row: rowNum, externalRef, patterns });
        }
      }
      if (externalRef.length > 128) {
        errors.push({
          row: rowNum,
          externalRef,
          error: 'externalRef must be 128 characters or fewer.',
        });
        continue;
      }
      if (seenInFile.has(externalRef)) {
        errors.push({ row: rowNum, externalRef, error: 'Duplicate externalRef in CSV.' });
        continue;
      }
      if (!/^[a-z]{2}(-[a-z0-9]{2,8})?$/i.test(language)) {
        errors.push({ row: rowNum, externalRef, error: `Invalid language code "${language}".` });
        continue;
      }
      let isMinor = false;
      if (rawMinor === '' || rawMinor === 'false' || rawMinor === '0' || rawMinor === 'no') {
        isMinor = false;
      } else if (rawMinor === 'true' || rawMinor === '1' || rawMinor === 'yes') {
        isMinor = true;
      } else {
        errors.push({
          row: rowNum,
          externalRef,
          error: `Invalid isMinor value "${rawMinor}" (use true/false).`,
        });
        continue;
      }
      if (guardianRef && guardianRef === externalRef) {
        errors.push({
          row: rowNum,
          externalRef,
          error: 'guardianRef cannot be the same as externalRef.',
        });
        continue;
      }

      seenInFile.add(externalRef);
      parsedRows.push({
        row: rowNum,
        externalRef,
        language,
        isMinor: Boolean(isMinor || guardianRef),
        guardianRef,
        action: existingRefs.has(externalRef) ? 'update' : 'create',
      });
    }

    const wouldCreate = parsedRows.filter((r) => r.action === 'create').length;
    const wouldUpdate = parsedRows.filter((r) => r.action === 'update').length;
    const fileHash = crypto.createHash('sha256').update(csvText || '', 'utf8').digest('hex');

    if (dryRun) {
      return {
        dryRun: true,
        totalRows: rows.length,
        validRows: parsedRows.length,
        errorRows: errors.length,
        wouldCreate,
        wouldUpdate,
        maxRows,
        sha256: fileHash,
        piiMode,
        piiWarnings,
        errors,
        preview: parsedRows.slice(0, 50),
      };
    }

    if (errors.length > 0) {
      throw new BadRequestException({
        message: `Import aborted: ${errors.length} row validation error(s). Fix errors and re-run dry-run preview.`,
        errors,
        errorRows: errors.length,
        validRows: parsedRows.length,
      });
    }

    let createdCount = 0;
    let updatedCount = 0;

    await this.consentPrisma.$transaction(async (tx: any) => {
      const refToId = new Map<string, string>(
        existingSubjects.map((s) => [s.externalRef, s.id]),
      );

      // Pass 1: Upsert all subjects without guardian link first
      for (const r of parsedRows) {
        const existingId = refToId.get(r.externalRef);
        if (existingId) {
          await tx.subject.update({
            where: { id: existingId },
            data: { language: r.language, isMinor: r.isMinor },
          });
          updatedCount++;
        } else {
          const created = await tx.subject.create({
            data: {
              organizationId,
              externalRef: r.externalRef,
              identifierHashes: [],
              language: r.language,
              isMinor: r.isMinor,
            },
          });
          refToId.set(r.externalRef, created.id);
          createdCount++;
        }
      }

      // Pass 2: Link guardians (creating placeholder guardian subjects if needed)
      for (const r of parsedRows) {
        if (!r.guardianRef) continue;
        let guardianId = refToId.get(r.guardianRef);
        if (!guardianId) {
          const createdGuardian = await tx.subject.create({
            data: {
              organizationId,
              externalRef: r.guardianRef,
              identifierHashes: [],
              language: r.language,
              isMinor: false,
            },
          });
          guardianId = createdGuardian.id as string;
          refToId.set(r.guardianRef, guardianId);
          createdCount++;
        }
        const subjectId = refToId.get(r.externalRef)!;
        await tx.subject.update({
          where: { id: subjectId },
          data: { guardianSubjectId: guardianId, isMinor: true },
        });
      }
    });

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_SUBJECTS_IMPORTED',
        entityType: 'CONSENT_SUBJECT',
        entityId: organizationId,
        metadata: {
          totalRows: rows.length,
          createdCount,
          updatedCount,
          errorCount: 0,
          sha256: fileHash,
        },
      }),
    );

    return {
      dryRun: false,
      totalRows: rows.length,
      createdCount,
      updatedCount,
      errorRows: 0,
      sha256: fileHash,
      piiMode,
      piiWarnings,
    };
  }

  // ==========================================
  // B3. PREFERENCE LINKS & REVOCATION
  // ==========================================

  async generatePreferenceLinks(
    organizationId: string,
    actorId: string,
    dto: GeneratePreferenceLinksDto,
    baseUrl: string,
  ) {
    const cleanRefs = Array.from(
      new Set((dto.subjectRefs || []).map((r) => r.trim()).filter(Boolean)),
    );
    if (cleanRefs.length === 0) {
      throw new BadRequestException('At least one subjectRef is required.');
    }
    if (cleanRefs.length > 500) {
      throw new BadRequestException('Bulk link generation supports at most 500 subjects per request.');
    }

    const orgSettings = await this.consentPrisma.consentOrgSettings.findFirst({
      where: { organizationId },
      select: { defaultLinkTtlDays: true },
    });
    const defaultTtlDays = Math.min(365, Math.max(1, orgSettings?.defaultLinkTtlDays ?? 30));
    const ttlSeconds = Math.min(
      MAX_LINK_TTL_SECONDS,
      Math.max(60, dto.ttlSeconds ?? defaultTtlDays * 86_400),
    );
    const ttlDays = Math.round((ttlSeconds / 86_400) * 100) / 100;
    const warning =
      ttlSeconds > 30 * 86_400
        ? `Link lifetime is ${ttlDays} days (> 30 days). Longer-lived links increase exposure if forwarded or leaked; revoke immediately if compromised.`
        : null;
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const links: Array<{
      externalRef: string;
      link: string;
      token: string;
      expiresAt: string;
      tokenVersion: number;
      issuedById: string;
    }> = [];

    for (const ref of cleanRefs) {
      let subject = await this.consentPrisma.subject.findFirst({
        where: { organizationId, externalRef: ref },
        select: { id: true, externalRef: true, linkTokenVersion: true },
      });
      if (!subject) {
        subject = await this.consentPrisma.subject.create({
          data: {
            organizationId,
            externalRef: ref,
            identifierHashes: [],
            language: 'en',
          },
          select: { id: true, externalRef: true, linkTokenVersion: true },
        });
      }

      const signed = signSubjectToken({
        organizationId,
        subjectRef: subject.externalRef,
        guardianRef: dto.guardianRef?.trim() || undefined,
        ttlSeconds,
        maxTtlSeconds: MAX_LINK_TTL_SECONDS,
        scope: 'PREFERENCES',
        tokenVersion: subject.linkTokenVersion,
        singleUse: Boolean(dto.singleUse),
      });

      const link = `${cleanBase}/consent/preferences?token=${encodeURIComponent(signed.token)}`;
      links.push({
        externalRef: subject.externalRef,
        link,
        token: signed.token,
        expiresAt: signed.expiresAt,
        tokenVersion: subject.linkTokenVersion,
        issuedById: actorId,
      });
    }

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_PREFERENCE_LINKS_GENERATED',
        entityType: 'CONSENT_SUBJECT',
        entityId: organizationId,
        metadata: {
          count: links.length,
          ttlSeconds,
          issuedById: actorId,
          singleUse: Boolean(dto.singleUse),
          hasGuardianRef: Boolean(dto.guardianRef?.trim()),
        },
      }),
    );

    if (dto.format === 'csv') {
      const csvLines = ['externalRef,link,expiresAt,issuedById'];
      for (const item of links) {
        csvLines.push(
          `${escapeCsvCell(item.externalRef)},${escapeCsvCell(item.link)},${escapeCsvCell(item.expiresAt)},${escapeCsvCell(item.issuedById)}`,
        );
      }
      return {
        format: 'csv',
        filename: `consent-preference-links-${new Date().toISOString().slice(0, 10)}.csv`,
        csv: csvLines.join('\n'),
        count: links.length,
        ttlDays,
        warning,
      };
    }

    return {
      format: 'json',
      count: links.length,
      ttlSeconds,
      ttlDays,
      issuedById: actorId,
      warning,
      note: 'OMNiGRC sends no SMS or email to subjects. Deliver these links or QR codes through your own channel.',
      links,
    };
  }

  async bulkRevokeLinks(
    organizationId: string,
    actorId: string,
    input: { subjectRefs?: string[]; all?: boolean },
  ) {
    const now = new Date();
    const cleanRefs = Array.from(
      new Set((input.subjectRefs || []).map((r) => String(r || '').trim()).filter(Boolean)),
    );
    if (!input.all && cleanRefs.length === 0) {
      throw new BadRequestException('Provide subjectRefs or set all=true.');
    }

    const where: any = { organizationId };
    if (!input.all) {
      where.OR = [{ externalRef: { in: cleanRefs } }, { id: { in: cleanRefs } }];
    }

    const updated = await this.consentPrisma.subject.updateMany({
      where,
      data: {
        linkTokenVersion: { increment: 1 },
        linksRevokedBefore: now,
      },
    });

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_BULK_LINKS_REVOKED',
        entityType: 'CONSENT_SUBJECT',
        entityId: organizationId,
        metadata: {
          revokedAll: Boolean(input.all),
          requestedCount: input.all ? null : cleanRefs.length,
          revokedCount: updated.count,
          linksRevokedBefore: now.toISOString(),
        },
      }),
    );

    return {
      revokedCount: updated.count,
      all: Boolean(input.all),
      linksRevokedBefore: now.toISOString(),
    };
  }

  async reissuePreferenceLink(
    organizationId: string,
    actorId: string,
    ref: string,
    input: { ttlSeconds?: number; guardianRef?: string; singleUse?: boolean },
    baseUrl: string,
  ) {
    const now = new Date();
    let subject = await this.consentPrisma.subject.findFirst({
      where: {
        organizationId,
        OR: [{ externalRef: ref }, { id: ref }],
      },
      select: { id: true, externalRef: true, linkTokenVersion: true },
    });
    if (!subject) {
      subject = await this.consentPrisma.subject.create({
        data: {
          organizationId,
          externalRef: ref,
          identifierHashes: [],
          language: 'en',
          linkTokenVersion: 1,
        },
        select: { id: true, externalRef: true, linkTokenVersion: true },
      });
    }

    const previousTokenVersion = subject.linkTokenVersion;
    const updated = await this.consentPrisma.subject.update({
      where: { id: subject.id },
      data: {
        linkTokenVersion: { increment: 1 },
        linksRevokedBefore: now,
      },
      select: { id: true, externalRef: true, linkTokenVersion: true, linksRevokedBefore: true },
    });

    const orgSettings = await this.consentPrisma.consentOrgSettings.findFirst({
      where: { organizationId },
      select: { defaultLinkTtlDays: true },
    });
    const defaultTtlDays = Math.min(365, Math.max(1, orgSettings?.defaultLinkTtlDays ?? 30));
    const ttlSeconds = Math.min(
      MAX_LINK_TTL_SECONDS,
      Math.max(60, input.ttlSeconds ?? defaultTtlDays * 86_400),
    );
    const ttlDays = Math.round((ttlSeconds / 86_400) * 100) / 100;
    const warning =
      ttlSeconds > 30 * 86_400
        ? `Link lifetime is ${ttlDays} days (> 30 days). Longer-lived links increase exposure if forwarded or leaked.`
        : null;

    const signed = signSubjectToken({
      organizationId,
      subjectRef: updated.externalRef,
      guardianRef: input.guardianRef?.trim() || undefined,
      ttlSeconds,
      maxTtlSeconds: MAX_LINK_TTL_SECONDS,
      scope: 'PREFERENCES',
      tokenVersion: updated.linkTokenVersion,
      singleUse: Boolean(input.singleUse),
    });

    const link = `${baseUrl.replace(/\/+$/, '')}/consent/preferences?token=${encodeURIComponent(signed.token)}`;

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_PREFERENCE_LINK_REISSUED',
        entityType: 'CONSENT_SUBJECT',
        entityId: updated.id,
        metadata: {
          issuedById: actorId,
          previousTokenVersion,
          newTokenVersion: updated.linkTokenVersion,
          ttlSeconds,
          singleUse: Boolean(input.singleUse),
        },
      }),
    );

    return {
      externalRef: updated.externalRef,
      link,
      token: signed.token,
      expiresAt: signed.expiresAt,
      tokenVersion: updated.linkTokenVersion,
      previousTokenVersion,
      issuedById: actorId,
      issuedAt: now.toISOString(),
      ttlDays,
      warning,
    };
  }

  async revokeSubjectLinks(organizationId: string, actorId: string, ref: string) {
    const subject = await this.consentPrisma.subject.findFirst({
      where: {
        organizationId,
        OR: [{ externalRef: ref }, { id: ref }],
      },
    });
    if (!subject) {
      throw new NotFoundException(`Subject "${ref}" not found.`);
    }

    const updated = await this.consentPrisma.subject.update({
      where: { id: subject.id },
      data: {
        linkTokenVersion: { increment: 1 },
        linksRevokedBefore: new Date(),
      },
      select: {
        id: true,
        externalRef: true,
        linkTokenVersion: true,
        linksRevokedBefore: true,
      },
    });

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_SUBJECT_LINKS_REVOKED',
        entityType: 'CONSENT_SUBJECT',
        entityId: updated.id,
        metadata: {
          newTokenVersion: updated.linkTokenVersion,
          linksRevokedBefore: updated.linksRevokedBefore?.toISOString() || null,
        },
      }),
    );

    return updated;
  }

  // ==========================================
  // B4. STAFF-ASSISTED CAPTURE
  // ==========================================

  async staffAssistedCapture(
    organizationId: string,
    authCtx: ResourceAuthContext,
    input: {
      subjectExternalRef: string;
      channel: string;
      language?: string;
      noticeId?: string;
      noticeVersion?: number;
      purposes: Array<{ code: string; action: 'GRANT' | 'DENY' | 'WITHDRAW' }>;
      confirmedNoticeShown: boolean;
      occurredAt?: string;
      note?: string;
    },
    file?: { originalname: string; buffer: Buffer; mimetype: string },
  ) {
    if (!input.confirmedNoticeShown) {
      throw new BadRequestException(
        'Confirmation is required: "I confirm the person was shown this notice".',
      );
    }

    const channel = String(input.channel || '').trim().toUpperCase();
    if (!VALID_STAFF_CHANNELS.has(channel)) {
      throw new BadRequestException(
        `Invalid staff capture channel "${input.channel}". Allowed: IN_PERSON, PAPER, PHONE.`,
      );
    }

    const externalRef = String(input.subjectExternalRef || '').trim();
    if (!externalRef) {
      throw new BadRequestException('subjectExternalRef is required.');
    }

    if (!Array.isArray(input.purposes) || input.purposes.length === 0) {
      throw new BadRequestException('At least one purpose decision is required.');
    }

    const lang = (input.language || 'en').trim().toLowerCase();
    let notice = input.noticeId
      ? await this.consentPrisma.notice.findFirst({
          where: { organizationId, id: input.noticeId, status: 'ACTIVE' },
        })
      : null;
    if (!notice && input.noticeVersion) {
      notice = await this.consentPrisma.notice.findFirst({
        where: { organizationId, version: input.noticeVersion, language: lang, status: 'ACTIVE' },
      });
    }
    if (!notice) {
      notice =
        (await this.consentPrisma.notice.findFirst({
          where: { organizationId, language: lang, status: 'ACTIVE' },
          orderBy: { version: 'desc' },
        })) ||
        (await this.consentPrisma.notice.findFirst({
          where: { organizationId, status: 'ACTIVE' },
          orderBy: { version: 'desc' },
        }));
    }
    if (!notice) {
      throw new BadRequestException('No ACTIVE consent notice found.');
    }

    let uploadedEvidence: { id: string; checksum?: string | null; status?: string; scanStatus?: string | null } | null = null;
    if (file) {
      if (!this.evidenceService) {
        throw new BadRequestException('EvidenceVault service is unavailable for uploading scanned forms.');
      }
      const evidence = await this.runWithOrgContext(organizationId, authCtx.userId, () =>
        this.evidenceService!.createAndUpload(authCtx, file, {
          title: `Staff-assisted consent form (${externalRef})`,
          description: `Scanned/recorded proof uploaded during staff-assisted consent capture via ${channel}. Notice v${notice!.version} (${notice!.language}).`,
        }),
      );
      uploadedEvidence = {
        id: evidence.id,
        checksum: evidence.checksum || null,
        status: evidence.status,
        scanStatus: evidence.scanStatus || null,
      };
    }

    const recorded: any[] = [];
    for (const item of input.purposes) {
      const code = String(item.code || '').trim().toUpperCase();
      const action = String(item.action || '').trim().toUpperCase();
      if (!['GRANT', 'DENY', 'WITHDRAW'].includes(action)) {
        throw new BadRequestException(`Invalid action "${item.action}" for purpose "${code}".`);
      }

      const res = await this.consentService.recordEvent(organizationId, authCtx.userId, {
        subjectExternalRef: externalRef,
        subjectLanguage: lang,
        purposeCode: code,
        noticeId: notice.id,
        noticeVersion: notice.version,
        action: action as ConsentActionDto,
        channel,
        actorType: ConsentActorTypeDto.STAFF,
        actorUserId: authCtx.userId,
        source: 'STAFF',
        occurredAt: input.occurredAt,
        proofText: notice.text,
        proofEvidenceId: uploadedEvidence?.id,
        proofEvidenceHash: uploadedEvidence?.checksum || undefined,
        proofMetadata: {
          confirmedNoticeShown: true,
          confirmedByStaffUserId: authCtx.userId,
          channel,
          language: notice.language,
          ...(input.note ? { note: input.note.trim().slice(0, 500) } : {}),
          ...(uploadedEvidence
            ? {
                evidenceId: uploadedEvidence.id,
                evidenceChecksum: uploadedEvidence.checksum,
                evidenceScanStatus: uploadedEvidence.scanStatus,
              }
            : {}),
        },
      });
      recorded.push({
        purposeCode: code,
        eventId: res.event.id,
        status: res.state.status,
        actorType: res.event.actorType,
        actorUserId: res.event.actorUserId,
        proofEvidenceId: res.event.proofEvidenceId,
        proofEvidenceHash: res.event.proofEvidenceHash,
      });
    }

    return {
      subjectRef: externalRef,
      noticeId: notice.id,
      noticeVersion: notice.version,
      language: notice.language,
      channel,
      actorType: 'STAFF',
      actorUserId: authCtx.userId,
      evidence: uploadedEvidence,
      recorded,
    };
  }

  // ==========================================
  // B5. LEGACY CONSENT CSV IMPORT
  // ==========================================

  getLegacyEventsImportTemplateCsv(): string {
    return 'externalRef,purposeCode,action,occurredAt,sourceLabel\nSUBJ-1001,CARE_COMMS,GRANT,2026-01-15T10:00:00Z,LegacyPaperBinder\n';
  }

  async importLegacyEventsCsv(
    organizationId: string,
    actorId: string,
    csvText: string,
    dryRun = true,
  ) {
    const { headers, rows } = parseCsvRows(csvText);
    if (headers.length === 0) {
      throw new BadRequestException('CSV file is empty or missing a header row.');
    }

    const normalizedHeaders = headers.map(normalizeHeader);
    const piiCols = headers.filter((_, idx) => FORBIDDEN_PII_COLS.has(normalizedHeaders[idx]));
    if (piiCols.length > 0) {
      throw new BadRequestException(
        `Rejected: personal data columns are not accepted (${piiCols.join(', ')}).`,
      );
    }

    const unknownCols = headers.filter(
      (_, idx) => !(LEGACY_IMPORT_ALLOWED_COLS as readonly string[]).includes(normalizedHeaders[idx]),
    );
    if (unknownCols.length > 0) {
      throw new BadRequestException(
        `Unexpected CSV column(s): ${unknownCols.join(', ')}. Allowed columns: externalRef, purposeCode, action, occurredAt, sourceLabel.`,
      );
    }

    const colIdx = {
      externalRef: normalizedHeaders.indexOf('externalref'),
      purposeCode: normalizedHeaders.indexOf('purposecode'),
      action: normalizedHeaders.indexOf('action'),
      occurredAt: normalizedHeaders.indexOf('occurredat'),
      sourceLabel: normalizedHeaders.indexOf('sourcelabel'),
    };
    for (const [key, idx] of Object.entries(colIdx)) {
      if (idx < 0) {
        throw new BadRequestException(`Missing required column: ${key}.`);
      }
    }

    const maxRows = getMaxImportRows();
    if (rows.length > maxRows) {
      throw new BadRequestException(
        `CSV contains ${rows.length} rows, exceeding the maximum allowed limit of ${maxRows}.`,
      );
    }

    const purposes = await this.consentPrisma.purpose.findMany({
      where: { organizationId },
      select: { id: true, code: true },
    });
    const purposeCodeSet = new Set(purposes.map((p) => p.code.toUpperCase()));
    const nowMs = Date.now() + 60_000; // allow 60s clock skew

    const errors: Array<{ row: number; externalRef: string; error: string }> = [];
    const parsedRows: Array<{
      row: number;
      externalRef: string;
      purposeCode: string;
      action: ConsentActionDto;
      occurredAt: string;
      sourceLabel: string;
    }> = [];

    for (let i = 0; i < rows.length; i++) {
      const cols = rows[i];
      const rowNum = i + 2;
      const externalRef = (cols[colIdx.externalRef] || '').trim();
      const purposeCode = (cols[colIdx.purposeCode] || '').trim().toUpperCase();
      const action = (cols[colIdx.action] || '').trim().toUpperCase();
      const occurredAtRaw = (cols[colIdx.occurredAt] || '').trim();
      const sourceLabel = (cols[colIdx.sourceLabel] || '').trim();

      if (!externalRef) {
        errors.push({ row: rowNum, externalRef: '', error: 'externalRef is required.' });
        continue;
      }
      if (!purposeCode || !purposeCodeSet.has(purposeCode)) {
        errors.push({
          row: rowNum,
          externalRef,
          error: `Unknown purposeCode "${purposeCode}".`,
        });
        continue;
      }
      if (!VALID_ACTIONS.has(action)) {
        errors.push({
          row: rowNum,
          externalRef,
          error: `Invalid action "${action}". Allowed: GRANT, DENY, WITHDRAW, EXPIRE.`,
        });
        continue;
      }
      const parsedDate = new Date(occurredAtRaw);
      if (!occurredAtRaw || Number.isNaN(parsedDate.getTime())) {
        errors.push({
          row: rowNum,
          externalRef,
          error: `Invalid occurredAt date "${occurredAtRaw}".`,
        });
        continue;
      }
      if (parsedDate.getTime() > nowMs) {
        errors.push({
          row: rowNum,
          externalRef,
          error: `Future occurredAt date "${occurredAtRaw}" is not allowed.`,
        });
        continue;
      }
      if (!sourceLabel) {
        errors.push({ row: rowNum, externalRef, error: 'sourceLabel is required.' });
        continue;
      }

      parsedRows.push({
        row: rowNum,
        externalRef,
        purposeCode,
        action: action as ConsentActionDto,
        occurredAt: parsedDate.toISOString(),
        sourceLabel,
      });
    }

    const fileHash = crypto.createHash('sha256').update(csvText || '', 'utf8').digest('hex');

    if (dryRun) {
      return {
        dryRun: true,
        totalRows: rows.length,
        validRows: parsedRows.length,
        errorRows: errors.length,
        maxRows,
        sha256: fileHash,
        errors,
        preview: parsedRows.slice(0, 50),
      };
    }

    if (errors.length > 0) {
      throw new BadRequestException({
        message: `Legacy import aborted: ${errors.length} row validation error(s).`,
        errors,
        errorRows: errors.length,
        validRows: parsedRows.length,
      });
    }

    const batchId = `imp_${crypto.randomUUID()}`;
    let importedCount = 0;

    for (const r of parsedRows) {
      await this.consentService.recordEvent(
        organizationId,
        actorId,
        {
          subjectExternalRef: r.externalRef,
          purposeCode: r.purposeCode,
          action: r.action,
          channel: `IMPORT:${r.sourceLabel}`,
          actorType: ConsentActorTypeDto.SYSTEM,
          actorUserId: actorId,
          source: 'IMPORTED',
          batchId,
          occurredAt: r.occurredAt,
          proofMetadata: {
            sourceLabel: r.sourceLabel,
            batchId,
            importFileSha256: fileHash,
          },
        },
        { skipFlush: true },
      );
      importedCount++;
    }

    await this.consentService.flushAuditOutbox(organizationId);
    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_LEGACY_EVENTS_IMPORTED',
        entityType: 'CONSENT_LEDGER',
        entityId: batchId,
        metadata: {
          batchId,
          totalRows: rows.length,
          importedCount,
          errorCount: 0,
          sha256: fileHash,
        },
      }),
    );

    return {
      dryRun: false,
      batchId,
      totalRows: rows.length,
      importedCount,
      errorRows: 0,
      sha256: fileHash,
    };
  }

  // ==========================================
  // B7. EXPORTS (DO-NOT-PROCESS & CHANGES SINCE)
  // ==========================================

  async createExport(
    organizationId: string,
    actorId: string,
    dto: CreateConsentExportDto,
  ) {
    const format = dto.format;
    const exportType = dto.exportType;
    const dateStamp = new Date().toISOString().slice(0, 10);
    let rows: Array<Record<string, any>> = [];
    let filtersJson: Record<string, any> = {};
    let filename = '';
    let csvHeaders: string[] = [];

    if (exportType === 'DO_NOT_PROCESS') {
      const purposeCode = dto.purposeCode?.trim().toUpperCase();
      if (!purposeCode) {
        throw new BadRequestException('purposeCode is required for DO_NOT_PROCESS exports.');
      }
      const purpose = await this.consentPrisma.purpose.findFirst({
        where: { organizationId, code: purposeCode },
      });
      if (!purpose) {
        throw new NotFoundException(`Consent purpose "${purposeCode}" not found.`);
      }

      const states = await this.consentPrisma.consentState.findMany({
        where: { organizationId, purposeId: purpose.id },
        include: { subject: { select: { externalRef: true } } },
        orderBy: { updatedAt: 'desc' },
      });

      const retentionMs = (purpose.retentionDays || 365) * 86_400_000;
      const nowMs = Date.now();

      rows = states
        .filter((s) => {
          if (s.status === 'WITHDRAW' || s.status === 'DENY' || s.status === 'EXPIRE') {
            return true;
          }
          if (s.status === 'GRANT' && nowMs - new Date(s.updatedAt).getTime() > retentionMs) {
            return true;
          }
          return false;
        })
        .map((s) => ({
          externalRef: s.subject.externalRef,
          state:
            s.status === 'GRANT' && nowMs - new Date(s.updatedAt).getTime() > retentionMs
              ? 'EXPIRE'
              : s.status,
          since: new Date(s.updatedAt).toISOString(),
        }));

      filtersJson = { exportType, purposeCode };
      csvHeaders = ['externalRef', 'state', 'since'];
      filename = `do-not-process-${purposeCode.toLowerCase()}-${dateStamp}.${format.toLowerCase()}`;
    } else if (exportType === 'NEEDS_RECONSENT') {
      const purposeCode = dto.purposeCode?.trim().toUpperCase() || undefined;
      let targetPurposeId: string | undefined;
      if (purposeCode) {
        const purpose = await this.consentPrisma.purpose.findFirst({
          where: { organizationId, code: purposeCode },
        });
        if (!purpose) {
          throw new NotFoundException(`Consent purpose "${purposeCode}" not found.`);
        }
        targetPurposeId = purpose.id;
      }

      const states = await this.consentPrisma.consentState.findMany({
        where: {
          organizationId,
          status: 'GRANT',
          requiresReconsent: true,
          ...(targetPurposeId ? { purposeId: targetPurposeId } : {}),
        },
        include: {
          subject: { select: { externalRef: true } },
          purpose: { select: { code: true } },
        },
        orderBy: { reconsentDueAt: 'asc' },
      });

      const nowMs = Date.now();
      rows = states.map((s) => ({
        externalRef: s.subject.externalRef,
        purposeCode: s.purpose.code,
        currentNoticeVersion: s.noticeVersion,
        requiredNoticeVersion: s.reconsentNoticeVersion ?? '',
        reconsentDueAt: s.reconsentDueAt ? new Date(s.reconsentDueAt).toISOString() : '',
        overdue: s.reconsentDueAt ? nowMs >= new Date(s.reconsentDueAt).getTime() : true,
      }));
      filtersJson = { exportType, ...(purposeCode ? { purposeCode } : {}) };
      csvHeaders = [
        'externalRef',
        'purposeCode',
        'currentNoticeVersion',
        'requiredNoticeVersion',
        'reconsentDueAt',
        'overdue',
      ];
      filename = `needs-reconsent${purposeCode ? `-${purposeCode.toLowerCase()}` : ''}-${dateStamp}.${format.toLowerCase()}`;
    } else if (exportType === 'DSR_ACCESS_SUMMARY') {
      const subjectRef = dto.subjectRef?.trim();
      if (!subjectRef) {
        throw new BadRequestException('subjectRef is required for DSR_ACCESS_SUMMARY exports.');
      }
      const subject = await this.consentPrisma.subject.findFirst({
        where: { organizationId, externalRef: subjectRef },
        select: { id: true, externalRef: true, language: true, isMinor: true, erasedAt: true },
      });
      if (!subject) {
        rows = [];
      } else {
        const [states, events] = await Promise.all([
          this.consentPrisma.consentState.findMany({
            where: { organizationId, subjectId: subject.id },
            include: { purpose: { select: { code: true, name: true, legalBasis: true } } },
          }),
          this.consentPrisma.consentEvent.findMany({
            where: { organizationId, subjectId: subject.id },
            include: { purpose: { select: { code: true } } },
            orderBy: [{ seq: 'asc' }],
          }),
        ]);
        rows = events.map((ev) => ({
          externalRef: subject.externalRef,
          seq: ev.seq,
          eventId: ev.id,
          purposeCode: ev.purpose?.code || ev.purposeId,
          action: ev.action,
          noticeVersion: ev.noticeVersion,
          channel: ev.channel,
          actorType: ev.actorType,
          source: (ev as any).source || 'API',
          occurredAt: new Date(ev.occurredAt).toISOString(),
          recordedAt: new Date(ev.recordedAt).toISOString(),
          currentState:
            states.find((st) => st.purposeId === ev.purposeId)?.status || ev.action,
          requiresReconsent: Boolean(
            states.find((st) => st.purposeId === ev.purposeId)?.requiresReconsent,
          ),
        }));
      }
      filtersJson = { exportType, subjectRef };
      csvHeaders = [
        'externalRef',
        'seq',
        'eventId',
        'purposeCode',
        'action',
        'noticeVersion',
        'channel',
        'actorType',
        'source',
        'occurredAt',
        'recordedAt',
        'currentState',
        'requiresReconsent',
      ];
      const safeRef = subjectRef.replace(/[^a-zA-Z0-9._-]/g, '_');
      filename = `dsr-access-summary-${safeRef}-${dateStamp}.${format.toLowerCase()}`;
    } else {
      const sinceCursor = dto.cursor !== undefined ? Number(dto.cursor) : undefined;
      const sinceDate = dto.since ? new Date(dto.since) : undefined;
      const purposeCode = dto.purposeCode?.trim().toUpperCase() || undefined;

      const outboxRows = await this.consentPrisma.consentOutboxEvent.findMany({
        where: {
          organizationId,
          ...(sinceCursor !== undefined ? { cursor: { gt: sinceCursor } } : {}),
          ...(sinceDate && !Number.isNaN(sinceDate.getTime())
            ? { occurredAt: { gte: sinceDate } }
            : {}),
          ...(purposeCode ? { purposeCode } : {}),
        },
        orderBy: { cursor: 'asc' },
        take: 5000,
      });

      rows = outboxRows.map((ev) => ({
        cursor: ev.cursor,
        eventId: ev.id,
        eventType: ev.eventType,
        subjectRef: ev.subjectRef || '',
        purposeCode: ev.purposeCode || '',
        action: ev.action || '',
        noticeVersion: ev.noticeVersion,
        occurredAt: new Date(ev.occurredAt).toISOString(),
        seq: ev.subjectSeq ?? '',
      }));

      filtersJson = {
        exportType,
        ...(sinceCursor !== undefined ? { cursor: sinceCursor } : {}),
        ...(sinceDate ? { since: sinceDate.toISOString() } : {}),
        ...(purposeCode ? { purposeCode } : {}),
      };
      csvHeaders = [
        'cursor',
        'eventId',
        'eventType',
        'subjectRef',
        'purposeCode',
        'action',
        'noticeVersion',
        'occurredAt',
        'seq',
      ];
      filename = `consent-changes-${dateStamp}.${format.toLowerCase()}`;
    }

    const contentText =
      format === 'JSON'
        ? JSON.stringify({ exportType, filters: filtersJson, rowCount: rows.length, rows }, null, 2)
        : [
            csvHeaders.join(','),
            ...rows.map((r) => csvHeaders.map((h) => escapeCsvCell(r[h])).join(',')),
          ].join('\n');

    const sha256 = crypto.createHash('sha256').update(contentText, 'utf8').digest('hex');
    const expiresAt = new Date(Date.now() + this.getExportTtlHours() * 3600_000);

    const record = await this.consentPrisma.consentExport.create({
      data: {
        organizationId,
        exportedById: actorId,
        exportType,
        format,
        filtersJson,
        rowCount: rows.length,
        sha256,
        filename,
        contentText,
        expiresAt,
      },
      select: {
        id: true,
        exportedById: true,
        exportType: true,
        format: true,
        filtersJson: true,
        rowCount: true,
        sha256: true,
        filename: true,
        expiresAt: true,
        createdAt: true,
      },
    });

    await this.runWithOrgContext(organizationId, actorId, () =>
      this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_EXPORT_CREATED',
        entityType: 'CONSENT_EXPORT',
        entityId: record.id,
        metadata: {
          exportType,
          format,
          rowCount: rows.length,
          sha256,
          expiresAt: expiresAt.toISOString(),
          filters: filtersJson,
        },
      }),
    );

    const downloadToken = signExportDownloadToken({
      organizationId,
      exportId: record.id,
      expiresAt,
    });

    return {
      export: record,
      downloadUrl: `/consent/exports/${record.id}/download?token=${encodeURIComponent(downloadToken)}`,
      downloadToken,
      expiresAt: expiresAt.toISOString(),
      note: 'Export files are never emailed. Download links expire automatically.',
    };
  }

  async listExports(organizationId: string) {
    return this.consentPrisma.consentExport.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        exportedById: true,
        exportType: true,
        format: true,
        filtersJson: true,
        rowCount: true,
        sha256: true,
        filename: true,
        expiresAt: true,
        createdAt: true,
      },
    });
  }

  async downloadExport(organizationId: string, exportId: string, token?: string) {
    const record = await this.consentPrisma.consentExport.findFirst({
      where: { id: exportId, organizationId },
    });
    if (!record) {
      throw new NotFoundException(`Consent export "${exportId}" not found.`);
    }

    if (token !== undefined && token !== '') {
      const check = verifyExportDownloadToken(token, organizationId, exportId);
      if (!check.ok) {
        if (check.reason?.toLowerCase().includes('expired')) {
          throw new GoneException(check.reason);
        }
        throw new ForbiddenException(check.reason);
      }
    }

    if (new Date() >= new Date(record.expiresAt)) {
      throw new GoneException('Export download link has expired.');
    }

    if (record.format === 'PDF' && record.contentText.startsWith('base64:')) {
      const contentBuffer = Buffer.from(record.contentText.slice(7), 'base64');
      return {
        filename: record.filename,
        contentType: 'application/pdf',
        sha256: record.sha256,
        contentBuffer,
        contentText: '',
      };
    }

    return {
      filename: record.filename,
      contentType:
        record.format === 'JSON' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
      sha256: record.sha256,
      contentText: record.contentText,
      contentBuffer: undefined as Buffer | undefined,
    };
  }

  /**
   * F3: Explicit retention purge job for pseudonymised subjects past postErasureRetentionDays.
   * Strips any residual identifierHashes while preserving the tamper-evident hash-chained ledger.
   */
  async purgeErasedSubjectsPastRetention(targetOrganizationId?: string, nowOverride?: Date) {
    const now = nowOverride || new Date();
    const orgSettings = await this.consentPrisma.consentOrgSettings.findMany({
      where: targetOrganizationId ? { organizationId: targetOrganizationId } : undefined,
      select: { organizationId: true, postErasureRetentionDays: true },
    });
    const retentionByOrg = new Map<string, number>(
      orgSettings.map((s) => [s.organizationId, s.postErasureRetentionDays || 1095]),
    );

    const erasedSubjects = await this.consentPrisma.subject.findMany({
      where: {
        ...(targetOrganizationId ? { organizationId: targetOrganizationId } : {}),
        erasedAt: { not: null },
      },
      select: { id: true, organizationId: true, erasedAt: true, identifierHashes: true },
    });

    let purgedCount = 0;
    const purgedByOrg = new Map<string, number>();

    for (const subj of erasedSubjects) {
      if (!subj.erasedAt) continue;
      const retentionDays = retentionByOrg.get(subj.organizationId) ?? 1095;
      const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
      if (subj.erasedAt > cutoff) continue;
      if (!subj.identifierHashes || subj.identifierHashes.length === 0) continue;

      await this.consentPrisma.subject.update({
        where: { id: subj.id },
        data: { identifierHashes: [] },
      });
      purgedCount++;
      purgedByOrg.set(subj.organizationId, (purgedByOrg.get(subj.organizationId) || 0) + 1);
    }

    for (const [orgId, count] of purgedByOrg.entries()) {
      await this.runWithOrgContext(orgId, 'SYSTEM_RETENTION_PURGE', () =>
        this.auditLogsService.log({
          organizationId: orgId,
          actorId: 'SYSTEM_RETENTION_PURGE',
          action: 'CONSENT_RETENTION_PURGE_EXECUTED',
          entityType: 'CONSENT_SUBJECT',
          entityId: orgId,
          metadata: { purgedCount: count, executedAt: now.toISOString() },
        }),
      );
    }

    return { checkedCount: erasedSubjects.length, purgedCount, executedAt: now.toISOString() };
  }

  async listAssignees(organizationId: string) {
    return TenantContext.run({ isSystemContext: true }, () =>
      this.mainPrisma.user.findMany({
        where: { organizationId },
        orderBy: [{ role: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, email: true, role: true },
      }),
    );
  }
}
