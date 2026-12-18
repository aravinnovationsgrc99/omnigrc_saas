import { SetMetadata } from '@nestjs/common';

export const REQUIRE_CAPABILITY_KEY = 'require_capability';

export interface CapabilityRequirements {
  capabilityCode: string | string[];
  action?: 'READ' | 'WRITE';
  allowHistoricalRead?: boolean;
}

export const RequireCapability = (
  capabilityCode: string | string[],
  options?: { action?: 'READ' | 'WRITE'; allowHistoricalRead?: boolean },
) =>
  SetMetadata(REQUIRE_CAPABILITY_KEY, {
    capabilityCode,
    action: options?.action || 'WRITE',
    allowHistoricalRead: Boolean(options?.allowHistoricalRead),
  } as CapabilityRequirements);
