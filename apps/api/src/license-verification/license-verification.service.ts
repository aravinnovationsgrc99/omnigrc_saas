import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  jcsCanonicalize,
  SignedLicenseArtifact,
  SignedLicensePayload,
  DEV_LICENSE_PUBLIC_KEY,
  evaluateLicenseStatus,
  EvaluatedLicenseState,
} from '@omnigrc/shared';
import { FrameworkEntitlementsService } from '../frameworks/framework-entitlements.service';

const DEFAULT_KEY_ID = 'arav-license-v1-2026';

export const LEGACY_1_0_GRANDFATHERED_CAPABILITIES = [
  'GRC_CORE_ASSETS',
  'GRC_CORE_RISKS',
  'GRC_CORE_CONTROLS',
  'GRC_CORE_TASKS',
  'POLICIES_MODULE',
  'EVIDENCE_VAULT',
  'APPROVAL_ENGINE',
  'REPORTING_MODULE',
  'NOTIFICATIONS_EMAIL',
] as const;

export interface ConsentLicenseAccessEvaluation {
  state: 'ACTIVE' | 'IN_GRACE' | 'GRACE_EXPIRED' | 'UNLICENSED';
  graceDays: number;
  lapsedAt: string | null;
  graceEndsAt: string | null;
  reason: string;
}

export function getConsentLicenseGraceDays(): number {
  const raw = process.env.CONSENT_LICENSE_GRACE_DAYS;
  if (raw === undefined || raw === null || raw.trim() === '') return 30;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (Number.isNaN(parsed) || parsed < 0) return 30;
  return parsed;
}

function extractEnabledCapabilitiesFromPayload(payload: SignedLicensePayload): string[] {
  const entitlements = Array.isArray(payload?.entitlements) ? payload.entitlements : [];
  const enabled = new Set<string>();
  const explicitlyDisabled = new Set<string>();

  for (const e of entitlements) {
    if (typeof e?.code === 'string' && e.code.startsWith('service:')) {
      const code = e.code.slice('service:'.length);
      if (e.enabled === false) {
        explicitlyDisabled.add(code);
      } else {
        enabled.add(code);
      }
    }
  }

  const version = String((payload as any)?.licenseFormatVersion || '1.0');
  const isV2 = version === '2.0' || version === 'v2' || Number(version) >= 2;
  const licStatus = evaluateLicenseStatus(payload, new Date()).state;
  if (licStatus === 'VALID' || licStatus === 'EXPIRED') {
    if (!isV2) {
      for (const legacyCode of LEGACY_1_0_GRANDFATHERED_CAPABILITIES) {
        if (!explicitlyDisabled.has(legacyCode)) {
          enabled.add(legacyCode);
        }
      }
    } else if (!explicitlyDisabled.has('GRC_CORE_ASSETS')) {
      const standalonePrivacyCaps = new Set(['CONSENT_MANAGEMENT', 'DATA_GOVERNANCE', 'ACCESS_GOVERNANCE']);
      const isConsentOnly = enabled.size > 0 && Array.from(enabled).every((c) => standalonePrivacyCaps.has(c));
      if (!isConsentOnly) {
        enabled.add('GRC_CORE_ASSETS');
      }
    }
  }

  return Array.from(enabled);
}

@Injectable()
export class LicenseVerificationService {
  private readonly logger = new Logger(LicenseVerificationService.name);
  private readonly trustedPublicKeyRegistry: Map<string, string> = new Map();

  private cachedEvaluationState: {
    result: EvaluatedLicenseState;
    fetchedAt: number;
  } | null = null;
  private onLicenseRenewedCallbacks: Array<() => void> = [];

  public invalidateMemoizedState(): void {
    this.cachedEvaluationState = null;
  }

  public onLicenseRenewed(callback: () => void): void {
    this.onLicenseRenewedCallbacks.push(callback);
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly frameworkEntitlementsService: FrameworkEntitlementsService,
  ) {
    this.initializeTrustedKeyRegistry();
  }

