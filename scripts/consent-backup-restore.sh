#!/usr/bin/env bash
set -euo pipefail

# OMNiGRC Consent Schema Backup & Restore Drill Script
# Usage:
#   ./scripts/consent-backup-restore.sh [container_name] [source_db] [scratch_db]
#
# Uses pg_dump/psql inside the Postgres container (or host binaries if present)
# to dump the `consent` schema and restore it into a clean scratch database.

CONTAINER="${1:-omnigrc-postgres}"
SOURCE_DB="${2:-omnigrc}"
SCRATCH_DB="${3:-omnigrc_consent_restore_test}"
PG_USER="${PG_USER:-postgres}"
DUMP_FILE="${DUMP_FILE:-/tmp/consent-schema-backup-$(date +%Y%m%d%H%M%S).sql}"

echo "[consent-backup] Dumping schema=consent from db=${SOURCE_DB} (container=${CONTAINER})..."
docker exec -i "${CONTAINER}" pg_dump -U "${PG_USER}" -d "${SOURCE_DB}" -n consent --clean --if-exists --no-owner --no-privileges > "${DUMP_FILE}"
BYTES=$(wc -c < "${DUMP_FILE}" | tr -d ' ')
SHA256=$(shasum -a 256 "${DUMP_FILE}" | awk '{print $1}')
echo "[consent-backup] Dump complete: ${DUMP_FILE} (${BYTES} bytes, sha256=${SHA256})"

echo "[consent-restore] Recreating scratch db=${SCRATCH_DB}..."
docker exec -i "${CONTAINER}" psql -U "${PG_USER}" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"${SCRATCH_DB}\";"
docker exec -i "${CONTAINER}" psql -U "${PG_USER}" -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"${SCRATCH_DB}\";"

echo "[consent-restore] Ensuring consent schema exists and restoring dump..."
docker exec -i "${CONTAINER}" psql -U "${PG_USER}" -d "${SCRATCH_DB}" -v ON_ERROR_STOP=1 -c "CREATE SCHEMA IF NOT EXISTS consent;"
docker exec -i "${CONTAINER}" psql -U "${PG_USER}" -d "${SCRATCH_DB}" -v ON_ERROR_STOP=1 < "${DUMP_FILE}" > /dev/null

echo "[consent-restore] Restored row counts:"
docker exec -i "${CONTAINER}" psql -U "${PG_USER}" -d "${SCRATCH_DB}" -Atc "
  SELECT 'subjects', COUNT(*) FROM consent.subjects
  UNION ALL SELECT 'consent_events', COUNT(*) FROM consent.consent_events
  UNION ALL SELECT 'consent_states', COUNT(*) FROM consent.consent_states
  UNION ALL SELECT 'purposes', COUNT(*) FROM consent.purposes
  UNION ALL SELECT 'notices', COUNT(*) FROM consent.notices;
"
echo "[consent-restore] DUMP_FILE=${DUMP_FILE}"
