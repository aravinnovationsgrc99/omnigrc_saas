import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  BadRequestException,
  Req,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { BypassLicenseCheck } from '../common/decorators/requires-active-license.decorator';
import { Role } from '@omnigrc/shared';
import { ConsentService } from './consent.service';
import { ConsentIntegrationsService } from './consent-integrations.service';
import { ConsentGovernanceService } from './consent-governance.service';
import { ConsentLicenseGuard } from './consent-license.guard';
import { LicenseVerificationService } from '../license-verification/license-verification.service';
import {
  CreatePurposeDto,
  UpdatePurposeDto,
  CreateNoticeDto,
  UpdateNoticeDto,
  RecordConsentEventDto,
  CreateConsentApiKeyDto,
  CreateConsentIntegrationDto,
  UpdateConsentIntegrationDto,
  CreateDsrRequestDto,
  UpdateDsrRequestDto,
  UpdateConsentOrgSettingsDto,
  ReportViolationIncidentDto,
} from './dto/consent.dto';

@Controller('consent')
@BypassLicenseCheck()
@UseGuards(JwtAuthGuard, RolesGuard, ConsentLicenseGuard)
export class ConsentController {
  constructor(
    private readonly consentService: ConsentService,
    private readonly integrationsService: ConsentIntegrationsService,
    private readonly governanceService: ConsentGovernanceService,
    private readonly licenseVerificationService: LicenseVerificationService,
  ) {}

  @Get('license-status')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async getConsentLicenseStatus(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.licenseVerificationService.evaluateConsentLicenseAccess(organizationId);
  }

  // ==========================================
  // 1. PURPOSES
  // ==========================================

  @Get('purposes')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listPurposes(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.listPurposes(organizationId);
  }

  @Post('purposes')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async createPurpose(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: CreatePurposeDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.createPurpose(organizationId, actorId, dto);
  }

  @Patch('purposes/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async updatePurpose(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Body() dto: UpdatePurposeDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.updatePurpose(organizationId, actorId, id, dto);
  }

  @Delete('purposes/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async deletePurpose(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.deletePurpose(organizationId, actorId, id);
  }

  // ==========================================
  // 2. NOTICES
  // ==========================================

  @Get('notices')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listNotices(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.listNotices(organizationId);
  }

  @Post('notices')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async createNotice(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: CreateNoticeDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.createNotice(organizationId, actorId, dto);
  }

  @Patch('notices/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async updateNotice(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Body() dto: UpdateNoticeDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.updateNotice(organizationId, actorId, id, dto);
  }

  @Delete('notices/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async deleteNotice(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.deleteNotice(organizationId, actorId, id);
  }

  // ==========================================
  // 3. SUBJECTS, EVENTS, CHECKPOINT & OUTBOX
  // ==========================================

  @Get('subjects')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listSubjects(
    @CurrentUser('organizationId') organizationId: string,
    @Query('search') search?: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.listSubjects(organizationId, search);
  }

  @Post('events')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async recordEvent(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: RecordConsentEventDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.recordEvent(organizationId, actorId, dto);
  }

  @Get('subjects/:ref/state')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async getSubjectState(
    @CurrentUser('organizationId') organizationId: string,
    @Param('ref') ref: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.getSubjectState(organizationId, ref);
  }

  @Get('subjects/:ref/verify')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async verifySubjectChain(
    @CurrentUser('organizationId') organizationId: string,
    @Param('ref') ref: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.verifyChain(organizationId, ref);
  }

  @Get('subjects/:ref/export')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async exportSubjectConsent(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('ref') ref: string,
    @Res() res: Response,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    const { filename, csv } = await this.consentService.exportSubjectCsv(
      organizationId,
      actorId,
      ref,
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);
  }

  @Post('checkpoint')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async triggerCheckpoint(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.createChainCheckpoint(organizationId);
  }

  @Get('outbox/status')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async outboxStatus(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.getOutboxStatus(organizationId);
  }

  @Post('outbox/retry')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async retryOutbox(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.retryAuditOutbox(organizationId, true);
  }

  // ==========================================
  // 4. API KEYS MANAGEMENT
  // ==========================================

  @Get('api-keys')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listApiKeys(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.listApiKeys(organizationId);
  }