  /**
   * Populate the Pre-Trusted Public Key Registry.
   * Public keys are strictly loaded from pre-trusted assets or explicit environment configuration.
   * Incoming artifacts can NEVER introduce new public keys into this registry.
   */
  private initializeTrustedKeyRegistry() {
    const isProd = process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'staging';
    const envPublicKey = process.env.LICENSE_VERIFICATION_PUBLIC_KEY;
    const envKeyId = process.env.LICENSE_VERIFICATION_KEY_ID || DEFAULT_KEY_ID;
    const normalizePem = (s: string) => s.replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();

    if (isProd) {
      if (!envPublicKey || envPublicKey.trim().length === 0) {
        throw new Error(
          'SECURITY CRITICAL: LICENSE_VERIFICATION_PUBLIC_KEY must be set when NODE_ENV is production or staging.',
        );
      }
      if (normalizePem(envPublicKey) === normalizePem(DEV_LICENSE_PUBLIC_KEY)) {
        throw new Error(
          'SECURITY CRITICAL: LICENSE_VERIFICATION_PUBLIC_KEY must not equal DEV_LICENSE_PUBLIC_KEY when NODE_ENV is production or staging.',
        );
      }
      this.trustedPublicKeyRegistry.set(envKeyId, normalizePem(envPublicKey));
      return;
    }

    // Register development fallback only in non-production environments (test or development).
    this.trustedPublicKeyRegistry.set(DEFAULT_KEY_ID, DEV_LICENSE_PUBLIC_KEY);
    if (envPublicKey && envPublicKey.trim().length > 0) {
      this.trustedPublicKeyRegistry.set(envKeyId, normalizePem(envPublicKey));
    }
  }

  public getTrustedPublicKey(keyId: string): string | undefined {
    return this.trustedPublicKeyRegistry.get(keyId);
  }

  /**
   * Verify a SignedLicenseArtifact using Ed25519 signature verification over RFC 8785 canonical payload.
   */
  public verifyArtifact(artifact: SignedLicenseArtifact): {
    valid: boolean;
    payload: SignedLicensePayload;
  } {
    if (!artifact || !artifact.payload || !artifact.signature) {
      throw new BadRequestException('Malformed license artifact');
    }

    if (artifact.algorithm !== 'Ed25519') {
      throw new BadRequestException(`Unsupported signing algorithm: ${artifact.algorithm}`);
    }

    if (process.env.DEPLOYMENT_ID && artifact.payload.deploymentId !== process.env.DEPLOYMENT_ID) {
      throw new BadRequestException(
        `Deployment ID mismatch: artifact deploymentId "${artifact.payload.deploymentId}" does not match local DEPLOYMENT_ID "${process.env.DEPLOYMENT_ID}"`,
      );
    }

    const publicKeyPem = this.getTrustedPublicKey(artifact.keyId);
    if (!publicKeyPem) {
      throw new UnauthorizedException(
        `Unknown or untrusted Key ID "${artifact.keyId}". Public key is not in pre-trusted registry.`,
      );
    }

    try {
      const canonicalJson = jcsCanonicalize(artifact.payload);
      const isValidSignature = crypto.verify(
        null,
        Buffer.from(canonicalJson, 'utf-8'),
        publicKeyPem,
        Buffer.from(artifact.signature, 'base64'),
      );

      if (!isValidSignature) {
        throw new UnauthorizedException('License artifact signature verification failed. Payload may be tampered.');
      }
    } catch (err: any) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException(`Signature verification error: ${err.message || 'Invalid signature'}`);
    }

