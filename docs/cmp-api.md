# OMNiGRC Consent Management API (`/v1/consent/*`)

Machine-readable specification: [cmp-openapi.json](cmp-openapi.json)  
Postman collection (v2.1): [cmp-api.postman_collection.json](cmp-api.postman_collection.json)

## Authentication

| Key / Token | Header or Param | Where to Use |
| --- | --- | --- |
| `SECRET` API key (`cmp_sk_live_...`) | `X-API-Key` | Server-to-server only (`check`, `subject-token`, `changes`, `events/:id/ack`, `subjects/:ref/*`). Never ship in browsers or mobile binaries. |
| `PUBLISHABLE` API key (`cmp_pk_live_...`) | `X-API-Key` | Browser SDK (`capture`, `state`, `notices/active`, `dsr`). Origin allowlist enforced for CORS preflight. |
| Signed `subjectToken` | `token` / `subjectToken` | Hosted preference centre (`preferences`, `preferences/submit`, `preferences/dsr`). |

Note: Administrative consent event recording uses `POST /consent/events` with a user JWT Bearer token (not `/v1/consent/*`).

## SIEM Audit Stream & Tamper-Evident Digests

- `GET /audit-log/stream?since=<cursor>` streams HMAC-SHA256-signed NDJSON lines (`application/x-ndjson`, `X-Audit-Signature-Alg: hmac-sha256`, `X-Audit-Next-Cursor`) for SIEM pull using either a `SECRET` API key with `ADMIN` scope (`scopes: ["ADMIN"]`) or an `ADMIN` JWT.
- Daily checkpoints write both the consent ledger chain-head hash and a tamper-evident daily digest (count + SHA-256 of ordered main audit log IDs and timestamps) to `consent_checkpoints`, surfaced in compliance audit reports.

## Data Inventory & Discovery Tool CSV Columns (`/data-inventory/*`, capability `DATA_GOVERNANCE`)

`POST /data-inventory/elements/import` accepts structural metadata only (`dryRun: true|false`, plus multipart upload on `POST /data-inventory/elements/import-file`). Rows containing personal data or personal-identifier column headers (`email`, `phone`, `aadhaar`, `pan`, `ssn`, `patient_name`, etc.) are rejected with `400`:

| Column | Required | Notes |
| --- | --- | --- |
| `name` | Yes | Structural data element name |
| `category` | Yes | `IDENTITY`, `CONTACT`, `HEALTH`, `FINANCIAL`, `BIOMETRIC`, `CHILDREN`, `OTHER` |
| `sensitivity` | Yes | `PUBLIC`, `INTERNAL`, `CONFIDENTIAL`, `RESTRICTED` |
| `assetName` or `assetId` | No | Holding system asset in tenant `Asset` inventory |
| `ownerEmail` | No | Internal GRC user email in the organization |
| `purposeCodes` | No | Semicolon or pipe separated codes (validated against Consent Management when licensed) |
| `legalBasisNote` | No | Statutory / contractual lawful basis note |
| `retentionScheduleName` or `retentionScheduleId` | No | Tenant `RetentionSchedule` reference |
| `retentionReferenceDate` | No | ISO date (`YYYY-MM-DD`) overriding schedule baseline cadence |
| `crossBorder` | No | `true` or `false` |
| `crossBorderRegions` | No | Transfer jurisdiction note (no personal data) |
| `processorVendorNames` or `processorVendorIds` | No | Semicolon or pipe separated `Vendor` names or IDs |
| `source` | No | `MANUAL`, `IMPORT`, `TOOL` |
| `description` | No | Element schema description (no personal data) |

## Phase I — DSR Fan-Out, Where Is Data?, Breach Impact, DPIA Pack & SDF Checklist

- **I1 DSR Fan-Out (`ACCESS`, `CORRECTION`, `ERASURE`, `WITHDRAWAL`)**: creating a DSR creates one `ConsentDsrSystemAction` per holding system asset matching the subject's purposes in Data Inventory (or all tenant assets if unknown). SLA reuses the manual-action SLA (default `24h`, creating a `ComplianceTask` at `1×` and an open `Risk` at `2×` via `POST /consent/dsr/evaluate-sla` or the 5-minute scheduler). Moving a DSR to `RESPONDED` is blocked until every system action is closed (`PATCH /consent/dsr/:id/actions/:actionId` with `acknowledgementNote` and optional CLEAN evidence). Timestamped timelines export via `GET /consent/dsr/:id/timeline?format=csv|pdf`.
- **I2 Where Is The Data?**: `GET /data-inventory/subjects/:subjectRef/data-map` returns granted/withdrawn purposes, inventory-indicated holding systems and processors, and retention review dates (explicitly flagged `inventoryBased: true`, `automatedScan: false`).
- **I3 Privacy Breach Impact Assessment**: on privacy-breach incidents (`GET/POST /incidents/:id/breach-assessment`), import affected `externalRef` CSV (`POST /incidents/:id/breach-assessment/import-subjects`, zero PII), compute matched/minor/cross-border/purpose/consent/sensitivity counts and documented operational severity score, manage Board intimation (without delay), Board detailed report (`72h` configurable), and Data Principal notice checklist items backed by Compliance Tasks (`PATCH /incidents/:id/breach-assessment/checklist/:itemId`), log counsel decisions via the Approval Engine (`POST /incidents/:id/breach-assessment/decisions` + `/decide`), and export PDF/CSV (`GET /incidents/:id/breach-assessment/report?format=pdf|csv`). Counsel decides legal thresholds; the tool records triage facts only.
- **I4 DPIA Input Pack**: `GET /data-inventory/dpia-pack?purposeCode=...&assetId=...&format=json|csv|pdf` exports structural elements, purposes, retention schedules, processor vendors, cross-border flags, linked risks/controls, and consent counts without legal conclusions.
- **I5 SDF Checklist**: `GET /data-inventory/sdf-checklist` aggregates DPO appointment, DPIA completion, and periodic independent audit completion from existing Controls, Compliance Tasks, and Audit Assessments.

