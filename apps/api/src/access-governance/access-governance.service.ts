import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ApprovalEngineService } from '../approval/approval-engine.service';
import { ComplianceTasksService } from '../compliance-tasks/compliance-tasks.service';
import { RisksService } from '../risks/risks.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ConsentIntegrationsService } from '../consent/consent-integrations.service';
import {
  SchedulerLockService,
  SCHEDULER_LOCKS,
} from '../notifications/cron/scheduler-lock.service';
import { buildSimplePdf } from '../consent/consent-pdf.util';
import { TenantContext } from '../tenant/tenant.context';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import {
  DecisionAction,
  NotificationType,
  ObligationCadence,
  RiskStatus,
  Role,
  TaskStatus,
} from '@omnigrc/shared';

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const DISALLOWED_LEAVER_HEADERS = new Set([
  'email',
  'full_name',
  'fullname',
  'name',
  'phone',
  'mobile',
  'ssn',
  'aadhaar',
  'pan',
  'address',
  'dob',
]);

@Injectable()
export class AccessGovernanceService {
  private readonly logger = new Logger(AccessGovernanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly approvalEngineService: ApprovalEngineService,
    private readonly complianceTasksService: ComplianceTasksService,
    private readonly risksService: RisksService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly schedulerLock?: SchedulerLockService,
    @Optional() private readonly consentIntegrationsService?: ConsentIntegrationsService,
  ) {}

  private assertNotAuditor(role: string): void {
    if (role === Role.EXTERNAL_AUDITOR) {
      throw new ForbiddenException('Auditors have read-only access in Access Governance.');
    }
  }

  private assertManager(role: string): void {
    this.assertNotAuditor(role);
    if (
      ![Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST].includes(role as Role)
    ) {
      throw new ForbiddenException('Insufficient permissions for this Access Governance action.');
    }
  }

  private async emitEvent(params: {
    organizationId: string;
    eventType: 'access.granted' | 'access.revoked' | 'access.expired';
    entityRef: string;
    resourceName: string;
    requiredAction: string;
    metadata?: Record<string, unknown>;
  }) {
    if (!this.consentIntegrationsService) return;
    try {
      await this.consentIntegrationsService.enqueuePlatformEvent({
        organizationId: params.organizationId,
        eventType: params.eventType,
        entityRef: params.entityRef,
        resourceName: params.resourceName,
        requiredAction: params.requiredAction,
        metadata: params.metadata || {},
      });
    } catch (err: any) {
      this.logger.warn(`Access event emission warning (${params.eventType}): ${err?.message}`);
    }
  }

  // ==========================================
  // 1. OPTIONS & SUMMARY
  // ==========================================

  async getOptions(organizationId: string) {
    return TenantContext.run({ organizationId }, async () => {
      const [users, assets, registeredSystems, dataElements] = await Promise.all([
        this.prisma.user.findMany({
          where: { organizationId },
          select: { id: true, name: true, email: true, role: true },
          orderBy: { name: 'asc' },
        }),
        this.prisma.asset.findMany({
          where: { organizationId, deletedAt: null },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        this.prisma.registeredSystem.findMany({
          where: { organizationId, deletedAt: null },
          select: { id: true, name: true, type: true, environment: true },
          orderBy: { name: 'asc' },
        }),
        this.prisma.dataElement.findMany({
          where: { organizationId, deletedAt: null },
          select: { id: true, name: true, sensitivity: true },
          orderBy: { name: 'asc' },
        }),
      ]);
      return {
        users,
        assets,
        registeredSystems,
        dataElements,
        disclaimer:
          'OMNiGRC records, approves, and tracks access grants and revocations. It does not provision or deprovision accounts in external systems.',
      };
    });
  }

  // ==========================================
  // 2. ACCESS RESOURCES (J3)
  // ==========================================

  async listResources(organizationId: string) {
    return TenantContext.run({ organizationId }, async () => {
      const [resources, users] = await Promise.all([
        this.prisma.accessResource.findMany({
          where: { organizationId, deletedAt: null },
          orderBy: { name: 'asc' },
          include: {
            _count: { select: { grants: true, requests: true } },
            registeredSystem: { select: { id: true, name: true } },
          },
        }),
        this.prisma.user.findMany({
          where: { organizationId },
          select: { id: true, name: true, email: true },
        }),
      ]);
      const userMap = new Map(users.map((u) => [u.id, u.name || u.email]));
      return resources.map((r) => ({
        ...r,
        ownerName: userMap.get(r.ownerUserId) || r.ownerUserId,
      }));
    });
  }

  async createResource(
    organizationId: string,
    authCtx: ResourceAuthContext,
    dto: {
      name: string;
      type?: 'APP' | 'DATA' | 'GROUP';
      description?: string;
      ownerUserId?: string;
      assetId?: string;
      registeredSystemId?: string;
      elementId?: string;
      sensitivity?: 'PUBLIC' | 'INTERNAL' | 'CONFIDENTIAL' | 'RESTRICTED';
    },
  ) {
    this.assertManager(authCtx.role);
    if (!dto?.name?.trim()) {
      throw new BadRequestException('Resource name is required.');
    }
    const ownerUserId = dto.ownerUserId?.trim() || authCtx.userId;

    return TenantContext.run({ organizationId }, async () => {
      const owner = await this.prisma.user.findFirst({
        where: { id: ownerUserId, organizationId },
        select: { id: true },
      });
      if (!owner) {
        throw new BadRequestException(`Owner user "${ownerUserId}" not found in organization.`);
      }
      const created = await this.prisma.accessResource.create({
        data: {
          organizationId,
          name: dto.name.trim(),
          type: (dto.type || 'APP') as any,
          description: dto.description?.trim() || null,
          ownerUserId,
          assetId: dto.assetId || null,
          registeredSystemId: dto.registeredSystemId || null,
          elementId: dto.elementId || null,
          sensitivity: (dto.sensitivity || 'INTERNAL') as any,
        },
      });
      await this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: 'ACCESS_RESOURCE_CREATED',
        entityType: 'ACCESS_RESOURCE',
        entityId: created.id,
        metadata: { name: created.name, type: created.type, ownerUserId, sensitivity: created.sensitivity },
      });
      return created;
    });
  }

