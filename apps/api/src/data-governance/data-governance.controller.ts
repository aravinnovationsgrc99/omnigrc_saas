import {
  BadRequestException,
  Body,
  Controller,
  Delete,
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
import { DataGovernanceService } from './data-governance.service';
import {
  CompleteRetentionReviewDto,
  CreateDataElementDto,
  CreatePurposeReuseRequestDto,
  CreateRetentionScheduleDto,
  DecideDataGovApprovalDto,
  ImportDataElementsDto,
  UpdateDataElementDto,
  UpdateRetentionScheduleDto,
} from './dto/data-governance.dto';

function toAuthCtx(user: any): ResourceAuthContext {
  return {
    userId: user?.userId || user?.id || user?.sub,
    organizationId: user.organizationId,
    role: user.role,
  };
}

@Controller('data-inventory')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.EXTERNAL_AUDITOR, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
@RequireCapability('DATA_GOVERNANCE')
export class DataGovernanceController {
  constructor(private readonly dataGovernanceService: DataGovernanceService) {}

  @Get('options')
  getOptions(@CurrentUser() user: any) {
    return this.dataGovernanceService.getOptions(user.organizationId);
  }

  @Get('dashboard')
  getDashboard(@CurrentUser() user: any) {
    return this.dataGovernanceService.getDashboard(user.organizationId);
  }

  @Get('elements')
  listElements(
    @CurrentUser() user: any,
    @Query('search') search?: string,
    @Query('category') category?: string,
    @Query('sensitivity') sensitivity?: string,
    @Query('assetId') assetId?: string,
    @Query('purposeCode') purposeCode?: string,
    @Query('crossBorder') crossBorder?: string,
    @Query('source') source?: string,
    @Query('filter') filter?: string,
  ) {
    return this.dataGovernanceService.listElements(user.organizationId, {
      search,
      category,
      sensitivity,
      assetId,
      purposeCode,
      crossBorder,
      source,
      filter,
    });
  }

  @Get('elements/export')
  async exportElementsCsv(
    @CurrentUser() user: any,
    @Query('search') search: string | undefined,
    @Query('category') category: string | undefined,
    @Query('sensitivity') sensitivity: string | undefined,
    @Query('assetId') assetId: string | undefined,
    @Query('purposeCode') purposeCode: string | undefined,
    @Query('crossBorder') crossBorder: string | undefined,
    @Query('source') source: string | undefined,
    @Query('filter') filter: string | undefined,
    @Res() res: Response,
  ) {
    const result = await this.dataGovernanceService.exportElementsCsv(toAuthCtx(user), {
      search,
      category,
      sensitivity,
      assetId,
      purposeCode,
      crossBorder,
      source,
      filter,
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.send(result.csv);
  }

  @Get('elements/:id')
  getElement(@CurrentUser() user: any, @Param('id') id: string) {
    return this.dataGovernanceService.getElement(user.organizationId, id);
  }

  @Post('elements')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  createElement(@CurrentUser() user: any, @Body() dto: CreateDataElementDto) {
    return this.dataGovernanceService.createElement(toAuthCtx(user), dto);
  }

  @Patch('elements/:id')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  updateElement(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: UpdateDataElementDto,
  ) {
    return this.dataGovernanceService.updateElement(toAuthCtx(user), id, dto);
  }

  @Delete('elements/:id')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  deleteElement(@CurrentUser() user: any, @Param('id') id: string) {
    return this.dataGovernanceService.deleteElement(toAuthCtx(user), id);
  }

  @Post('elements/import')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  importElementsJson(@CurrentUser() user: any, @Body() dto: ImportDataElementsDto) {
    return this.dataGovernanceService.importElementsCsv(
      toAuthCtx(user),
      dto.csv,
      Boolean(dto.dryRun),
    );
  }

  @Post('elements/import-file')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  @UseInterceptors(FileInterceptor('file'))
  importElementsFile(
    @CurrentUser() user: any,
    @UploadedFile() file: any,
    @Query('dryRun') dryRun?: string,
  ) {
    if (!file || !file.buffer) {
      throw new BadRequestException('CSV file is required.');
    }
    const text = file.buffer.toString('utf8');
    return this.dataGovernanceService.importElementsCsv(
      toAuthCtx(user),
      text,
      dryRun === 'true',
    );
  }

  // Retention Schedules
  @Get('retention-schedules')
  listSchedules(@CurrentUser() user: any) {
    return this.dataGovernanceService.listSchedules(user.organizationId);
  }

  @Post('retention-schedules')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  createSchedule(@CurrentUser() user: any, @Body() dto: CreateRetentionScheduleDto) {
    return this.dataGovernanceService.createSchedule(toAuthCtx(user), dto);
  }

  @Patch('retention-schedules/:id')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  updateSchedule(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: UpdateRetentionScheduleDto,
  ) {
    return this.dataGovernanceService.updateSchedule(toAuthCtx(user), id, dto);
  }

  @Delete('retention-schedules/:id')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  deleteSchedule(@CurrentUser() user: any, @Param('id') id: string) {
    return this.dataGovernanceService.deleteSchedule(toAuthCtx(user), id);
  }

  // Retention Reviews
  @Get('retention-reviews')
  listReviews(@CurrentUser() user: any, @Query('status') status?: string) {
    return this.dataGovernanceService.listReviews(user.organizationId, status);
  }

  @Post('retention-reviews/run-sweep')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  runRetentionSweep(@CurrentUser() user: any) {
    return this.dataGovernanceService.runRetentionReviewSweep(
      user.organizationId,
      user?.userId || user?.id || user?.sub,
    );
  }

  @Post('retention-reviews/:id/complete')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  @UseInterceptors(FileInterceptor('file'))
  completeReview(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: CompleteRetentionReviewDto,
    @UploadedFile() file?: any,
  ) {
    return this.dataGovernanceService.completeReview(toAuthCtx(user), id, dto, file);
  }

  @Post('retention-reviews/:id/decide')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  decideReviewApproval(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: DecideDataGovApprovalDto,
  ) {
    return this.dataGovernanceService.decideRetentionReviewApproval(
      toAuthCtx(user),
      id,
      dto,
    );
  }

  // Purpose Reuse Requests
  @Get('reuse-requests')
  listReuseRequests(@CurrentUser() user: any, @Query('elementId') elementId?: string) {
    return this.dataGovernanceService.listReuseRequests(user.organizationId, elementId);
  }

  @Post('elements/:id/reuse-requests')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  createReuseRequest(
    @CurrentUser() user: any,
    @Param('id') elementId: string,
    @Body() dto: CreatePurposeReuseRequestDto,
  ) {
    return this.dataGovernanceService.createReuseRequest(toAuthCtx(user), elementId, dto);
  }

  @Post('reuse-requests/:id/decide')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.PRIVACY_OFFICER, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  decideReuseRequest(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: DecideDataGovApprovalDto,
  ) {
    return this.dataGovernanceService.decideReuseRequest(toAuthCtx(user), id, dto);
  }

  // Template Packs
  @Post('templates/:packCode/apply')
  @RequiresActiveLicense()
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  applyTemplatePack(@CurrentUser() user: any, @Param('packCode') packCode: string) {
    return this.dataGovernanceService.applyTemplatePack(toAuthCtx(user), packCode);
  }

  // I2: Where Is The Data (per-subject inventory map)
  @Get('subjects/:subjectRef/data-map')
  getSubjectDataMap(@CurrentUser() user: any, @Param('subjectRef') subjectRef: string) {
    return this.dataGovernanceService.getSubjectDataMap(user.organizationId, subjectRef);
  }

  // I4: DPIA Input Pack
  @Get('dpia-pack')
  async exportDpiaInputPack(
    @CurrentUser() user: any,
    @Query('purposeCode') purposeCode: string | undefined,
    @Query('assetId') assetId: string | undefined,
    @Query('format') format: string = 'json',
    @Res() res: Response,
  ) {
    const fmt =
      format === 'pdf' ? 'pdf' : format === 'csv' ? 'csv' : 'json';
    const result = await this.dataGovernanceService.generateDpiaInputPack(toAuthCtx(user), {
      purposeCode,
      assetId,
      format: fmt,
    });
    if (fmt === 'json') {
      res.json(result.pack);
      return;
    }
    res.setHeader('Content-Type', result.contentType!);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.send(result.data);
  }

  // I5: SDF Readiness Checklist
  @Get('sdf-checklist')
  getSdfChecklist(@CurrentUser() user: any) {
    return this.dataGovernanceService.getSdfChecklist(user.organizationId);
  }
}