## Versioning Policy

- All public endpoints use the `/v1/consent/*` URI prefix.
- Additive response fields and new optional parameters are backwards-compatible within `v1`.
- Breaking changes will be introduced under `/v2/consent/*` with advance deprecation notice.

## Idempotency

- `POST /v1/consent/capture`: send `idempotencyKey` (unique per organization) so retries return the original result without duplicating ledger events.
- Webhook deliveries include `X-Consent-Event-Id`; deduplicate on that value before side effects.
- `POST /v1/consent/events/{id}/ack`: acknowledgements are stored append-only in `consent_acknowledgements`.

## Rate Limits

- API-key routes: sliding 60-second window per key (`rateLimitPerMin`, default `120`). Returns `429 Too Many Requests` when exceeded.
- Public `subjectToken` routes (`/preferences`, `/preferences/submit`, `/preferences/dsr`):
  - Per IP: `CONSENT_TOKEN_RATE_LIMIT_PER_IP_PER_MIN` (default `60` req/60s).
  - Per token hash: `CONSENT_TOKEN_RATE_LIMIT_PER_TOKEN_PER_MIN` (default `30` req/60s).
  - Exceeding either limit returns `429 Too Many Requests` with a `Retry-After` header (seconds).

## Error Codes

| Status | Meaning |
| --- | --- |
| `400` | Validation error, missing required field, or malformed payload. |
| `401` | Missing/invalid/revoked API key or expired/revoked `subjectToken`. |
| `403` | Wrong API key scope (e.g., publishable key on a secret-only route) or mismatched `subjectRef`. |
| `404` | Unknown subject, event, or delivery. |
| `422` | No matching `ACTIVE` privacy notice version. |
| `429` | Rate limit exceeded (`Retry-After` included on `subjectToken` routes). |
| `503` | Consent licence expired past grace period. **Treat `503` as `DENY` for sensitive purposes.** |

## Contract Test

Every path in `docs/cmp-openapi.json` is exercised against the live NestJS API in `apps/api/test/consent-phase-e.e2e-spec.ts` (and `/v1/data/*` in `apps/api/test/phase-j.e2e-spec.ts`).

## Phase J: Inbound Discovery & Access Governance

> **Scope note:** OMNiGRC records, approves, and tracks access, retention, and data-hygiene actions. It **does not** provision accounts or delete/move client data.

### Inbound Discovery Endpoints (`SECRET` key + scope `data:write`)

- `POST /v1/data/elements/batch` — upsert up to `500` elements by `externalId` (`dryRun` supported; no personal data).
- `POST /v1/data/findings` — ingest `STALE_DATA`, `DUPLICATE_COPY`, `CLASSIFICATION_SUGGESTION`, or `UNLABELLED_REPOSITORY` findings (idempotent, PII-guarded; suggestions always enter a human review queue).

#### Node.js Snippet

```js
await fetch(`${BASE_URL}/v1/data/findings`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-API-Key': process.env.OMNIGRC_DATA_WRITE_KEY,
  },
  body: JSON.stringify({
    type: 'STALE_DATA',
    systemRef: 'Warehouse-Prod',
    elementRef: 'dw.patient_archive_2021',
    detail: 'No read activity in 410 days',
    evidenceHash: 'sha256:...',
  }),
});
```

#### Python Snippet

```python
import os, requests

requests.post(
    f"{os.environ['BASE_URL']}/v1/data/elements/batch",
    headers={"X-API-Key": os.environ["OMNIGRC_DATA_WRITE_KEY"]},
    json={
        "dryRun": False,
        "elements": [
            {
                "externalId": "dw.patient_archive_2021",
                "name": "Patient Archive Metadata",
                "category": "HEALTH",
                "sensitivity": "RESTRICTED",
                "systemRef": "Warehouse-Prod",
            }
        ],
    },
    timeout=15,
).raise_for_status()
```

### Outbound Signed Events (Reusing Consent Webhook & Manual Engine)

In addition to `consent.*` and `notice.updated`, integrations may subscribe to:
- `access.granted`
- `access.revoked`
- `access.expired`
- `retention.action_required`

All outbound events reuse `ConsentOutboxEvent`, `ConsentDelivery`, `ConsentAcknowledgement`, HMAC signatures (`X-Consent-Signature`), SSRF checks, exponential retries, and `MANUAL` assignment SLAs (`1x` task, `2x` risk).
