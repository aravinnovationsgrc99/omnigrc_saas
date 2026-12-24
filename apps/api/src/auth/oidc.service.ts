import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as bcrypt from 'bcrypt';
import { Role } from '@omnigrc/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { TenantContext } from '../tenant/tenant.context';
import { MfaService } from './mfa.service';

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded + '='.repeat((4 - (padded.length % 4)) % 4), 'base64');
}

@Injectable()
export class OidcService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly mfaService: MfaService,
  ) {}

  private sanitizeConfig(cfg: any) {
    if (!cfg) return null;
    const { clientSecretEncrypted, ...safe } = cfg;
    return { ...safe, hasClientSecret: Boolean(clientSecretEncrypted) };
  }

  async getConfig(organizationId: string) {
    return TenantContext.run({ organizationId }, async () => {
      const cfg = await this.prisma.oidcConfig.findUnique({ where: { organizationId } });
      return {
        config: this.sanitizeConfig(cfg),
        scimSupported: false,
        scimNote: 'SCIM directory sync is not included in this release; configure OIDC group-to-role mapping and optional auto-provisioning.',
      };
    });
  }

  async upsertConfig(
    organizationId: string,
    actorId: string,
    dto: {
      enabled?: boolean;
      discoveryUrl: string;
      clientId: string;
      clientSecret?: string;
      allowedEmailDomains?: string[];
      groupToRoleMapping?: Record<string, string>;
      defaultRole?: Role;
      autoProvision?: boolean;
      enforceSso?: boolean;
      breakGlassAdminEmail?: string;
    },
  ) {
    if (!dto?.discoveryUrl?.trim() || !dto?.clientId?.trim()) {
      throw new BadRequestException('discoveryUrl and clientId are required.');
    }

    // Fetch discovery document to pin issuer, authorize, token, and jwks URIs
    const discoveryRes = await fetch(dto.discoveryUrl.trim());
    if (!discoveryRes.ok) {
      throw new BadRequestException(
        `Failed to fetch OIDC discovery document (${discoveryRes.status}).`,
      );
    }
    const meta: any = await discoveryRes.json();
    if (!meta.issuer || !meta.authorization_endpoint || !meta.token_endpoint || !meta.jwks_uri) {
      throw new BadRequestException('OIDC discovery document missing required endpoints/issuer.');
    }

    const allowedEmailDomains = (dto.allowedEmailDomains || [])
      .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
      .filter(Boolean);

    const safeDefaultRole = dto.defaultRole || Role.EXTERNAL_AUDITOR;
    if (safeDefaultRole === Role.ADMIN || safeDefaultRole === Role.MSSP_ADMIN) {
      throw new BadRequestException(
        'Default OIDC role must be least-privilege (not ADMIN or MSSP_ADMIN).',
      );
    }

    return TenantContext.run({ organizationId }, async () => {
      const existing = await this.prisma.oidcConfig.findUnique({ where: { organizationId } });
      const encryptedSecret = dto.clientSecret
        ? this.mfaService.encryptSecret(organizationId, dto.clientSecret)
        : existing?.clientSecretEncrypted;
      if (!encryptedSecret) {
        throw new BadRequestException('clientSecret is required when creating OIDC config.');
      }

      const saved = await this.prisma.oidcConfig.upsert({
        where: { organizationId },
        update: {
          enabled: dto.enabled ?? true,
          discoveryUrl: dto.discoveryUrl.trim(),
          clientId: dto.clientId.trim(),
          clientSecretEncrypted: encryptedSecret,
          allowedEmailDomains,
          groupToRoleMapping: dto.groupToRoleMapping || {},
          defaultRole: safeDefaultRole as any,
          autoProvision: Boolean(dto.autoProvision),
          enforceSso: Boolean(dto.enforceSso),
          breakGlassAdminEmail: dto.breakGlassAdminEmail?.trim().toLowerCase() || null,
          issuer: meta.issuer,
          authorizationEndpoint: meta.authorization_endpoint,
          tokenEndpoint: meta.token_endpoint,
          jwksUri: meta.jwks_uri,
          updatedById: actorId,
        },
        create: {
          organizationId,
          enabled: dto.enabled ?? true,
          discoveryUrl: dto.discoveryUrl.trim(),
          clientId: dto.clientId.trim(),
          clientSecretEncrypted: encryptedSecret,
          allowedEmailDomains,
          groupToRoleMapping: dto.groupToRoleMapping || {},
          defaultRole: safeDefaultRole as any,
          autoProvision: Boolean(dto.autoProvision),
          enforceSso: Boolean(dto.enforceSso),
          breakGlassAdminEmail: dto.breakGlassAdminEmail?.trim().toLowerCase() || null,
          issuer: meta.issuer,
          authorizationEndpoint: meta.authorization_endpoint,
          tokenEndpoint: meta.token_endpoint,
          jwksUri: meta.jwks_uri,
          updatedById: actorId,
        },
      });

      if (dto.breakGlassAdminEmail) {
        await this.prisma.user.updateMany({
          where: {
            organizationId,
            email: dto.breakGlassAdminEmail.trim().toLowerCase(),
          },
          data: { isBreakGlassAdmin: true },
        });
      }

      await this.auditLogsService.log({
        organizationId,
        actorId,
        action: 'OIDC_CONFIG_UPDATED',
        entityType: 'OidcConfig',
        entityId: saved.id,
        metadata: {
          enabled: saved.enabled,
          enforceSso: saved.enforceSso,
          autoProvision: saved.autoProvision,
          defaultRole: saved.defaultRole,
          allowedEmailDomains,
        },
      });

      return this.sanitizeConfig(saved);
    });
  }

  async startAuthorization(organizationId: string, redirectUri: string) {
    if (!organizationId || !redirectUri) {
      throw new BadRequestException('organizationId and redirectUri are required.');
    }
    return TenantContext.run({ organizationId }, () =>
      this.prisma.withTenantTransaction(async () => {
        const cfg = await this.prisma.oidcConfig.findUnique({ where: { organizationId } });
        if (!cfg || !cfg.enabled || !cfg.authorizationEndpoint) {
          throw new NotFoundException('OIDC SSO is not enabled for this organization.');
        }

        const state = base64UrlEncode(crypto.randomBytes(24));
        const nonce = base64UrlEncode(crypto.randomBytes(24));
        const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
        const codeChallenge = base64UrlEncode(
          crypto.createHash('sha256').update(codeVerifier).digest(),
        );

        await this.prisma.oidcAuthState.create({
          data: {
            organizationId,
            state,
            nonce,
            codeVerifier,
            redirectUri,
            expiresAt: new Date(Date.now() + 10 * 60_000),
          },
        });

        const url = new URL(cfg.authorizationEndpoint);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('client_id', cfg.clientId);
        url.searchParams.set('redirect_uri', redirectUri);
        url.searchParams.set('scope', 'openid email profile groups');
        url.searchParams.set('state', state);
        url.searchParams.set('nonce', nonce);
        url.searchParams.set('code_challenge', codeChallenge);
        url.searchParams.set('code_challenge_method', 'S256');

        return { authorizationUrl: url.toString(), state };
      }),
    );
  }

  private async verifyIdToken(params: {
    idToken: string;
    expectedIssuer: string;
    expectedAudience: string;
    expectedNonce: string;
    jwksUri: string;
  }): Promise<any> {
    const parts = (params.idToken || '').split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Malformed OIDC ID token.');
    }
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));

    if (header.alg !== 'RS256') {
      throw new UnauthorizedException(`Unsupported ID token algorithm "${header.alg}".`);
    }

    // Fetch JWKS and verify signature
    const jwksRes = await fetch(params.jwksUri);
    if (!jwksRes.ok) {
      throw new UnauthorizedException(`Failed to load OIDC JWKS (${jwksRes.status}).`);
    }
    const jwks: any = await jwksRes.json();
    const jwk = (jwks.keys || []).find((k: any) => !header.kid || k.kid === header.kid);
    if (!jwk) {
      throw new UnauthorizedException('Matching JWK not found for ID token.');
    }

    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const sigValid = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`),
      publicKey,
      base64UrlDecode(sigB64),
    );
    if (!sigValid) {
      throw new UnauthorizedException('ID token signature verification failed.');
    }

    // Validate issuer, audience, expiry, nonce
    if (payload.iss !== params.expectedIssuer) {
      throw new UnauthorizedException(`ID token issuer mismatch (${payload.iss}).`);
    }
    const audOk = Array.isArray(payload.aud)
      ? payload.aud.includes(params.expectedAudience)
      : payload.aud === params.expectedAudience;
    if (!audOk) {
      throw new UnauthorizedException('ID token audience mismatch.');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp <= nowSec) {
      throw new UnauthorizedException('ID token expired.');
    }
    if (payload.nonce !== params.expectedNonce) {
      throw new UnauthorizedException('ID token nonce mismatch.');
    }

    return payload;
  }

  async completeCallback(params: { state: string; code: string }) {
    if (!params.state || !params.code) {
      throw new BadRequestException('state and code are required.');
    }

    let resolvedOrgId: string | null = null;
    try {
      const rows = (await this.prisma.$queryRawUnsafe(
        'SELECT public.lookup_oidc_state_org($1) AS "organizationId"',
        params.state,
      )) as Array<{ organizationId?: string | null }>;
      resolvedOrgId = rows?.[0]?.organizationId || null;
    } catch {
      resolvedOrgId = null;
    }
    if (!resolvedOrgId) {
      throw new UnauthorizedException('Invalid, consumed, or expired OIDC state.');
    }

    return TenantContext.run({ organizationId: resolvedOrgId }, () =>
      this.prisma.withTenantTransaction(async () => {
        const authState = await this.prisma.oidcAuthState.findUnique({
        where: { state: params.state },
      });
      if (!authState || authState.consumedAt || authState.expiresAt.getTime() < Date.now()) {
        throw new UnauthorizedException('Invalid, consumed, or expired OIDC state.');
      }

      // Consume state single-use
      await this.prisma.oidcAuthState.update({
        where: { id: authState.id },
        data: { consumedAt: new Date() },
      });

      const cfg = await this.prisma.oidcConfig.findUnique({
        where: { organizationId: authState.organizationId },
      });
      if (!cfg || !cfg.enabled || !cfg.tokenEndpoint || !cfg.jwksUri || !cfg.issuer) {
        throw new ForbiddenException('OIDC configuration disabled.');
      }

      const clientSecret = this.mfaService.decryptSecret(
        authState.organizationId,
        cfg.clientSecretEncrypted,
      );

      const tokenRes = await fetch(cfg.tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: params.code,
          redirect_uri: authState.redirectUri,
          client_id: cfg.clientId,
          client_secret: clientSecret,
          code_verifier: authState.codeVerifier,
        }).toString(),
      });
      if (!tokenRes.ok) {
        throw new UnauthorizedException(`OIDC token exchange failed (${tokenRes.status}).`);
      }
      const tokenBody: any = await tokenRes.json();
      const claims = await this.verifyIdToken({
        idToken: tokenBody.id_token,
        expectedIssuer: cfg.issuer,
        expectedAudience: cfg.clientId,
        expectedNonce: authState.nonce,
        jwksUri: cfg.jwksUri,
      });

      const email = String(claims.email || '').trim().toLowerCase();
      if (!email) {
        throw new UnauthorizedException('OIDC ID token missing email claim.');
      }
      const emailDomain = email.split('@')[1] || '';
      if (
        cfg.allowedEmailDomains.length > 0 &&
        !cfg.allowedEmailDomains.includes(emailDomain)
      ) {
        await this.auditLogsService.log({
          organizationId: cfg.organizationId,
          actorId: 'OIDC_SSO',
          action: 'OIDC_LOGIN_DENIED',
          entityType: 'OidcConfig',
          entityId: cfg.id,
          metadata: { reason: 'DOMAIN_NOT_ALLOWED', domain: emailDomain },
        });
        throw new ForbiddenException(`Email domain "${emailDomain}" is not allowed for SSO.`);
      }

      // Map groups to highest-priority configured role, falling back to least-privilege defaultRole
      const groups: string[] = Array.isArray(claims.groups) ? claims.groups : [];
      const mapping: Record<string, string> = (cfg.groupToRoleMapping as any) || {};
      let mappedRole: Role | null = null;
      for (const g of groups) {
        if (mapping[g]) {
          mappedRole = mapping[g] as Role;
          break;
        }
      }

      let user = await this.prisma.user.findUnique({ where: { email } });
      if (!user) {
        if (!cfg.autoProvision) {
          await this.auditLogsService.log({
            organizationId: cfg.organizationId,
            actorId: 'OIDC_SSO',
            action: 'OIDC_LOGIN_DENIED',
            entityType: 'OidcConfig',
            entityId: cfg.id,
            metadata: { reason: 'AUTO_PROVISION_DISABLED' },
          });
          throw new ForbiddenException(
            'Account does not exist and OIDC auto-provisioning is disabled for this organization.',
          );
        }
        user = await this.prisma.user.create({
          data: {
            organizationId: cfg.organizationId,
            email,
            name: String(claims.name || email.split('@')[0]),
            passwordHash: await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10),
            role: (mappedRole || (cfg.defaultRole as Role)) as any,
            authSource: 'OIDC',
            externalDirectoryId: String(claims.sub || ''),
          },
        });
      } else if (user.organizationId !== cfg.organizationId) {
        throw new ForbiddenException('Email belongs to another organization.');
      }

      await this.auditLogsService.log({
        organizationId: cfg.organizationId,
        actorId: user.id,
        action: 'OIDC_LOGIN_SUCCESS',
        entityType: 'User',
        entityId: user.id,
        metadata: {
          issuer: cfg.issuer,
          mappedRole: mappedRole || user.role,
          groupCount: groups.length,
        },
      });

      return { user, effectiveRole: (mappedRole || user.role) as Role };
      }),
    );
  }
}
