import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequireCapability } from '../common/decorators/require-capability.decorator';
import { RequiresActiveLicense } from '../common/decorators/requires-active-license.decorator';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import { Role } from '@omnigrc/shared';
import { BreachImpactService } from './breach-impact.service';
import {
  CreateBreachDecisionDto,
  DecideDataGovApprovalDto,
  ImportAffectedSubjectsDto,
  UpdateBreachChecklistItemDto,
  UpsertBreachAssessmentDto,
} from './dto/data-governance.dto';

function toAuthCtx(user: any): ResourceAuthContext {
  return {
    userId: user?.userId || user?.id || user?.sub,
    organizationId: user.organizationId,
    role: user.role,
  };
}

@Controller('incidents')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
@RequireCapability('INCIDENT_MGMT')
export class BreachImpactController {
  constructor(private readonly breachImpactService: BreachImpactService) {}

  @Get(':id/breach-assessment')
  getAssessment(@CurrentUser() user: any, @Param('id') incidentId: string) {
    return this.breachImpactService.getAssessment(user.organizationId, incidentId);
  }

  @Post(':id/breach-assessment')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  upsertAssessment(
    @CurrentUser() user: any,
    @Param('id') incidentId: string,
    @Body() dto: UpsertBreachAssessmentDto,
  ) {
    return this.breachImpactService.upsertAssessment(toAuthCtx(user), incidentId, dto);
  }

  @Post(':id/breach-assessment/import-subjects')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  importSubjectsJson(
    @CurrentUser() user: any,
    @Param('id') incidentId: string,
    @Body() dto: ImportAffectedSubjectsDto,
  ) {
    return this.breachImpactService.importAffectedSubjectsCsv(
      toAuthCtx(user),
      incidentId,
      dto.csv,
    );
  }

  @Post(':id/breach-assessment/import-subjects-file')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  @UseInterceptors(FileInterceptor('file'))
  importSubjectsFile(
    @CurrentUser() user: any,
    @Param('id') incidentId: string,
    @UploadedFile() file: any,
  ) {
    if (!file || !file.buffer) {
      throw new BadRequestException('CSV file is required.');
    }
    return this.breachImpactService.importAffectedSubjectsCsv(
      toAuthCtx(user),
      incidentId,
      file.buffer.toString('utf8'),
    );
  }

  @Patch(':id/breach-assessment/checklist/:itemId')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  updateChecklistItem(
    @CurrentUser() user: any,
    @Param('id') incidentId: string,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateBreachChecklistItemDto,
  ) {
    return this.breachImpactService.updateChecklistItem(
      toAuthCtx(user),
      incidentId,
      itemId,
      dto,
    );
  }

  @Post(':id/breach-assessment/decisions')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  createDecision(
    @CurrentUser() user: any,
    @Param('id') incidentId: string,
    @Body() dto: CreateBreachDecisionDto,
  ) {
    return this.breachImpactService.createDecisionLog(toAuthCtx(user), incidentId, dto);
  }

  @Post(':id/breach-assessment/decisions/:decisionId/decide')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  decideDecision(
    @CurrentUser() user: any,
    @Param('id') incidentId: string,
    @Param('decisionId') decisionId: string,
    @Body() dto: DecideDataGovApprovalDto,
  ) {
    return this.breachImpactService.decideDecisionLog(
      toAuthCtx(user),
      incidentId,
      decisionId,
      dto,
    );
  }

  @Get(':id/breach-assessment/report')
  async downloadReport(
    @CurrentUser() user: any,
    @Param('id') incidentId: string,
    @Query('format') format: string = 'pdf',
    @Res() res: Response,
  ) {
    const fmt = String(format).toLowerCase() === 'csv' ? 'csv' : 'pdf';
    const result = await this.breachImpactService.generateReport(
      toAuthCtx(user),
      incidentId,
      fmt,
    );
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.send(result.data);
  }
}
