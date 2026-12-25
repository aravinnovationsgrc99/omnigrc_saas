import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import {
  ConsentApiKeyGuard,
  ConsentApiKeyTenantInterceptor,
  RequireConsentKeyCapability,
  RequireConsentKeyScope,
  RequireConsentKeyType,
} from '../consent/consent-api-key.guard';
import { BypassLicenseCheck } from '../common/decorators/requires-active-license.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequireCapability } from '../common/decorators/require-capability.decorator';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import { Role } from '@omnigrc/shared';
import { DataDiscoveryService } from './data-discovery.service';

function toAuthCtx(user: any): ResourceAuthContext {
  return {
    userId: user?.userId || user?.id || user?.sub,
    organizationId: user.organizationId,
    role: user.role,
  };
}

/**
 * Inbound Discovery API (J1)
 * Auth: SECRET ConsentApiKey with scope `data:write` (per-tenant, rate limited, idempotent).
 */
@Controller('v1/data')
@SkipThrottle()
@BypassLicenseCheck()
@UseGuards(ConsentApiKeyGuard)
@UseInterceptors(ConsentApiKeyTenantInterceptor)
export class DataDiscoveryV1Controller {
  constructor(private readonly discoveryService: DataDiscoveryService) {}

  @Post('elements/batch')
  @RequireConsentKeyCapability('DATA_GOVERNANCE')
  @RequireConsentKeyType('SECRET')
  @RequireConsentKeyScope('data:write')
  batchUpsertElements(@Req() req: any, @Body() body: { elements?: any[]; dryRun?: boolean }) {
    return this.discoveryService.batchUpsertElements(
      req.consentApiKey.organizationId,
      req.user.userId,
      req.consentApiKey.name || 'DISCOVERY_API',
      body,
    );
  }

  @Post('findings')
  @RequireConsentKeyCapability('DATA_GOVERNANCE')
  @RequireConsentKeyType('SECRET')
  @RequireConsentKeyScope('data:write')
  ingestFinding(@Req() req: any, @Body() body: any) {
    return this.discoveryService.ingestFinding(
      req.consentApiKey.organizationId,
      req.user.userId,
      req.consentApiKey.id,
      req.consentApiKey.name || 'DISCOVERY_API',
      body,
    );
  }
}

/**
 * Authenticated Data Inventory Findings & Minimal System Register Endpoints (J0.4, J1, J2)
 */
@Controller('data-inventory')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
@RequireCapability('DATA_GOVERNANCE')
export class DataDiscoveryController {
  constructor(private readonly discoveryService: DataDiscoveryService) {}

  @Get('systems')
  listSystems(@CurrentUser() user: any) {
    return this.discoveryService.listSystems(user.organizationId);
  }

  @Post('systems')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  createSystem(
    @CurrentUser() user: any,
    @Body() dto: { name: string; owner?: string; type?: string; environment?: string; assetId?: string },
  ) {
    const authCtx = toAuthCtx(user);
    return this.discoveryService.createSystem(user.organizationId, authCtx.userId, dto);
  }

  @Delete('systems/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  deleteSystem(@CurrentUser() user: any, @Param('id') id: string) {
    const authCtx = toAuthCtx(user);
    return this.discoveryService.deleteSystem(user.organizationId, authCtx.userId, id);
  }

  @Get('findings')
  listFindings(
    @CurrentUser() user: any,
    @Query('type') type?: string,
    @Query('reviewStatus') reviewStatus?: string,
    @Query('actionType') actionType?: string,
  ) {
    return this.discoveryService.listFindings(user.organizationId, {
      type,
      reviewStatus,
      actionType,
    });
  }

  @Post('findings/:id/review')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  reviewFinding(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body()
    dto: { decision: 'ACCEPT' | 'EDIT' | 'REJECT'; note?: string; category?: string; sensitivity?: string },
  ) {
    return this.discoveryService.reviewFinding(user.organizationId, toAuthCtx(user), id, dto);
  }

  @Post('findings/:id/request-approval')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  requestFindingApproval(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { note?: string },
  ) {
    return this.discoveryService.requestFindingActionApproval(
      user.organizationId,
      toAuthCtx(user),
      id,
      dto,
    );
  }

  @Post('findings/:id/decide-approval')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  decideFindingApproval(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: { action: 'APPROVE' | 'REJECT'; comment?: string },
  ) {
    return this.discoveryService.decideFindingActionApproval(
      user.organizationId,
      toAuthCtx(user),
      id,
      dto,
    );
  }
}
