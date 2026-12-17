import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NestInterceptor,
  CallHandler,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { ConsentPrismaService } from './consent-prisma.service';
import { hashApiKey } from './consent-crypto.util';
import { EffectiveServiceStateResolver } from '../service-control/effective-service-state-resolver.service';
import { TenantContext } from '../tenant/tenant.context';

export const CONSENT_KEY_TYPE_METADATA = 'consent_required_key_type';
export const RequireConsentKeyType = (type: 'PUBLISHABLE' | 'SECRET' | 'ANY') =>
  SetMetadata(CONSENT_KEY_TYPE_METADATA, type);

export const CONSENT_KEY_BYPASS_METADATA = 'consent_bypass_api_key';
export const BypassConsentApiKey = () => SetMetadata(CONSENT_KEY_BYPASS_METADATA, true);

// Sliding 60s window counters per API key ID
const keyRateBuckets = new Map<string, number[]>();

export function clearConsentRateLimitBucketsForTesting() {
  keyRateBuckets.clear();
}

@Injectable()
export class ConsentApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly consentPrisma: ConsentPrismaService,
    private readonly effectiveResolver: EffectiveServiceStateResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const res = context.switchToHttp().getResponse();

    // Let OPTIONS preflight complete through the @Options('*') handler
    if (req.method === 'OPTIONS') {
      return true;
    }

    const bypass = this.reflector.getAllAndOverride<boolean>(CONSENT_KEY_BYPASS_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (bypass) {
      return true;
    }

    const rawKey = this.extractApiKey(req);
    if (!rawKey) {
      throw new UnauthorizedException('Consent API key required (Authorization: Bearer or X-API-Key).');
    }

    const keyHash = hashApiKey(rawKey);
    const resolvedKey = await this.consentPrisma.resolveActiveApiKeyByHash(keyHash);
    if (!resolvedKey || resolvedKey.status !== 'ACTIVE') {
      throw new UnauthorizedException('Invalid or revoked Consent API key.');
    }

    // 1. Check license/capability state for resolved organization (with explicit TenantContext for RLS/SystemLicenseState)
    const capState = await TenantContext.run(
      { organizationId: resolvedKey.organizationId },
      () =>
        this.effectiveResolver.resolveEffectiveState(
          resolvedKey.organizationId,
          'CONSENT_MANAGEMENT',
        ),
    );
    if (!capState.isAvailable) {
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        error: 'Forbidden',
        message: 'Service capability [CONSENT_MANAGEMENT] is not available.',
        code: 'CAPABILITY_DISABLED',
        capability: 'CONSENT_MANAGEMENT',
        reason: capState.reason,
      });
    }

    // 2. Enforce required key type (PUBLISHABLE cannot call SECRET endpoints)
    const requiredType =
      this.reflector.getAllAndOverride<'PUBLISHABLE' | 'SECRET' | 'ANY'>(
        CONSENT_KEY_TYPE_METADATA,
        [context.getHandler(), context.getClass()],
      ) || 'ANY';

    if (requiredType === 'SECRET' && resolvedKey.type !== 'SECRET') {
      throw new ForbiddenException('Publishable key cannot access server-only consent endpoints.');
    }

    // 3. Enforce per-key CORS Origin allow-list for PUBLISHABLE keys (and attach CORS headers)
    const originHeader: string | undefined = req.headers?.origin;
    if (originHeader) {
      const normalizedOrigin = originHeader.trim().replace(/\/+$/, '');
      const allowedList = (resolvedKey.allowedOrigins || []).map((o) =>
        o.trim().replace(/\/+$/, ''),
      );
      const isAllowed = allowedList.includes('*') || allowedList.includes(normalizedOrigin);

      if (resolvedKey.type === 'PUBLISHABLE' && !isAllowed) {
        throw new ForbiddenException(`Origin "${originHeader}" is not allow-listed for this publishable key.`);
      }

      if (isAllowed) {
        res.setHeader('Access-Control-Allow-Origin', originHeader);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
      }
    }

    // 4. Per-key sliding window rate limit (60s)
    const limit = Math.max(1, resolvedKey.rateLimitPerMin || 120);
    const now = Date.now();
    const windowStart = now - 60_000;
    const timestamps = (keyRateBuckets.get(resolvedKey.id) || []).filter((t) => t > windowStart);
    if (timestamps.length >= limit) {
      keyRateBuckets.set(resolvedKey.id, timestamps);
      res.setHeader('Retry-After', '60');
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `Per-key rate limit (${limit} req/min) exceeded.`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    timestamps.push(now);
    keyRateBuckets.set(resolvedKey.id, timestamps);

    req.consentApiKey = resolvedKey;
    req.user = {
      organizationId: resolvedKey.organizationId,
      userId: `apikey:${resolvedKey.id}`,
    };

    return true;
  }

  private extractApiKey(req: any): string | null {
    const xApiKey = req.headers?.['x-api-key'];
    if (typeof xApiKey === 'string' && xApiKey.trim().startsWith('cmp_')) {
      return xApiKey.trim();
    }
    const auth = req.headers?.authorization;
    if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
      const token = auth.slice(7).trim();
      if (token.startsWith('cmp_')) {
        return token;
      }
    }
    return null;
  }
}

@Injectable()
export class ConsentApiKeyTenantInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const orgId = req.consentApiKey?.organizationId || req.consentTokenTenant;
    if (!orgId) {
      return next.handle();
    }
    return new Observable((subscriber) => {
      TenantContext.run({ organizationId: orgId, userId: req.user?.userId }, () => {
        const sub = next.handle().subscribe({
          next: (val) => subscriber.next(val),
          error: (err) => subscriber.error(err),
          complete: () => subscriber.complete(),
        });
        return () => sub.unsubscribe();
      });
    });
  }
}
