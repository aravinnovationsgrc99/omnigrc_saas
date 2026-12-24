import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequireCapability } from '../common/decorators/require-capability.decorator';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import { Role } from '@omnigrc/shared';
import { AccessGovernanceService } from './access-governance.service';

function toAuthCtx(user: any): ResourceAuthContext {
  return {
    userId: user?.userId || user?.id || user?.sub,
    organizationId: user.organizationId,
    role: user.role,
  };
}

@Controller('access-governance')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(
  Role.ADMIN,
  Role.ANALYST,
  Role.EXTERNAL_AUDITOR,
  Role.MSSP_ADMIN,
  Role.MSSP_ANALYST,
)
@RequireCapability('ACCESS_GOVERNANCE')
export class AccessGovernanceController {
  constructor(private readonly service: AccessGovernanceService) {}

  @Get('options')
  getOptions(@CurrentUser() user: any) {
    return this.service.getOptions(user.organizationId);
  }

  @Get('resources')
  listResources(@CurrentUser() user: any) {
    return this.service.listResources(user.organizationId);
  }

  @Post('resources')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  createResource(@CurrentUser() user: any, @Body() dto: any) {
    return this.service.createResource(user.organizationId, toAuthCtx(user), dto);
  }

  @Delete('resources/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  deleteResource(@CurrentUser() user: any, @Param('id') id: string) {
    return this.service.deleteResource(user.organizationId, toAuthCtx(user), id);
  }

  @Get('requests')
  listRequests(@CurrentUser() user: any, @Query('mine') mine?: string) {
    const authCtx = toAuthCtx(user);
    return this.service.listRequests(user.organizationId, {
      mineOnly: mine === 'true',
      userId: authCtx.userId,
    });
  }

  @Post('requests')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  createRequest(@CurrentUser() user: any, @Body() dto: any) {
    return this.service.createRequest(user.organizationId, toAuthCtx(user), dto);
  }

  @Post('requests/:id/decide')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  decideRequest(@CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.decideRequest(user.organizationId, toAuthCtx(user), id, dto);
  }

  @Get('grants')
  listGrants(
    @CurrentUser() user: any,
    @Query('status') status?: string,
    @Query('userId') userId?: string,
  ) {
    return this.service.listGrants(user.organizationId, { status, userId });
  }

  @Post('grants/:id/revoke')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  revokeGrant(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() body?: { reason?: string },
  ) {
    return this.service.revokeGrant(user.organizationId, toAuthCtx(user), id, body?.reason);
  }

  @Post('grants/evaluate-expiries')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  evaluateExpiries(@CurrentUser() user: any) {
    return this.service.evaluateAccessExpiries(user.organizationId);
  }

  @Get('campaigns')
  listCampaigns(@CurrentUser() user: any) {
    return this.service.listCampaigns(user.organizationId);
  }

  @Post('campaigns')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  createCampaign(@CurrentUser() user: any, @Body() dto: any) {
    return this.service.createCampaign(user.organizationId, toAuthCtx(user), dto);
  }

  @Post('campaigns/:id/items/:itemId/decide')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  decideCampaignItem(
    @CurrentUser() user: any,
    @Param('id') campaignId: string,
    @Param('itemId') itemId: string,
    @Body() dto: { decision: 'CERTIFY' | 'REVOKE'; note: string },
  ) {
    return this.service.decideCampaignItem(
      user.organizationId,
      toAuthCtx(user),
      campaignId,
      itemId,
      dto,
    );
  }

  @Post('campaigns/evaluate-sla')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  evaluateCampaignSla(@CurrentUser() user: any) {
    return this.service.evaluateCampaignSlaEscalations(user.organizationId);
  }

  @Get('campaigns/:id/report')
  async exportCampaignReport(
    @CurrentUser() user: any,
    @Param('id') campaignId: string,
    @Query('format') format: string,
    @Res() res: Response,
  ) {
    const fmt = (format || 'csv').toLowerCase();
    if (fmt !== 'csv' && fmt !== 'pdf') {
      throw new BadRequestException('format must be csv or pdf.');
    }
    const report = await this.service.exportCampaignReport(
      user.organizationId,
      campaignId,
      fmt,
    );
    res.setHeader('Content-Type', report.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${report.filename}"`);
    return res.send(report.buffer);
  }

  @Get('leavers')
  listLeavers(@CurrentUser() user: any) {
    return this.service.listLeavers(user.organizationId);
  }

  @Post('leavers/import')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  importLeavers(@CurrentUser() user: any, @Body() body: any) {
    return this.service.importLeavers(user.organizationId, toAuthCtx(user), body);
  }
}
