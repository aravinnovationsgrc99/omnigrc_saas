import { getRequiredSecret } from '@omnigrc/shared';

export function resolveOperatorJwtSecret(): string {
  const configured = process.env.OPERATOR_JWT_SECRET?.trim();
  if (configured) {
    return configured;
  }
  const isDevOrTest =
    process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
  if (!isDevOrTest) {
    throw new Error(
      'OPERATOR_JWT_SECRET must be set when NODE_ENV is not "development" or "test".',
    );
  }
  return process.env.JWT_SECRET?.trim() || 'arav-operator-dev-jwt-secret-key-2026';
}

export function assertControlPlaneSecretsConfigured(): void {
  const isDevOrTest =
    process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
  if (!isDevOrTest) {
    const adminKey = process.env.CONTROL_PLANE_ADMIN_KEY?.trim();
    if (!adminKey) {
      throw new Error(
        'CONTROL_PLANE_ADMIN_KEY must be set when NODE_ENV is not "development" or "test".',
      );
    }
    const operatorJwtSecret = process.env.OPERATOR_JWT_SECRET?.trim();
    if (!operatorJwtSecret) {
      throw new Error(
        'OPERATOR_JWT_SECRET must be set when NODE_ENV is not "development" or "test".',
      );
    }
    getRequiredSecret('CONTROL_PLANE_M2M_SECRET', 'CONTROL_PLANE_PROVISIONING_SECRET');
    return;
  }
  getRequiredSecret('CONTROL_PLANE_M2M_SECRET', 'CONTROL_PLANE_PROVISIONING_SECRET');
}