    return { valid: true, payload: artifact.payload };
  }

  /**
   * Strict Identity Binding Verification:
   * Enforces signedArtifact.deploymentId === Deployment.controlPlaneDeploymentId
   * AND signedArtifact.organizationId === Deployment.organizationId.
   * Rejects any mismatch. A valid artifact for Org A must NEVER unlock Org B.
   */
  public verifyArtifactForOrganization(
    artifact: SignedLicenseArtifact,
    organizationId: string,
    controlPlaneDeploymentId?: string,
  ): { valid: boolean; payload: SignedLicensePayload } {
    const verified = this.verifyArtifact(artifact);

    if (verified.payload.organizationId !== organizationId) {
      throw new BadRequestException(
        `License identity mismatch: artifact organizationId "${verified.payload.organizationId}" does not match target organization "${organizationId}"`,
      );
    }

    if (controlPlaneDeploymentId && verified.payload.deploymentId !== controlPlaneDeploymentId) {
      throw new BadRequestException(
        `Deployment identity mismatch: artifact deploymentId "${verified.payload.deploymentId}" does not match deployment "${controlPlaneDeploymentId}"`,
      );
    }

    return verified;
  }

  /**
   * Store verified artifact snapshot into Data Plane system license state cache for a specific organization.
   */
  public async saveVerifiedStateForOrganization(
    organizationId: string,
    controlPlaneDeploymentId: string,
    artifact: SignedLicenseArtifact,
  ): Promise<void> {
    const { payload } = this.verifyArtifactForOrganization(artifact, organizationId, controlPlaneDeploymentId);

    const existingRecord = await this.prisma.systemLicenseState.findUnique({
      where: { organizationId },
    });

    const incomingCaps = extractEnabledCapabilitiesFromPayload(payload);
    const prevCaps = existingRecord?.everLicensedCapabilities ?? [];
    const mergedEverLicensed = Array.from(new Set([...prevCaps, ...incomingCaps]));
    const consentClaim = (payload.entitlements || []).find((e) => e.code === 'service:CONSENT_MANAGEMENT');
    const consentEnabled = consentClaim ? consentClaim.enabled !== false : false;
    const licState = evaluateLicenseStatus(payload, new Date()).state;
    let nextConsentLapsedAt: Date | null = existingRecord?.consentLapsedAt ?? null;
    if (consentEnabled && licState === 'VALID') {
      nextConsentLapsedAt = null;
    } else if (mergedEverLicensed.includes('CONSENT_MANAGEMENT')) {
      if (licState === 'EXPIRED' && payload.expiresAt) {
        const expDate = new Date(payload.expiresAt);
        nextConsentLapsedAt =
          nextConsentLapsedAt && nextConsentLapsedAt < expDate ? nextConsentLapsedAt : expDate;
      } else {
        nextConsentLapsedAt = nextConsentLapsedAt ?? new Date();
      }
    }

    if (existingRecord) {
      if (existingRecord.signedArtifactJson) {
        const existingArtifact = existingRecord.signedArtifactJson as unknown as SignedLicenseArtifact;
        const existingSeq = existingArtifact.payload?.sequence ?? 0;
        const incomingSeq = payload.sequence ?? 0;

        if (incomingSeq > 0 && existingSeq > 0 && incomingSeq <= existingSeq) {
          this.logger.warn(
            `Rejected stale signed license artifact (Incoming Seq ${incomingSeq} <= Current Seq ${existingSeq}) for Org "${organizationId}"`,
          );
          throw new ConflictException(
            `Stale license artifact rejected: incoming sequence (${incomingSeq}) is older or equal to current projected sequence (${existingSeq}).`,
          );
        }
      }

      await this.prisma.systemLicenseState.update({
        where: { id: existingRecord.id },
        data: {
          organizationId,
          deploymentId: payload.deploymentId,
          signedArtifactJson: artifact as any,
          everLicensedCapabilities: mergedEverLicensed,
          consentLapsedAt: nextConsentLapsedAt,
          verifiedAt: new Date(),
        },
      });
    } else {
      await this.prisma.systemLicenseState.create({
        data: {
          organizationId,
          deploymentId: payload.deploymentId,
          signedArtifactJson: artifact as any,
          everLicensedCapabilities: mergedEverLicensed,
          consentLapsedAt: nextConsentLapsedAt,
          verifiedAt: new Date(),
        },
      });
    }

    if (Array.isArray(payload.entitlements)) {
      await this.frameworkEntitlementsService.reconcileSignedLicenseEntitlements(
        organizationId,
        payload.entitlements,
        payload.expiresAt,
        payload.licenseId,
      );
    }

    this.invalidateMemoizedState();
    this.onLicenseRenewedCallbacks.forEach((cb) => {
      try {
        cb();
      } catch (e) {
        /* ignore */
      }
    });
  }

  public async saveVerifiedState(artifact: SignedLicenseArtifact): Promise<void> {
    const { payload } = this.verifyArtifact(artifact);
    const orgId = payload.organizationId || process.env.ORGANIZATION_ID || 'global-default-org';
    const depId = payload.deploymentId || 'dep-default';
    await this.saveVerifiedStateForOrganization(orgId, depId, artifact);
  }

  /**
   * Evaluate runtime license state per Organization.
   */
  public async getEvaluatedStateForOrganization(
    organizationId: string,
    now: Date = new Date(),
  ): Promise<EvaluatedLicenseState> {
    if (!organizationId) {
      return { state: 'UNLICENSED', reason: 'Organization ID missing' };
    }

    try {
      let record = await this.prisma.systemLicenseState.findUnique({
        where: { organizationId },
      });

      if (!record) {
        record = await this.prisma.systemLicenseState.findUnique({
          where: { id: 'current' },
        });
      }

      if (!record || !record.signedArtifactJson) {
        if (
          (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development' || !process.env.NODE_ENV) &&
          process.env.ENFORCE_LICENSE_IN_TEST !== 'true' &&
          process.env.ENFORCE_LICENSE_IN_DEV !== 'true'
        ) {
          const deployment = await this.prisma.deployment.findFirst({ where: { organizationId } });
          if (deployment) {
            return {
              state: 'UNLICENSED',
              reason: `Provisioned deployment for organization "${organizationId}" missing verified SystemLicenseState record`,
            };
          }
          return {
            state: 'VALID',
            reason: 'Development/Test environment unactivated fallback',
          };
        }

        return {
          state: 'INVALID_OR_UNAVAILABLE',
          reason: `No verified SystemLicenseState record found for organization "${organizationId}"`,
        };
      }

      const artifact = record.signedArtifactJson as unknown as SignedLicenseArtifact;

      // Strict Org Identity Validation on read
      if (artifact.payload.organizationId && artifact.payload.organizationId !== organizationId) {
        if (
          (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development' || !process.env.NODE_ENV) &&
          process.env.ENFORCE_LICENSE_IN_TEST !== 'true' &&
          process.env.ENFORCE_LICENSE_IN_DEV !== 'true'
        ) {
          const deployment = await this.prisma.deployment.findFirst({ where: { organizationId } });
          if (deployment) {
            return {
              state: 'UNLICENSED',
              reason: `Cross-tenant license mismatch: stored license organizationId "${artifact.payload.organizationId}" does not match target organization "${organizationId}"`,
            };
          }
          return {
            state: 'VALID',
            reason: 'Development/Test environment unactivated fallback',
          };
        }
        return {
          state: 'UNLICENSED',
          reason: `Cross-tenant license mismatch: stored license organizationId "${artifact.payload.organizationId}" does not match target organization "${organizationId}"`,
        };
      }

      return evaluateLicenseStatus(artifact.payload, now);
    } catch (err: any) {
      this.logger.error(`License state evaluation error for org "${organizationId}": ${err.message}`);
      return {
        state: 'INVALID_OR_UNAVAILABLE',
        reason: err.message || 'Verification system error',
      };
    }
  }

  /**
   * Global evaluated state helper fallback
   */
  public async getEvaluatedState(now: Date = new Date()): Promise<EvaluatedLicenseState> {
    const expectedOrgId = process.env.ORGANIZATION_ID;
    if (expectedOrgId) {
      return this.getEvaluatedStateForOrganization(expectedOrgId, now);
    }

    const record = await this.prisma.systemLicenseState.findFirst({
      orderBy: { verifiedAt: 'desc' },
    });
    if (record && record.signedArtifactJson) {
      const artifact = record.signedArtifactJson as unknown as SignedLicenseArtifact;
      return evaluateLicenseStatus(artifact.payload, now);
    }

    if (
      (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development' || !process.env.NODE_ENV) &&
      process.env.ENFORCE_LICENSE_IN_TEST !== 'true'
    ) {
      return { state: 'VALID', reason: 'Development/Test environment unactivated fallback' };
    }

    return { state: 'UNLICENSED', reason: 'No global organization context set' };
  }

  public hasEntitlement(artifact: SignedLicenseArtifact, entitlementCode: string): boolean {
    if (!artifact || !artifact.payload || !artifact.payload.entitlements) {
      return false;
    }
    const entitlement = artifact.payload.entitlements.find((e) => e.code === entitlementCode);
    return entitlement ? entitlement.enabled === true : false;
  }

  /**
   * Evaluates Consent Management license & grace period status (CONSENT_LICENSE_GRACE_DAYS, default 30).
   */
  public async evaluateConsentLicenseAccess(
    organizationId: string,
    now: Date = new Date(),
  ): Promise<ConsentLicenseAccessEvaluation> {
    const graceDays = getConsentLicenseGraceDays();
    if (!organizationId) {
      return {
        state: 'UNLICENSED',
        graceDays,
        lapsedAt: null,
        graceEndsAt: null,
        reason: 'Organization ID missing',
      };
    }

    const devNoEnforcement =
      (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development' || !process.env.NODE_ENV) &&
      process.env.ENFORCE_LICENSE_IN_TEST !== 'true' &&
      process.env.ENFORCE_LICENSE_IN_DEV !== 'true';

    let record = await this.prisma.systemLicenseState.findUnique({
      where: { organizationId },
    });
    if (!record) {
      record = await this.prisma.systemLicenseState.findUnique({
        where: { id: 'current' },
      });
    }

    if (!record || !record.signedArtifactJson) {
      if (devNoEnforcement) {
        const deployment = await this.prisma.deployment.findFirst({ where: { organizationId } });
        if (!deployment) {
          return {
            state: 'ACTIVE',
            graceDays,
            lapsedAt: null,
            graceEndsAt: null,
            reason: 'Development/Test environment unactivated fallback',
          };
        }
      }
      return {
        state: 'UNLICENSED',
        graceDays,
        lapsedAt: null,
        graceEndsAt: null,
        reason: `No verified license record found for organization "${organizationId}".`,
      };
    }

    const artifact = record.signedArtifactJson as unknown as SignedLicenseArtifact;
    const payload = artifact?.payload;
    if (payload?.organizationId && payload.organizationId !== organizationId) {
      if (devNoEnforcement) {
        const deployment = await this.prisma.deployment.findFirst({ where: { organizationId } });
        if (!deployment) {
          return {
            state: 'ACTIVE',
            graceDays,
            lapsedAt: null,
            graceEndsAt: null,
            reason: 'Development/Test environment unactivated fallback',
          };
        }
      }
      return {
        state: 'UNLICENSED',
        graceDays,
        lapsedAt: null,
        graceEndsAt: null,
        reason: 'Cross-tenant license identity mismatch.',
      };
    }

    const entitlements = Array.isArray(payload?.entitlements) ? payload.entitlements : [];
    const consentClaim = entitlements.find((e: any) => e?.code === 'service:CONSENT_MANAGEMENT');
    const hasConsentEnabled = consentClaim ? consentClaim.enabled !== false : false;
    const everHadConsent =
      (Array.isArray(record.everLicensedCapabilities) &&
        record.everLicensedCapabilities.includes('CONSENT_MANAGEMENT')) ||
      Boolean(record.consentLapsedAt);

    if (!hasConsentEnabled && !everHadConsent) {
      return {
        state: 'UNLICENSED',
        graceDays,
        lapsedAt: null,
        graceEndsAt: null,
        reason: 'CONSENT_MANAGEMENT has never been licensed for this organization.',
      };
    }

    const licEval = evaluateLicenseStatus(payload, now);
    const orgOverride = await this.prisma.organizationServiceOverrideProjection.findUnique({
      where: {
        organizationId_capabilityCode: {
          organizationId,
          capabilityCode: 'CONSENT_MANAGEMENT',
        },
      },
    });
    const overrideDisabled = Boolean(
      orgOverride &&
        (orgOverride.overrideState === 'DISABLED' || orgOverride.overrideState === 'COMMERCIAL_DISABLED'),
    );

    if (hasConsentEnabled && licEval.state === 'VALID' && !overrideDisabled) {
      return {
        state: 'ACTIVE',
        graceDays,
        lapsedAt: null,
        graceEndsAt: null,
        reason: 'CONSENT_MANAGEMENT license is active.',
      };
    }

    let lapsedAt: Date;
    if (licEval.state === 'EXPIRED' && payload?.expiresAt) {
      const exp = new Date(payload.expiresAt);
      lapsedAt = record.consentLapsedAt && record.consentLapsedAt < exp ? record.consentLapsedAt : exp;
    } else {
      const payloadRevokedAt = (payload as any)?.revokedAt ? new Date((payload as any).revokedAt) : null;
      lapsedAt =
        record.consentLapsedAt ||
        payloadRevokedAt ||
        orgOverride?.updatedAt ||
        record.updatedAt ||
        record.verifiedAt ||
        now;
    }

    const graceEndsAt = new Date(lapsedAt.getTime() + graceDays * 24 * 60 * 60 * 1000);
    if (graceDays > 0 && now.getTime() <= graceEndsAt.getTime()) {
      return {
        state: 'IN_GRACE',
        graceDays,
        lapsedAt: lapsedAt.toISOString(),
        graceEndsAt: graceEndsAt.toISOString(),
        reason: `CONSENT_MANAGEMENT license lapsed; grace period active until ${graceEndsAt.toISOString()}.`,
      };
    }

    return {
      state: 'GRACE_EXPIRED',
      graceDays,
      lapsedAt: lapsedAt.toISOString(),
      graceEndsAt: graceEndsAt.toISOString(),
      reason: `CONSENT_MANAGEMENT grace period (${graceDays} days) expired on ${graceEndsAt.toISOString()}.`,
    };
  }
}
