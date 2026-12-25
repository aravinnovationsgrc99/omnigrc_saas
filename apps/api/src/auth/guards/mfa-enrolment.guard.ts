import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

const ALLOWED_MFA_ENROLMENT_PATHS = new Set([
  '/auth/me',
  '/auth/logout',
  '/auth/mfa/enrol/start',
  '/auth/mfa/enrol/confirm',
  '/auth/capabilities',
]);

export function assertMfaEnrolmentSatisfied(req: any, user: any): void {
  if (!user || !user.mfaEnrolmentRequired) {
    return;
  }

  const rawPath: string = String(req?.path || req?.url || '').split('?')[0].replace(/\/+$/, '');
  const normalized = rawPath.startsWith('/api/') ? rawPath.slice(4) : rawPath;
  if (ALLOWED_MFA_ENROLMENT_PATHS.has(normalized)) {
    return;
  }

  throw new ForbiddenException({
    statusCode: 403,
    code: 'MFA_ENROLMENT_REQUIRED',
    message: 'MFA enrolment is required for your role before accessing this resource. Visit Settings > Security.',
  });
}

/**
 * Enforces limited-scope sessions when an organization enables requireMfaForPrivileged
 * and a local-password ADMIN or PRIVACY_OFFICER has not yet enrolled TOTP MFA.
 * SSO (OIDC) users delegate MFA to their IdP and are not flagged with mfaEnrolmentRequired.
 */
@Injectable()
export class MfaEnrolmentGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    assertMfaEnrolmentSatisfied(req, req?.user);
    return true;
  }
}
