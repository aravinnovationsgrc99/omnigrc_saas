import {
  CanActivate,
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  Injectable,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Response } from 'express';
import { AuditLogsService } from './audit-logs.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { BypassLicenseCheck } from '../common/decorators/requires-active-license.decorator';
import { Role, JwtPayload, AuditLogQueryDto } from '@omnigrc/shared';
import { ConsentPrismaService } from '../consent/consent-prisma.service';
import { hashApiKey } from '../consent/consent-crypto.util';

@Injectable()
export class AuditStreamAuthGuard extends JwtAuthGuard implements CanActivate {
  constructor(private readonly moduleRef: ModuleRef) {
    super();
  }

  private extractCmpKey(req: any): string | null {
    const xApiKey = req.headers?.['x-api-key'];
    if (typeof xApiKey === 'string' && xApiKey.trim().startsWith('cmp_')) {
      return xApiKey.trim();
    }
    const auth = req.headers?.authorization;
    if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
      const token = auth.slice(7).trim();
      if (token.startsWith('cmp_')) {
        return token;
      }
    }
    return null;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const rawKey = this.extractCmpKey(req);

    if (rawKey) {
      let consentPrisma: ConsentPrismaService | null = null;
      try {
        consentPrisma = this.moduleRef.get(ConsentPrismaService, { strict: false });
      } catch {
        consentPrisma = null;
      }
      if (!consentPrisma) {
        throw new UnauthorizedException('Consent key authentication is unavailable.');
      }
      const key = await consentPrisma.resolveActiveApiKeyByHash(hashApiKey(rawKey));
      if (!key || key.status !== 'ACTIVE') {
        throw new UnauthorizedException('Invalid or revoked API key.');
      }
      const scopes = Array.isArray(key.scopes) ? key.scopes.map((s) => String(s).toUpperCase()) : [];
      if (key.type !== 'SECRET' || !scopes.includes('ADMIN')) {
        throw new ForbiddenException('SECRET API key with ADMIN scope is required for /audit-log/stream.');
      }
      req.user = {
        organizationId: key.organizationId,
        userId: `apikey:${key.id}`,
        role: Role.ADMIN,
      };
      return true;
    }

    const jwtOk = await super.canActivate(context);
    if (!jwtOk) {
      return false;
    }
    const userRole = req.user?.role;
    if (userRole !== Role.ADMIN && userRole !== Role.MSSP_ADMIN) {
      throw new ForbiddenException('ADMIN role required for /audit-log/stream.');
    }
    return true;
  }
}

@Controller('audit-log')
export class AuditLogsController {
  constructor(private readonly auditLogsService: AuditLogsService) {}

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.EXTERNAL_AUDITOR)
  async getAuditLogs(
    @CurrentUser() user: JwtPayload,
    @Query() query: AuditLogQueryDto,
  ) {
    return this.auditLogsService.findPaginatedForOrg(user.organizationId, query);
  }

  @Get('stream')
  @BypassLicenseCheck()
  @UseGuards(AuditStreamAuthGuard)
  async streamAuditLogs(
    @Req() req: any,
    @Res() res: Response,
    @Query('since') since?: string,
    @Query('limit') limit?: string,
  ) {
    const organizationId = req.user?.organizationId;
    if (!organizationId) {
      throw new UnauthorizedException('Organization context required.');
    }
    const result = await this.auditLogsService.streamForOrg(
      organizationId,
      since,
      limit ? Number(limit) : 500,
    );
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('X-Audit-Signature-Alg', 'hmac-sha256');
    res.setHeader('X-Audit-Next-Cursor', result.nextCursor);
    return res.send(result.lines.length > 0 ? result.lines.join('\n') + '\n' : '');
  }
}
