import {
  Controller,
  Get,
  Post,
  Options,
  Param,
  Query,
  Body,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
  BadRequestException,
  ForbiddenException,
  HttpStatus,
} from '@nestjs/common';
import { Response } from 'express';
import { SkipThrottle } from '@nestjs/throttler';
import { ConsentService } from './consent.service';
import { ConsentIntegrationsService } from './consent-integrations.service';
import { ConsentGovernanceService } from './consent-governance.service';
import { ConsentPrismaService } from './consent-prisma.service';
import {
  ConsentApiKeyGuard,
  ConsentApiKeyTenantInterceptor,
  RequireConsentKeyType,
  BypassConsentApiKey,
} from './consent-api-key.guard';
import { verifySubjectToken } from './consent-crypto.util';
import { EffectiveServiceStateResolver } from '../service-control/effective-service-state-resolver.service';
import { TenantContext } from '../tenant/tenant.context';
import { BypassLicenseCheck } from '../common/decorators/requires-active-license.decorator';
import {
  CheckConsentDto,
  MintSubjectTokenDto,
  CaptureConsentDto,
  AckConsentEventDto,
  CreateDsrRequestDto,
  DsrTypeDto,
} from './dto/consent.dto';

@Controller('v1/consent')
@SkipThrottle()
@BypassLicenseCheck()
@UseGuards(ConsentApiKeyGuard)
@UseInterceptors(ConsentApiKeyTenantInterceptor)
export class ConsentV1Controller {
  constructor(
    private readonly consentService: ConsentService,
    private readonly integrationsService: ConsentIntegrationsService,
    private readonly governanceService: ConsentGovernanceService,
    private readonly consentPrisma: ConsentPrismaService,
    private readonly effectiveResolver: EffectiveServiceStateResolver,
  ) {}

