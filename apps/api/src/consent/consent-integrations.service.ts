import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Optional,
  OnModuleInit,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SchedulerLockService } from '../notifications/cron/scheduler-lock.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType, ObligationCadence, RiskStatus, Role, TaskStatus } from '@omnigrc/shared';
import { ConsentPrismaService } from './consent-prisma.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ComplianceTasksService } from '../compliance-tasks/compliance-tasks.service';
import { RisksService } from '../risks/risks.service';
import { SsrfSafeHttpClientService } from '../regulatory-intelligence/security/ssrf-safe-http-client.service';
import { TenantContext } from '../tenant/tenant.context';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSigningSecret,
  getRequiredConsentHmacKey,
  getRequiredConsentSecretEncKey,
  signWebhookPayload,
} from './consent-crypto.util';
import {
  AckConsentEventDto,
  AckStatusDto,
  CreateConsentIntegrationDto,
  IntegrationTypeDto,
  ManualDeliveryActionDto,
  UpdateConsentIntegrationDto,
} from './dto/consent.dto';

export const CONSENT_EVENT_TYPES = [
  'consent.granted',
  'consent.withdrawn',
  'consent.expired',
  'notice.updated',
  'access.granted',
  'access.revoked',
  'access.expired',
  'retention.action_required',
] as const;

const MANUAL_ACTION_EVENTS = new Set([
  'consent.withdrawn',
  'consent.expired',
  'access.granted',
  'access.revoked',
  'access.expired',
  'retention.action_required',
]);

export function mapActionToEventType(action: string): string | null {
  switch (action) {
    case 'GRANT':
      return 'consent.granted';
    case 'WITHDRAW':
      return 'consent.withdrawn';
    case 'EXPIRE':
      return 'consent.expired';
    case 'NOTICE_UPDATED':
      return 'notice.updated';
    default:
      return null;
  }
}

@Injectable()
export class ConsentIntegrationsService implements OnModuleInit {
  private readonly logger = new Logger(ConsentIntegrationsService.name);

  constructor(
    private readonly consentPrisma: ConsentPrismaService,
    private readonly mainPrisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly complianceTasksService: ComplianceTasksService,
    private readonly risksService: RisksService,
    private readonly ssrfHttpClient: SsrfSafeHttpClientService,
    @Optional() private readonly schedulerLock?: SchedulerLockService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {}

  onModuleInit() {
    getRequiredConsentHmacKey();
    getRequiredConsentSecretEncKey();
  }

  private sanitizeIntegration(row: any) {
    if (!row) return row;
    const { signingSecretEncrypted, ...safe } = row;
    return safe;
  }

  private async resolveOrgAdminAuthContext(
    organizationId: string,
  ): Promise<{ authCtx: ResourceAuthContext; ownerName: string } | null> {
    return TenantContext.run({ organizationId }, async () => {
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
      if (!admin) return null;
      return {
        authCtx: {
          userId: admin.id,
          organizationId,
          role: (admin.role as Role) || Role.ADMIN,
        },
        ownerName: admin.name || admin.email,
      };
    });
  }

  // ==========================================
  // 1. INTEGRATION REGISTRY CRUD
  // ==========================================

  async listIntegrations(organizationId: string) {
    const rows = await this.consentPrisma.consentIntegration.findMany({
      where: { organizationId },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });
    return rows.map((r) => this.sanitizeIntegration(r));
  }

  async createIntegration(
    organizationId: string,
    actorId: string,
    dto: CreateConsentIntegrationDto,
  ) {
    let normalizedEndpoint: string | null = null;
    let assigneeUserId: string | null = null;
    let assigneeRole: string | null = null;
    if (dto.type === IntegrationTypeDto.WEBHOOK) {
      if (!dto.endpointUrl || !dto.endpointUrl.trim()) {
        throw new BadRequestException('endpointUrl is required for WEBHOOK integrations.');
      }
      await this.ssrfHttpClient.validateWebhookEndpoint(dto.endpointUrl.trim(), {
        allowLocalDemo: true,
      });
      normalizedEndpoint = dto.endpointUrl.trim();
    } else if (dto.type === IntegrationTypeDto.MANUAL) {
      assigneeUserId = dto.assigneeUserId?.trim() || null;
      assigneeRole = dto.assigneeRole?.trim().toUpperCase() || null;
      if (!assigneeUserId && !assigneeRole) {
        throw new BadRequestException(
          'MANUAL integrations require assigneeUserId or assigneeRole.',
        );
      }
      if (assigneeUserId) {
        const userExists = await TenantContext.run({ isSystemContext: true }, () =>
          this.mainPrisma.user.findFirst({
            where: { id: assigneeUserId!, organizationId },
            select: { id: true },
          }),
        );
        if (!userExists) {
          throw new BadRequestException(`Assignee user "${assigneeUserId}" not found in organization.`);
        }
      }
    }

    const { plaintextSecret, prefix } = generateWebhookSigningSecret();
    const signingSecretEncrypted = encryptWebhookSecret(organizationId, plaintextSecret);
    const subscribedPurposes = (dto.subscribedPurposes || [])
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const subscribedEvents =
      dto.subscribedEvents && dto.subscribedEvents.length > 0
        ? dto.subscribedEvents
        : dto.type === IntegrationTypeDto.MANUAL
          ? ['consent.withdrawn', 'consent.expired']
          : ['consent.granted', 'consent.withdrawn', 'consent.expired', 'notice.updated'];

    const created = await this.consentPrisma.consentIntegration.create({
      data: {
        organizationId,
        name: dto.name.trim(),
        type: dto.type,
        endpointUrl: normalizedEndpoint,
        signingSecretPrefix: prefix,
        signingSecretEncrypted,
        subscribedPurposes,
        subscribedEvents,
        slaHours: dto.slaHours || 24,
        status: dto.status || 'ACTIVE',
        assigneeUserId,
        assigneeRole,
        notifyEmail: Boolean(dto.notifyEmail),
        createdById: actorId,
      },
    });

    await TenantContext.run({ organizationId }, async () => {
      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_INTEGRATION_CREATED',
        entityType: 'CONSENT_INTEGRATION',
        entityId: created.id,
        metadata: {
          type: created.type,
          slaHours: created.slaHours,
          status: created.status,
          subscribedEvents: created.subscribedEvents,
          subscribedPurposesCount: created.subscribedPurposes.length,
        },
      });
    });

