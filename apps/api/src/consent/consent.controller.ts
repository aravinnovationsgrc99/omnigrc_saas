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
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  Req,
  Res,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { BypassLicenseCheck } from '../common/decorators/requires-active-license.decorator';
import { DecisionAction, Role } from '@omnigrc/shared';
import { ConsentService } from './consent.service';
import { ConsentIntegrationsService } from './consent-integrations.service';
import { ConsentGovernanceService } from './consent-governance.service';
import { ConsentStandaloneService } from './consent-standalone.service';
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
  UpdateDsrSystemActionDto,
  UpdateConsentOrgSettingsDto,
  ReportViolationIncidentDto,
  ImportCsvDto,
  GeneratePreferenceLinksDto,
  BulkRevokeLinksDto,
  ReissuePreferenceLinkDto,
  ManualDeliveryActionDto,
  CreateConsentExportDto,
} from './dto/consent.dto';

@Controller('consent')
@BypassLicenseCheck()
@UseGuards(JwtAuthGuard, RolesGuard, ConsentLicenseGuard)
export class ConsentController {
  constructor(
    private readonly consentService: ConsentService,
    private readonly integrationsService: ConsentIntegrationsService,
    private readonly governanceService: ConsentGovernanceService,
    private readonly standaloneService: ConsentStandaloneService,
    private readonly licenseVerificationService: LicenseVerificationService,
  ) {}

  @Get('license-status')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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

  @Post('notices/:id/request-approval')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async requestNoticeApproval(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.requestNoticeApproval(organizationId, actorId, id);
  }

  @Post('notices/:id/decision')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async decideNoticeApproval(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @CurrentUser('role') role: Role,
    @Param('id') id: string,
    @Body() body: { action: DecisionAction; comment?: string },
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.decideNoticeApproval(
      organizationId,
      actorId,
      role,
      id,
      body.action,
      body.comment,
    );
  }

  @Post('notices/:id/publish')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async publishNotice(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Body() body?: { materialChange?: boolean; reconsentGraceDays?: number },
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.publishNotice(organizationId, actorId, id, body);
  }

