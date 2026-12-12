import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import { FrameworksService } from './frameworks.service';
import { FrameworkCoverageService } from './framework-coverage.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { FrameworkEntitlementGuard } from './guards/framework-entitlement.guard';
import { PlatformOperatorGuard } from './guards/platform-operator.guard';
import { RequireFrameworkEntitlement } from './decorators/require-framework-entitlement.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import {
  FrameworkItemDto,
  FrameworkVersionDto,
  FrameworkVersionDiffDto,
  PublishFrameworkVersionDto,
  PublishFrameworkVersionResultDto,
  RollbackFrameworkVersionDto,
  RollbackPublishResultDto,
  PreviewPublishResultDto,
  CreateDraftFrameworkVersionDto,
  MappingReviewQueueItemDto,
  ResolveMappingReviewDto,
  CustomFrameworkImportDto,
  FrameworkCoverageResultDto,
  CoverageStatus,
  MappingStatus,
  Role,
} from '@omnigrc/shared';
import { RequireCapability } from '../common/decorators/require-capability.decorator';
import { BypassLicenseCheck } from '../common/decorators/requires-active-license.decorator';

function buildAuthCtx(user: any): ResourceAuthContext {
  return {
    userId: user?.userId || user?.id || user?.sub,
    organizationId: user?.organizationId,
    role: user?.role,
  };
}

