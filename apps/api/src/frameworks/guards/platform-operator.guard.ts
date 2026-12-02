import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Logger,
  Optional,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@omnigrc/shared';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { PrismaService } from '../../prisma/prisma.service';
import { TenantContext } from '../../tenant/tenant.context';

@Injectable()
export class PlatformOperatorGuard implements CanActivate {
  private readonly logger = new Logger(PlatformOperatorGuard.name);

  constructor(
    @Optional() private readonly auditLogsService?: AuditLogsService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly jwtService?: JwtService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();

    // 1. Resolve any tenant identity from request.user, TenantContext, or Bearer JWT
    let user = request.user;
    if (!user && request.headers?.authorization?.startsWith('Bearer ') && this.jwtService) {
      const token = request.headers.authorization.substring(7);
      try {
        const payload = this.jwtService.verify(token, {
          secret: process.env.JWT_SECRET || 'omnigrc-dev-secret-key-change-in-prod',
        }) as any;
        if (payload && typeof payload === 'object') {
          user = {
            id: payload.sub,
            userId: payload.sub,
            organizationId: payload.organizationId,
            role: payload.role,
          };
        }
      } catch {
        // Invalid or expired bearer token: handled by denial below
      }
    }

    const userRole = user?.role || TenantContext.getRole();
    const isTenantRole = Boolean(userRole && Object.values(Role).includes(userRole as Role));

    const providedSecret = request.headers?.['x-control-plane-secret'];
    const isProduction = process.env.NODE_ENV === 'production';
    const configuredSecret =
      process.env.CONTROL_PLANE_PROVISIONING_SECRET ||
      process.env.CONTROL_PLANE_M2M_SECRET ||
      (isProduction ? undefined : 'omnigrc-dev-control-plane-secret-change-in-prod');

    const hasValidM2MSecret = Boolean(
      configuredSecret && typeof providedSecret === 'string' && providedSecret === configuredSecret,
    );

    if (isTenantRole || !hasValidM2MSecret) {
      await this.writeDeniedAuditLog(request, user, userRole);

      this.logger.warn(
        `SECURITY: Blocked non-operator framework library mutation on "${request.url || ''}" (role=${userRole || 'NONE'})`,
      );
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        message:
          'Platform operator privileges required. Tenant roles are not permitted to modify global framework library definitions.',
        code: 'PLATFORM_OPERATOR_REQUIRED',
      });
    }

    request.platformOperator = {
      operatorId: String(request.headers?.['x-operator-id'] || 'PLATFORM_OPERATOR'),
      operatorRole: String(request.headers?.['x-operator-role'] || 'PLATFORM_OPERATOR'),
      organizationId: request.headers?.['x-organization-id']
        ? String(request.headers['x-organization-id'])
        : null,
    };

    return true;
  }

  private async writeDeniedAuditLog(request: any, user: any, userRole?: string): Promise<void> {
    if (!this.auditLogsService) return;

    try {
      let organizationId: string | undefined =
        user?.organizationId ||
        TenantContext.getOrganizationId() ||
        (request.headers?.['x-organization-id']
          ? String(request.headers['x-organization-id'])
          : undefined);

      if (!organizationId && this.prisma) {
        const fallbackOrg = await TenantContext.runSystemContext(async () =>
          this.prisma!.organization.findFirst({
            select: { id: true },
            orderBy: { createdAt: 'asc' },
          }),
        );
        organizationId = fallbackOrg?.id;
      }

      if (!organizationId) return;

      const actorId = String(
        user?.userId || user?.id || user?.sub || TenantContext.getUserId() || 'UNAUTHENTICATED',
      );
      const url = String(request.url || request.path || '');
      const body = request.body || {};
      const params = request.params || {};

      let action = 'FRAMEWORK_LIFECYCLE_DENIED';
      if (url.includes('/import')) {
        action = 'FRAMEWORK_IMPORT_DENIED';
      } else if (url.includes('/publish')) {
        action = 'FRAMEWORK_VERSION_PUBLISH_DENIED';
      } else if (url.includes('/retire')) {
        action = 'FRAMEWORK_VERSION_RETIRE_DENIED';
      }

      const refCount = Array.isArray(body.clauses)
        ? body.clauses.length
        : Array.isArray(body.references)
          ? body.references.length
          : 0;

      await TenantContext.run({ organizationId, userId: actorId }, async () => {
        await this.auditLogsService!.log({
          organizationId: organizationId!,
          actorId,
          action,
          entityType: url.includes('/versions') ? 'FrameworkVersion' : 'Framework',
          entityId: String(params.versionId || params.idOrCode || body.code || 'UNKNOWN'),
          metadata: {
            code: body.code || params.idOrCode || null,
            version: body.version || params.versionId || null,
            referenceCount: refCount,
            actorRole: userRole || null,
            outcome: 'DENIED',
            reason: userRole ? 'TENANT_ROLE_FORBIDDEN' : 'M2M_SECRET_MISSING_OR_INVALID',
          },
        });
      });
    } catch (err: any) {
      this.logger.warn(`Failed to write denied framework audit log: ${err?.message || err}`);
    }
  }
}
