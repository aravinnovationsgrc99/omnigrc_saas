import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
  HttpStatus,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  LicenseVerificationService,
  ConsentLicenseAccessEvaluation,
} from '../license-verification/license-verification.service';
import { TenantContext } from '../tenant/tenant.context';

async function checkOrgAndGlobalControlStates(
  prisma: PrismaService,
  organizationId: string,
): Promise<void> {
  const orgControlProj = await prisma.organizationControlStateProjection.findUnique({
    where: { organizationId },
  });
  const orgState = orgControlProj ? orgControlProj.state : 'ACTIVE';
  if (orgState === 'DISABLED' || orgState === 'DECOMMISSIONED') {
    throw new ForbiddenException({
      statusCode: HttpStatus.FORBIDDEN,
      error: 'Forbidden',
      message: `Organization control state is ${orgState}.`,
      code: 'CAPABILITY_DISABLED',
      capability: 'CONSENT_MANAGEMENT',
    });
  }

  const globalProj = await prisma.globalServiceStateProjection.findUnique({
    where: { capabilityCode: 'CONSENT_MANAGEMENT' },
  });
  const globalState = globalProj ? globalProj.state : 'AVAILABLE';
  if (globalState === 'DISABLED' || globalState === 'COMMERCIAL_DISABLED') {
    throw new ForbiddenException({
      statusCode: HttpStatus.FORBIDDEN,
      error: 'Forbidden',
      message: `Service capability [CONSENT_MANAGEMENT] is globally set to ${globalState}.`,
      code: 'CAPABILITY_DISABLED',
      capability: 'CONSENT_MANAGEMENT',
    });
  }
}

export async function assertRuntimeConsentLicenseAllowed(
  licenseVerificationService: LicenseVerificationService,
  prisma: PrismaService,
  organizationId: string,
): Promise<ConsentLicenseAccessEvaluation> {
  return TenantContext.run({ organizationId }, async () => {
    await checkOrgAndGlobalControlStates(prisma, organizationId);
    const access = await licenseVerificationService.evaluateConsentLicenseAccess(organizationId);
    if (access.state === 'ACTIVE' || access.state === 'IN_GRACE') {
      return access;
    }
    if (access.state === 'GRACE_EXPIRED') {
      throw new ServiceUnavailableException({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        error: 'Service Unavailable',
        message: 'Consent Management license grace period has expired. Service unavailable.',
        code: 'SERVICE_UNAVAILABLE',
        reason: access.reason,
        consentLicenseState: access,
      });
    }
    throw new ForbiddenException({
      statusCode: HttpStatus.FORBIDDEN,
      error: 'Forbidden',
      message: 'Service capability [CONSENT_MANAGEMENT] is not available.',
      code: 'CAPABILITY_DISABLED',
      capability: 'CONSENT_MANAGEMENT',
      reason: access.reason,
    });
  });
}

@Injectable()
export class ConsentLicenseGuard implements CanActivate {
  constructor(
    private readonly licenseVerificationService: LicenseVerificationService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const organizationId: string | undefined = req.user?.organizationId;
    if (!organizationId) {
      throw new ForbiddenException('Tenant context required for Consent Management.');
    }

    const access = await TenantContext.run({ organizationId }, async () => {
      await checkOrgAndGlobalControlStates(this.prisma, organizationId);
      return this.licenseVerificationService.evaluateConsentLicenseAccess(organizationId);
    });

    req.consentLicenseState = access;

    if (access.state === 'UNLICENSED') {
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        error: 'Forbidden',
        message: 'Service capability [CONSENT_MANAGEMENT] is not available for this organization.',
        code: 'CAPABILITY_DISABLED',
        capability: 'CONSENT_MANAGEMENT',
        state: 'COMMERCIAL_DISABLED',
        reason: access.reason,
      });
    }

    if (access.state === 'IN_GRACE' || access.state === 'GRACE_EXPIRED') {
      const method = String(req.method || 'GET').toUpperCase();
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
        return true;
      }
      throw new ForbiddenException({
        statusCode: HttpStatus.FORBIDDEN,
        error: 'Forbidden',
        message:
          access.state === 'IN_GRACE'
            ? 'Consent Management license has lapsed and is in read-only grace period: admin writes and API key changes are disabled.'
            : 'Consent Management license grace period has expired: admin writes and API key changes are disabled.',
        code:
          access.state === 'IN_GRACE'
            ? 'CONSENT_LICENSE_GRACE_READ_ONLY'
            : 'CONSENT_LICENSE_GRACE_EXPIRED',
        consentLicenseState: access,
      });
    }

    return true;
  }
}