  async deleteResource(organizationId: string, authCtx: ResourceAuthContext, id: string) {
    this.assertManager(authCtx.role);
    return TenantContext.run({ organizationId }, async () => {
      const existing = await this.prisma.accessResource.findFirst({
        where: { id, organizationId, deletedAt: null },
      });
      if (!existing) throw new NotFoundException(`Access resource "${id}" not found.`);
      await this.prisma.accessResource.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      await this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: 'ACCESS_RESOURCE_DELETED',
        entityType: 'ACCESS_RESOURCE',
        entityId: id,
        metadata: { name: existing.name },
      });
      return { deleted: true, id };
    });
  }

  // ==========================================
  // 3. ACCESS REQUESTS & APPROVALS (J3 + SoD)
  // ==========================================

  async listRequests(organizationId: string, filter?: { mineOnly?: boolean; userId?: string }) {
    return TenantContext.run({ organizationId }, async () => {
      const where: any = { organizationId };
      if (filter?.mineOnly && filter.userId) {
        where.requesterUserId = filter.userId;
      }
      const [rows, users] = await Promise.all([
        this.prisma.accessRequest.findMany({
          where,
          include: {
            resource: { select: { id: true, name: true, type: true, ownerUserId: true, sensitivity: true } },
            grant: { select: { id: true, status: true, expiresAt: true } },
          },
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.user.findMany({
          where: { organizationId },
          select: { id: true, name: true, email: true },
        }),
      ]);
      const userMap = new Map(users.map((u) => [u.id, u.name || u.email]));
      return rows.map((r) => ({
        ...r,
        requesterName: userMap.get(r.requesterUserId) || r.requesterUserId,
        ownerName: userMap.get(r.resource.ownerUserId) || r.resource.ownerUserId,
        approverName: r.approverUserId ? userMap.get(r.approverUserId) || r.approverUserId : null,
      }));
    });
  }

  async createRequest(
    organizationId: string,
    authCtx: ResourceAuthContext,
    dto: {
      resourceId: string;
      justification: string;
      isPermanent?: boolean;
      startsAt?: string;
      endsAt?: string;
    },
  ) {
    this.assertNotAuditor(authCtx.role);
    if (!dto?.justification?.trim()) {
      throw new BadRequestException('Justification is required.');
    }
    const isPermanent = Boolean(dto.isPermanent);
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : new Date();
    const endsAt = isPermanent ? null : dto.endsAt ? new Date(dto.endsAt) : null;
    if (!isPermanent && !endsAt) {
      throw new BadRequestException('Time-bound (just-in-time) requests require endsAt.');
    }
    if (endsAt && endsAt.getTime() <= startsAt.getTime()) {
      throw new BadRequestException('endsAt must be after startsAt.');
    }

    return TenantContext.run({ organizationId }, async () => {
      const resource = await this.prisma.accessResource.findFirst({
        where: { id: dto.resourceId, organizationId, deletedAt: null },
      });
      if (!resource) {
        throw new NotFoundException(`Access resource "${dto.resourceId}" not found.`);
      }

      const reqRow = await this.prisma.accessRequest.create({
        data: {
          organizationId,
          resourceId: resource.id,
          requesterUserId: authCtx.userId,
          justification: dto.justification.trim(),
          isPermanent,
          startsAt,
          endsAt,
          status: 'PENDING' as any,
        },
      });

      const approval = await this.approvalEngineService.createApprovalInstance(
        organizationId,
        authCtx.userId,
        {
          title: `Access Request: ${resource.name} (${isPermanent ? 'Permanent' : 'JIT'})`,
          description: dto.justification.trim(),
          resourceType: 'ACCESS_REQUEST',
          resourceId: reqRow.id,
          dueDays: 3,
        },
      );

      const updated = await this.prisma.accessRequest.update({
        where: { id: reqRow.id },
        data: { approvalInstanceId: approval.id },
      });

      await this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: 'ACCESS_REQUEST_CREATED',
        entityType: 'ACCESS_REQUEST',
        entityId: updated.id,
        metadata: {
          resourceId: resource.id,
          resourceName: resource.name,
          isPermanent,
          startsAt: startsAt.toISOString(),
          endsAt: endsAt?.toISOString() || null,
          approvalInstanceId: approval.id,
        },
      });

      return updated;
    });
  }

  async decideRequest(
    organizationId: string,
    authCtx: ResourceAuthContext,
    requestId: string,
    dto: { action: 'APPROVE' | 'REJECT'; comment?: string; adminOverride?: boolean },
  ) {
    this.assertNotAuditor(authCtx.role);
    return TenantContext.run({ organizationId }, async () => {
      const accessReq = await this.prisma.accessRequest.findFirst({
        where: { id: requestId, organizationId },
        include: { resource: true },
      });
      if (!accessReq) {
        throw new NotFoundException(`Access request "${requestId}" not found.`);
      }
      if (accessReq.status !== 'PENDING') {
        throw new BadRequestException(`Access request is already ${accessReq.status}.`);
      }

      // Strict Separation of Duties: requester cannot approve own request
      if (accessReq.requesterUserId === authCtx.userId) {
        throw new ForbiddenException(
          'Separation of Duties violation: requester cannot approve or decide their own access request.',
        );
      }

      const isOwner = accessReq.resource.ownerUserId === authCtx.userId;
      const isAdmin = authCtx.role === Role.ADMIN || authCtx.role === Role.MSSP_ADMIN;
      if (!isOwner && !isAdmin) {
        throw new ForbiddenException(
          'Only the resource owner (or ADMIN via audited override) may decide this request.',
        );
      }

      const isAdminOverride = !isOwner && isAdmin;
      if (isAdminOverride && (!dto.comment || dto.comment.trim().length < 5)) {
        throw new BadRequestException(
          'ADMIN override requires an explicit audit reason (at least 5 characters).',
        );
      }

      if (accessReq.approvalInstanceId) {
        await this.approvalEngineService.makeDecision(
          organizationId,
          authCtx.userId,
          {
            userId: authCtx.userId,
            role: authCtx.role as Role,
            departmentIds: [],
            projectIds: [],
          },
          accessReq.approvalInstanceId,
          {
            action:
              dto.action === 'APPROVE' ? DecisionAction.APPROVE : DecisionAction.REJECT,
            comment:
              dto.comment?.trim() ||
              (isAdminOverride ? 'ADMIN override approval' : `${dto.action} by resource owner`),
          },
        );
      }

      const updatedReq = await this.prisma.accessRequest.update({
        where: { id: accessReq.id },
        data: {
          status: (dto.action === 'APPROVE' ? 'APPROVED' : 'REJECTED') as any,
          approverUserId: authCtx.userId,
          adminOverride: isAdminOverride,
          decisionNote: dto.comment?.trim() || null,
          decidedAt: new Date(),
        },
      });

      let grant: any = null;
      if (dto.action === 'APPROVE') {
        grant = await this.prisma.accessGrant.upsert({
          where: { requestId: accessReq.id },
          update: {},
          create: {
            organizationId,
            resourceId: accessReq.resourceId,
            requestId: accessReq.id,
            userId: accessReq.requesterUserId,
            status: 'ACTIVE' as any,
            startsAt: accessReq.startsAt,
            expiresAt: accessReq.isPermanent ? null : accessReq.endsAt,
          },
        });

        await this.emitEvent({
          organizationId,
          eventType: 'access.granted',
          entityRef: grant.id,
          resourceName: accessReq.resource.name,
          requiredAction: 'PROVISION_ACCESS_MANUAL',
          metadata: {
            grantId: grant.id,
            resourceId: accessReq.resourceId,
            userId: accessReq.requesterUserId,
            expiresAt: grant.expiresAt?.toISOString() || null,
            adminOverride: isAdminOverride,
          },
        });
      }

      await this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: isAdminOverride ? 'ACCESS_REQUEST_ADMIN_OVERRIDE' : `ACCESS_REQUEST_${dto.action}D`,
        entityType: 'ACCESS_REQUEST',
        entityId: accessReq.id,
        metadata: {
          resourceId: accessReq.resourceId,
          requesterUserId: accessReq.requesterUserId,
          grantId: grant?.id || null,
          adminOverride: isAdminOverride,
          note: dto.comment?.trim() || null,
        },
      });

      return { request: updatedReq, grant };
    });
  }

  // ==========================================
  // 4. GRANTS, REVOKE & EXPIRY SCHEDULER (J3)
  // ==========================================

  async listGrants(organizationId: string, filters?: { status?: string; userId?: string }) {
    return TenantContext.run({ organizationId }, async () => {
      const where: any = { organizationId };
      if (filters?.status) where.status = filters.status.toUpperCase();
      if (filters?.userId) where.userId = filters.userId;

      const [grants, users] = await Promise.all([
        this.prisma.accessGrant.findMany({
          where,
          include: {
            resource: { select: { id: true, name: true, type: true, ownerUserId: true, sensitivity: true } },
          },
          orderBy: { grantedAt: 'desc' },
        }),
        this.prisma.user.findMany({
          where: { organizationId },
          select: { id: true, name: true, email: true },
        }),
      ]);
      const userMap = new Map(users.map((u) => [u.id, u.name || u.email]));
      return grants.map((g) => ({
        ...g,
        userName: userMap.get(g.userId) || g.userId,
        ownerName: userMap.get(g.resource.ownerUserId) || g.resource.ownerUserId,
      }));
    });
  }

  async revokeGrant(
    organizationId: string,
    authCtx: ResourceAuthContext,
    grantId: string,
    reason?: string,
  ) {
    this.assertNotAuditor(authCtx.role);
    return TenantContext.run({ organizationId }, async () => {
      const grant = await this.prisma.accessGrant.findFirst({
        where: { id: grantId, organizationId },
        include: { resource: true },
      });
      if (!grant) throw new NotFoundException(`Access grant "${grantId}" not found.`);
      if (grant.status !== 'ACTIVE') {
        return grant;
      }

      const isOwner = grant.resource.ownerUserId === authCtx.userId;
      const isManager = [Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST].includes(
        authCtx.role as Role,
      );
      if (!isOwner && !isManager) {
        throw new ForbiddenException('Only resource owner, ADMIN, or ANALYST may revoke grants.');
      }

      const updated = await this.prisma.accessGrant.update({
        where: { id: grant.id },
        data: {
          status: 'REVOKED' as any,
          revokedAt: new Date(),
          revokedById: authCtx.userId,
          revokeReason: reason?.trim() || 'Manual revocation',
        },
      });

      await this.emitEvent({
        organizationId,
        eventType: 'access.revoked',
        entityRef: updated.id,
        resourceName: grant.resource.name,
        requiredAction: 'REVOKE_ACCESS_MANUAL',
        metadata: {
          grantId: updated.id,
          resourceId: grant.resourceId,
          userId: grant.userId,
          reason: updated.revokeReason,
        },
      });

      await this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: 'ACCESS_GRANT_REVOKED',
        entityType: 'ACCESS_GRANT',
        entityId: updated.id,
        metadata: { resourceId: grant.resourceId, userId: grant.userId, reason: updated.revokeReason },
      });

      return updated;
    });
  }

  @Cron('0 3 * * *')
  async scheduledExpiryEvaluation() {
    if (process.env.SCHEDULER_ENABLED === 'false') return;
    const run = async () => this.evaluateAccessExpiries();
    if (this.schedulerLock) {
      await this.schedulerLock.withLock(
        SCHEDULER_LOCKS.ACCESS_EXPIRY_EVALUATION,
        'ACCESS_EXPIRY_EVALUATION',
        run,
      );
    } else {
      await run();
    }
  }

  async evaluateAccessExpiries(organizationId?: string) {
    const now = new Date();
    const reminderCutoff = new Date(now.getTime() + 3 * 86_400_000);
    let remindersSent = 0;
    let expiredCount = 0;

    await TenantContext.run(
      organizationId ? { organizationId } : { isSystemContext: true },
      async () => {
        const whereBase: any = {
          status: 'ACTIVE',
          expiresAt: { not: null },
          ...(organizationId ? { organizationId } : {}),
        };

        // 1. Expiry reminders (within 3 days, not yet sent)
        const soonGrants = await this.prisma.accessGrant.findMany({
          where: {
            ...whereBase,
            expiresAt: { gt: now, lte: reminderCutoff },
            reminderSentAt: null,
          },
          include: { resource: { select: { name: true, ownerUserId: true } } },
        });
        for (const g of soonGrants) {
          await this.prisma.accessGrant.update({
            where: { id: g.id },
            data: { reminderSentAt: now },
          });
          if (this.notificationsService) {
            await this.notificationsService
              .notify({
                organizationId: g.organizationId,
                userId: g.userId,
                type: NotificationType.DUE_DATE_REMINDER,
                message: `Access grant for "${g.resource.name}" expires on ${g.expiresAt?.toISOString()}.`,
                entityType: 'ACCESS_GRANT',
                entityId: g.id,
              })
              .catch(() => {});
          }
          remindersSent++;
        }

        // 2. Expired grants (idempotent via status='ACTIVE' & expiredEmittedAt=null)
        const overdueGrants = await this.prisma.accessGrant.findMany({
          where: {
            ...whereBase,
            expiresAt: { lte: now },
            expiredEmittedAt: null,
          },
          include: { resource: { select: { name: true } } },
        });

        for (const g of overdueGrants) {
          await this.prisma.accessGrant.update({
            where: { id: g.id },
            data: {
              status: 'EXPIRED' as any,
              expiredEmittedAt: now,
            },
          });

          await this.emitEvent({
            organizationId: g.organizationId,
            eventType: 'access.expired',
            entityRef: g.id,
            resourceName: g.resource.name,
            requiredAction: 'REVOKE_EXPIRED_ACCESS_MANUAL',
            metadata: {
              grantId: g.id,
              resourceId: g.resourceId,
              userId: g.userId,
              expiresAt: g.expiresAt?.toISOString() || null,
            },
          });

          await this.auditLogsService.log({
            organizationId: g.organizationId,
            actorId: 'SYSTEM_SCHEDULER',
            action: 'ACCESS_GRANT_EXPIRED',
            entityType: 'ACCESS_GRANT',
            entityId: g.id,
            metadata: { resourceId: g.resourceId, userId: g.userId },
          });
          expiredCount++;
        }
      },
    );

    return { remindersSent, expiredCount };
  }

  // ==========================================
  // 5. CERTIFICATION CAMPAIGNS (J4)
  // ==========================================

  async listCampaigns(organizationId: string) {
    return TenantContext.run({ organizationId }, async () => {
      const [campaigns, users] = await Promise.all([
        this.prisma.accessCertificationCampaign.findMany({
          where: { organizationId },
          include: {
            resource: { select: { id: true, name: true } },
            items: {
              include: {
                grant: {
                  include: {
                    resource: { select: { id: true, name: true, sensitivity: true } },
                  },
                },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.user.findMany({
          where: { organizationId },
          select: { id: true, name: true, email: true },
        }),
      ]);
      const userMap = new Map(users.map((u) => [u.id, u.name || u.email]));
      return campaigns.map((c) => ({
        ...c,
        items: c.items.map((it) => ({
          ...it,
          ownerName: userMap.get(it.ownerUserId) || it.ownerUserId,
          granteeName: userMap.get(it.grant.userId) || it.grant.userId,
        })),
      }));
    });
  }

  async createCampaign(
    organizationId: string,
    authCtx: ResourceAuthContext,
    dto: {
      name: string;
      cadence?: 'MONTHLY' | 'QUARTERLY' | 'ANNUAL';
      resourceId?: string;
      ownerUserId?: string;
      dueDays?: number;
      dueAt?: string;
    },
  ) {
    this.assertManager(authCtx.role);
    if (!dto?.name?.trim()) {
      throw new BadRequestException('Campaign name is required.');
    }
    const cadence = dto.cadence || 'QUARTERLY';
    const defaultDays = cadence === 'MONTHLY' ? 30 : cadence === 'ANNUAL' ? 365 : 90;
    const dueAt = dto.dueAt
      ? new Date(dto.dueAt)
      : new Date(Date.now() + (dto.dueDays || defaultDays) * 86_400_000);

    return TenantContext.run({ organizationId }, async () => {
      const grantWhere: any = { organizationId, status: 'ACTIVE' };
      if (dto.resourceId) grantWhere.resourceId = dto.resourceId;
      if (dto.ownerUserId) grantWhere.resource = { ownerUserId: dto.ownerUserId };

      const activeGrants = await this.prisma.accessGrant.findMany({
        where: grantWhere,
        include: { resource: { select: { id: true, ownerUserId: true } } },
      });

      const campaign = await this.prisma.accessCertificationCampaign.create({
        data: {
          organizationId,
          name: dto.name.trim(),
          cadence: cadence as any,
          resourceId: dto.resourceId || null,
          ownerUserId: dto.ownerUserId || null,
          dueAt,
          status: 'OPEN' as any,
          createdById: authCtx.userId,
        },
      });

      const items: any[] = [];
      for (const g of activeGrants) {
        const it = await this.prisma.accessCertificationItem.create({
          data: {
            organizationId,
            campaignId: campaign.id,
            grantId: g.id,
            ownerUserId: g.resource.ownerUserId,
            decision: 'PENDING' as any,
            slaDueAt: dueAt,
          },
        });
        items.push(it);
      }

      await this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: 'ACCESS_CAMPAIGN_CREATED',
        entityType: 'ACCESS_CAMPAIGN',
        entityId: campaign.id,
        metadata: { name: campaign.name, cadence, itemCount: items.length, dueAt: dueAt.toISOString() },
      });

      return { ...campaign, items };
    });
  }

  async decideCampaignItem(
    organizationId: string,
    authCtx: ResourceAuthContext,
    campaignId: string,
    itemId: string,
    dto: { decision: 'CERTIFY' | 'REVOKE'; note: string },
  ) {
    this.assertNotAuditor(authCtx.role);
    if (!dto?.note?.trim()) {
      throw new BadRequestException('A decision note is required when certifying or revoking.');
    }

    return TenantContext.run({ organizationId }, async () => {
      const item = await this.prisma.accessCertificationItem.findFirst({
        where: { id: itemId, campaignId, organizationId },
        include: { grant: { include: { resource: true } } },
      });
      if (!item) throw new NotFoundException(`Certification item "${itemId}" not found.`);

      const isOwner = item.ownerUserId === authCtx.userId;
      const isAdmin = authCtx.role === Role.ADMIN || authCtx.role === Role.MSSP_ADMIN;
      if (!isOwner && !isAdmin) {
        throw new ForbiddenException('Only the resource owner (or ADMIN) can decide this review item.');
      }

      const updated = await this.prisma.accessCertificationItem.update({
        where: { id: item.id },
        data: {
          decision: dto.decision as any,
          note: dto.note.trim(),
          decidedById: authCtx.userId,
          decidedAt: new Date(),
        },
      });

      if (dto.decision === 'REVOKE' && item.grant.status === 'ACTIVE') {
        await this.revokeGrant(
          organizationId,
          authCtx,
          item.grantId,
          `Revoked in certification campaign: ${dto.note.trim()}`,
        );
      }

      const remaining = await this.prisma.accessCertificationItem.count({
        where: { organizationId, campaignId, decision: 'PENDING' },
      });
      if (remaining === 0) {
        await this.prisma.accessCertificationCampaign.update({
          where: { id: campaignId },
          data: { status: 'CLOSED' as any, closedAt: new Date() },
        });
      }

      await this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: `ACCESS_CERTIFICATION_${dto.decision}`,
        entityType: 'ACCESS_CERTIFICATION_ITEM',
        entityId: item.id,
        metadata: { campaignId, grantId: item.grantId, decision: dto.decision },
      });

      return updated;
    });
  }

  @Cron('0 */6 * * *')
  async scheduledCampaignSlaCheck() {
    if (process.env.SCHEDULER_ENABLED === 'false') return;
    const run = async () => this.evaluateCampaignSlaEscalations();
    if (this.schedulerLock) {
      await this.schedulerLock.withLock(
        SCHEDULER_LOCKS.ACCESS_CAMPAIGN_SLA_EVALUATION,
        'ACCESS_CAMPAIGN_SLA_EVALUATION',
        run,
      );
    } else {
      await run();
    }
  }

  async evaluateCampaignSlaEscalations(organizationId?: string) {
    const now = Date.now();
    let tasksCreated = 0;
    let risksCreated = 0;

    await TenantContext.run(
      organizationId ? { organizationId } : { isSystemContext: true },
      async () => {
        const items = await this.prisma.accessCertificationItem.findMany({
          where: {
            decision: 'PENDING',
            ...(organizationId ? { organizationId } : {}),
          },
          include: {
            campaign: { select: { name: true, createdAt: true } },
            grant: { include: { resource: { select: { name: true } } } },
          },
        });

        for (const item of items) {
          const slaMs = Math.max(
            60_000,
            item.slaDueAt.getTime() - item.campaign.createdAt.getTime(),
          );
          const overdue1x = now >= item.slaDueAt.getTime();
          const overdue2x = now >= item.slaDueAt.getTime() + slaMs;

          if (overdue1x && !item.slaTaskId) {
            const task = await this.complianceTasksService.create(
              { userId: item.ownerUserId, organizationId: item.organizationId, role: Role.ADMIN },
              {
                title: `Overdue Access Certification: ${item.grant.resource.name}`,
                description: `Campaign "${item.campaign.name}" item ${item.id} passed due date ${item.slaDueAt.toISOString()}.`,
                owner: item.ownerUserId,
                dueDate: new Date(now + 2 * 86_400_000).toISOString(),
                status: TaskStatus.NOT_STARTED,
                cadence: ObligationCadence.ONE_OFF,
                category: 'ACCESS_CERTIFICATION_SLA',
                obligationReference: `access-cert:${item.id}`,
              },
            );
            await this.prisma.accessCertificationItem.update({
              where: { id: item.id },
              data: { slaTaskId: task.id },
            });
            tasksCreated++;
          }

          if (overdue2x && !item.slaRiskId) {
            const risk = await this.risksService.create(
              { userId: item.ownerUserId, organizationId: item.organizationId, role: Role.ADMIN },
              {
                title: `2x Overdue Access Certification: ${item.grant.resource.name}`,
                description: `Certification item ${item.id} in campaign "${item.campaign.name}" exceeded 2x SLA window.`,
                category: 'Access Governance',
                likelihood: 4,
                impact: 4,
                status: RiskStatus.OPEN,
                owner: item.ownerUserId,
              },
            );
            await this.prisma.accessCertificationItem.update({
              where: { id: item.id },
              data: { slaRiskId: risk.id },
            });
            risksCreated++;
          }
        }
      },
    );

    return { tasksCreated, risksCreated };
  }

  async exportCampaignReport(
    organizationId: string,
    campaignId: string,
    format: 'csv' | 'pdf',
  ) {
    const campaigns = await this.listCampaigns(organizationId);
    const campaign = campaigns.find((c) => c.id === campaignId);
    if (!campaign) {
      throw new NotFoundException(`Certification campaign "${campaignId}" not found.`);
    }

    if (format === 'csv') {
      const lines = [
        'itemId,resourceName,grantee,owner,decision,note,decidedAt,slaDueAt,slaTaskId,slaRiskId',
        ...campaign.items.map((it) =>
          [
            it.id,
            it.grant.resource.name,
            it.granteeName,
            it.ownerName,
            it.decision,
            it.note || '',
            it.decidedAt ? new Date(it.decidedAt).toISOString() : '',
            new Date(it.slaDueAt).toISOString(),
            it.slaTaskId || '',
            it.slaRiskId || '',
          ]
            .map(csvCell)
            .join(','),
        ),
      ];
      return {
        filename: `access-campaign-${campaign.id.slice(0, 8)}.csv`,
        contentType: 'text/csv; charset=utf-8',
        buffer: Buffer.from(lines.join('\n'), 'utf8'),
      };
    }

    const pdfLines = [
      `Campaign: ${campaign.name} (${campaign.cadence})`,
      `Status: ${campaign.status} | Due: ${new Date(campaign.dueAt).toISOString()}`,
      `Total Items: ${campaign.items.length}`,
      'Note: OMNiGRC records owner certifications and revocations; it does not modify external accounts.',
      '---',
      ...campaign.items.map(
        (it) =>
          `[${it.decision}] ${it.grant.resource.name} | Grantee: ${it.granteeName} | Owner: ${it.ownerName} | Note: ${it.note || '-'}`,
      ),
    ];
    return {
      filename: `access-campaign-${campaign.id.slice(0, 8)}.pdf`,
      contentType: 'application/pdf',
      buffer: buildSimplePdf(`Access Certification Report`, pdfLines),
    };
  }

  // ==========================================
  // 6. LEAVERS IMPORT (J5)
  // ==========================================

  async listLeavers(organizationId: string) {
    return TenantContext.run({ organizationId }, () =>
      this.prisma.accessLeaver.findMany({
        where: { organizationId },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }

  async importLeavers(
    organizationId: string,
    authCtx: ResourceAuthContext,
    body: { csv?: string; rows?: Array<{ userId?: string; emailHash?: string; leaveDate: string }> },
  ) {
    this.assertManager(authCtx.role);
    let parsedRows: Array<{ userId?: string; emailHash?: string; leaveDate: string }> = [];

    if (body?.csv && body.csv.trim()) {
      const lines = body.csv
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length < 2) {
        throw new BadRequestException('CSV must contain a header row and at least one leaver row.');
      }
      const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
      for (const h of headers) {
        if (DISALLOWED_LEAVER_HEADERS.has(h)) {
          throw new BadRequestException(
            `Disallowed personal-data column "${h}". Use only userId, emailHash, leaveDate.`,
          );
        }
      }
      const idxUserId = headers.indexOf('userid');
      const idxHash = headers.indexOf('emailhash');
      const idxDate = headers.indexOf('leavedate');
      if (idxDate === -1 || (idxUserId === -1 && idxHash === -1)) {
        throw new BadRequestException('CSV requires leaveDate and at least one of userId or emailHash.');
      }
      for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(',').map((c) => c.trim());
        parsedRows.push({
          userId: idxUserId >= 0 ? cols[idxUserId] || undefined : undefined,
          emailHash: idxHash >= 0 ? cols[idxHash] || undefined : undefined,
          leaveDate: cols[idxDate] || '',
        });
      }
    } else if (Array.isArray(body?.rows)) {
      parsedRows = body.rows;
    }

    if (parsedRows.length === 0) {
      throw new BadRequestException('Provide at least one leaver row (csv or rows).');
    }

    return TenantContext.run({ organizationId }, async () => {
      const orgUsers = await this.prisma.user.findMany({
        where: { organizationId },
        select: { id: true, email: true },
      });
      const userIdByEmailHash = new Map<string, string>();
      for (const u of orgUsers) {
        const hash = crypto
          .createHash('sha256')
          .update(u.email.trim().toLowerCase())
          .digest('hex');
        userIdByEmailHash.set(hash, u.id);
      }

      const created: any[] = [];
      for (const row of parsedRows) {
        if ((row as any).email) {
          throw new BadRequestException('Raw email is rejected. Provide userId or SHA-256 emailHash only.');
        }
        const rawDate = new Date(row.leaveDate);
        if (!Number.isFinite(rawDate.getTime())) {
          throw new BadRequestException(`Invalid leaveDate "${row.leaveDate}".`);
        }
        const resolvedUserId =
          row.userId?.trim() ||
          (row.emailHash ? userIdByEmailHash.get(row.emailHash.trim().toLowerCase()) : undefined);
        const leaverRow = await this.prisma.accessLeaver.create({
          data: {
            organizationId,
            userId: resolvedUserId || row.userId?.trim() || null,
            emailHash: row.emailHash?.trim().toLowerCase() || null,
            leaveDate: rawDate,
            importedById: authCtx.userId,
          },
        });

        const flaggedGrantIds: string[] = [];
        const createdTaskIds: string[] = [];
        if (resolvedUserId) {
          const activeGrants = await this.prisma.accessGrant.findMany({
            where: { organizationId, userId: resolvedUserId, status: 'ACTIVE' },
            include: { resource: { select: { id: true, name: true, ownerUserId: true } } },
          });
          for (const g of activeGrants) {
            await this.prisma.accessGrant.update({
              where: { id: g.id },
              data: { leaverFlaggedAt: new Date(), leaverId: leaverRow.id },
            });
            flaggedGrantIds.push(g.id);

            const task = await this.complianceTasksService.create(authCtx, {
              title: `Leaver Revocation Required: ${g.resource.name}`,
              description: `User ${resolvedUserId} marked as leaving on ${rawDate.toISOString().slice(0, 10)}. Confirm manual revocation for grant ${g.id}.`,
              owner: g.resource.ownerUserId,
              dueDate: rawDate.toISOString(),
              status: TaskStatus.NOT_STARTED,
              cadence: ObligationCadence.ONE_OFF,
              category: 'ACCESS_LEAVER_REVOCATION',
              obligationReference: `leaver:${leaverRow.id}:${g.id}`,
            });
            createdTaskIds.push(task.id);
          }
        }

        const updatedLeaver = await this.prisma.accessLeaver.update({
          where: { id: leaverRow.id },
          data: { flaggedGrantIds, createdTaskIds },
        });
        created.push(updatedLeaver);
      }

      await this.auditLogsService.log({
        organizationId,
        actorId: authCtx.userId,
        action: 'ACCESS_LEAVERS_IMPORTED',
        entityType: 'ACCESS_LEAVER',
        entityId: organizationId,
        metadata: {
          count: created.length,
          flaggedGrantsTotal: created.reduce((acc, c) => acc + c.flaggedGrantIds.length, 0),
        },
      });

      return { imported: created.length, items: created };
    });
  }
}