  @Post('expiry/run')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async runExpiryJob(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.expireLapsedConsents(organizationId);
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

  @Get('subjects/import/template')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  getSubjectImportTemplate(@Res() res: Response) {
    const csv = this.standaloneService.getSubjectImportTemplateCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="consent-subjects-template.csv"');
    return res.send(csv);
  }

  @Post('subjects/import')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024 } }))
  async importSubjects(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: ImportCsvDto,
    @UploadedFile() file?: any,
    @Query('dryRun') dryRunQuery?: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    const csvText = file?.buffer ? file.buffer.toString('utf8') : dto?.csv || '';
    const dryRun =
      dryRunQuery !== undefined
        ? dryRunQuery === 'true' || dryRunQuery === '1'
        : dto?.dryRun !== undefined
          ? Boolean(dto.dryRun)
          : true;
    return this.standaloneService.importSubjectsCsv(organizationId, actorId, csvText, dryRun);
  }

  @Get('events/import/template')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  getLegacyEventsImportTemplate(@Res() res: Response) {
    const csv = this.standaloneService.getLegacyEventsImportTemplateCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="consent-legacy-events-template.csv"');
    return res.send(csv);
  }

  @Post('events/import')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024 } }))
  async importLegacyEvents(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: ImportCsvDto,
    @UploadedFile() file?: any,
    @Query('dryRun') dryRunQuery?: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    const csvText = file?.buffer ? file.buffer.toString('utf8') : dto?.csv || '';
    const dryRun =
      dryRunQuery !== undefined
        ? dryRunQuery === 'true' || dryRunQuery === '1'
        : dto?.dryRun !== undefined
          ? Boolean(dto.dryRun)
          : true;
    return this.standaloneService.importLegacyEventsCsv(organizationId, actorId, csvText, dryRun);
  }

  @Post('links/generate')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async generatePreferenceLinks(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: GeneratePreferenceLinksDto,
    @Req() req: any,
    @Res() res: Response,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    const originHeader = req.headers?.origin;
    const baseUrl =
      process.env.CONSENT_PREFERENCE_BASE_URL ||
      process.env.PUBLIC_WEB_URL ||
      (typeof originHeader === 'string' && originHeader.startsWith('http')
        ? originHeader
        : 'http://localhost:3000');
    const result = await this.standaloneService.generatePreferenceLinks(
      organizationId,
      actorId,
      dto,
      baseUrl,
    );
    if (result.format === 'csv' && 'csv' in result) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      return res.send(result.csv);
    }
    return res.json(result);
  }

  @Post('subjects/:ref/revoke-links')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  async revokeSubjectLinks(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('ref') ref: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.standaloneService.revokeSubjectLinks(organizationId, actorId, ref);
  }

  @Post('links/revoke-bulk')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  async bulkRevokeLinks(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: BulkRevokeLinksDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.standaloneService.bulkRevokeLinks(organizationId, actorId, dto);
  }

  @Post('subjects/:ref/reissue-link')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async reissueSubjectLink(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('ref') ref: string,
    @Body() dto: ReissuePreferenceLinkDto,
    @Req() req: any,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    const originHeader = req.headers?.origin;
    const baseUrl =
      process.env.CONSENT_PREFERENCE_BASE_URL ||
      process.env.PUBLIC_WEB_URL ||
      (typeof originHeader === 'string' && originHeader.startsWith('http')
        ? originHeader
        : 'http://localhost:3000');
    return this.standaloneService.reissuePreferenceLink(organizationId, actorId, ref, dto, baseUrl);
  }

  @Post('staff-capture')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async staffCapture(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') userId: string,
    @CurrentUser('role') role: Role,
    @Body() body: any,
    @UploadedFile() file?: any,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    let parsedPurposes: any = body?.purposes;
    if (typeof parsedPurposes === 'string') {
      try {
        parsedPurposes = JSON.parse(parsedPurposes);
      } catch {
        throw new BadRequestException('purposes must be a valid JSON array.');
      }
    }
    const confirmedNoticeShown =
      body?.confirmedNoticeShown === true || body?.confirmedNoticeShown === 'true';
    const noticeVersion =
      body?.noticeVersion !== undefined && body?.noticeVersion !== ''
        ? Number(body.noticeVersion)
        : undefined;
    return this.standaloneService.staffAssistedCapture(
      organizationId,
      { userId, organizationId, role },
      {
        subjectExternalRef: body?.subjectExternalRef,
        channel: body?.channel,
        language: body?.language,
        noticeId: body?.noticeId,
        noticeVersion,
        purposes: parsedPurposes,
        confirmedNoticeShown,
        occurredAt: body?.occurredAt,
        note: body?.note,
      },
      file
        ? {
            originalname: file.originalname,
            buffer: file.buffer,
            mimetype: file.mimetype,
          }
        : undefined,
    );
  }

  @Get('assignees')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listAssignees(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.standaloneService.listAssignees(organizationId);
  }

  @Get('subjects')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async triggerCheckpoint(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.createChainCheckpoint(organizationId);
  }

  @Get('outbox/status')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listApiKeys(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.listApiKeys(organizationId);
  }

  @Post('api-keys')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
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
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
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
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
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

  @Get('deviations')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listPurposeDeviations(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.consentService.listPurposeDeviations(organizationId);
  }

  // ==========================================
  // 5. INTEGRATION REGISTRY & DELIVERIES (PHASE 3)
  // ==========================================

  @Get('integrations')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listDeliveries(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') userId: string,
    @CurrentUser('role') role: Role,
    @Query('filter') filter?: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.listDeliveries(organizationId, filter, { userId, role });
  }

  @Post('deliveries/:id/action')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async recordManualDeliveryAction(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Body() dto: ManualDeliveryActionDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.integrationsService.recordManualAction(organizationId, actorId, id, dto);
  }

  @Get('deliveries/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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

  @Post('dsr/:id/access-export')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async createDsrAccessExport(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Body() body?: { format?: 'CSV' | 'JSON' },
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.createDsrAccessExport(
      organizationId,
      actorId,
      id,
      body?.format === 'CSV' ? 'CSV' : 'JSON',
    );
  }

  @Get('dsr/:id/actions')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listDsrActions(
    @CurrentUser('organizationId') organizationId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.listDsrActions(organizationId, id);
  }

  @Patch('dsr/:id/actions/:actionId')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async updateDsrAction(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Param('actionId') actionId: string,
    @Body() dto: UpdateDsrSystemActionDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.updateDsrAction(organizationId, actorId, id, actionId, dto);
  }

  @Post('dsr/:id/select-systems')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async selectDsrSystems(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Body() dto: any,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.selectDsrSystems(organizationId, actorId, id, dto);
  }

  @Get('systems')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listAvailableSystems(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.listAvailableSystems(organizationId);
  }

  @Post('systems')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async createRegisteredSystem(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: { name: string; owner?: string; type?: string; environment?: string },
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.createRegisteredSystem(organizationId, actorId, dto);
  }

  @Delete('systems/:id')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async deleteRegisteredSystem(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.deleteRegisteredSystem(organizationId, actorId, id);
  }

  @Post('dsr/evaluate-sla')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async evaluateDsrActionSla(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.evaluateDsrActionSlaBreaches(organizationId);
  }

  @Get('dsr/:id/timeline')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async exportDsrTimeline(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Param('id') id: string,
    @Query('format') format: string = 'pdf',
    @Res() res: Response,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    const fmt = String(format).toLowerCase() === 'csv' ? 'csv' : 'pdf';
    const result = await this.governanceService.exportDsrTimeline(
      organizationId,
      actorId,
      id,
      fmt,
    );
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.send(result.data);
  }

  @Get('settings')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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

  @Post('settings/logo')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 256 * 1024 } }))
  async uploadBrandingLogo(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') userId: string,
    @CurrentUser('role') role: Role,
    @UploadedFile() file: any,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.uploadBrandingLogo(
      organizationId,
      { userId, organizationId, role },
      file,
    );
  }

  @Get('templates')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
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

  // ==========================================
  // 7. EXPORTS (PHASE B7 — ADMIN/ANALYST ONLY)
  // ==========================================

  @Get('exports')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async listExports(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.standaloneService.listExports(organizationId);
  }

  @Post('exports')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async createExport(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() dto: CreateConsentExportDto,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.standaloneService.createExport(organizationId, actorId, dto);
  }

  @Get('exports/:id/download')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async downloadExport(
    @CurrentUser('organizationId') organizationId: string,
    @Param('id') id: string,
    @Query('token') token: string | undefined,
    @Res() res: Response,
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    const result = await this.standaloneService.downloadExport(organizationId, id, token);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.setHeader('X-Content-SHA256', result.sha256);
    if (result.contentBuffer) {
      return res.send(result.contentBuffer);
    }
    return res.send(result.contentText);
  }

  @Post('reports/compliance')
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async generateComplianceReport(
    @CurrentUser('organizationId') organizationId: string,
    @CurrentUser('userId') actorId: string,
    @Body() body: { from?: string; to?: string; format?: 'CSV' | 'PDF' },
  ) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.governanceService.generateComplianceReport(organizationId, actorId, body || {});
  }

  @Post('retention/purge')
  @Roles(Role.ADMIN, Role.MSSP_ADMIN)
  async purgeRetainedSubjects(@CurrentUser('organizationId') organizationId: string) {
    if (!organizationId) {
      throw new BadRequestException('Organization context required.');
    }
    return this.standaloneService.purgeErasedSubjectsPastRetention(organizationId);
  }
}