@Controller('frameworks')
export class FrameworksController {
  constructor(
    private readonly frameworksService: FrameworksService,
    private readonly frameworkCoverageService: FrameworkCoverageService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  async getFrameworks(
    @CurrentUser('organizationId') organizationId: string,
  ): Promise<FrameworkItemDto[]> {
    return this.frameworksService.findAll(organizationId);
  }

  // Static review-queue routes must precede dynamic ':idOrCode' routes
  @Get('mappings/review-queue')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  async getMappingReviewQueue(
    @CurrentUser() user: any,
    @Query('status') status?: MappingStatus,
    @Query('frameworkIdOrCode') frameworkIdOrCode?: string,
  ): Promise<MappingReviewQueueItemDto[]> {
    return this.frameworksService.getMappingReviewQueue(buildAuthCtx(user), {
      status,
      frameworkIdOrCode,
    });
  }

  @Post('mappings/review-queue/:mappingId/resolve')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  @Roles(Role.ADMIN, Role.ANALYST, Role.MSSP_ADMIN, Role.MSSP_ANALYST)
  async resolveMappingReview(
    @CurrentUser() user: any,
    @Param('mappingId') mappingId: string,
    @Body() dto: ResolveMappingReviewDto,
  ): Promise<MappingReviewQueueItemDto> {
    return this.frameworksService.resolveMappingReview(buildAuthCtx(user), mappingId, dto);
  }

  @Get('versions/:versionId/references')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  async getReferences(
    @CurrentUser('organizationId') organizationId: string,
    @Param('versionId') versionId: string,
    @Query('search') search?: string,
    @Query('type') type?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('includeWithdrawn') includeWithdrawn?: string,
  ) {
    return this.frameworksService.getReferences(organizationId, versionId, {
      search,
      type,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      ...(includeWithdrawn !== undefined ? { includeWithdrawn: includeWithdrawn === 'true' } : {}),
    });
  }

  @Get('references/:refId')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  async getReference(
    @CurrentUser('organizationId') organizationId: string,
    @Param('refId') refId: string,
  ) {
    return this.frameworksService.getReference(organizationId, refId);
  }

  // =========================================================================
  // PLATFORM OPERATOR LIFECYCLE ENDPOINTS (403 Forbidden for all tenant roles)
  // =========================================================================

  @Post('import')
  @BypassLicenseCheck()
  @UseGuards(PlatformOperatorGuard)
  async importFramework(
    @Body() dto: CustomFrameworkImportDto,
    @Req() req: any,
  ): Promise<FrameworkItemDto> {
    return this.frameworksService.importCustomFramework(dto, req?.platformOperator);
  }

  @Post(':idOrCode/versions')
  @BypassLicenseCheck()
  @UseGuards(PlatformOperatorGuard)
  async createDraftVersion(
    @Param('idOrCode') idOrCode: string,
    @Body() dto: CreateDraftFrameworkVersionDto,
    @Req() req: any,
  ): Promise<FrameworkVersionDto> {
    return this.frameworksService.createDraftVersion(idOrCode, dto, req?.platformOperator);
  }

  @Post(':idOrCode/versions/:versionId/preview-publish')
  @BypassLicenseCheck()
  @UseGuards(PlatformOperatorGuard)
  async previewPublish(
    @Param('idOrCode') idOrCode: string,
    @Param('versionId') versionId: string,
    @Body() dto?: PublishFrameworkVersionDto,
  ): Promise<PreviewPublishResultDto> {
    return this.frameworksService.previewPublish(
      versionId,
      idOrCode,
      dto?.carryEntitlements !== false,
    );
  }

  @Post(':idOrCode/versions/:versionId/publish')
  @BypassLicenseCheck()
  @UseGuards(PlatformOperatorGuard)
  async publishVersion(
    @Param('idOrCode') idOrCode: string,
    @Param('versionId') versionId: string,
    @Body() dto: PublishFrameworkVersionDto,
    @Req() req: any,
  ): Promise<PublishFrameworkVersionResultDto> {
    return this.frameworksService.publishVersion(
      idOrCode,
      versionId,
      dto || {},
      req?.platformOperator,
    );
  }

  @Post(':idOrCode/versions/:versionId/rollback')
  @BypassLicenseCheck()
  @UseGuards(PlatformOperatorGuard)
  async rollbackPublish(
    @Param('idOrCode') idOrCode: string,
    @Param('versionId') versionId: string,
    @Req() req: any,
    @Body() dto?: RollbackFrameworkVersionDto,
  ): Promise<RollbackPublishResultDto> {
    return this.frameworksService.rollbackPublish(versionId, idOrCode, req?.platformOperator, dto || {});
  }

  @Post(':idOrCode/versions/:versionId/retire')
  @BypassLicenseCheck()
  @UseGuards(PlatformOperatorGuard)
  async retireVersion(
    @Param('idOrCode') idOrCode: string,
    @Param('versionId') versionId: string,
    @Req() req: any,
  ): Promise<FrameworkVersionDto> {
    return this.frameworksService.retireVersion(idOrCode, versionId, req?.platformOperator);
  }

  // =========================================================================
  // TENANT READ & DIFF ENDPOINTS (DRAFT versions are invisible)
  // =========================================================================

  @Get(':idOrCode')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  @RequireFrameworkEntitlement('idOrCode')
  async getFramework(
    @CurrentUser('organizationId') organizationId: string,
    @Param('idOrCode') idOrCode: string,
  ): Promise<FrameworkItemDto> {
    return this.frameworksService.findOne(organizationId, idOrCode);
  }

  @Get(':idOrCode/versions')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  @RequireFrameworkEntitlement('idOrCode')
  async getVersions(
    @CurrentUser('organizationId') organizationId: string,
    @Param('idOrCode') idOrCode: string,
  ) {
    return this.frameworksService.getVersions(organizationId, idOrCode);
  }

  @Get(':idOrCode/versions/:versionAId/diff/:versionBId')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  @RequireFrameworkEntitlement('idOrCode')
  async diffVersions(
    @CurrentUser('organizationId') organizationId: string,
    @Param('idOrCode') idOrCode: string,
    @Param('versionAId') versionAId: string,
    @Param('versionBId') versionBId: string,
  ): Promise<FrameworkVersionDiffDto> {
    return this.frameworksService.diffVersions(organizationId, idOrCode, versionAId, versionBId);
  }

  @Get(':idOrCode/versions/:versionId/clauses')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  @RequireFrameworkEntitlement('idOrCode')
  async getVersionClauses(
    @CurrentUser('organizationId') organizationId: string,
    @Param('idOrCode') idOrCode: string,
    @Param('versionId') versionId: string,
    @Query('search') search?: string,
    @Query('type') type?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('includeWithdrawn') includeWithdrawn?: string,
  ) {
    return this.frameworksService.getVersionClauses(organizationId, idOrCode, versionId, {
      search,
      type,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      ...(includeWithdrawn !== undefined ? { includeWithdrawn: includeWithdrawn === 'true' } : {}),
    });
  }

  @Get(':idOrCode/coverage')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  @RequireFrameworkEntitlement('idOrCode')
  async getCoverage(
    @CurrentUser() user: ResourceAuthContext,
    @Param('idOrCode') idOrCode: string,
    @Query('versionId') versionId?: string,
    @Query('status') status?: CoverageStatus,
    @Query('type') type?: string,
    @Query('search') search?: string,
  ): Promise<FrameworkCoverageResultDto> {
    return this.frameworkCoverageService.calculateCoverage(user, idOrCode, {
      versionId,
      status,
      type,
      search,
    });
  }

  @Get(':idOrCode/gaps')
  @UseGuards(JwtAuthGuard, RolesGuard, FrameworkEntitlementGuard)
  @RequireCapability('FRAMEWORK_LIBRARY')
  @RequireFrameworkEntitlement('idOrCode')
  async getGaps(
    @CurrentUser() user: ResourceAuthContext,
    @Param('idOrCode') idOrCode: string,
    @Query('versionId') versionId?: string,
    @Query('status') status?: CoverageStatus,
    @Query('type') type?: string,
    @Query('search') search?: string,
  ): Promise<FrameworkCoverageResultDto> {
    return this.frameworkCoverageService.getGaps(user, idOrCode, {
      versionId,
      status,
      type,
      search,
    });
  }
}