  @Options('*')
  async handleCorsPreflight(@Req() req: any, @Res() res: Response) {
    const origin: string | undefined = req.headers?.origin;
    if (origin) {
      const normalized = origin.trim().replace(/\/+$/, '');
      const localDefault =
        normalized === 'http://localhost:3000' || normalized === 'http://127.0.0.1:3000';
      const allowlisted =
        localDefault || (await this.consentPrisma.isOriginAllowlistedForPublishableKey(normalized));
      if (allowlisted) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
        return res.status(HttpStatus.NO_CONTENT).send();
      }
      return res.status(HttpStatus.FORBIDDEN).send();
    }
    return res.status(HttpStatus.NO_CONTENT).send();
  }

  // ==========================================
  // 1. SECRET KEY ENDPOINTS (SERVER-TO-SERVER)
  // ==========================================

  @Post('check')
  @RequireConsentKeyType('SECRET')
  async check(@Req() req: any, @Body() dto: CheckConsentDto) {
    return this.consentService.checkConsent(req.consentApiKey.organizationId, dto);
  }

  @Post('subject-token')
  @RequireConsentKeyType('SECRET')
  async mintToken(@Req() req: any, @Body() dto: MintSubjectTokenDto) {
    return this.consentService.mintSubjectToken(req.consentApiKey.organizationId, dto);
  }

  @Get('subjects/:ref/state')
  @RequireConsentKeyType('SECRET')
  async getSubjectState(@Req() req: any, @Param('ref') ref: string) {
    return this.consentService.getSubjectState(req.consentApiKey.organizationId, ref);
  }

  @Get('subjects/:ref/export')
  @RequireConsentKeyType('SECRET')
  async exportSubjectCsv(
    @Req() req: any,
    @Param('ref') ref: string,
    @Res() res: Response,
  ) {
    const { filename, csv } = await this.consentService.exportSubjectCsv(
      req.consentApiKey.organizationId,
      req.user.userId,
      ref,
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);
  }

  @Post('events/:id/ack')
  @RequireConsentKeyType('SECRET')
  async acknowledgeEvent(
    @Req() req: any,
    @Param('id') eventId: string,
    @Body() dto: AckConsentEventDto,
  ) {
    return this.integrationsService.acknowledgeEvent(
      req.consentApiKey.organizationId,
      req.user.userId,
      eventId,
      dto,
    );
  }

  @Get('changes')
  @RequireConsentKeyType('SECRET')
  async pullChanges(
    @Req() req: any,
    @Query('since') since?: string,
    @Query('limit') limit?: string,
  ) {
    return this.integrationsService.pullChanges(
      req.consentApiKey.organizationId,
      since ? Number(since) : 0,
      limit ? Number(limit) : 50,
    );
  }

  // ==========================================
  // 2. PUBLISHABLE / SECRET KEY ENDPOINTS
  // ==========================================

  @Post('capture')
  @RequireConsentKeyType('ANY')
  async capture(@Req() req: any, @Body() dto: CaptureConsentDto) {
    return this.consentService.captureConsent(
      req.consentApiKey.organizationId,
      req.user.userId,
      dto,
    );
  }

  @Get('state')
  @RequireConsentKeyType('ANY')
  async readOwnState(
    @Req() req: any,
    @Query('subjectToken') subjectToken?: string,
    @Query('subjectRef') subjectRef?: string,
  ) {
    const key = req.consentApiKey;
    if (subjectToken) {
      return this.consentService.getOwnStateByToken(key.organizationId, subjectToken);
    }
    if (key.type === 'SECRET' && subjectRef) {
      return this.consentService.getSubjectState(key.organizationId, subjectRef);
    }
    throw new BadRequestException('subjectToken query parameter is required.');
  }

  @Get('notices/active')
  @RequireConsentKeyType('ANY')
  async getActiveNotices(@Req() req: any, @Query('lang') lang?: string) {
    return this.consentService.getActiveNoticesAndPurposes(
      req.consentApiKey.organizationId,
      lang,
    );
  }

  // ==========================================
  // 3. HOSTED PREFERENCE CENTRE (SIGNED TOKEN)
  // ==========================================

  @Get('preferences')
  @BypassConsentApiKey()
  async getPreferences(
    @Query('token') token: string,
    @Query('lang') lang?: string,
  ) {
    const payload = verifySubjectToken(token);
    const capState = await TenantContext.run({ organizationId: payload.tenant }, () =>
      this.effectiveResolver.resolveEffectiveState(
        payload.tenant,
        'CONSENT_MANAGEMENT',
      ),
    );
    if (!capState.isAvailable) {
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        code: 'CAPABILITY_DISABLED',
        capability: 'CONSENT_MANAGEMENT',
        message: 'Service capability [CONSENT_MANAGEMENT] is not available.',
      });
    }
    return TenantContext.run({ organizationId: payload.tenant }, () =>
      this.consentService.getPreferenceCentreData(token, lang),
    );
  }

  @Post('preferences/submit')
  @BypassConsentApiKey()
  async submitPreferences(
    @Body()
    body: {
      token: string;
      purposes?: Array<{ code: string; action: 'GRANT' | 'DENY' | 'WITHDRAW' }>;
      withdrawAll?: boolean;
      channel?: string;
    },
  ) {
    const payload = verifySubjectToken(body?.token);
    const capState = await TenantContext.run({ organizationId: payload.tenant }, () =>
      this.effectiveResolver.resolveEffectiveState(
        payload.tenant,
        'CONSENT_MANAGEMENT',
      ),
    );
    if (!capState.isAvailable) {
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        code: 'CAPABILITY_DISABLED',
        capability: 'CONSENT_MANAGEMENT',
        message: 'Service capability [CONSENT_MANAGEMENT] is not available.',
      });
    }
    return TenantContext.run({ organizationId: payload.tenant }, () =>
      this.consentService.submitPreferenceCentre(body.token, body),
    );
  }

  @Post('dsr')
  @RequireConsentKeyType('PUBLISHABLE')
  async createDsrViaPublishableKey(
    @Req() req: any,
    @Body() dto: CreateDsrRequestDto,
  ) {
    return this.governanceService.createDsrRequest(
      req.consentApiKey.organizationId,
      'PUBLISHABLE_API_KEY',
      dto,
    );
  }

  @Post('preferences/dsr')
  @BypassConsentApiKey()
  async createDsrFromPreferenceCentre(
    @Body()
    body: {
      token: string;
      type: DsrTypeDto;
      details?: string;
    },
  ) {
    const payload = verifySubjectToken(body?.token);
    const capState = await TenantContext.run({ organizationId: payload.tenant }, () =>
      this.effectiveResolver.resolveEffectiveState(
        payload.tenant,
        'CONSENT_MANAGEMENT',
      ),
    );
    if (!capState.isAvailable) {
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        code: 'CAPABILITY_DISABLED',
        capability: 'CONSENT_MANAGEMENT',
        message: 'Service capability [CONSENT_MANAGEMENT] is not available.',
      });
    }
    return TenantContext.run({ organizationId: payload.tenant }, () =>
      this.governanceService.createDsrRequest(
        payload.tenant,
        'SUBJECT_PREFERENCE_CENTRE',
        {
          type: body.type,
          subjectRef: payload.subjectRef,
          details: body.details,
        },
      ),
    );
  }
}
