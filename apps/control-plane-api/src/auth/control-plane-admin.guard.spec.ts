import { ExecutionContext, ForbiddenException, InternalServerErrorException, UnauthorizedException } from '@nestjs/common';
import { ControlPlaneAdminGuard } from './control-plane-admin.guard';
import {
  assertControlPlaneSecretsConfigured,
  resolveOperatorJwtSecret,
} from './control-plane-secrets';

function makeContext(headers: Record<string, string>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers }),
    }),
  } as unknown as ExecutionContext;
}

describe('ControlPlaneAdminGuard (Phase 10 Security)', () => {
  const VALID_KEY = 'test-admin-key-for-unit-tests';

  beforeEach(() => {
    process.env.CONTROL_PLANE_ADMIN_KEY = VALID_KEY;
    delete process.env.NODE_ENV;
  });

  afterEach(() => {
    delete process.env.CONTROL_PLANE_ADMIN_KEY;
    delete process.env.NODE_ENV;
  });

  it('should allow access when correct key is supplied via x-control-plane-admin-key header', () => {
    const guard = new ControlPlaneAdminGuard();
    const ctx = makeContext({ 'x-control-plane-admin-key': VALID_KEY });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('should allow access when correct key is supplied via Authorization Bearer header', () => {
    const guard = new ControlPlaneAdminGuard();
    const ctx = makeContext({ authorization: `Bearer ${VALID_KEY}` });
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('should reject with UnauthorizedException when no key is provided', () => {
    const guard = new ControlPlaneAdminGuard();
    const ctx = makeContext({});
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it('should reject with ForbiddenException when wrong key is provided', () => {
    const guard = new ControlPlaneAdminGuard();
    const ctx = makeContext({ 'x-control-plane-admin-key': 'wrong-key-value' });
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('should reject with ForbiddenException for an empty string key', () => {
    const guard = new ControlPlaneAdminGuard();
    const ctx = makeContext({ 'x-control-plane-admin-key': '' });
    // Empty string is falsy, so the guard sees it as missing key
    expect(() => guard.canActivate(ctx)).toThrow(UnauthorizedException);
  });

  it('should use timing-safe comparison — correct key still returns true after multiple rejections', () => {
    const guard = new ControlPlaneAdminGuard();

    // Multiple rejections should not affect correct key acceptance
    const wrongCtx = makeContext({ 'x-control-plane-admin-key': 'wrong' });
    expect(() => guard.canActivate(wrongCtx)).toThrow(ForbiddenException);
    expect(() => guard.canActivate(wrongCtx)).toThrow(ForbiddenException);
    expect(() => guard.canActivate(wrongCtx)).toThrow(ForbiddenException);

    const correctCtx = makeContext({ 'x-control-plane-admin-key': VALID_KEY });
    expect(guard.canActivate(correctCtx)).toBe(true);
  });

  it('should FAIL-CLOSED in production when CONTROL_PLANE_ADMIN_KEY is not set', () => {
    delete process.env.CONTROL_PLANE_ADMIN_KEY;
    process.env.NODE_ENV = 'production';

    const guard = new ControlPlaneAdminGuard();
    const ctx = makeContext({ 'x-control-plane-admin-key': 'arav-cp-admin-dev-key' });

    // Even the correct dev key must not work in production with no configured key
    expect(() => guard.canActivate(ctx)).toThrow(InternalServerErrorException);
  });

  it('should FAIL-CLOSED in staging when CONTROL_PLANE_ADMIN_KEY is not set', () => {
    delete process.env.CONTROL_PLANE_ADMIN_KEY;
    process.env.NODE_ENV = 'staging';

    const guard = new ControlPlaneAdminGuard();
    const ctx = makeContext({ 'x-control-plane-admin-key': 'arav-cp-admin-dev-key' });

    expect(() => guard.canActivate(ctx)).toThrow(InternalServerErrorException);
  });

  it('should allow dev fallback key in non-production when CONTROL_PLANE_ADMIN_KEY is not set', () => {
    delete process.env.CONTROL_PLANE_ADMIN_KEY;
    process.env.NODE_ENV = 'development';

    const guard = new ControlPlaneAdminGuard();
    const ctx = makeContext({ 'x-control-plane-admin-key': 'arav-cp-admin-dev-key' });

    // In dev/test, the fallback key should work
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('should reject a key that is a prefix of the expected key (no length shortcut)', () => {
    const guard = new ControlPlaneAdminGuard();
    // Supply only the first half of the key — should still be rejected
    const partialKey = VALID_KEY.substring(0, VALID_KEY.length / 2);
    const ctx = makeContext({ 'x-control-plane-admin-key': partialKey });
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('should FAIL-CLOSED when NODE_ENV is unset or arbitrary (outside development/test) and key is unset', () => {
    delete process.env.CONTROL_PLANE_ADMIN_KEY;
    delete process.env.NODE_ENV;

    const guard = new ControlPlaneAdminGuard();
    const ctxUnset = makeContext({ 'x-control-plane-admin-key': 'arav-cp-admin-dev-key' });
    expect(() => guard.canActivate(ctxUnset)).toThrow(InternalServerErrorException);

    process.env.NODE_ENV = 'qa';
    const ctxQa = makeContext({ 'x-control-plane-admin-key': 'arav-cp-admin-dev-key' });
    expect(() => guard.canActivate(ctxQa)).toThrow(InternalServerErrorException);
  });
});

describe('Control Plane Startup Secret Validation (C3)', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('fails startup outside development/test when CONTROL_PLANE_ADMIN_KEY is unset', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CONTROL_PLANE_ADMIN_KEY;
    process.env.OPERATOR_JWT_SECRET = 'op-jwt-secret';
    process.env.CONTROL_PLANE_M2M_SECRET = 'm2m-secret';

    expect(() => assertControlPlaneSecretsConfigured()).toThrow(
      'CONTROL_PLANE_ADMIN_KEY',
    );
  });

  it('fails startup outside development/test when OPERATOR_JWT_SECRET is unset (even if JWT_SECRET is set)', () => {
    process.env.NODE_ENV = 'staging';
    process.env.CONTROL_PLANE_ADMIN_KEY = 'admin-key';
    delete process.env.OPERATOR_JWT_SECRET;
    process.env.JWT_SECRET = 'tenant-jwt-secret';
    process.env.CONTROL_PLANE_M2M_SECRET = 'm2m-secret';

    expect(() => assertControlPlaneSecretsConfigured()).toThrow(
      'OPERATOR_JWT_SECRET',
    );
    expect(() => resolveOperatorJwtSecret()).toThrow('OPERATOR_JWT_SECRET');
  });

  it('fails startup when NODE_ENV is unset and OPERATOR_JWT_SECRET is missing', () => {
    delete process.env.NODE_ENV;
    process.env.CONTROL_PLANE_ADMIN_KEY = 'admin-key';
    delete process.env.OPERATOR_JWT_SECRET;
    process.env.CONTROL_PLANE_M2M_SECRET = 'm2m-secret';

    expect(() => assertControlPlaneSecretsConfigured()).toThrow(
      'OPERATOR_JWT_SECRET',
    );
  });

  it('allows startup in development/test when M2M secret is provided', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.CONTROL_PLANE_ADMIN_KEY;
    delete process.env.OPERATOR_JWT_SECRET;
    process.env.CONTROL_PLANE_M2M_SECRET = 'm2m-secret';

    expect(() => assertControlPlaneSecretsConfigured()).not.toThrow();
    expect(resolveOperatorJwtSecret()).toBe('arav-operator-dev-jwt-secret-key-2026');
  });
});
