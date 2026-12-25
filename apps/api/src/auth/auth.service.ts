import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Logger,
  Optional,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ResendMailerService } from '../notifications/mailer/resend-mailer.service';
import { LicenseVerificationService } from '../license-verification/license-verification.service';
import { EffectiveServiceStateResolver } from '../service-control/effective-service-state-resolver.service';
import { MfaService } from './mfa.service';
import { OidcService } from './oidc.service';
import { renderInvitationEmailHtml, PriorityLevel } from '../notifications/templates/email-templates';
import { TenantContext } from '../tenant/tenant.context';
import * as bcrypt from 'bcrypt';
import { getRequiredSecret } from '@omnigrc/shared';
import * as crypto from 'crypto';
import {
  RegisterDto,
  LoginDto,
  Role,
  ProductAccessStatus,
  OrgType,
  PodRegion,
  PodStatus,
  AuthResponseDto,
  OnboardingCompleteDto,
  InviteTeamMemberDto,
  AssetType,
  AssetCriticality,
  InvitationStatus,
  InvitationDto,
  CreateInvitationDto,
  AcceptInvitationDto,
  ValidateInvitationResponseDto,
  SetupPasswordDto,
  SwitchContextDto,
  SwitchContextResponseDto,
} from '@omnigrc/shared';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly auditLogsService: AuditLogsService,
    private readonly resendMailerService: ResendMailerService,
    private readonly licenseVerificationService: LicenseVerificationService,
    private readonly effectiveResolver: EffectiveServiceStateResolver,
    @Optional() private readonly mfaService?: MfaService,
    @Optional() private readonly oidcService?: OidcService,
  ) {}

  private async lookupOrgIdForAuth(sql: string, param: string): Promise<string | null> {
    const queryRaw = (this.prisma as any)?.$queryRawUnsafe;
    if (typeof queryRaw !== 'function') {
      return null;
    }
    try {
      const rows = (await queryRaw.call(this.prisma, sql, param)) as Array<{
        organizationId?: string | null;
      }>;
      return rows?.[0]?.organizationId ?? null;
    } catch {
      return null;
    }
  }

  private async runInResolvedOrgOrSystem<T>(
    organizationId: string | null,
    callback: () => Promise<T>,
  ): Promise<T> {
    if (!organizationId) {
      return TenantContext.runSystemContext(callback);
    }
    return TenantContext.run({ organizationId }, () => {
      const withTx = (this.prisma as any)?.withTenantTransaction;
      if (typeof withTx === 'function') {
        return withTx.call(this.prisma, callback);
      }
      return callback();
    });
  }

  async register(dto: RegisterDto): Promise<AuthResponseDto> {
    throw new ForbiddenException({
      statusCode: 403,
      error: 'Forbidden',
      message: 'Organization creation is restricted. Organizations must be provisioned via an authorized subscription or Control Plane provisioning process.',
      code: 'ORGANIZATION_CREATION_RESTRICTED',
    });
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const normalizedEmail = dto.email.toLowerCase().trim();
    const resolvedOrgId = await this.lookupOrgIdForAuth(
      'SELECT public.lookup_user_org_for_login($1) AS "organizationId"',
      normalizedEmail,
    );
    return this.runInResolvedOrgOrSystem(resolvedOrgId, async () => {
      const user = await this.prisma.user.findUnique({
        where: { email: normalizedEmail },
        include: { organization: true },
      });

    if (!user) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const isPasswordValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isPasswordValid) {
      await this.auditLogsService.log({
        organizationId: user.organizationId,
        actorId: user.id,
        action: 'USER_LOGIN_FAILED',
        entityType: 'User',
        entityId: user.id,
        metadata: { reason: 'INVALID_PASSWORD' },
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    // K3: Optional SSO enforcement (blocks password login unless audited break-glass local admin)
    let usedBreakGlass = false;
    const oidcCfg =
      typeof (this.prisma as any)?.oidcConfig?.findUnique === 'function'
        ? await this.prisma.oidcConfig.findUnique({ where: { organizationId: user.organizationId } })
        : null;
    if (oidcCfg?.enabled && oidcCfg.enforceSso) {
      const isBreakGlass =
        Boolean((user as any).isBreakGlassAdmin) ||
        (oidcCfg.breakGlassAdminEmail &&
          oidcCfg.breakGlassAdminEmail.toLowerCase() === normalizedEmail);
      if (!isBreakGlass) {
        await this.auditLogsService.log({
          organizationId: user.organizationId,
          actorId: user.id,
          action: 'USER_LOGIN_FAILED',
          entityType: 'User',
          entityId: user.id,
          metadata: { reason: 'SSO_ENFORCED' },
        });
        throw new ForbiddenException({
          statusCode: 403,
          code: 'SSO_ENFORCED',
          message: 'Password login is disabled for this organization. Sign in with OIDC SSO.',
        });
      }
      usedBreakGlass = true;
    }

    // K4: TOTP MFA enforcement for enrolled users or org policy (ADMIN & PRIVACY_OFFICER)
    const totpCode = (dto as any).totpCode ? String((dto as any).totpCode).trim() : '';
    const userMfaEnabled = Boolean((user as any).mfaEnabled);
    const isPrivileged = user.role === Role.ADMIN || user.role === Role.PRIVACY_OFFICER;
    const orgRequiresMfa = Boolean((user.organization as any)?.requireMfaForPrivileged);

    if (userMfaEnabled && this.mfaService) {
      if (!totpCode) {
        throw new UnauthorizedException({
          statusCode: 401,
          code: 'MFA_REQUIRED',
          message: 'Enter your 6-digit authenticator code or recovery code.',
        });
      }
      const mfaOk = await this.mfaService.verifyForLogin(user.organizationId, user.id, totpCode);
      if (!mfaOk) {
        throw new UnauthorizedException({
          statusCode: 401,
          code: 'MFA_INVALID',
          message: 'Invalid MFA or recovery code.',
        });
      }
    } else if (orgRequiresMfa && isPrivileged && !userMfaEnabled) {
      await this.auditLogsService.log({
        organizationId: user.organizationId,
        actorId: user.id,
        action: 'MFA_POLICY_ENROLMENT_REQUIRED',
        entityType: 'User',
        entityId: user.id,
        metadata: { role: user.role },
      });
    }

    // Selective Product Access Check
    const membership = await this.prisma.organizationMembership.findUnique({
      where: {
        organizationId_userId: {
          organizationId: user.organizationId,
          userId: user.id,
        },
      },
    });

    if (membership && membership.status !== ProductAccessStatus.ACTIVE) {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        message: 'Product access for this organization has been suspended or revoked by an Organization Administrator.',
        code: 'PRODUCT_ACCESS_REVOKED',
        productAccessStatus: membership.status,
      });
    }

    // Server-Side Organization License Gate Check
    const evalLicense = await this.licenseVerificationService.getEvaluatedStateForOrganization(user.organizationId);

    if (evalLicense.state === 'UNLICENSED' || evalLicense.state === 'INVALID_OR_UNAVAILABLE') {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        message: "Your organization is not currently licensed for OMNiGRC. Please contact your organization's administrator or Arav Innovations.",
        code: 'ORGANIZATION_NOT_LICENSED',
      });
    }

    if (evalLicense.state === 'SUSPENDED' || evalLicense.state === 'REVOKED') {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        message: 'Product access for this organization has been suspended or revoked.',
        code: 'PRODUCT_ACCESS_REVOKED',
      });
    }

    // Authoritative Organization Control State Check
    const controlProjection = await this.prisma.organizationControlStateProjection.findUnique({
      where: { organizationId: user.organizationId },
    });

    if (controlProjection) {
      if (controlProjection.state === 'DISABLED') {
        throw new ForbiddenException({
          statusCode: 403,
          error: 'Forbidden',
          message: 'Organization access is disabled by platform control state authority.',
          code: 'ORGANIZATION_DISABLED',
        });
      }
      if (controlProjection.state === 'DECOMMISSIONED') {
        throw new ForbiddenException({
          statusCode: 403,
          error: 'Forbidden',
          message: 'Organization has been decommissioned.',
          code: 'ORGANIZATION_DECOMMISSIONED',
        });
      }
    }

    const isReadOnly = evalLicense.state === 'EXPIRED';
    const effectiveRole = membership ? (membership.role as Role) : (user.role as Role);

    await this.auditLogsService.log({
      organizationId: user.organizationId,
      actorId: user.id,
      action: usedBreakGlass ? 'BREAK_GLASS_LOGIN' : 'USER_LOGIN',
      entityType: 'User',
      entityId: user.id,
      metadata: {
        licenseState: evalLicense.state,
        isReadOnly,
        authMethod: usedBreakGlass ? 'BREAK_GLASS' : 'PASSWORD',
        mfaVerified: userMfaEnabled,
      },
    });

    const tokens = await this.issueSessionTokens(
      user.id,
      user.email,
      user.organizationId,
      effectiveRole,
      usedBreakGlass ? 'BREAK_GLASS' : 'PASSWORD',
    );
    const capabilities = await this.effectiveResolver.resolveAllEffectiveStates(user.organizationId);
    const consentLicenseState = await this.licenseVerificationService.evaluateConsentLicenseAccess?.(
      user.organizationId,
    );

    return {
      user: {
        id: user.id,
        organizationId: user.organizationId,
        name: user.name,
        email: user.email,
        role: user.role as Role,
        emailNotifications: user.emailNotifications ?? true,
        passwordSetupRequired: user.passwordSetupRequired ?? false,
        createdAt: user.createdAt.toISOString(),
        mfaEnabled: Boolean((user as any).mfaEnabled),
        mfaEnrolmentRequired: Boolean(
          (user as any).authSource !== 'OIDC' &&
            Boolean((user.organization as any)?.requireMfaForPrivileged) &&
            (user.role === Role.ADMIN || user.role === Role.PRIVACY_OFFICER) &&
            !(user as any).mfaEnabled,
        ),
      } as any,
      organization: {
        id: user.organization.id,
        name: user.organization.name,
        type: user.organization.type as OrgType,
        parentOrganizationId: user.organization.parentOrganizationId,
        primaryRegion: user.organization.primaryRegion,
        primaryFramework: user.organization.primaryFramework,
        onboardingCompleted: user.organization.onboardingCompleted,
        createdAt: user.organization.createdAt.toISOString(),
        licenseState: evalLicense.state,
        isReadOnly,
        ...(consentLicenseState ? { consentLicenseState } : {}),
      } as any,
      tokens,
      capabilities,
    };
    });
  }

  async refreshToken(refreshTokenStr: string): Promise<{ accessToken: string; refreshToken: string }> {
    try {
      const payload = this.jwtService.verify(refreshTokenStr, {
        secret: getRequiredSecret('JWT_REFRESH_SECRET'),
      });

      const resolvedOrgId = await this.lookupOrgIdForAuth(
        'SELECT public.lookup_user_org_for_refresh($1) AS "organizationId"',
        payload.sub,
      );

      const res = await this.runInResolvedOrgOrSystem(resolvedOrgId, async () => {
        const user = await this.prisma.user.findUnique({
          where: { id: payload.sub },
          include: { organization: true },
        });

        if (!user) {
          throw new UnauthorizedException('User not found');
        }

        // K5: Refresh-token rotation, reuse detection, and idle timeout check
        const rtModel = (this.prisma as any)?.refreshTokenSession;
        if (typeof rtModel?.findUnique === 'function') {
          const tokenHash = crypto.createHash('sha256').update(refreshTokenStr).digest('hex');
          const session = await rtModel.findUnique({ where: { tokenHash } });
          if (session) {
            if (session.revokedAt) {
              // Reuse detected -> revoke entire token family (commit before throwing 401!)
              await rtModel.updateMany({
                where: { familyId: session.familyId, revokedAt: null },
                data: { revokedAt: new Date() },
              });
              await this.auditLogsService.log({
                organizationId: user.organizationId,
                actorId: user.id,
                action: 'REFRESH_TOKEN_REUSE_DETECTED',
                entityType: 'RefreshTokenSession',
                entityId: session.familyId,
                metadata: { familyId: session.familyId },
              });
              return { __authError: 'Refresh token reuse detected; session family revoked.' } as any;
            }

            const idleMinutes = (user.organization as any)?.sessionIdleTimeoutMinutes || 480;
            const idleDeadline = session.lastActivityAt.getTime() + idleMinutes * 60_000;
            if (Date.now() > idleDeadline) {
              await rtModel.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
              await this.auditLogsService.log({
                organizationId: user.organizationId,
                actorId: user.id,
                action: 'SESSION_IDLE_TIMEOUT',
                entityType: 'RefreshTokenSession',
                entityId: session.id,
                metadata: { idleMinutes },
              });
              return { __authError: 'Session expired due to inactivity.' } as any;
            }

            const nextTokens = await this.issueSessionTokens(
              user.id,
              user.email,
              user.organizationId,
              user.role,
              session.authMethod || 'PASSWORD',
              session.familyId,
            );
            const nextHash = crypto
              .createHash('sha256')
              .update(nextTokens.refreshToken)
              .digest('hex');
            await rtModel.update({
              where: { id: session.id },
              data: { revokedAt: new Date(), replacedById: nextHash.slice(0, 16) },
            });
            return nextTokens;
          }
        }

        return this.generateTokens(user.id, user.email, user.organizationId, user.role);
      });
      if ((res as any)?.__authError) {
        throw new UnauthorizedException((res as any).__authError);
      }
      return res;
    } catch (err: any) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
  }

  async completeOidcLogin(state: string, code: string) {
    if (!this.oidcService) {
      throw new BadRequestException('OIDC service unavailable.');
    }
    const { user, effectiveRole } = await this.oidcService.completeCallback({ state, code });
    return this.runInResolvedOrgOrSystem(user.organizationId, async () => {
      const org = await this.prisma.organization.findUnique({ where: { id: user.organizationId } });
      const evalLicense = await this.licenseVerificationService.getEvaluatedStateForOrganization(
        user.organizationId,
      );
      const capabilities = await this.effectiveResolver.resolveAllEffectiveStates(user.organizationId);
      const tokens = await this.issueSessionTokens(
        user.id,
        user.email,
        user.organizationId,
        effectiveRole,
        'OIDC',
      );
      return {
        user: {
          id: user.id,
          organizationId: user.organizationId,
          name: user.name,
          email: user.email,
          role: effectiveRole,
          emailNotifications: user.emailNotifications ?? true,
          passwordSetupRequired: false,
          mfaEnabled: Boolean((user as any).mfaEnabled),
          createdAt: user.createdAt.toISOString(),
        },
        organization: org
          ? {
              id: org.id,
              name: org.name,
              type: org.type as OrgType,
              primaryRegion: org.primaryRegion,
              primaryFramework: org.primaryFramework,
              onboardingCompleted: org.onboardingCompleted,
              createdAt: org.createdAt.toISOString(),
              licenseState: evalLicense.state,
              isReadOnly: evalLicense.state === 'EXPIRED',
            }
          : null,
        tokens,
        capabilities,
      };
    });
  }

  private async issueSessionTokens(
    userId: string,
    email: string,
    organizationId: string,
    role: string,
    authMethod: string,
    familyId?: string,
  ) {
    const tokens = this.generateTokens(userId, email, organizationId, role);
    const rtModel = (this.prisma as any)?.refreshTokenSession;
    if (typeof rtModel?.create === 'function') {
      try {
        const tokenHash = crypto
          .createHash('sha256')
          .update(tokens.refreshToken)
          .digest('hex');
        await rtModel.create({
          data: {
            organizationId,
            userId,
            familyId: familyId || crypto.randomUUID(),
            tokenHash,
            authMethod,
            lastActivityAt: new Date(),
            expiresAt: new Date(Date.now() + 7 * 86_400_000),
          },
        });
      } catch {
        // Non-fatal in unit test mocks
      }
    }
    return tokens;
  }

  async getMe(userId: string): Promise<AuthResponseDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { organization: true },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    // Server-Side Organization License Gate Check for session bootstrap
    const { evalLicense, capabilities, consentLicenseState } = await this.runInResolvedOrgOrSystem(
      user.organizationId,
      async () => {
        const evalLic = await this.licenseVerificationService.getEvaluatedStateForOrganization(
          user.organizationId,
        );

        if (evalLic.state === 'UNLICENSED' || evalLic.state === 'INVALID_OR_UNAVAILABLE') {
          throw new ForbiddenException({
            statusCode: 403,
            error: 'Forbidden',
            message:
              "Your organization is not currently licensed for OMNiGRC. Please contact your organization's administrator or Arav Innovations.",
            code: 'ORGANIZATION_NOT_LICENSED',
          });
        }

        if (evalLic.state === 'SUSPENDED' || evalLic.state === 'REVOKED') {
          throw new ForbiddenException({
            statusCode: 403,
            error: 'Forbidden',
            message: 'Product access for this organization has been suspended or revoked.',
            code: 'PRODUCT_ACCESS_REVOKED',
          });
        }

        const caps = await this.effectiveResolver.resolveAllEffectiveStates(user.organizationId);
        const consentLic = await this.licenseVerificationService.evaluateConsentLicenseAccess?.(
          user.organizationId,
        );
        return { evalLicense: evalLic, capabilities: caps, consentLicenseState: consentLic };
      },
    );

    const isReadOnly = evalLicense.state === 'EXPIRED';
    const tokens = this.generateTokens(user.id, user.email, user.organizationId, user.role);

    return {
      user: {
        id: user.id,
        organizationId: user.organizationId,
        name: user.name,
        email: user.email,
        role: user.role as Role,
        emailNotifications: user.emailNotifications,
        passwordSetupRequired: user.passwordSetupRequired ?? false,
        createdAt: user.createdAt.toISOString(),
        mfaEnabled: Boolean((user as any).mfaEnabled),
        mfaEnrolmentRequired: Boolean(
          (user as any).authSource !== 'OIDC' &&
            Boolean((user.organization as any)?.requireMfaForPrivileged) &&
            (user.role === Role.ADMIN || user.role === Role.PRIVACY_OFFICER) &&
            !(user as any).mfaEnabled,
        ),
      } as any,
      organization: {
        id: user.organization.id,
        name: user.organization.name,
        type: user.organization.type as OrgType,
        parentOrganizationId: user.organization.parentOrganizationId,
        primaryRegion: user.organization.primaryRegion,
        primaryFramework: user.organization.primaryFramework,
        onboardingCompleted: user.organization.onboardingCompleted,
        createdAt: user.organization.createdAt.toISOString(),
        licenseState: evalLicense.state,
        isReadOnly,
        ...(consentLicenseState ? { consentLicenseState } : {}),
      } as any,
      tokens,
      capabilities,
    };
  }

  async updatePreferences(userId: string, emailNotifications: boolean) {
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { emailNotifications },
    });

    return {
      id: updated.id,
      emailNotifications: updated.emailNotifications,
    };
  }

  async completeOnboarding(userId: string, dto: OnboardingCompleteDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { organization: true },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const updateData: any = { onboardingCompleted: true };
    if (dto.primaryFramework) {
      updateData.primaryFramework = dto.primaryFramework;
    }

    await this.prisma.organization.update({
      where: { id: user.organizationId },
      data: updateData,
    });

    let importedAssetCount = 0;
    if (dto.assets && dto.assets.length > 0) {
      const assetData = dto.assets.map((asset) => ({
        organizationId: user.organizationId,
        name: asset.name,
        type: asset.type || ('SOFTWARE' as AssetType),
        owner: asset.owner || user.name,
        criticality: asset.criticality || ('MEDIUM' as AssetCriticality),
        createdById: userId,
      }));

      await this.prisma.asset.createMany({
        data: assetData,
      });
      importedAssetCount = assetData.length;
    }

    await this.auditLogsService.log({
      organizationId: user.organizationId,
      actorId: userId,
      action: 'ONBOARDING_COMPLETED',
      entityType: 'Organization',
      entityId: user.organizationId,
      metadata: {
        primaryFramework: dto.primaryFramework || null,
        importedAssetCount,
      },
    });

    return {
      success: true,
      onboardingCompleted: true,
      primaryFramework: dto.primaryFramework || null,
      importedAssetCount,
    };
  }

  // --- Secure Invitation Flow Methods ---

  async createInvitation(adminUserId: string, dto: CreateInvitationDto): Promise<InvitationDto> {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminUserId },
      include: { organization: true },
    });

    if (!admin || !admin.organizationId) {
      throw new UnauthorizedException('Admin user not found');
    }

    const targetEmail = dto.email.toLowerCase().trim();

    // Check if target user already exists in the SAME organization
    const existingSameOrgUser = await this.prisma.user.findFirst({
      where: {
        email: targetEmail,
        organizationId: admin.organizationId,
      },
    });

    if (existingSameOrgUser) {
      throw new ConflictException('User is already a member of this organization');
    }

    // Revoke any previous PENDING invitations for this email in this organization
    await this.prisma.invitation.updateMany({
      where: {
        organizationId: admin.organizationId,
        email: targetEmail,
        status: InvitationStatus.PENDING,
      },
      data: {
        status: InvitationStatus.REVOKED,
        revokedAt: new Date(),
      },
    });

    // Generate cryptographically secure random token (32-byte hex)
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7-day expiration

    const invitation = await this.prisma.invitation.create({
      data: {
        organizationId: admin.organizationId,
        email: targetEmail,
        role: dto.role || Role.ANALYST,
        invitedById: adminUserId,
        tokenHash,
        expiresAt,
        status: InvitationStatus.PENDING,
      },
    });

    // Construct raw token URL ONLY for immediate response to authorized admin and email dispatch
    const baseUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://app.omnigrc.co';
    const inviteUrl = `${baseUrl}/invite/accept?token=${rawToken}`;

    // Dispatch Resend email (errors caught gracefully so manual link remains copyable & usable)
    let emailSent = false;
    try {
      emailSent = await this.resendMailerService.sendEmail(
        {
          to: targetEmail,
          subject: `Invitation to join ${admin.organization.name} on OMNiGRC`,
          html: renderInvitationEmailHtml({
            inviterName: admin.name || admin.email,
            orgName: admin.organization.name,
            role: invitation.role,
            inviteUrl,
            expiresAt: invitation.expiresAt,
          }),
        },
        PriorityLevel.P0,
      );
    } catch (err: any) {
      this.logger.error(`Resend email dispatch error for ${targetEmail}: ${err.message}`);
    }

    await this.auditLogsService.log({
      organizationId: admin.organizationId,
      actorId: adminUserId,
      action: 'INVITATION_CREATED',
      entityType: 'Invitation',
      entityId: invitation.id,
      metadata: {
        invitedEmail: targetEmail,
        role: invitation.role,
        expiresAt: invitation.expiresAt.toISOString(),
        emailSent,
      },
    });

    return {
      id: invitation.id,
      organizationId: invitation.organizationId,
      email: invitation.email,
      role: invitation.role as Role,
      invitedById: invitation.invitedById,
      status: invitation.status as InvitationStatus,
      expiresAt: invitation.expiresAt.toISOString(),
      createdAt: invitation.createdAt.toISOString(),
      inviteUrl, // Returned ONLY on creation/resend/copy-link to authorized admin
    };
  }

  async listInvitations(adminUserId: string): Promise<InvitationDto[]> {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminUserId },
    });

    if (!admin) {
      throw new UnauthorizedException('User not found');
    }

    // Automatically transition past-due PENDING invitations to EXPIRED
    await this.prisma.invitation.updateMany({
      where: {
        organizationId: admin.organizationId,
        status: InvitationStatus.PENDING,
        expiresAt: { lt: new Date() },
      },
      data: {
        status: InvitationStatus.EXPIRED,
      },
    });

    const invitations = await this.prisma.invitation.findMany({
      where: {
        organizationId: admin.organizationId,
      },
      orderBy: { createdAt: 'desc' },
    });

    // Note: inviteUrl / rawToken is intentionally EXCLUDED from list API for security
    return invitations.map((inv) => ({
      id: inv.id,
      organizationId: inv.organizationId,
      email: inv.email,
      role: inv.role as Role,
      invitedById: inv.invitedById,
      status: inv.status as InvitationStatus,
      expiresAt: inv.expiresAt.toISOString(),
      createdAt: inv.createdAt.toISOString(),
      acceptedAt: inv.acceptedAt ? inv.acceptedAt.toISOString() : undefined,
      revokedAt: inv.revokedAt ? inv.revokedAt.toISOString() : undefined,
    }));
  }

  async validateInvitation(rawToken: string): Promise<ValidateInvitationResponseDto> {
    if (!rawToken || rawToken.trim() === '') {
      return { valid: false, reason: 'Invitation token is missing' };
    }

    const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
    const resolvedOrgId = await this.lookupOrgIdForAuth(
      'SELECT public.lookup_invitation_org_for_token($1) AS "organizationId"',
      tokenHash,
    );

    return this.runInResolvedOrgOrSystem(resolvedOrgId, async () => {
      const invitation = await this.prisma.invitation.findUnique({
        where: { tokenHash },
        include: { organization: true },
      });

      if (!invitation) {
        return { valid: false, reason: 'Invalid or non-existent invitation token' };
      }

      if (invitation.status !== InvitationStatus.PENDING) {
        return { valid: false, reason: `Invitation token has been ${invitation.status.toLowerCase()}` };
      }

      if (invitation.expiresAt <= new Date()) {
        await this.prisma.invitation.update({
          where: { id: invitation.id },
          data: { status: InvitationStatus.EXPIRED },
        });
        return { valid: false, reason: 'Invitation token has expired' };
      }

      return {
        valid: true,
        organizationName: invitation.organization.name,
        email: invitation.email,
        role: invitation.role as Role,
        expiresAt: invitation.expiresAt.toISOString(),
      };
    });
  }

  async acceptInvitation(dto: AcceptInvitationDto): Promise<AuthResponseDto> {
    if (!dto.token || dto.token.trim() === '') {
      throw new BadRequestException('Invitation token is required');
    }

    const tokenHash = crypto.createHash('sha256').update(dto.token.trim()).digest('hex');
    const resolvedOrgId = await this.lookupOrgIdForAuth(
      'SELECT public.lookup_invitation_org_for_token($1) AS "organizationId"',
      tokenHash,
    );

    return this.runInResolvedOrgOrSystem(resolvedOrgId, async () => {
      const now = new Date();

      // 100% Atomic Transaction: User creation/lookup & invitation acceptance run in a single DB transaction
      const result = await this.prisma.$transaction(async (tx) => {
        // 1. Atomic status transition PENDING -> ACCEPTED to prevent concurrent double acceptance
        const updateResult = await tx.invitation.updateMany({
          where: {
            tokenHash,
            status: InvitationStatus.PENDING,
            expiresAt: { gt: now },
          },
          data: {
            status: InvitationStatus.ACCEPTED,
            acceptedAt: now,
          },
        });

        if (updateResult.count === 0) {
          const existing = await tx.invitation.findUnique({ where: { tokenHash } });
          if (!existing) {
            throw new BadRequestException('Invalid invitation token');
          }
          if (existing.status !== InvitationStatus.PENDING) {
            throw new BadRequestException(`Invitation is no longer valid (status: ${existing.status})`);
          }
          if (existing.expiresAt <= now) {
            await tx.invitation.update({
              where: { id: existing.id },
              data: { status: InvitationStatus.EXPIRED },
            });
            throw new BadRequestException('Invitation token has expired');
          }
          throw new BadRequestException('Invitation is no longer valid or has already been accepted');
        }

        const invitation = await tx.invitation.findUnique({
          where: { tokenHash },
          include: { organization: true },
        });

        if (!invitation) {
          throw new BadRequestException('Invitation not found');
        }

        // Derive recipient properties EXCLUSIVELY from trusted DB Invitation record
        const email = invitation.email;
        const organizationId = invitation.organizationId;
        const role = invitation.role;

        const existingUser = await tx.user.findUnique({
          where: { email },
          include: { organization: true },
        });

        let userToAuth: any;

        if (existingUser) {
          if (existingUser.organizationId !== organizationId) {
            throw new ConflictException(
              'Your user account belongs to another organization and cannot join this organization',
            );
          }
          // Preserve existing user's role: do NOT overwrite existingUser.role silently!
          // If the existing user requires password setup and provided a valid password in the invitation form,
          // establish their password securely now.
          if (existingUser.passwordSetupRequired) {
            if (!dto.password || dto.password.trim().length < 6) {
              throw new BadRequestException('Password must be at least 6 characters long');
            }
            const newPasswordHash = await bcrypt.hash(dto.password, 10);
            userToAuth = await tx.user.update({
              where: { id: existingUser.id },
              data: {
                passwordHash: newPasswordHash,
                passwordSetupRequired: false,
                ...(dto.name && dto.name.trim() ? { name: dto.name.trim() } : {}),
              },
              include: { organization: true },
            });
          } else {
            userToAuth = existingUser;
          }
        } else {
          if (!dto.password || dto.password.trim().length < 6) {
            throw new BadRequestException('Password must be at least 6 characters long');
          }

          const passwordHash = await bcrypt.hash(dto.password, 10);
          const userName = dto.name || email.split('@')[0];

          userToAuth = await tx.user.create({
            data: {
              organizationId,
              name: userName,
              email,
              passwordHash,
              role: role as Role,
              passwordSetupRequired: false,
            },
            include: { organization: true },
          });
        }

        return { userToAuth, invitation };
      });

      const { userToAuth, invitation } = result;

      await this.auditLogsService.log({
        organizationId: invitation.organizationId,
        actorId: userToAuth.id,
        action: 'INVITATION_ACCEPTED',
        entityType: 'Invitation',
        entityId: invitation.id,
        metadata: {
          userEmail: invitation.email,
          role: invitation.role,
        },
      });

      const tokens = this.generateTokens(userToAuth.id, userToAuth.email, userToAuth.organizationId, userToAuth.role);

      return {
        user: {
          id: userToAuth.id,
          organizationId: userToAuth.organizationId,
          name: userToAuth.name,
          email: userToAuth.email,
          role: userToAuth.role as Role,
          emailNotifications: userToAuth.emailNotifications ?? true,
          passwordSetupRequired: userToAuth.passwordSetupRequired ?? false,
          createdAt: userToAuth.createdAt.toISOString(),
        },
        organization: {
          id: userToAuth.organization.id,
          name: userToAuth.organization.name,
          primaryRegion: userToAuth.organization.primaryRegion,
          primaryFramework: userToAuth.organization.primaryFramework,
          onboardingCompleted: userToAuth.organization.onboardingCompleted,
          createdAt: userToAuth.organization.createdAt.toISOString(),
        },
        tokens,
      };
    });
  }

  async revokeInvitation(adminUserId: string, invitationId: string) {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminUserId },
    });

    if (!admin) {
      throw new UnauthorizedException('User not found');
    }

    const invitation = await this.prisma.invitation.findUnique({
      where: { id: invitationId },
    });

    // Tenant Isolation Enforcement: Ensure invitation belongs to admin's organization!
    if (!invitation || invitation.organizationId !== admin.organizationId) {
      throw new NotFoundException('Invitation not found');
    }

    if (invitation.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(`Cannot revoke an invitation that is ${invitation.status}`);
    }

    const updated = await this.prisma.invitation.update({
      where: { id: invitationId },
      data: {
        status: InvitationStatus.REVOKED,
        revokedAt: new Date(),
      },
    });

    await this.auditLogsService.log({
      organizationId: admin.organizationId,
      actorId: adminUserId,
      action: 'INVITATION_REVOKED',
      entityType: 'Invitation',
      entityId: updated.id,
      metadata: { email: updated.email },
    });

    return { success: true, message: 'Invitation revoked successfully' };
  }

  async resendInvitation(adminUserId: string, invitationId: string): Promise<InvitationDto> {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminUserId },
      include: { organization: true },
    });

    if (!admin) {
      throw new UnauthorizedException('User not found');
    }

    const oldInvitation = await this.prisma.invitation.findUnique({
      where: { id: invitationId },
    });

    // Tenant Isolation Check
    if (!oldInvitation || oldInvitation.organizationId !== admin.organizationId) {
      throw new NotFoundException('Invitation not found');
    }

    // Revoke old invitation token
    await this.prisma.invitation.update({
      where: { id: invitationId },
      data: {
        status: InvitationStatus.REVOKED,
        revokedAt: new Date(),
      },
    });

    // Issue fresh 32-byte hex token & invitation
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const newInvitation = await this.prisma.invitation.create({
      data: {
        organizationId: admin.organizationId,
        email: oldInvitation.email,
        role: oldInvitation.role,
        invitedById: adminUserId,
        tokenHash,
        expiresAt,
        status: InvitationStatus.PENDING,
      },
    });

    const baseUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://app.omnigrc.co';
    const inviteUrl = `${baseUrl}/invite/accept?token=${rawToken}`;

    let emailSent = false;
    try {
      emailSent = await this.resendMailerService.sendEmail(
        {
          to: newInvitation.email,
          subject: `Invitation to join ${admin.organization.name} on OMNiGRC`,
          html: renderInvitationEmailHtml({
            inviterName: admin.name || admin.email,
            orgName: admin.organization.name,
            role: newInvitation.role,
            inviteUrl,
            expiresAt: newInvitation.expiresAt,
          }),
        },
        PriorityLevel.P0,
      );
    } catch (err: any) {
      this.logger.error(`Resend email error for ${newInvitation.email}: ${err.message}`);
    }

    await this.auditLogsService.log({
      organizationId: admin.organizationId,
      actorId: adminUserId,
      action: 'INVITATION_RESENT',
      entityType: 'Invitation',
      entityId: newInvitation.id,
      metadata: {
        invitedEmail: newInvitation.email,
        previousInvitationId: oldInvitation.id,
        emailSent,
      },
    });

    return {
      id: newInvitation.id,
      organizationId: newInvitation.organizationId,
      email: newInvitation.email,
      role: newInvitation.role as Role,
      invitedById: newInvitation.invitedById,
      status: newInvitation.status as InvitationStatus,
      expiresAt: newInvitation.expiresAt.toISOString(),
      createdAt: newInvitation.createdAt.toISOString(),
      inviteUrl,
    };
  }

  async copyInviteLink(adminUserId: string, invitationId: string): Promise<InvitationDto> {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminUserId },
      include: { organization: true },
    });

    if (!admin) {
      throw new UnauthorizedException('User not found');
    }

    const oldInvitation = await this.prisma.invitation.findUnique({
      where: { id: invitationId },
    });

    // Tenant Ownership Check
    if (!oldInvitation || oldInvitation.organizationId !== admin.organizationId) {
      throw new NotFoundException('Invitation not found');
    }

    if (oldInvitation.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(`Cannot copy link for an invitation that is ${oldInvitation.status}`);
    }

    // Revoke previous token
    await this.prisma.invitation.update({
      where: { id: invitationId },
      data: {
        status: InvitationStatus.REVOKED,
        revokedAt: new Date(),
      },
    });

    // Rotate and generate fresh 32-byte hex token & invitation
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const newInvitation = await this.prisma.invitation.create({
      data: {
        organizationId: admin.organizationId,
        email: oldInvitation.email,
        role: oldInvitation.role,
        invitedById: adminUserId,
        tokenHash,
        expiresAt,
        status: InvitationStatus.PENDING,
      },
    });

    const baseUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://app.omnigrc.co';
    const inviteUrl = `${baseUrl}/invite/accept?token=${rawToken}`;

    await this.auditLogsService.log({
      organizationId: admin.organizationId,
      actorId: adminUserId,
      action: 'INVITATION_LINK_COPIED',
      entityType: 'Invitation',
      entityId: newInvitation.id,
      metadata: {
        invitedEmail: newInvitation.email,
        previousInvitationId: oldInvitation.id,
      },
    });

    return {
      id: newInvitation.id,
      organizationId: newInvitation.organizationId,
      email: newInvitation.email,
      role: newInvitation.role as Role,
      invitedById: newInvitation.invitedById,
      status: newInvitation.status as InvitationStatus,
      expiresAt: newInvitation.expiresAt.toISOString(),
      createdAt: newInvitation.createdAt.toISOString(),
      inviteUrl,
    };
  }

  async setupPassword(userId: string, dto: SetupPasswordDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (!dto.newPassword || dto.newPassword.trim().length < 6) {
      throw new BadRequestException('Password must be at least 6 characters long');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 10);

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        passwordSetupRequired: false,
      },
    });

    await this.auditLogsService.log({
      organizationId: user.organizationId,
      actorId: userId,
      action: 'PASSWORD_UPDATED',
      entityType: 'User',
      entityId: userId,
      metadata: { email: user.email },
    });

    return { success: true, message: 'Password updated successfully' };
  }

  async inviteTeamMember(userId: string, dto: InviteTeamMemberDto) {
    const inv = await this.createInvitation(userId, {
      email: dto.email,
      role: dto.role,
      name: dto.name,
    });

    return {
      id: inv.id,
      email: inv.email,
      role: inv.role,
      message: 'Invitation dispatched successfully',
      inviteUrl: inv.inviteUrl,
    };
  }

  async switchContext(
    userId: string,
    homeOrgId: string,
    userRole: Role,
    dto: SwitchContextDto,
  ): Promise<SwitchContextResponseDto> {
    // 1. Verify requesting user has an approved MSSP role
    if (userRole !== Role.MSSP_ADMIN && userRole !== Role.MSSP_ANALYST) {
      await this.auditLogsService.log({
        organizationId: homeOrgId,
        actorId: userId,
        action: 'MSSP_CONTEXT_SWITCH_FAILED',
        entityType: 'Organization',
        entityId: dto?.targetOrganizationId || 'UNKNOWN',
        metadata: { reason: 'User does not possess an MSSP role', userRole },
      });
      throw new ForbiddenException('Only MSSP roles (MSSP_ADMIN, MSSP_ANALYST) can perform context switching.');
    }

    // 2. Load user's home organization from DB and confirm it is an MSSP_PROVIDER
    const homeOrg = await this.prisma.organization.findUnique({
      where: { id: homeOrgId },
    });

    if (!homeOrg || homeOrg.type !== OrgType.MSSP_PROVIDER) {
      await this.auditLogsService.log({
        organizationId: homeOrgId,
        actorId: userId,
        action: 'MSSP_CONTEXT_SWITCH_FAILED',
        entityType: 'Organization',
        entityId: dto?.targetOrganizationId || 'UNKNOWN',
        metadata: { reason: 'Home organization is not an MSSP Provider', orgType: homeOrg?.type },
      });
      throw new ForbiddenException('Context switching is only permitted for MSSP Provider organizations.');
    }

    // 3. Load target organization
    if (!dto || !dto.targetOrganizationId) {
      throw new BadRequestException('targetOrganizationId is required');
    }

    const targetOrg = await this.prisma.organization.findUnique({
      where: { id: dto.targetOrganizationId },
    });

    if (!targetOrg) {
      await this.auditLogsService.log({
        organizationId: homeOrgId,
        actorId: userId,
        action: 'MSSP_CONTEXT_SWITCH_FAILED',
        entityType: 'Organization',
        entityId: dto.targetOrganizationId,
        metadata: { reason: 'Target organization does not exist' },
      });
      throw new NotFoundException('Target organization not found.');
    }

    // 4. Confirm target organization is directly managed by user's MSSP organization
    if (targetOrg.parentOrganizationId !== homeOrgId) {
      await this.auditLogsService.log({
        organizationId: homeOrgId,
        actorId: userId,
        action: 'MSSP_CONTEXT_SWITCH_FAILED',
        entityType: 'Organization',
        entityId: targetOrg.id,
        metadata: {
          reason: 'Target organization is not managed by this MSSP',
          targetParentOrganizationId: targetOrg.parentOrganizationId,
          homeOrganizationId: homeOrgId,
        },
      });
      throw new ForbiddenException('Target organization is not managed by your MSSP provider.');
    }

    // 5. Reject if target organization is an MSSP Provider itself
    if (targetOrg.type === OrgType.MSSP_PROVIDER) {
      await this.auditLogsService.log({
        organizationId: homeOrgId,
        actorId: userId,
        action: 'MSSP_CONTEXT_SWITCH_FAILED',
        entityType: 'Organization',
        entityId: targetOrg.id,
        metadata: { reason: 'Target organization cannot be an MSSP Provider' },
      });
      throw new ForbiddenException('Cannot switch context to another MSSP Provider organization.');
    }

    // Authoritative Organization Control State Check for MSSP target child organization
    const { targetControlProjection, existingMembership } = await this.runInResolvedOrgOrSystem(
      targetOrg.id,
      async () => {
        const controlProj = await this.prisma.organizationControlStateProjection.findUnique({
          where: { organizationId: targetOrg.id },
        });
        const membership = this.prisma.organizationMembership
          ? await this.prisma.organizationMembership.findUnique({
              where: {
                organizationId_userId: {
                  organizationId: targetOrg.id,
                  userId,
                },
              },
            })
          : null;
        return { targetControlProjection: controlProj, existingMembership: membership };
      },
    );

    if (targetControlProjection) {
      if (targetControlProjection.state === 'DISABLED') {
        await this.auditLogsService.log({
          organizationId: homeOrgId,
          actorId: userId,
          action: 'MSSP_CONTEXT_SWITCH_FAILED',
          entityType: 'Organization',
          entityId: targetOrg.id,
          metadata: { reason: 'Target organization is disabled by platform control state authority' },
        });
        throw new ForbiddenException({
          statusCode: 403,
          error: 'Forbidden',
          message: 'Target organization access is disabled by platform control authority.',
          code: 'ORGANIZATION_DISABLED',
        });
      }
      if (targetControlProjection.state === 'DECOMMISSIONED') {
        await this.auditLogsService.log({
          organizationId: homeOrgId,
          actorId: userId,
          action: 'MSSP_CONTEXT_SWITCH_FAILED',
          entityType: 'Organization',
          entityId: targetOrg.id,
          metadata: { reason: 'Target organization is decommissioned' },
        });
        throw new ForbiddenException({
          statusCode: 403,
          error: 'Forbidden',
          message: 'Target organization has been decommissioned.',
          code: 'ORGANIZATION_DECOMMISSIONED',
        });
      }
    }

    // 6. Fetch user details
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new UnauthorizedException('User not found.');
    }

    // 7. Validate existing OrganizationMembership in target organization (if present)
    if (existingMembership && existingMembership.status !== ProductAccessStatus.ACTIVE) {
      await this.auditLogsService.log({
        organizationId: homeOrgId,
        actorId: userId,
        action: 'MSSP_CONTEXT_SWITCH_FAILED',
        entityType: 'Organization',
        entityId: targetOrg.id,
        metadata: {
          reason: `User membership in target organization is ${existingMembership.status.toLowerCase()}`,
          membershipStatus: existingMembership.status,
        },
      });
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        message: `User membership in target organization has been ${existingMembership.status.toLowerCase()}.`,
        code: 'PRODUCT_ACCESS_REVOKED',
        productAccessStatus: existingMembership.status,
      });
    }

    // 8. Issue short-lived context token (15 minutes) with actingViaMsspId claim derived from homeOrgId
    const payload = {
      sub: user.id,
      email: user.email,
      organizationId: targetOrg.id,
      role: user.role as Role,
      actingViaMsspId: homeOrgId,
    };

    const accessToken = this.jwtService.sign(payload, {
      secret: getRequiredSecret('JWT_SECRET'),
      expiresIn: '15m',
    });

    // 9. Log successful audit event with source/home MSSP org and target org
    await this.auditLogsService.log({
      organizationId: homeOrgId,
      actorId: userId,
      action: 'MSSP_CONTEXT_SWITCHED',
      entityType: 'Organization',
      entityId: targetOrg.id,
      metadata: {
        sourceOrganizationId: homeOrgId,
        targetOrganizationId: targetOrg.id,
        targetOrganizationName: targetOrg.name,
        actorRole: user.role,
      },
    });

    const capabilities = await this.runInResolvedOrgOrSystem(targetOrg.id, () =>
      this.effectiveResolver.resolveAllEffectiveStates(targetOrg.id),
    );

    return {
      accessToken,
      expiresIn: '15m',
      targetOrganization: {
        id: targetOrg.id,
        name: targetOrg.name,
        type: targetOrg.type as any,
        parentOrganizationId: targetOrg.parentOrganizationId,
        primaryRegion: targetOrg.primaryRegion,
        primaryFramework: targetOrg.primaryFramework,
        onboardingCompleted: targetOrg.onboardingCompleted,
        createdAt: targetOrg.createdAt.toISOString(),
      },
      actingViaMsspId: homeOrgId,
      capabilities,
    };
  }

  async getCapabilities(organizationId: string) {
    return this.effectiveResolver.resolveAllEffectiveStates(organizationId);
  }

  private generateTokens(userId: string, email: string, organizationId: string, role: string) {
    const payload = { sub: userId, email, organizationId, role, jti: crypto.randomUUID() };

    const accessToken = this.jwtService.sign(payload, {
      secret: getRequiredSecret('JWT_SECRET'),
      expiresIn: '15m',
    });

    const refreshToken = this.jwtService.sign(payload, {
      secret: getRequiredSecret('JWT_REFRESH_SECRET'),
      expiresIn: '7d',
    });

    return { accessToken, refreshToken };
  }
}
