import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  Logger,
  Optional,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import { Role } from '@omnigrc/shared';
import { TenantContext } from '../../tenant/tenant.context';

export function areFrameworkOperatorRoutesEnabled(): boolean {
  const flag = process.env.FRAMEWORK_OPERATOR_ROUTES_ENABLED;
  if (process.env.NODE_ENV === 'production') {
    return flag === 'true';
  }
  return flag !== 'false';
}

export function getConfiguredControlPlaneM2MSecret(): string | undefined {
  return (
    process.env.CONTROL_PLANE_PROVISIONING_SECRET ||
    process.env.CONTROL_PLANE_M2M_SECRET ||
    undefined
  );
}

export function assertFrameworkOperatorSecretsConfigured(): void {
  if (process.env.NODE_ENV === 'test') {
    return;
  }

  const jwtSecret = process.env.JWT_SECRET;
  const m2mSecret = getConfiguredControlPlaneM2MSecret();

  if (!jwtSecret || jwtSecret.trim().length === 0) {
    throw new Error(
      'FATAL STARTUP ERROR: JWT_SECRET must be set outside test environments.',
    );
  }
  if (!m2mSecret || m2mSecret.trim().length === 0) {
    throw new Error(
      'FATAL STARTUP ERROR: CONTROL_PLANE_PROVISIONING_SECRET or CONTROL_PLANE_M2M_SECRET must be set outside test environments.',
    );
  }
}

export function timingSafeSecretMatch(provided: unknown, configured: unknown): boolean {
  if (
    typeof provided !== 'string' ||
    typeof configured !== 'string' ||
    provided.length === 0 ||
    configured.length === 0
  ) {
    return false;
  }

  const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const configuredDigest = crypto.createHash('sha256').update(configured, 'utf8').digest();
  return crypto.timingSafeEqual(providedDigest, configuredDigest);
}

@Injectable()
export class PlatformOperatorGuard implements CanActivate {
  private readonly logger = new Logger(PlatformOperatorGuard.name);

  constructor(
    @Optional() private readonly jwtService?: JwtService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!areFrameworkOperatorRoutesEnabled()) {
      throw new NotFoundException('Not Found');
    }

    const request = context.switchToHttp().getRequest();

    // 1. Resolve tenant JWT identity if presented (no hardcoded secret fallback)
    let user = request.user;
    const tenantJwtSecret = process.env.JWT_SECRET;
    if (
      !user &&
      tenantJwtSecret &&
      request.headers?.authorization?.startsWith('Bearer ') &&
      this.jwtService
    ) {
      const token = request.headers.authorization.substring(7);
      try {
        const payload = this.jwtService.verify(token, {
          secret: tenantJwtSecret,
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
        // Invalid or non-tenant bearer token
      }
    }

    const userRole = user?.role || TenantContext.getRole();
    const isTenantRole = Boolean(userRole && Object.values(Role).includes(userRole as Role));

    // 2. Validate control-plane M2M secret using SHA-256 digest timingSafeEqual
    const providedSecret = request.headers?.['x-control-plane-secret'];
    const configuredSecret = getConfiguredControlPlaneM2MSecret();
    const hasValidM2MSecret = timingSafeSecretMatch(providedSecret, configuredSecret);

    if (isTenantRole || !hasValidM2MSecret) {
      await this.recordDenialToControlPlaneOrLogger(request, isTenantRole);

      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        message:
          'Platform operator privileges required. Tenant roles are not permitted to modify global framework library definitions.',
        code: 'PLATFORM_OPERATOR_REQUIRED',
      });
    }

    // 3. Attribute operator identity without trusting self-asserted headers.
    // Validate verified control-plane operator token if OPERATOR_JWT_SECRET is configured;
    // otherwise use fixed actor identity "PLATFORM_OPERATOR".
    let operatorId = 'PLATFORM_OPERATOR';
    let operatorRole = 'PLATFORM_OPERATOR';

    const operatorJwtSecret =
      process.env.CONTROL_PLANE_OPERATOR_JWT_SECRET || process.env.OPERATOR_JWT_SECRET;
    const rawOperatorToken =
      typeof request.headers?.['x-operator-token'] === 'string'
        ? request.headers['x-operator-token']
        : request.headers?.authorization?.startsWith('Bearer ')
          ? request.headers.authorization.substring(7)
          : undefined;

    if (operatorJwtSecret && rawOperatorToken && this.jwtService) {
      try {
        const opPayload = this.jwtService.verify(rawOperatorToken, {
          secret: operatorJwtSecret,
          issuer: 'OMNiGRC Control Plane',
          audience: 'omnigrc-operator-api',
          algorithms: ['HS256'],
        }) as any;
        if (opPayload?.sub) {
          operatorId = String(opPayload.sub);
          operatorRole = String(opPayload.role || 'PLATFORM_OPERATOR');
        }
      } catch {
        // Fall back to fixed PLATFORM_OPERATOR attribution when M2M secret already authenticated control-plane caller
      }
    }

    request.platformOperator = {
      operatorId,
      operatorRole,
    };

    return true;
  }

  /**
   * Denied attempts MUST NOT write into any tenant's audit log and MUST NOT carry tenant data.
   * Forwards only if a dedicated control-plane audit sink URL is configured; otherwise logs to system logger.
   */
  private async recordDenialToControlPlaneOrLogger(
    request: any,
    isTenantRole: boolean,
  ): Promise<void> {
    const method = String(request.method || 'POST');
    const path = String((request.url || '').split('?')[0]);
    const reason = isTenantRole ? 'TENANT_ROLE_FORBIDDEN' : 'M2M_SECRET_MISSING_OR_INVALID';

    const sinkUrl = process.env.CONTROL_PLANE_AUDIT_SINK_URL;
    if (sinkUrl) {
      try {
        await fetch(sinkUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'FRAMEWORK_OPERATOR_ACCESS_DENIED',
            method,
            path,
            reason,
            timestamp: new Date().toISOString(),
          }),
        });
        return;
      } catch {
        // Sink unreachable: fall through to system logger with no tenant data
      }
    }

    this.logger.warn(
      `SECURITY: Denied operator framework route request method=${method} path="${path}" reason=${reason}`,
    );
  }
}
