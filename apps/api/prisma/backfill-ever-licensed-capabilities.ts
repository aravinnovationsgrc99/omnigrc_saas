import { PrismaClient } from '@prisma/client';

const KNOWN_CAPABILITY_CODES = new Set([
  'GRC_CORE_ASSETS',
  'GRC_CORE_RISKS',
  'GRC_CORE_CONTROLS',
  'GRC_CORE_TASKS',
  'FRAMEWORK_LIBRARY',
  'FRAMEWORK_COVERAGE',
  'EVIDENCE_VAULT',
  'APPROVAL_ENGINE',
  'POLICIES_MODULE',
  'BUSINESS_AUDITS',
  'VENDOR_RISK',
  'VULNERABILITY_MGMT',
  'INCIDENT_MGMT',
  'AI_DOC_INTELLIGENCE',
  'AI_GRC_CHAT',
  'AI_CONTROL_MAPPING',
  'NOTIFICATIONS_EMAIL',
  'MSSP_PORTAL',
  'REPORTING_MODULE',
  'INTEGRATIONS_HUB',
  'REGULATORY_INTELLIGENCE',
  'CONSENT_MANAGEMENT',
  'DATA_GOVERNANCE',
  'ACCESS_GOVERNANCE',
]);

const LEGACY_1_0_GRANDFATHERED = [
  'GRC_CORE_ASSETS',
  'GRC_CORE_RISKS',
  'GRC_CORE_CONTROLS',
  'GRC_CORE_TASKS',
  'POLICIES_MODULE',
  'EVIDENCE_VAULT',
  'APPROVAL_ENGINE',
  'REPORTING_MODULE',
  'NOTIFICATIONS_EMAIL',
];

function extractFromSignedArtifact(artifact: any): string[] {
  if (!artifact || typeof artifact !== 'object') return [];
  const caps = new Set<string>();
  const payload = artifact.payload || {};
  const entitlements: any[] = Array.isArray(payload.entitlements) ? payload.entitlements : [];

  for (const e of entitlements) {
    if (typeof e?.code === 'string' && e.code.startsWith('service:')) {
      const cap = e.code.slice('service:'.length);
      if (KNOWN_CAPABILITY_CODES.has(cap) && e.enabled !== false) {
        caps.add(cap);
      }
    }
  }

  const version = String(payload.licenseFormatVersion || artifact.formatVersion || '1.0');
  const isV2 = version === '2.0' || version === 'v2' || Number(version) >= 2;
  if (!isV2) {
    for (const code of LEGACY_1_0_GRANDFATHERED) {
      const explicitEntry = entitlements.find((e) => e?.code === `service:${code}`);
      if (!explicitEntry || explicitEntry.enabled !== false) {
        caps.add(code);
      }
    }
  } else if (caps.size > 0 && !Array.from(caps).every((c) => c === 'CONSENT_MANAGEMENT' || c === 'DATA_GOVERNANCE' || c === 'ACCESS_GOVERNANCE')) {
    const explicitAssets = entitlements.find((e) => e?.code === 'service:GRC_CORE_ASSETS');
    if (!explicitAssets || explicitAssets.enabled !== false) {
      caps.add('GRC_CORE_ASSETS');
    }
  }

  return Array.from(caps);
}

function extractCapabilitiesFromMetadata(metadata: unknown): string[] {
  const found = new Set<string>();
  const visit = (val: unknown) => {
    if (typeof val === 'string') {
      const normalized = val.startsWith('service:') ? val.slice('service:'.length) : val;
      if (KNOWN_CAPABILITY_CODES.has(normalized)) {
        found.add(normalized);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) visit(item);
      return;
    }
    if (val && typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      if (typeof obj.code === 'string' && obj.enabled === false) {
        // Explicit revocation entries still imply the capability was previously tracked
        visit(obj.code);
        return;
      }
      for (const v of Object.values(obj)) {
        visit(v);
      }
    }
  };
  visit(metadata);
  return Array.from(found);
}

async function main() {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) {
    console.error('DIRECT_URL or DATABASE_URL is required.');
    process.exit(1);
  }

  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$connect();

  try {
    const licenseStates = await prisma.systemLicenseState.findMany({
      select: {
        id: true,
        organizationId: true,
        signedArtifactJson: true,
        everLicensedCapabilities: true,
      },
    });

    let updatedCount = 0;

    for (const state of licenseStates) {
      const merged = new Set<string>(state.everLicensedCapabilities || []);

      for (const cap of extractFromSignedArtifact(state.signedArtifactJson)) {
        merged.add(cap);
      }

      const auditEntries = await prisma.auditLogEntry.findMany({
        where: {
          organizationId: state.organizationId,
          OR: [
            { action: { contains: 'LICENSE' } },
            { action: { contains: 'CAPABILITY' } },
            { action: { contains: 'PROVISIONED' } },
            { action: { contains: 'SERVICE_OVERRIDE' } },
          ],
        },
        select: { metadata: true },
      });

      for (const entry of auditEntries) {
        for (const cap of extractCapabilitiesFromMetadata(entry.metadata)) {
          merged.add(cap);
        }
      }

      const nextCaps = Array.from(merged).sort();
      const prevCaps = [...(state.everLicensedCapabilities || [])].sort();

      if (JSON.stringify(nextCaps) !== JSON.stringify(prevCaps)) {
        await prisma.systemLicenseState.update({
          where: { id: state.id },
          data: { everLicensedCapabilities: nextCaps },
        });
        updatedCount++;
        console.log(
          `Updated org=${state.organizationId} everLicensedCapabilities (${prevCaps.length} -> ${nextCaps.length})`,
        );
      }
    }

    console.log(
      `Backfill complete: scanned ${licenseStates.length} SystemLicenseState record(s), updated ${updatedCount}.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Backfill failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
