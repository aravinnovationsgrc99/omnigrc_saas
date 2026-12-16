import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { ConsentPrismaService } from './consent-prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  CreatePurposeDto,
  UpdatePurposeDto,
  CreateNoticeDto,
  UpdateNoticeDto,
  RecordConsentEventDto,
  NoticeStatusDto,
} from './dto/consent.dto';

export function computeConsentEventHash(input: {
  organizationId: string;
  subjectId: string;
  purposeId: string;
  noticeVersion: number;
  action: string;
  channel: string;
  occurredAtIso: string;
  proofTextHash?: string | null;
  proofPayloadHash?: string | null;
  prevHash: string;
}): string {
  const canonical = JSON.stringify({
    organizationId: input.organizationId,
    subjectId: input.subjectId,
    purposeId: input.purposeId,
    noticeVersion: input.noticeVersion,
    action: input.action,
    channel: input.channel,
    occurredAtIso: input.occurredAtIso,
    proofTextHash: input.proofTextHash || null,
    proofPayloadHash: input.proofPayloadHash || null,
    prevHash: input.prevHash,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function escapeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

@Injectable()
export class ConsentService {
  constructor(
    private readonly consentPrisma: ConsentPrismaService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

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

    const created = await this.consentPrisma.purpose.create({
      data: {
        organizationId,
        code,
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        legalBasis: dto.legalBasis.trim(),
        dataCategories: dto.dataCategories || [],
        retentionDays: dto.retentionDays ?? 365,
        required: dto.required ?? false,
        processorVendorIds: dto.processorVendorIds || [],
        status: dto.status || 'ACTIVE',
      },
    });

    await this.writeAudit(organizationId, actorId, 'CONSENT_PURPOSE_CREATED', 'CONSENT_PURPOSE', created.id, {
      code: created.code,
      legalBasis: created.legalBasis,
      retentionDays: created.retentionDays,
      required: created.required,
      version: created.version,
      status: created.status,
    });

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

    const updated = await this.consentPrisma.purpose.update({
      where: { id: existing.id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.legalBasis !== undefined ? { legalBasis: dto.legalBasis.trim() } : {}),
        ...(dto.dataCategories !== undefined ? { dataCategories: dto.dataCategories } : {}),
        ...(dto.retentionDays !== undefined ? { retentionDays: dto.retentionDays } : {}),
        ...(dto.required !== undefined ? { required: dto.required } : {}),
        ...(dto.processorVendorIds !== undefined
          ? { processorVendorIds: dto.processorVendorIds }
          : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        version: dto.version ?? existing.version + 1,
      },
    });

    await this.writeAudit(organizationId, actorId, 'CONSENT_PURPOSE_UPDATED', 'CONSENT_PURPOSE', updated.id, {
      code: updated.code,
      version: updated.version,
      status: updated.status,
      updatedFields: Object.keys(dto),
    });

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
      const retired = await this.consentPrisma.purpose.update({
        where: { id: existing.id },
        data: { status: 'RETIRED' },
      });
      await this.writeAudit(organizationId, actorId, 'CONSENT_PURPOSE_RETIRED', 'CONSENT_PURPOSE', retired.id, {
        code: retired.code,
        reason: 'HAS_EXISTING_EVENTS',
        eventCount,
      });
      return retired;
    }

    await this.consentPrisma.purpose.delete({ where: { id: existing.id } });
    await this.writeAudit(organizationId, actorId, 'CONSENT_PURPOSE_DELETED', 'CONSENT_PURPOSE', existing.id, {
      code: existing.code,
    });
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

  async createNotice(organizationId: string, actorId: string, dto: CreateNoticeDto) {
    const status = dto.status || NoticeStatusDto.DRAFT;
    const created = await this.consentPrisma.notice.create({
      data: {
        organizationId,
        title: dto.title?.trim() || null,
        purposeIds: dto.purposeIds || [],
        language: (dto.language || 'en').trim().toLowerCase(),
        text: dto.text,
        version: dto.version ?? 1,
        status,
        publishedAt: status === NoticeStatusDto.ACTIVE ? new Date() : null,
      },
    });

    await this.writeAudit(organizationId, actorId, 'CONSENT_NOTICE_CREATED', 'CONSENT_NOTICE', created.id, {
      language: created.language,
      version: created.version,
      status: created.status,
      purposeCount: created.purposeIds.length,
    });

    return created;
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
    const updated = await this.consentPrisma.notice.update({
      where: { id: existing.id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.purposeIds !== undefined ? { purposeIds: dto.purposeIds } : {}),
        ...(dto.language !== undefined ? { language: dto.language.trim().toLowerCase() } : {}),
        ...(dto.text !== undefined ? { text: dto.text } : {}),
        ...(dto.version !== undefined ? { version: dto.version } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(nextStatus === 'ACTIVE' && !existing.publishedAt ? { publishedAt: new Date() } : {}),
      },
    });

    await this.writeAudit(organizationId, actorId, 'CONSENT_NOTICE_UPDATED', 'CONSENT_NOTICE', updated.id, {
      language: updated.language,
      version: updated.version,
      status: updated.status,
      updatedFields: Object.keys(dto),
    });

    return updated;
  }

  async deleteNotice(organizationId: string, actorId: string, id: string) {
    const existing = await this.consentPrisma.notice.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Notice "${id}" not found.`);
    }

    await this.consentPrisma.notice.delete({ where: { id: existing.id } });
    await this.writeAudit(organizationId, actorId, 'CONSENT_NOTICE_DELETED', 'CONSENT_NOTICE', existing.id, {
      version: existing.version,
      language: existing.language,
    });
    return { deleted: true, id: existing.id };
  }

  // ==========================================
  // 3. SUBJECTS, EVENTS, HASH CHAIN & EXPORT
  // ==========================================

  async listSubjects(organizationId: string, search?: string) {
    const where: any = { organizationId };
    if (search && search.trim()) {
      where.externalRef = { contains: search.trim(), mode: 'insensitive' };
    }

    const subjects = await this.consentPrisma.subject.findMany({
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

    return subjects;
  }

  async recordEvent(organizationId: string, actorId: string, dto: RecordConsentEventDto) {
    const externalRef = dto.subjectExternalRef?.trim();
    if (!externalRef) {
      throw new BadRequestException('subjectExternalRef is required.');
    }
    if (!dto.purposeId && !dto.purposeCode) {
      throw new BadRequestException('purposeId or purposeCode is required.');
    }

    const result = await this.consentPrisma.$transaction(async (tx: any) => {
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

      // 4. Find or create Subject
      let subject = await tx.subject.findFirst({
        where: { organizationId, externalRef },
      });
      if (!subject) {
        subject = await tx.subject.create({
          data: {
            organizationId,
            externalRef,
            identifierHashes: dto.identifierHashes || [],
            language: (dto.subjectLanguage || 'en').trim().toLowerCase(),
            guardianSubjectId: guardianSubjectId || null,
          },
        });
      } else if (
        (dto.identifierHashes && dto.identifierHashes.length > 0) ||
        guardianSubjectId
      ) {
        subject = await tx.subject.update({
          where: { id: subject.id },
          data: {
            ...(dto.identifierHashes && dto.identifierHashes.length > 0
              ? {
                  identifierHashes: Array.from(
                    new Set([...subject.identifierHashes, ...dto.identifierHashes]),
                  ),
                }
              : {}),
            ...(guardianSubjectId ? { guardianSubjectId } : {}),
          },
        });
      }

      // 5. Determine Notice version & previous chain hash
      let rawNoticeVersion = dto.noticeVersion;
      if (!rawNoticeVersion && dto.noticeId) {
        const notice = await tx.notice.findFirst({
          where: { id: dto.noticeId, organizationId },
        });
        rawNoticeVersion = notice?.version;
      }
      if (!rawNoticeVersion) {
        const activeNotice = await tx.notice.findFirst({
          where: { organizationId, status: 'ACTIVE' },
          orderBy: { version: 'desc' },
        });
        rawNoticeVersion = activeNotice?.version ?? 1;
      }
      const noticeVersion: number = rawNoticeVersion ?? 1;

      const latestEvent = await tx.consentEvent.findFirst({
        where: { organizationId, subjectId: subject.id },
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      });

      const prevHash = latestEvent ? latestEvent.hash : 'GENESIS';
      const occurredAt = dto.occurredAt ? new Date(dto.occurredAt) : new Date();
      const nowMs = Date.now();
      const recordedAt = new Date(
        latestEvent ? Math.max(nowMs, latestEvent.recordedAt.getTime() + 1) : nowMs,
      );

      const proofPayloadHash =
        dto.proofPayloadHash ||
        (dto.proofMetadata
          ? crypto.createHash('sha256').update(JSON.stringify(dto.proofMetadata)).digest('hex')
          : null);

      const hash = computeConsentEventHash({
        organizationId,
        subjectId: subject.id,
        purposeId: purpose.id,
        noticeVersion,
        action: dto.action,
        channel: dto.channel.trim(),
        occurredAtIso: occurredAt.toISOString(),
        proofTextHash: dto.proofTextHash || null,
        proofPayloadHash,
        prevHash,
      });

      // 6. Append ConsentEvent
      const event = await tx.consentEvent.create({
        data: {
          organizationId,
          subjectId: subject.id,
          purposeId: purpose.id,
          noticeId: dto.noticeId || null,
          noticeVersion,
          action: dto.action,
          channel: dto.channel.trim(),
          occurredAt,
          recordedAt,
          idempotencyKey: dto.idempotencyKey || null,
          proofTextHash: dto.proofTextHash || null,
          proofPayloadHash,
          proofMetadata: dto.proofMetadata || undefined,
          prevHash,
          hash,
        },
      });

      // 7. Upsert current ConsentState in the same transaction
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
        },
      });

      return { deduplicated: false, event, state, purposeCode: purpose.code };
    });

    if (!result.deduplicated) {
      await this.writeAudit(
        organizationId,
        actorId,
        'CONSENT_EVENT_RECORDED',
        'CONSENT_EVENT',
        result.event.id,
        {
          subjectId: result.event.subjectId,
          purposeId: result.event.purposeId,
          purposeCode: (result as any).purposeCode,
          action: result.event.action,
          noticeVersion: result.event.noticeVersion,
          channel: result.event.channel,
          prevHash: result.event.prevHash,
          hash: result.event.hash,
        },
      );
    }

    return result;
  }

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
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
    });

    let expectedPrevHash = 'GENESIS';
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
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
        noticeVersion: ev.noticeVersion,
        action: ev.action,
        channel: ev.channel,
        occurredAtIso: new Date(ev.occurredAt).toISOString(),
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

    return {
      valid: true,
      subjectId: subject.id,
      externalRef: subject.externalRef,
      eventCount: events.length,
      headHash: expectedPrevHash,
    };
  }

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
        orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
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

    await this.writeAudit(
      organizationId,
      actorId,
      'CONSENT_SUBJECT_EXPORTED',
      'CONSENT_SUBJECT',
      data.subject.id,
      {
        eventCount: data.events.length,
        chainValid: data.chainVerification.valid,
        format: 'CSV',
      },
    );

    const safeRef = data.subject.externalRef.replace(/[^a-zA-Z0-9._-]/g, '_');
    return {
      filename: `consent-${safeRef}.csv`,
      csv: lines.join('\n'),
    };
  }

  private async writeAudit(
    organizationId: string,
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    metadata: Record<string, any>,
  ) {
    await this.auditLogsService.log({
      organizationId,
      actorId: actorId || 'SYSTEM',
      action,
      entityType,
      entityId,
      metadata,
    });
  }
}
