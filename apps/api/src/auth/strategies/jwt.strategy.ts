import { Injectable, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { JwtPayload, getRequiredSecret } from '@omnigrc/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { TenantContext } from '../../tenant/tenant.context';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: getRequiredSecret('JWT_SECRET'),
    });
  }

  async validate(payload: JwtPayload) {
    const homeOrgId = payload.actingViaMsspId || payload.organizationId;
    const user = await TenantContext.run(
      { organizationId: homeOrgId, userId: payload.sub, role: payload.role },
      () =>
        this.prisma.user.findFirst({
          where: { id: payload.sub, organizationId: homeOrgId },
        }),
    );

    if (!user) {
      throw new UnauthorizedException('User no longer exists');
    }

    let effectiveOrgId = user.organizationId;
    let actingViaMsspId: string | undefined = undefined;

    // Strict validation for context tokens
    if (payload.actingViaMsspId) {
      // 1. Verify user's home org in DB matches actingViaMsspId claim
      if (user.organizationId !== payload.actingViaMsspId) {
        throw new UnauthorizedException('User home organization mismatch in context token');
      }

      // 2. Verify target organization exists in DB and has parentOrganizationId === user.organizationId
      const targetOrg = await this.prisma.organization.findUnique({
        where: { id: payload.organizationId },
        select: { id: true, parentOrganizationId: true },
      });

      if (!targetOrg || targetOrg.parentOrganizationId !== user.organizationId) {
        throw new UnauthorizedException('Invalid context token or organization relationship revoked');
      }

      effectiveOrgId = targetOrg.id;
      actingViaMsspId = payload.actingViaMsspId;
    }

    // Live OrganizationMembership & control state checks scoped to effectiveOrgId
    const { effectiveRole, controlProjection, requireMfaForPrivileged } = await TenantContext.run(
      {
        organizationId: effectiveOrgId,
        userId: user.id,
        role: user.role,
        actingViaMsspId,
      },
      async () => {
        let resolvedRole = user.role;
        const membership = await this.prisma.organizationMembership.findUnique({
          where: {
            organizationId_userId: {
              organizationId: effectiveOrgId,
              userId: user.id,
            },
          },
          select: { status: true, role: true },
        });

        if (membership) {
          if (membership.status !== 'ACTIVE') {
            throw new UnauthorizedException({
              statusCode: 401,
              message: 'Organization membership has been suspended or revoked.',
              code: 'PRODUCT_ACCESS_REVOKED',
              status: membership.status,
            });
          }
          if (membership.role) {
            resolvedRole = membership.role as any;
          }
        }

        const projection = await this.prisma.organizationControlStateProjection.findUnique({
          where: { organizationId: effectiveOrgId },
          select: { state: true },
        });

        const org = await this.prisma.organization.findUnique({
          where: { id: effectiveOrgId },
          select: { requireMfaForPrivileged: true },
        });

        return {
          effectiveRole: resolvedRole,
          controlProjection: projection,
          requireMfaForPrivileged: Boolean(org?.requireMfaForPrivileged),
        };
      },
    );

    if (controlProjection) {
      if (controlProjection.state === 'DISABLED' || controlProjection.state === 'DECOMMISSIONED') {
        throw new ForbiddenException({
          statusCode: 403,
          error: 'Forbidden',
          message: `Organization access is ${controlProjection.state.toLowerCase()} by platform authority.`,
          code: `ORGANIZATION_${controlProjection.state}`,
        });
      }
    }

    const isPrivileged = effectiveRole === 'ADMIN' || effectiveRole === 'PRIVACY_OFFICER';
    const isSsoUser = (user as any).authSource === 'OIDC';
    const mfaEnrolmentRequired = Boolean(
      !isSsoUser &&
        !(user as any).mfaEnabled &&
        isPrivileged &&
        (Boolean((payload as any).mfaEnrolmentRequired) || requireMfaForPrivileged),
    );

    return {
      id: user.id,
      sub: user.id,
      userId: user.id,
      email: user.email,
      organizationId: effectiveOrgId,
      actingViaMsspId,
      role: effectiveRole,
      name: user.name,
      mfaEnrolmentRequired,
    };
  }
}