    return {
      integration: this.sanitizeIntegration(created),
      plaintextSecret,
    };
  }

  async updateIntegration(
    organizationId: string,
    actorId: string,
    id: string,
    dto: UpdateConsentIntegrationDto,
  ) {
    const existing = await this.consentPrisma.consentIntegration.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Integration "${id}" not found.`);
    }

    const nextType = dto.type || existing.type;
    let nextEndpoint = dto.endpointUrl !== undefined ? dto.endpointUrl?.trim() || null : existing.endpointUrl;

    if (nextType === 'WEBHOOK') {
      if (!nextEndpoint) {
        throw new BadRequestException('endpointUrl is required for WEBHOOK integrations.');
      }
      await this.ssrfHttpClient.validateWebhookEndpoint(nextEndpoint, { allowLocalDemo: true });
    } else {
      nextEndpoint = null;
    }

    const nextAssigneeUserId =
      nextType === 'MANUAL'
        ? dto.assigneeUserId !== undefined
          ? dto.assigneeUserId?.trim() || null
          : existing.assigneeUserId
        : null;
    const nextAssigneeRole =
      nextType === 'MANUAL'
        ? dto.assigneeRole !== undefined
          ? dto.assigneeRole?.trim().toUpperCase() || null
          : existing.assigneeRole
        : null;
    if (nextType === 'MANUAL' && !nextAssigneeUserId && !nextAssigneeRole) {
      throw new BadRequestException('MANUAL integrations require assigneeUserId or assigneeRole.');
    }

    const updated = await this.consentPrisma.consentIntegration.update({
      where: { id: existing.id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        endpointUrl: nextEndpoint,
        assigneeUserId: nextAssigneeUserId,
        assigneeRole: nextAssigneeRole,
        ...(dto.notifyEmail !== undefined ? { notifyEmail: Boolean(dto.notifyEmail) } : {}),
        ...(dto.subscribedPurposes !== undefined
          ? {
              subscribedPurposes: dto.subscribedPurposes
                .map((s) => s.trim().toUpperCase())
                .filter(Boolean),
            }
          : {}),
        ...(dto.subscribedEvents !== undefined ? { subscribedEvents: dto.subscribedEvents } : {}),
        ...(dto.slaHours !== undefined ? { slaHours: dto.slaHours } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
    });

    await TenantContext.run({ organizationId }, async () => {
      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_INTEGRATION_UPDATED',
        entityType: 'CONSENT_INTEGRATION',
        entityId: updated.id,
        metadata: { updatedFields: Object.keys(dto), status: updated.status },
      });
    });

    return this.sanitizeIntegration(updated);
  }

  async rotateIntegrationSecret(organizationId: string, actorId: string, id: string) {
    const existing = await this.consentPrisma.consentIntegration.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Integration "${id}" not found.`);
    }

    const { plaintextSecret, prefix } = generateWebhookSigningSecret();
    const signingSecretEncrypted = encryptWebhookSecret(organizationId, plaintextSecret);

    const updated = await this.consentPrisma.consentIntegration.update({
      where: { id: existing.id },
      data: { signingSecretPrefix: prefix, signingSecretEncrypted },
    });

    await TenantContext.run({ organizationId }, async () => {
      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_INTEGRATION_SECRET_ROTATED',
        entityType: 'CONSENT_INTEGRATION',
        entityId: updated.id,
        metadata: { signingSecretPrefix: prefix },
      });
    });

    return {
      integration: this.sanitizeIntegration(updated),
      plaintextSecret,
    };
  }

  async deleteIntegration(organizationId: string, actorId: string, id: string) {
    const existing = await this.consentPrisma.consentIntegration.findFirst({
      where: { id, organizationId },
    });
    if (!existing) {
      throw new NotFoundException(`Integration "${id}" not found.`);
    }

    await this.consentPrisma.consentIntegration.delete({ where: { id: existing.id } });
    await TenantContext.run({ organizationId }, async () => {
      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_INTEGRATION_DELETED',
        entityType: 'CONSENT_INTEGRATION',
        entityId: existing.id,
        metadata: { name: existing.name },
      });
    });
    return { deleted: true, id: existing.id };
  }

  async testSendIntegration(organizationId: string, actorId: string, id: string) {
    const integration = await this.consentPrisma.consentIntegration.findFirst({
      where: { id, organizationId },
    });
    if (!integration) {
      throw new NotFoundException(`Integration "${id}" not found.`);
    }
    if (integration.type !== 'WEBHOOK' || !integration.endpointUrl) {
      throw new BadRequestException('Test-send is only supported for WEBHOOK integrations with an endpointUrl.');
    }

    const secret = decryptWebhookSecret(organizationId, integration.signingSecretEncrypted);
    const eventId = `test-${Date.now()}`;
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const payload = {
      eventId,
      eventType: 'consent.granted',
      tenant: organizationId,
      subjectRef: 'TEST-INTEGRATION-PING',
      purposeCode: integration.subscribedPurposes[0] || 'TEST_PING',
      action: 'GRANT',
      occurredAt: new Date().toISOString(),
      noticeVersion: 1,
      seq: 0,
      requiredAction: 'STOP_PROCESSING',
      test: true,
    };
    const rawBody = JSON.stringify(payload);
    const signature = signWebhookPayload(secret, timestamp, rawBody);

    const t0 = Date.now();
    try {
      const res = await this.ssrfHttpClient.postJson(integration.endpointUrl, rawBody, {
        headers: {
          'X-Consent-Event-Id': eventId,
          'X-Consent-Timestamp': timestamp,
          'X-Consent-Signature': signature,
        },
        timeoutMs: 8000,
      });
      const latencyMs = Date.now() - t0;

      await TenantContext.run({ organizationId }, async () => {
        await this.auditLogsService.log({
          organizationId,
          actorId,
          action: 'CONSENT_INTEGRATION_TEST_SENT',
          entityType: 'CONSENT_INTEGRATION',
          entityId: integration.id,
          metadata: { statusCode: res.statusCode, latencyMs },
        });
      });

      return {
        ok: res.statusCode >= 200 && res.statusCode < 300,
        statusCode: res.statusCode,
        latencyMs,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - t0;
      return {
        ok: false,
        statusCode: null,
        latencyMs,
        error: err?.message || 'Test-send request failed.',
      };
    }
  }

  // ==========================================
  // 2. OUTBOX EVENT CREATION & PROCESSOR TASKS
  // ==========================================

  /**
   * Generalised platform event publisher (reuses ConsentOutboxEvent, ConsentDelivery,
   * HMAC signing, SSRF-safe delivery, retries, pull cursor, and MANUAL assignment SLA).
   * Zero personal data allowed in metadata.
   */
  async enqueuePlatformEvent(params: {
    organizationId: string;
    eventType:
      | 'access.granted'
      | 'access.revoked'
      | 'access.expired'
      | 'retention.action_required';
    entityRef: string;
    resourceName?: string | null;
    requiredAction?: string | null;
    purposeCode?: string | null;
    metadata?: Record<string, unknown>;
    occurredAt?: Date;
  }) {
    const occurredAt = params.occurredAt || new Date();
    const occurredIso = occurredAt.toISOString();

    return this.consentPrisma.$transaction(async (tx: any) => {
      const outboxEvent = await tx.consentOutboxEvent.create({
        data: {
          organizationId: params.organizationId,
          eventType: params.eventType,
          subjectRef: params.entityRef,
          purposeCode: params.purposeCode || null,
          action: params.requiredAction || params.eventType.toUpperCase(),
          noticeVersion: 1,
          occurredAt,
          payload: {},
        },
      });

      const payload = {
        eventId: outboxEvent.id,
        eventType: params.eventType,
        tenant: params.organizationId,
        entityRef: params.entityRef,
        resourceName: params.resourceName || null,
        requiredAction: params.requiredAction || null,
        purposeCode: params.purposeCode || null,
        metadata: params.metadata || {},
        occurredAt: occurredIso,
      };

      const updatedEvent = await tx.consentOutboxEvent.update({
        where: { id: outboxEvent.id },
        data: { payload },
      });

      const integrations = await tx.consentIntegration.findMany({
        where: { organizationId: params.organizationId, status: 'ACTIVE' },
      });

      let deliveriesCreated = 0;
      for (const integration of integrations) {
        const eventsList: string[] = integration.subscribedEvents || [];
        if (eventsList.length > 0 && !eventsList.includes(params.eventType)) {
          continue;
        }
        const isManual = integration.type === 'MANUAL';
        const slaDueAt = new Date(
          occurredAt.getTime() + (integration.slaHours || 24) * 3600_000,
        );
        await tx.consentDelivery.upsert({
          where: {
            integrationId_outboxEventId: {
              integrationId: integration.id,
              outboxEventId: outboxEvent.id,
            },
          },
          update: {},
          create: {
            organizationId: params.organizationId,
            integrationId: integration.id,
            outboxEventId: outboxEvent.id,
            eventType: params.eventType,
            status: isManual ? 'PENDING_ACTION' : 'PENDING',
            maxAttempts: isManual ? 1 : 5,
            nextAttemptAt: occurredAt,
            slaDueAt,
            assignedToUserId: isManual ? integration.assigneeUserId || null : null,
            assignedToRole: isManual ? integration.assigneeRole || null : null,
          },
        });
        deliveriesCreated++;
      }

      return { event: updatedEvent, deliveriesCreated };
    });
  }

  async enqueueIntegrationEventsTx(
    tx: any,
    params: {
      organizationId: string;
      eventType: string;
      consentEventId?: string | null;
      subjectId?: string | null;
      subjectRef?: string | null;
      subjectSeq?: number | null;
      purposeCode?: string | null;
      action?: string | null;
      requiredAction?: string | null;
      noticeVersion: number;
      occurredAt: Date;
    },
  ) {
    const occurredIso = params.occurredAt.toISOString();
    const outboxEvent = await tx.consentOutboxEvent.create({
      data: {
        organizationId: params.organizationId,
        eventType: params.eventType,
        consentEventId: params.consentEventId || null,
        subjectId: params.subjectId || null,
        subjectRef: params.subjectRef || null,
        subjectSeq: params.subjectSeq ?? null,
        purposeCode: params.purposeCode || null,
        action: params.action || null,
        noticeVersion: params.noticeVersion,
        occurredAt: params.occurredAt,
        payload: {},
      },
    });

    // Minimal payload with zero personal data
    const minimalPayload = {
      eventId: outboxEvent.id,
      eventType: params.eventType,
      tenant: params.organizationId,
      subjectRef: params.subjectRef || null,
      purposeCode: params.purposeCode || null,
      action: params.action || null,
      requiredAction: params.requiredAction || null,
      occurredAt: occurredIso,
      noticeVersion: params.noticeVersion,
      seq: params.subjectSeq ?? null,
    };

    const updatedEvent = await tx.consentOutboxEvent.update({
      where: { id: outboxEvent.id },
      data: { payload: minimalPayload },
    });

    const integrations = await tx.consentIntegration.findMany({
      where: { organizationId: params.organizationId, status: 'ACTIVE' },
    });

    for (const integration of integrations) {
      // MANUAL integrations create action items for withdrawals, expiries, access & retention events
      if (integration.type === 'MANUAL' && !MANUAL_ACTION_EVENTS.has(params.eventType)) {
        continue;
      }

      const eventsList: string[] = integration.subscribedEvents || [];
      if (eventsList.length > 0 && !eventsList.includes(params.eventType)) {
        continue;
      }

      const purposeList: string[] = (integration.subscribedPurposes || []).map((p: string) =>
        p.toUpperCase(),
      );
      if (
        params.purposeCode &&
        purposeList.length > 0 &&
        !purposeList.includes('*') &&
        !purposeList.includes(params.purposeCode.toUpperCase())
      ) {
        continue;
      }

      const slaDueAt =
        params.eventType === 'consent.withdrawn' ||
        params.eventType === 'access.granted' ||
        params.eventType === 'access.revoked' ||
        params.eventType === 'access.expired' ||
        params.eventType === 'retention.action_required'
          ? new Date(params.occurredAt.getTime() + (integration.slaHours || 24) * 3600_000)
          : null;

      const isManual = integration.type === 'MANUAL';
      await tx.consentDelivery.create({
        data: {
          organizationId: params.organizationId,
          integrationId: integration.id,
          outboxEventId: updatedEvent.id,
          subjectId: params.subjectId || null,
          subjectSeq: params.subjectSeq ?? null,
          eventType: params.eventType,
          status: isManual ? 'PENDING_ACTION' : 'PENDING',
          assignedToUserId: isManual ? integration.assigneeUserId || null : null,
          assignedToRole: isManual ? integration.assigneeRole || null : null,
          slaDueAt,
        },
      });
    }

    return updatedEvent;
  }

  async notifyManualAssignees(organizationId: string, consentEventId?: string | null) {
    if (!this.notificationsService || !consentEventId) {
      return;
    }

    const manualDeliveries = await TenantContext.run({ organizationId }, () =>
      this.consentPrisma.consentDelivery.findMany({
        where: {
          organizationId,
          status: 'PENDING_ACTION',
          outboxEvent: { consentEventId },
        },
        include: { integration: true, outboxEvent: true },
      }),
    );

    for (const del of manualDeliveries) {
      const reqAction =
        (del.outboxEvent?.payload as Record<string, any> | null)?.requiredAction ||
        'STOP_PROCESSING';
      const msg = `Manual consent action required (${del.integration.name}): ${del.eventType} for subject ref "${del.outboxEvent.subjectRef || del.subjectId}" (${del.outboxEvent.purposeCode || 'CONSENT'}). Required action: ${reqAction}.`;
      const skipEmail = !del.integration.notifyEmail;

      if (del.assignedToUserId) {
        await TenantContext.run({ organizationId }, () =>
          this.notificationsService!.notify({
            organizationId,
            userId: del.assignedToUserId!,
            type: NotificationType.TASK_ASSIGNED,
            message: msg,
            entityType: 'CONSENT_DELIVERY',
            entityId: del.id,
            skipEmail,
          }),
        );
      } else if (del.assignedToRole) {
        const users = await TenantContext.run({ organizationId }, () =>
          this.mainPrisma.user.findMany({
            where: { organizationId, role: del.assignedToRole as any },
            select: { id: true },
          }),
        );
        for (const u of users) {
          await TenantContext.run({ organizationId }, () =>
            this.notificationsService!.notify({
              organizationId,
              userId: u.id,
              type: NotificationType.TASK_ASSIGNED,
              message: msg,
              entityType: 'CONSENT_DELIVERY',
              entityId: del.id,
              skipEmail,
            }),
          );
        }
      }
    }
  }

  async handlePostWithdrawProcessorTasks(
    organizationId: string,
    params: {
      consentEventId: string;
      purposeCode: string;
      purposeName: string;
      requiredAction?: string | null;
      processorVendorIds: string[];
      subjectRef: string;
    },
  ) {
    if (!params.processorVendorIds || params.processorVendorIds.length === 0) {
      return [];
    }

    const ctxInfo = await this.resolveOrgAdminAuthContext(organizationId);
    if (!ctxInfo) {
      this.logger.warn(
        `Skipping processor withdrawal tasks for org "${organizationId}": no org admin user found.`,
      );
      return [];
    }

    const createdTasks: any[] = [];
    await TenantContext.run({ organizationId, userId: ctxInfo.authCtx.userId }, async () => {
      const vendors = await this.mainPrisma.vendor.findMany({
        where: {
          organizationId,
          id: { in: params.processorVendorIds },
          deletedAt: null,
        },
        select: { id: true, name: true },
      });

      for (const vendor of vendors) {
        const obligationRef = `consent-processor-withdraw:${params.consentEventId}:${vendor.id}`;
        const existing = await this.mainPrisma.complianceTask.findFirst({
          where: { organizationId, obligationReference: obligationRef, deletedAt: null },
        });
        if (existing) continue;

        const dueDate = new Date(Date.now() + 24 * 3600_000).toISOString();
        const reqAction = params.requiredAction || 'STOP_PROCESSING';
        const task = await this.complianceTasksService.create(ctxInfo.authCtx, {
          title: `Notify processor "${vendor.name}" of consent withdrawal (${params.purposeCode})`,
          description: `Data subject "${params.subjectRef}" withdrew consent for purpose "${params.purposeName}" (${params.purposeCode}). Required action: ${reqAction}.`,
          owner: ctxInfo.ownerName,
          dueDate,
          status: TaskStatus.NOT_STARTED,
          cadence: ObligationCadence.ONE_OFF,
          category: 'CONSENT_PROCESSOR_WITHDRAWAL',
          obligationReference: obligationRef,
        });
        createdTasks.push(task);

        await this.auditLogsService.log({
          organizationId,
          actorId: ctxInfo.authCtx.userId,
          action: 'CONSENT_PROCESSOR_WITHDRAWAL_TASK_CREATED',
          entityType: 'ComplianceTask',
          entityId: task.id,
          metadata: {
            vendorId: vendor.id,
            purposeCode: params.purposeCode,
            consentEventId: params.consentEventId,
          },
        });
      }
    });

    return createdTasks;
  }

  // ==========================================
  // 3. WEBHOOK DELIVERY DISPATCHER + ORDERING + BACKOFF
  // ==========================================

  @Cron('*/15 * * * * *')
  async scheduledDispatch() {
    if (process.env.SCHEDULER_ENABLED === 'false') {
      return;
    }
    if (this.schedulerLock) {
      await this.schedulerLock.withLock(
        BigInt('80103001'),
        'ConsentWebhookDispatch',
        async () => this.dispatchPendingDeliveries(),
      );
      return;
    }
    await this.dispatchPendingDeliveries();
  }

  async dispatchPendingDeliveries(
    targetOrganizationId?: string,
    options?: { backoffBaseMs?: number; maxAttemptsOverride?: number; forceImmediate?: boolean },
  ): Promise<{ delivered: number; failed: number; deadLettered: number; skippedOrdering: number }> {
    const summary = { delivered: 0, failed: 0, deadLettered: 0, skippedOrdering: 0 };

    const orgIds = targetOrganizationId
      ? [targetOrganizationId]
      : await TenantContext.run({ isSystemContext: true }, async () => {
          const orgs = await this.mainPrisma.organization.findMany({ select: { id: true } });
          return orgs.map((o) => o.id);
        });

    const backoffBaseMs = options?.backoffBaseMs ?? 5000;

    for (const orgId of orgIds) {
      await TenantContext.run({ organizationId: orgId }, async () => {
        const candidates = await this.consentPrisma.consentDelivery.findMany({
          where: {
            organizationId: orgId,
            status: { in: ['PENDING', 'FAILED'] },
            ...(options?.forceImmediate ? {} : { nextAttemptAt: { lte: new Date() } }),
            integration: {
              type: 'WEBHOOK',
              status: 'ACTIVE',
            },
          },
          include: {
            integration: true,
            outboxEvent: true,
          },
          orderBy: [{ subjectSeq: 'asc' }, { createdAt: 'asc' }],
          take: 100,
        });

        for (const delivery of candidates) {
          const maxAttempts = options?.maxAttemptsOverride ?? delivery.maxAttempts ?? 5;
          if (delivery.attempts >= maxAttempts) {
            if (delivery.status !== 'DEAD_LETTERED') {
              await this.consentPrisma.consentDelivery.update({
                where: { id: delivery.id },
                data: { status: 'DEAD_LETTERED' },
              });
            }
            continue;
          }

          // Strict per-subject ordering: do not deliver seq N+1 before seq <= N is ACKNOWLEDGED or DEAD_LETTERED
          if (delivery.subjectId && delivery.subjectSeq != null && delivery.subjectSeq > 1) {
            const blocker = await this.consentPrisma.consentDelivery.findFirst({
              where: {
                organizationId: orgId,
                integrationId: delivery.integrationId,
                subjectId: delivery.subjectId,
                subjectSeq: { lt: delivery.subjectSeq },
                status: { notIn: ['ACKNOWLEDGED', 'DEAD_LETTERED'] },
              },
              select: { id: true, subjectSeq: true, status: true },
            });
            if (blocker) {
              summary.skippedOrdering++;
              continue;
            }
          }

          if (!delivery.integration.endpointUrl) {
            continue;
          }

          const secret = decryptWebhookSecret(
            orgId,
            delivery.integration.signingSecretEncrypted,
          );
          const timestamp = Math.floor(Date.now() / 1000).toString();
          const rawBody = JSON.stringify(delivery.outboxEvent.payload);
          const signature = signWebhookPayload(secret, timestamp, rawBody);

          const nextAttemptCount = delivery.attempts + 1;
          try {
            const res = await this.ssrfHttpClient.postJson(
              delivery.integration.endpointUrl,
              rawBody,
              {
                headers: {
                  'X-Consent-Event-Id': delivery.outboxEventId,
                  'X-Consent-Timestamp': timestamp,
                  'X-Consent-Signature': signature,
                },
                timeoutMs: 8000,
              },
            );

            if (res.statusCode >= 200 && res.statusCode < 300) {
              await this.consentPrisma.consentDelivery.updateMany({
                where: { id: delivery.id, status: { in: ['PENDING', 'FAILED'] } },
                data: {
                  status: 'DELIVERED', // 2xx means RECEIVED only; never overwrite fast ACKNOWLEDGED
                  attempts: nextAttemptCount,
                  lastStatusCode: res.statusCode,
                  lastError: null,
                  deliveredAt: new Date(),
                },
              });
              summary.delivered++;
            } else {
              throw new Error(`HTTP ${res.statusCode}: ${res.body.toString('utf8', 0, 200)}`);
            }
          } catch (err: any) {
            const statusCodeMatch = String(err?.message || '').match(/HTTP (\d{3})/);
            const statusCode = statusCodeMatch ? Number(statusCodeMatch[1]) : null;
            const errMsg = String(err?.message || 'Webhook delivery failed').slice(0, 500);

            if (nextAttemptCount >= maxAttempts) {
              await this.consentPrisma.consentDelivery.updateMany({
                where: { id: delivery.id, status: { in: ['PENDING', 'FAILED'] } },
                data: {
                  status: 'DEAD_LETTERED',
                  attempts: nextAttemptCount,
                  lastStatusCode: statusCode,
                  lastError: errMsg,
                },
              });
              summary.deadLettered++;
            } else {
              const expMs = backoffBaseMs * Math.pow(2, nextAttemptCount - 1);
              const jitterMs = Math.floor(Math.random() * Math.max(1, Math.floor(expMs * 0.25)));
              await this.consentPrisma.consentDelivery.updateMany({
                where: { id: delivery.id, status: { in: ['PENDING', 'FAILED'] } },
                data: {
                  status: 'FAILED',
                  attempts: nextAttemptCount,
                  lastStatusCode: statusCode,
                  lastError: errMsg,
                  nextAttemptAt: new Date(Date.now() + expMs + jitterMs),
                },
              });
              summary.failed++;
            }
          }
        }
      });
    }

    return summary;
  }

  // ==========================================
  // 4. DELIVERIES VIEW, DETAIL & REPLAY
  // ==========================================

  async listDeliveries(
    organizationId: string,
    filter?: string,
    currentUser?: { userId?: string; role?: string },
  ) {
    const now = new Date();
    const baseWhere: any = { organizationId };

    if (filter === 'pending') {
      baseWhere.status = 'PENDING';
    } else if (filter === 'pending_action') {
      baseWhere.status = 'PENDING_ACTION';
    } else if (filter === 'my_actions') {
      baseWhere.status = 'PENDING_ACTION';
      const orConds: any[] = [];
      if (currentUser?.userId) {
        orConds.push({ assignedToUserId: currentUser.userId });
      }
      if (currentUser?.role) {
        orConds.push({ assignedToRole: String(currentUser.role).toUpperCase() });
      }
      // Admins also see unassigned manual items in their org
      if (currentUser?.role === Role.ADMIN || currentUser?.role === Role.MSSP_ADMIN) {
        orConds.push({ status: 'PENDING_ACTION' });
      }
      if (orConds.length > 0) {
        baseWhere.OR = orConds;
      }
    } else if (filter === 'delivered') {
      baseWhere.status = 'DELIVERED';
    } else if (filter === 'acknowledged') {
      baseWhere.status = 'ACKNOWLEDGED';
    } else if (filter === 'failed') {
      baseWhere.status = { in: ['FAILED', 'DEAD_LETTERED'] };
    } else if (filter === 'overdue') {
      baseWhere.slaDueAt = { lt: now };
      baseWhere.status = { not: 'ACKNOWLEDGED' };
    }

    const myActionsOr: any[] = [];
    if (currentUser?.userId) myActionsOr.push({ assignedToUserId: currentUser.userId });
    if (currentUser?.role) myActionsOr.push({ assignedToRole: String(currentUser.role).toUpperCase() });
    if (currentUser?.role === Role.ADMIN || currentUser?.role === Role.MSSP_ADMIN) {
      myActionsOr.push({ status: 'PENDING_ACTION' });
    }

    const [items, pending, pendingAction, myActions, delivered, acknowledged, failed, deadLettered, overdue] =
      await Promise.all([
        this.consentPrisma.consentDelivery.findMany({
          where: baseWhere,
          include: {
            integration: {
              select: {
                id: true,
                name: true,
                type: true,
                slaHours: true,
                assigneeUserId: true,
                assigneeRole: true,
              },
            },
            outboxEvent: {
              select: {
                id: true,
                cursor: true,
                eventType: true,
                subjectRef: true,
                subjectSeq: true,
                purposeCode: true,
                action: true,
                noticeVersion: true,
                occurredAt: true,
                payload: true,
              },
            },
            _count: { select: { acknowledgements: true } },
          },
          orderBy: [{ createdAt: 'desc' }],
          take: 100,
        }),
        this.consentPrisma.consentDelivery.count({ where: { organizationId, status: 'PENDING' } }),
        this.consentPrisma.consentDelivery.count({
          where: { organizationId, status: 'PENDING_ACTION' },
        }),
        myActionsOr.length > 0
          ? this.consentPrisma.consentDelivery.count({
              where: { organizationId, status: 'PENDING_ACTION', OR: myActionsOr },
            })
          : Promise.resolve(0),
        this.consentPrisma.consentDelivery.count({ where: { organizationId, status: 'DELIVERED' } }),
        this.consentPrisma.consentDelivery.count({ where: { organizationId, status: 'ACKNOWLEDGED' } }),
        this.consentPrisma.consentDelivery.count({ where: { organizationId, status: 'FAILED' } }),
        this.consentPrisma.consentDelivery.count({
          where: { organizationId, status: 'DEAD_LETTERED' },
        }),
        this.consentPrisma.consentDelivery.count({
          where: { organizationId, slaDueAt: { lt: now }, status: { not: 'ACKNOWLEDGED' } },
        }),
      ]);

    return {
      counts: {
        pending,
        pendingAction,
        myActions,
        delivered,
        acknowledged,
        failed: failed + deadLettered,
        deadLettered,
        overdue,
      },
      items,
    };
  }

  async recordManualAction(
    organizationId: string,
    actorId: string,
    deliveryId: string,
    dto: ManualDeliveryActionDto,
  ) {
    const delivery = await this.consentPrisma.consentDelivery.findFirst({
      where: { id: deliveryId, organizationId },
      include: { integration: true, outboxEvent: true },
    });
    if (!delivery) {
      throw new NotFoundException(`Consent delivery "${deliveryId}" not found.`);
    }
    if (delivery.integration.type !== 'MANUAL') {
      throw new BadRequestException('Manual action recording is only valid for MANUAL integrations.');
    }

    // Strict per-subject ordering: earlier seq must be ACKNOWLEDGED or DEAD_LETTERED first
    if (delivery.subjectId && delivery.subjectSeq != null && delivery.subjectSeq > 1) {
      const blocker = await this.consentPrisma.consentDelivery.findFirst({
        where: {
          organizationId,
          integrationId: delivery.integrationId,
          subjectId: delivery.subjectId,
          subjectSeq: { lt: delivery.subjectSeq },
          status: { notIn: ['ACKNOWLEDGED', 'DEAD_LETTERED'] },
        },
        select: { id: true, subjectSeq: true, status: true },
      });
      if (blocker) {
        throw new ConflictException(
          `Cannot complete seq ${delivery.subjectSeq} before earlier event seq ${blocker.subjectSeq} is acknowledged or dead-lettered (current status: ${blocker.status}).`,
        );
      }
    }

    const appliedAt = dto.appliedAt ? new Date(dto.appliedAt) : new Date();
    const nextStatus = dto.status === AckStatusDto.FAILED ? 'FAILED' : 'ACKNOWLEDGED';

    const receipt = await this.consentPrisma.$transaction(async (tx: any) => {
      const ack = await tx.consentAcknowledgement.create({
        data: {
          organizationId,
          deliveryId: delivery.id,
          integrationId: delivery.integrationId,
          outboxEventId: delivery.outboxEventId,
          status: dto.status,
          reason: dto.reason?.trim() || null,
          appliedAt,
        },
      });
      await tx.consentDelivery.update({
        where: { id: delivery.id },
        data: {
          ackStatus: dto.status,
          status: nextStatus,
          ...(nextStatus === 'ACKNOWLEDGED'
            ? { acknowledgedAt: new Date(), lastError: null }
            : { lastError: dto.reason?.trim() || 'Manual action marked FAILED' }),
        },
      });
      return ack;
    });

    await TenantContext.run({ organizationId }, async () => {
      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_MANUAL_ACTION_RECORDED',
        entityType: 'CONSENT_DELIVERY',
        entityId: delivery.id,
        metadata: {
          integrationId: delivery.integrationId,
          outboxEventId: delivery.outboxEventId,
          ackStatus: dto.status,
          nextStatus,
        },
      });
    });

    return {
      deliveryId: delivery.id,
      status: nextStatus,
      receipt,
    };
  }

  async getDeliveryDetail(organizationId: string, id: string) {
    const delivery = await this.consentPrisma.consentDelivery.findFirst({
      where: { id, organizationId },
      include: {
        integration: {
          select: { id: true, name: true, type: true, endpointUrl: true, slaHours: true, status: true },
        },
        outboxEvent: true,
        acknowledgements: { orderBy: { receivedAt: 'desc' } },
      },
    });
    if (!delivery) {
      throw new NotFoundException(`Consent delivery "${id}" not found.`);
    }
    return delivery;
  }

  async replayDelivery(organizationId: string, actorId: string, id: string) {
    const existing = await this.consentPrisma.consentDelivery.findFirst({
      where: { id, organizationId },
      include: { integration: true },
    });
    if (!existing) {
      throw new NotFoundException(`Consent delivery "${id}" not found.`);
    }

    await this.consentPrisma.consentDelivery.update({
      where: { id: existing.id },
      data: {
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        nextAttemptAt: new Date(),
      },
    });

    await TenantContext.run({ organizationId }, async () => {
      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_DELIVERY_REPLAYED',
        entityType: 'CONSENT_DELIVERY',
        entityId: existing.id,
        metadata: { outboxEventId: existing.outboxEventId, integrationId: existing.integrationId },
      });
    });

    if (existing.integration.type === 'WEBHOOK' && existing.integration.status === 'ACTIVE') {
      await this.dispatchPendingDeliveries(organizationId, { forceImmediate: true });
    }

    return this.getDeliveryDetail(organizationId, existing.id);
  }

  // ==========================================
  // 5. ACKNOWLEDGEMENT & PULL APIs (SECRET KEY)
  // ==========================================

  async acknowledgeEvent(
    organizationId: string,
    actorId: string,
    outboxEventId: string,
    dto: AckConsentEventDto,
  ) {
    const deliveries = await this.consentPrisma.consentDelivery.findMany({
      where: {
        organizationId,
        outboxEventId,
        ...(dto.integrationId ? { integrationId: dto.integrationId } : {}),
      },
    });

    if (deliveries.length === 0) {
      throw new NotFoundException(`Delivery for event "${outboxEventId}" not found.`);
    }
    if (deliveries.length > 1 && !dto.integrationId) {
      throw new BadRequestException(
        'Multiple integrations received this event; provide integrationId to acknowledge.',
      );
    }

    const delivery = deliveries[0];
    const appliedAt = dto.appliedAt ? new Date(dto.appliedAt) : new Date();

    const receipt = await this.consentPrisma.$transaction(async (tx: any) => {
      // Append-only acknowledgement receipt
      const ack = await tx.consentAcknowledgement.create({
        data: {
          organizationId,
          deliveryId: delivery.id,
          integrationId: delivery.integrationId,
          outboxEventId,
          status: dto.status,
          reason: dto.reason?.trim() || null,
          appliedAt,
        },
      });

      await tx.consentDelivery.update({
        where: { id: delivery.id },
        data: {
          ackStatus: dto.status,
          ...(dto.status === AckStatusDto.FAILED
            ? {
                status: 'FAILED',
                lastError: dto.reason?.trim() || 'Client acknowledgement reported FAILED',
              }
            : {
                status: 'ACKNOWLEDGED',
                acknowledgedAt: new Date(),
                lastError: null,
              }),
        },
      });

      return ack;
    });

    await TenantContext.run({ organizationId }, async () => {
      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'CONSENT_DELIVERY_ACKNOWLEDGED',
        entityType: 'CONSENT_DELIVERY',
        entityId: delivery.id,
        metadata: {
          outboxEventId,
          integrationId: delivery.integrationId,
          ackStatus: dto.status,
        },
      });
    });

    // If an integration uses WEBHOOK and seq N was just acknowledged, trigger any seq N+1 waiting in PENDING
    await this.dispatchPendingDeliveries(organizationId, { forceImmediate: true });

    return {
      receipt,
      deliveryId: delivery.id,
      status: dto.status === AckStatusDto.FAILED ? 'FAILED' : 'ACKNOWLEDGED',
    };
  }

  async pullChanges(organizationId: string, sinceCursor = 0, limit = 50) {
    const safeSince = Number.isFinite(sinceCursor) && sinceCursor >= 0 ? Math.floor(sinceCursor) : 0;
    const safeLimit = Math.min(100, Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 50));

    const rows = await this.consentPrisma.consentOutboxEvent.findMany({
      where: {
        organizationId,
        cursor: { gt: safeSince },
      },
      orderBy: { cursor: 'asc' },
      take: safeLimit + 1,
    });

    const hasMore = rows.length > safeLimit;
    const slice = hasMore ? rows.slice(0, safeLimit) : rows;
    const nextCursor = slice.length > 0 ? slice[slice.length - 1].cursor : safeSince;

    return {
      since: safeSince,
      nextCursor,
      hasMore,
      changes: slice.map((ev) => ({
        cursor: ev.cursor,
        ...(typeof ev.payload === 'object' && ev.payload ? (ev.payload as Record<string, any>) : {}),
      })),
    };
  }

  // ==========================================
  // 6. SLA MONITORING -> COMPLIANCE TASK & RISK ESCALATION
  // ==========================================

  @Cron('*/1 * * * *')
  async scheduledSlaEvaluation() {
    if (process.env.SCHEDULER_ENABLED === 'false') {
      return;
    }
    if (this.schedulerLock) {
      await this.schedulerLock.withLock(
        BigInt('80103002'),
        'ConsentSlaEvaluation',
        async () => this.evaluateSlaBreaches(),
      );
      return;
    }
    await this.evaluateSlaBreaches();
  }

  async evaluateSlaBreaches(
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
      const ctxInfo = await this.resolveOrgAdminAuthContext(orgId);
      if (!ctxInfo) continue;

      const overdueDeliveries = await TenantContext.run({ organizationId: orgId }, async () => {
        return this.consentPrisma.consentDelivery.findMany({
          where: {
            organizationId: orgId,
            eventType: 'consent.withdrawn',
            status: { not: 'ACKNOWLEDGED' },
            slaDueAt: { lte: now },
            OR: [{ slaTaskId: null }, { slaRiskId: null }],
          },
          include: { integration: true, outboxEvent: true },
          take: 100,
        });
      });

      for (const del of overdueDeliveries) {
        await TenantContext.run({ organizationId: orgId, userId: ctxInfo.authCtx.userId }, async () => {
          const slaHours = del.integration.slaHours || 24;
          const twoXSlaAt = new Date(
            new Date(del.outboxEvent.occurredAt).getTime() + 2 * slaHours * 3600_000,
          );

          // 1x SLA Breach -> Compliance Board Task + metadata AuditLogEntry
          if (!del.slaTaskId) {
            const reqAction =
              (del.outboxEvent?.payload as Record<string, any> | null)?.requiredAction ||
              'STOP_PROCESSING';
            const task = await this.complianceTasksService.create(ctxInfo.authCtx, {
              title: `Overdue consent withdrawal SLA: ${del.integration.name}`,
              description: `Consent withdrawal event ${del.outboxEventId} (${del.outboxEvent.purposeCode || 'CONSENT'}) for subject reference "${del.outboxEvent.subjectRef || del.subjectId}" was not ACKNOWLEDGED within ${slaHours}h SLA. Required action: ${reqAction}.`,
              owner: ctxInfo.ownerName,
              dueDate: new Date(now.getTime() + 86_400_000).toISOString(),
              status: TaskStatus.NOT_STARTED,
              cadence: ObligationCadence.ONE_OFF,
              category: 'CONSENT_WITHDRAWAL_SLA',
              obligationReference: `consent-sla:${del.id}`,
            });

            await this.consentPrisma.consentDelivery.update({
              where: { id: del.id },
              data: { slaTaskId: task.id },
            });

            await this.auditLogsService.log({
              organizationId: orgId,
              actorId: ctxInfo.authCtx.userId,
              action: 'CONSENT_WITHDRAWAL_SLA_BREACH',
              entityType: 'CONSENT_DELIVERY',
              entityId: del.id,
              metadata: {
                integrationId: del.integrationId,
                outboxEventId: del.outboxEventId,
                slaHours,
                taskId: task.id,
              },
            });
            tasksCreated++;
          }

          // 2x SLA Breach -> Open Risk via RisksService + metadata AuditLogEntry
          if (!del.slaRiskId && now >= twoXSlaAt) {
            const risk = await this.risksService.create(ctxInfo.authCtx, {
              title: `Consent withdrawal unacknowledged >2x SLA (${del.integration.name})`,
              description: `Downstream integration "${del.integration.name}" has failed to acknowledge withdrawal event ${del.outboxEventId} within ${2 * slaHours}h (2x SLA). Potential ongoing unauthorized processing.`,
              category: 'Privacy & Consent Compliance',
              likelihood: 4,
              impact: 4,
              owner: ctxInfo.ownerName,
              status: RiskStatus.OPEN,
              treatmentPlan: `Escalate to ${del.integration.name} owner, verify stop-processing, and record /v1/consent/events/${del.outboxEventId}/ack.`,
            });

            await this.consentPrisma.consentDelivery.update({
              where: { id: del.id },
              data: { slaRiskId: risk.id },
            });

            await this.auditLogsService.log({
              organizationId: orgId,
              actorId: ctxInfo.authCtx.userId,
              action: 'CONSENT_WITHDRAWAL_2X_SLA_RISK',
              entityType: 'Risk',
              entityId: risk.id,
              metadata: {
                integrationId: del.integrationId,
                outboxEventId: del.outboxEventId,
                slaHours,
                deliveryId: del.id,
              },
            });
            risksCreated++;
          }
        });
      }
    }

    return { tasksCreated, risksCreated };
  }
}
