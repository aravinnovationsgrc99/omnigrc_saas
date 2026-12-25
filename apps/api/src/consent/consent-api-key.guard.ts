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
import * as crypto from 'crypto';
import { ConsentPrismaService } from './consent-prisma.service';
import { hashApiKey } from './consent-crypto.util';
import { LicenseVerificationService } from '../license-verification/license-verification.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant.context';
import { assertRuntimeConsentLicenseAllowed } from './consent-license.guard';

export const CONSENT_KEY_TYPE_METADATA = 'consent_required_key_type';
export const RequireConsentKeyType = (type: 'PUBLISHABLE' | 'SECRET' | 'ANY') =>
  SetMetadata(CONSENT_KEY_TYPE_METADATA, type);

export const CONSENT_KEY_BYPASS_METADATA = 'consent_bypass_api_key';
export const BypassConsentApiKey = () => SetMetadata(CONSENT_KEY_BYPASS_METADATA, true);

export const CONSENT_KEY_SCOPE_METADATA = 'consent_required_key_scope';
export const RequireConsentKeyScope = (scope: string) =>
  SetMetadata(CONSENT_KEY_SCOPE_METADATA, scope);

export const CONSENT_KEY_CAPABILITY_METADATA = 'consent_required_key_capability';
export const RequireConsentKeyCapability = (capability: 'CONSENT_MANAGEMENT' | 'DATA_GOVERNANCE') =>
  SetMetadata(CONSENT_KEY_CAPABILITY_METADATA, capability);

// Sliding 60s window counters per API key ID
const keyRateBuckets = new Map<string, number[]>();
// Sliding window counters for public subjectToken endpoints (per-IP and per-token hash)
const tokenIpRateBuckets = new Map<string, number[]>();
const tokenRateBuckets = new Map<string, number[]>();

export function clearConsentRateLimitBucketsForTesting() {
  keyRateBuckets.clear();
}

export function clearSubjectTokenRateLimitBucketsForTesting() {
  tokenIpRateBuckets.clear();
  tokenRateBuckets.clear();
}

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function checkSlidingWindow(
  buckets: Map<string, number[]>,
  bucketKey: string,
  limit: number,
  windowMs: number,
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const now = Date.now();
  const windowStart = now - windowMs;

  if (buckets.size > 5000) {
    for (const [k, tsList] of buckets.entries()) {
      const pruned = tsList.filter((t) => t > windowStart);
      if (pruned.length === 0) buckets.delete(k);
      else buckets.set(k, pruned);
    }
  }

  const timestamps = (buckets.get(bucketKey) || []).filter((t) => t > windowStart);
  if (timestamps.length >= limit) {
    buckets.set(bucketKey, timestamps);
    const oldest = timestamps[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, retryAfterSec };
  }

  timestamps.push(now);
  buckets.set(bucketKey, timestamps);
  return { allowed: true };
}

export function enforceSubjectTokenIpRateLimit(req: any, res: any): void {
  const windowMs = parsePositiveIntEnv(process.env.CONSENT_TOKEN_RATE_LIMIT_WINDOW_MS, 60_000);
  const ipLimit = parsePositiveIntEnv(process.env.CONSENT_TOKEN_RATE_LIMIT_PER_IP_PER_MIN, 60);
  const rawIp: string = req?.ip || req?.socket?.remoteAddress || 'unknown';
  const normalizedIp = rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;

  const result = checkSlidingWindow(tokenIpRateBuckets, normalizedIp, ipLimit, windowMs);
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message: `Per-IP rate limit (${ipLimit} req/${Math.round(windowMs / 1000)}s) exceeded.`,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

export function enforceSubjectTokenRateLimit(rawToken: string, res: any): void {
  const windowMs = parsePositiveIntEnv(process.env.CONSENT_TOKEN_RATE_LIMIT_WINDOW_MS, 60_000);
  const tokenLimit = parsePositiveIntEnv(process.env.CONSENT_TOKEN_RATE_LIMIT_PER_TOKEN_PER_MIN, 30);
  const tokenHash = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');

  const result = checkSlidingWindow(tokenRateBuckets, tokenHash, tokenLimit, windowMs);
  if (!result.allowed) {
    res.setHeader('Retry-After', String(result.retryAfterSec));
    throw new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message: `Per-token rate limit (${tokenLimit} req/${Math.round(windowMs / 1000)}s) exceeded.`,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

@Injectable()
export class ConsentApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly consentPrisma: ConsentPrismaService,
    private readonly licenseVerificationService: LicenseVerificationService,
    private readonly mainPrisma: PrismaService,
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

    // 1. Check license/capability & grace state for resolved organization
    const requiredCapability =
      this.reflector.getAllAndOverride<'CONSENT_MANAGEMENT' | 'DATA_GOVERNANCE'>(
        CONSENT_KEY_CAPABILITY_METADATA,
        [context.getHandler(), context.getClass()],
      ) || 'CONSENT_MANAGEMENT';

    if (requiredCapability === 'DATA_GOVERNANCE') {
      const licState = await TenantContext.run(
        { organizationId: resolvedKey.organizationId },
        () => this.licenseVerificationService.getEvaluatedStateForOrganization(
          resolvedKey.organizationId,
        ),
      );
      if (licState.state !== 'VALID' && licState.state !== 'EXPIRED') {
        throw new ForbiddenException('Organization does not have an active license for DATA_GOVERNANCE.');
      }
      const caps: string[] = Array.isArray((licState as any).capabilities)
        ? (licState as any).capabilities
        : [];
      const payloadEnts: any[] = Array.isArray((licState as any).payload?.entitlements)
        ? (licState as any).payload.entitlements
        : [];
      const hasDataGov =
        caps.includes('DATA_GOVERNANCE') ||
        payloadEnts.some((e) => e?.code === 'service:DATA_GOVERNANCE' && e?.enabled !== false);
      if (!hasDataGov) {
        throw new ForbiddenException('Capability DATA_GOVERNANCE is not licensed for this organization.');
      }
    } else {
      await assertRuntimeConsentLicenseAllowed(
        this.licenseVerificationService,
        this.mainPrisma,
        resolvedKey.organizationId,
      );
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

    // 2b. Enforce required API key scope when declared (case-insensitive, supports '*' wildcard)
    const requiredScope = this.reflector.getAllAndOverride<string>(CONSENT_KEY_SCOPE_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requiredScope) {
      const normalizedReq = requiredScope.trim().toUpperCase();
      const keyScopes = (resolvedKey.scopes || []).map((s: string) => s.trim().toUpperCase());
      if (!keyScopes.includes('*') && !keyScopes.includes(normalizedReq)) {
        throw new ForbiddenException(`API key missing required scope "${requiredScope}".`);
      }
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
