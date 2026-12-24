import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@omnigrc/shared';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { Roles } from './decorators/roles.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { BypassLicenseCheck } from '../common/decorators/requires-active-license.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { TenantContext } from '../tenant/tenant.context';
import { MfaService } from './mfa.service';
import { OidcService } from './oidc.service';
import { AuthService } from './auth.service';

@Controller('auth')
@BypassLicenseCheck()
export class OidcMfaController {
  constructor(
    private readonly oidcService: OidcService,
    private readonly mfaService: MfaService,
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  // ==========================================
  // K3: OIDC SSO
  // ==========================================

  @Get('sso/oidc/config')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  getOidcConfig(@CurrentUser('organizationId') orgId: string) {
    return this.oidcService.getConfig(orgId);
  }

  @Put('sso/oidc/config')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  upsertOidcConfig(
    @CurrentUser('organizationId') orgId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: any,
  ) {
    return this.oidcService.upsertConfig(orgId, actorId, dto);
  }

  @Get('sso/oidc/start')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  startOidc(
    @Query('organizationId') orgId: string,
    @Query('redirectUri') redirectUri: string,
  ) {
    return this.oidcService.startAuthorization(orgId, redirectUri);
  }

  @Post('sso/oidc/callback')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  completeOidc(@Body() body: { state: string; code: string }) {
    return this.authService.completeOidcLogin(body.state, body.code);
  }

  // ==========================================
  // K4: TOTP MFA
  // ==========================================

  @Post('mfa/enrol/start')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  mfaEnrolStart(
    @CurrentUser('organizationId') orgId: string,
    @CurrentUser('userId') userId: string,
  ) {
    return this.mfaService.enrolStart(orgId, userId);
  }

  @Post('mfa/enrol/confirm')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  mfaEnrolConfirm(
    @CurrentUser('organizationId') orgId: string,
    @CurrentUser('userId') userId: string,
    @Body('code') code: string,
  ) {
    return this.mfaService.enrolConfirm(orgId, userId, code);
  }

  @Post('mfa/disable')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  mfaDisable(
    @CurrentUser('organizationId') orgId: string,
    @CurrentUser('userId') userId: string,
    @Body('code') code: string,
  ) {
    return this.mfaService.disableMfa(orgId, userId, code);
  }

  // ==========================================
  // K4/K5: Org Security Policy (MFA & Idle Timeout)
  // ==========================================

  @Get('security-policy')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.MSSP_ADMIN, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR)
  async getSecurityPolicy(@CurrentUser('organizationId') orgId: string) {
    return TenantContext.run({ organizationId: orgId }, async () => {
      const org = await this.prisma.organization.findUnique({
        where: { id: orgId },
        select: {
          requireMfaForPrivileged: true,
          sessionIdleTimeoutMinutes: true,
        },
      });
      return {
        requireMfaForPrivileged: org?.requireMfaForPrivileged ?? false,
        sessionIdleTimeoutMinutes: org?.sessionIdleTimeoutMinutes ?? 480,
      };
    });
  }

  @Put('security-policy')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  async updateSecurityPolicy(
    @CurrentUser('organizationId') orgId: string,
    @CurrentUser('userId') actorId: string,
    @Body()
    dto: { requireMfaForPrivileged?: boolean; sessionIdleTimeoutMinutes?: number },
  ) {
    if (dto.sessionIdleTimeoutMinutes !== undefined) {
      const mins = Number(dto.sessionIdleTimeoutMinutes);
      if (!Number.isFinite(mins) || mins < 5 || mins > 10080) {
        throw new BadRequestException('sessionIdleTimeoutMinutes must be between 5 and 10080.');
      }
    }
    return TenantContext.run({ organizationId: orgId }, async () => {
      const updated = await this.prisma.organization.update({
        where: { id: orgId },
        data: {
          ...(dto.requireMfaForPrivileged !== undefined
            ? { requireMfaForPrivileged: Boolean(dto.requireMfaForPrivileged) }
            : {}),
          ...(dto.sessionIdleTimeoutMinutes !== undefined
            ? { sessionIdleTimeoutMinutes: Number(dto.sessionIdleTimeoutMinutes) }
            : {}),
        },
        select: {
          requireMfaForPrivileged: true,
          sessionIdleTimeoutMinutes: true,
        },
      });
      await this.auditLogsService.log({
        organizationId: orgId,
        actorId,
        action: 'ORG_SECURITY_POLICY_UPDATED',
        entityType: 'Organization',
        entityId: orgId,
        metadata: updated,
      });
      return updated;
    });
  }
}
