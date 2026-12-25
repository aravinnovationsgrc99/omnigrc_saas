import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { assertMfaEnrolmentSatisfied } from './mfa-enrolment.guard';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  override handleRequest(err: any, user: any, info: any, context: ExecutionContext) {
    const resolved = super.handleRequest(err, user, info, context);
    const req = context.switchToHttp().getRequest();
    assertMfaEnrolmentSatisfied(req, resolved);
    return resolved;
  }
}
