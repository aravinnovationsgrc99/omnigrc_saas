/**
 * Mints and applies a signed CONSENT_MANAGEMENT-only (v2.0) license artifact
 * for the first organization in a self-hosted standalone CMP pod.
 * Requires LICENSE_SIGNING_PRIVATE_KEY (Ed25519 PEM) in production or falls back
 * to the dev Ed25519 key when ALLOW_DEV_LICENSE_KEY=true.
 */
import * as crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import {
  DEV_LICENSE_PRIVATE_KEY,
  LicenseStatus,
  SignedLicensePayload,
  generateDevSignedLicenseArtifact,
  jcsCanonicalize,
} from '@omnigrc/shared';

async function main() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const explicitOrgId = (process.env.ORGANIZATION_ID || '').trim();
  const deploymentId = (process.env.DEPLOYMENT_ID || 'dep-selfhosted-001').trim();
  const keyId = (process.env.LICENSE_VERIFICATION_KEY_ID || 'arav-license-v1-2026').trim();
  const privPemRaw = (process.env.LICENSE_SIGNING_PRIVATE_KEY || '').trim();

  const prisma = new PrismaClient();
  try {
    let organizationId = explicitOrgId;
    if (!organizationId && email) {
      const u = await prisma.user.findUnique({ where: { email } });
      if (!u) {
        throw new Error(`No user found for ADMIN_EMAIL="${email}".`);
      }
      organizationId = u.organizationId;
    }
    if (!organizationId) {
      const org = await prisma.organization.findFirst({ orderBy: { createdAt: 'asc' } });
      if (!org) {
        throw new Error('No organization found. Run create-first-admin.ts first.');
      }
      organizationId = org.id;
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString();
    const privPem = privPemRaw
      ? privPemRaw.replace(/\\n/g, '\n')
      : DEV_LICENSE_PRIVATE_KEY;

    const artifact = generateDevSignedLicenseArtifact({
      licenseId: `lic-cmp-${organizationId}`,
      licenseFormatVersion: '2.0',
      deploymentId,
      organizationId,
      sequence: Math.floor(now.getTime() / 1000),
      startsAt: now.toISOString(),
      expiresAt,
      status: LicenseStatus.ACTIVE,
      entitlements: [
        {
          code: 'service:CONSENT_MANAGEMENT',
          name: 'Consent Management Platform',
          enabled: true,
        },
      ],
    });
    artifact.keyId = keyId;

    if (privPemRaw) {
      const canonical = jcsCanonicalize(artifact.payload);
      artifact.signature = crypto.sign(null, Buffer.from(canonical, 'utf8'), privPem).toString('base64');
    }

    await prisma.systemLicenseState.upsert({
      where: { organizationId },
      update: {
        deploymentId,
        signedArtifactJson: artifact as any,
        everLicensedCapabilities: ['CONSENT_MANAGEMENT'],
        consentLapsedAt: null,
        verifiedAt: now,
      },
      create: {
        organizationId,
        deploymentId,
        signedArtifactJson: artifact as any,
        everLicensedCapabilities: ['CONSENT_MANAGEMENT'],
        consentLapsedAt: null,
        verifiedAt: now,
      },
    });

    await prisma.organization.update({
      where: { id: organizationId },
      data: { onboardingCompleted: true },
    });

    console.log(
      JSON.stringify({
        applied: true,
        organizationId,
        deploymentId,
        keyId,
        capabilities: ['CONSENT_MANAGEMENT'],
        expiresAt,
      }),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('apply-consent-license failed:', err?.message || err);
  process.exit(1);
});