  @Post('api-keys')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async createApiKey(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: CreateConsentApiKeyDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.createApiKey(organizationId, actorId, dto);
  }

  @Post('api-keys/:id/rotate')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async rotateApiKey(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.rotateApiKey(organizationId, actorId, id);
  }

  @Post('api-keys/:id/revoke')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async revokeApiKey(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.revokeApiKey(organizationId, actorId, id);
  }

  // ==========================================
  // 5. INTEGRATION REGISTRY & DELIVERIES (PHASE 3)
  // ==========================================

  @Get('integrations')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listIntegrations(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.listIntegrations(organizationId);
  }

  @Post('integrations')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  async createIntegration(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: CreateConsentIntegrationDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.createIntegration(organizationId, actorId, dto);
  }

  @Patch('integrations/:id')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  async updateIntegration(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Body() dto: UpdateConsentIntegrationDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.updateIntegration(organizationId, actorId, id, dto);
  }

  @Post('integrations/:id/rotate-secret')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  async rotateIntegrationSecret(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.rotateIntegrationSecret(organizationId, actorId, id);
  }

  @Delete('integrations/:id')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  async deleteIntegration(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.deleteIntegration(organizationId, actorId, id);
  }

  @Post('integrations/:id/test')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async testSendIntegration(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.testSendIntegration(organizationId, actorId, id);
  }

  @Post('integrations/dispatch')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async dispatchPendingDeliveries(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.dispatchPendingDeliveries(organizationId, {
      forceImmediate: true,
    });
  }

  @Post('integrations/evaluate-sla')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async evaluateSlaBreaches(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.evaluateSlaBreaches(organizationId);
  }

  @Get('deliveries')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listDeliveries(
    @CurrentUser('organizationId') organizationId: string,
    @Query('filter') filter?: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.listDeliveries(organizationId, filter);
  }

  @Get('deliveries/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async getDeliveryDetail(
    @CurrentUser('organizationId') organizationId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.getDeliveryDetail(organizationId, id);
  }

  @Post('deliveries/:id/replay')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async replayDelivery(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.replayDelivery(organizationId, actorId, id);
  }

  // ==========================================
  // 6. METRICS, EVIDENCE ATTACHMENT, VIOLATIONS, DSR, TEMPLATES (PHASE 4+5)
  // ==========================================

  @Get('metrics')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async getMetrics(@CurrentUser('organizationId') organizationId: string, @Req() req: any) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    const metrics = await this.governanceService.getConsentMetrics(organizationId);
    const consentLicenseState =
      req?.consentLicenseState ||
      (await this.licenseVerificationService.evaluateConsentLicenseAccess(organizationId));
    return { ...metrics, consentLicenseState };
  }

  @Post('controls/:controlId/attach-evidence')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async attachConsentEvidenceToControl(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') userId: string,
    @CurrentUser('role') role: Role,
    @Param('controlId') controlId: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.attachConsentEvidenceToControl(
      organizationId,
      { userId, organizationId, role },
      controlId,
    );
  }

  @Post('violation-incident')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async reportViolationIncident(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') userId: string,
    @CurrentUser('role') role: Role,
    @Body() dto: ReportViolationIncidentDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.reportProcessingWithoutConsent(
      organizationId,
      { userId, organizationId, role },
      dto,
    );
  }

  @Get('dsr')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listDsrRequests(
    @CurrentUser('organizationId') organizationId: string,
    @Query('type') type?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.listDsrRequests(organizationId, { type, status, search });
  }

  @Post('dsr')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async createDsrRequest(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: CreateDsrRequestDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.createDsrRequest(organizationId, actorId, dto);
  }

  @Patch('dsr/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async updateDsrRequest(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Body() dto: UpdateDsrRequestDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.updateDsrRequest(organizationId, actorId, id, dto);
  }

  @Get('settings')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async getSettings(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.getConsentSettings(organizationId);
  }

  @Put('settings')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  async updateSettings(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: UpdateConsentOrgSettingsDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.updateConsentSettings(organizationId, actorId, dto);
  }

  @Get('templates')
  @Roles(Role.ADMIN, Role.ANALYST, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  listTemplates() {
    return this.governanceService.listTemplatePacks();
  }

  @Post('templates/:pack/apply')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async applyTemplatePack(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('pack') pack: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.applyTemplatePack(organizationId, actorId, pack);
  }
}
