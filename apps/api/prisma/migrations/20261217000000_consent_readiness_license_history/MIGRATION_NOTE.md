# Migration Note: `20261217000000_consent_readiness_license_history`

## Purpose

Adds `everLicensedCapabilities` (`TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`) and `consentLapsedAt` (`TIMESTAMP(3)`) to `system_license_state` so OMNiGRC distinguishes between:

1. **Never-licensed modules** (`capabilityCode` absent from `everLicensedCapabilities`) -> always return `403 Forbidden` even on `GET`.
2. **Previously licensed modules later revoked/removed** (`capabilityCode` present in `everLicensedCapabilities`) -> retain read-only historical `GET` access where decorated with `{ allowHistoricalRead: true }`, and enable `CONSENT_LICENSE_GRACE_DAYS` evaluation for `CONSENT_MANAGEMENT`.

## Automated SQL Backfill in `migration.sql`

The migration SQL automatically backfills `everLicensedCapabilities` from the currently stored `signedArtifactJson->'payload'->'entitlements'` (all enabled `service:<CAPABILITY_CODE>` entries) for rows whose `everLicensedCapabilities` array is empty.

## Extended Application Backfill Script

When upgrading existing deployments that also have historical licensing/provisioning audit logs or v1.0 legacy artifacts, run:

```bash
DIRECT_URL="$DIRECT_URL" npx ts-node -P apps/api/tsconfig.json apps/api/prisma/backfill-ever-licensed-capabilities.ts
```

This script is idempotent and combines:
- Current `SystemLicenseState.signedArtifactJson` claims (including legacy v1.0 grandfathered capabilities).
- Capability references found in `AuditLogEntry` records matching `LICENSE`, `CAPABILITY`, `PROVISIONED`, or `SERVICE_OVERRIDE`.

## Known Limitation

Only the **latest** signed artifact is persisted in `system_license_state."signedArtifactJson"`. If an entitlement was granted and then dropped on a subsequent artifact *prior* to this migration and no `AuditLogEntry` captured the earlier capability code, historical usage cannot be reconstructed automatically; see `docs/cmp-standalone.md` for manual recovery steps.
