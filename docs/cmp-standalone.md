# OMNiGRC Consent Management — Standalone Deployment Guide

This document explains how to deploy OMNiGRC in **Standalone Consent Management Mode** using the `consent-only` profile in `docker-compose.self-hosted.yml` and a license carrying only `CONSENT_MANAGEMENT` (plus core Dashboard, Settings, and Audit Log).

---

## 1. What Is Included vs. Not Included

**Included in Standalone Consent Mode (`consent-only` profile):**
- Purpose & Legal Basis Registry, Multi-language Versioned Notices, and Starter Template Packs (`healthcare`, `finance`, `generic` — all applied idempotently as `DRAFT`).
- Append-only Subject Consent Ledger (`CONSENT_DATABASE_URL`, isolated `@prisma/consent-client`, Postgres RLS, restricted DB role `omnigrc_consent_app`, per-tenant HMAC-SHA256 subject identifier & proof hashing, hash chain + daily main-DB chain-head checkpoint).
- Minor & Guardian consent support (`actorType: GUARDIAN`, client-asserted verification method & timestamp; client application performs guardian verification).
- Publishable & Secret API Key management, Check API (`POST /v1/consent/check`), Capture API (`POST /v1/consent/capture`), Hosted Preference Centre (`/consent/preferences`), and static browser SDK (`/sdk/consent.js`).
- **Two coexisting operating modes (no org-level switch required):**
  - **Connected mode (API / Webhook):** API keys, browser SDK, `POST /v1/consent/check`, `WEBHOOK` delivery, cursor `PULL` feed, and `/v1/consent/events/:id/ack`.
  - **Standalone mode (no API):** CSV subject import (no PII columns accepted), signed expiring revocable preference links with CSV export and printable QR codes (OMNiGRC sends no SMS/email to subjects), staff-assisted capture (`IN_PERSON`, `PAPER`, `PHONE`, `actorType: STAFF`, optional scanned form via Evidence Vault), legacy event CSV import (`source: IMPORTED`, `batchId`, hash binds both `occurredAt` and `recordedAt`), `MANUAL` integrations with `PENDING_ACTION` / `"My actions"` workflow (in-app notifications; email only if enabled), and audited `do-not-process` / `changes since` exports with SHA-256 and expiring download links (files never emailed).
- Downstream Integration Registry (`WEBHOOK` / `PULL` / `MANUAL`), SSRF-safe signed webhook delivery, cursor pull feed, `/v1/consent/events/:id/ack`, and withdrawal SLA tracking.
- Data Principal Rights / Grievance Queue (`DSR`: `ACCESS`, `CORRECTION`, `ERASURE`, `WITHDRAWAL`, `GRIEVANCE`) with post-erasure pseudonymisation while retaining the consent ledger (`organization administrator sets the retention period`).
- Dashboard (`Consent Health` widget), Audit Log (`ADMIN`), and Settings.

**Explicitly NOT Included in Standalone Consent Mode:**
- **Exclusive `consent-only` Compose profile:** Running `docker compose -f docker-compose.self-hosted.yml --profile consent-only up -d` starts **only** `postgres`, `redis`, `migrate`, `api-consent`, `web-consent`, and `nginx-consent`. Full-profile services (`api`, `web`, `nginx`, `clamav`) belong exclusively to `--profile full` and do **not** start under `--profile consent-only`.
- **No AI features** (`AI_ENABLED=false`, no Gemini or Anthropic calls, no AI mapping, no GRC Intelligence chat).
- **No Compliance Frameworks** (ISO 27001, SOC 2, GDPR, DPDP, ISO 42001, NIST 800-53, NIST AI RMF endpoints return `403 Forbidden`).
- **No GRC Core / TPRM / Evidence Vault / Vulnerability / Policy / Audit / Reporting modules** (hidden in the sidebar and blocked with `403` when not in the license; `clamav` malware scanner is absent and disabled by default via `CONSENT_ENABLE_MALWARE_SCANNER=false`).
- **Fail-closed uploads without a malware scanner:** In the default `consent-only` profile (`ENABLE_MALWARE_SCANNER=false`), any uploaded file (e.g., notice logo or staff-assisted scanned form) **fails closed** with status `PENDING_SCAN` — it is **never** marked `CLEAN` and processing remains blocked until verified (`apps/api/src/evidence/evidence-scanner.service.ts`). To opt into live ClamAV scanning on a `consent-only` stack, add `--profile consent-clamav` and set `CONSENT_ENABLE_MALWARE_SCANNER=true` (it stays off by default under `--profile consent-only`).

---

## 2. Prerequisites & Environment Variable Names

Set the following required environment variables (never commit secrets or passwords):

| Variable Name | Purpose |
| :--- | :--- |
| `POSTGRES_USER` | Privileged Postgres bootstrap superuser |
| `POSTGRES_PASSWORD` | Privileged Postgres bootstrap password |
| `DATABASE_URL` | Restricted `omnigrc_app` runtime connection for main GRC DB |
| `DIRECT_URL` | Privileged Postgres connection for `prisma migrate deploy` |
| `OMNIGRC_APP_PASSWORD` | Password set for restricted role `omnigrc_app` by `migrate` job |
| `CONSENT_DATABASE_URL` | Restricted `omnigrc_consent_app` runtime connection for consent ledger DB |
| `CONSENT_DIRECT_URL` | Privileged Postgres connection for consent DB migrations |
| `OMNIGRC_CONSENT_APP_PASSWORD` | Password set for restricted role `omnigrc_consent_app` by `migrate` job |
| `JWT_SECRET` | Main API JWT signing secret |
| `JWT_REFRESH_SECRET` | Main API refresh token secret |
| `LICENSE_VERIFICATION_PUBLIC_KEY` | Ed25519 public key PEM for signed license verification |
| `LICENSE_VERIFICATION_KEY_ID` | Signing key identifier (`arav-license-v1-2026` default) |
| `DEPLOYMENT_ID` | Deployment identity binding for license artifacts |
| `CONTROL_PLANE_M2M_SECRET` | Required internal M2M secret (`api-consent` startup fails if both this and `CONTROL_PLANE_PROVISIONING_SECRET` are empty) |
| `CONTROL_PLANE_PROVISIONING_SECRET` | Required provisioning guard secret (at least one of this or `CONTROL_PLANE_M2M_SECRET` must be non-empty) |
| `ADMIN_EMAIL` | First organization administrator email (for `create-first-admin`) |
| `ADMIN_PASSWORD` | First organization administrator password (>= 14 chars) |
| `ORG_NAME` | Organization name created by `create-first-admin` |
| `CONSENT_HMAC_KEY` | Per-tenant consent identifier & proof HMAC master key (exact 64 hex chars / 32 random bytes, `openssl rand -hex 32`) |
| `CONSENT_SECRET_ENC_KEY` | Webhook signing-secret encryption master key (exact 64 hex chars / 32 random bytes, **must differ** from `CONSENT_HMAC_KEY`) |
| `CONSENT_SUBJECT_TOKEN_SECRET` | Short-lived signed `subjectToken` HMAC secret (>= 16 chars) |
| `CONSENT_LICENSE_GRACE_DAYS` | Optional grace window after `CONSENT_MANAGEMENT` expiry/revocation (default `30` days) |
| `AI_ENABLED` | Set to `false` for standalone consent mode |
| `ENABLE_MALWARE_SCANNER` | Set to `false` for standalone consent mode |
| `ENFORCE_LICENSE_IN_DEV` | Set to `true` so capability gating is enforced |
| `SCHEDULER_ENABLED` | `true` on one replica (`false` on extra replicas; cron jobs also hold PostgreSQL advisory locks) |

---

## 3. Install & Boot from an Empty Database

```bash
# Always pass --env-file <path-to-env> if not using .env in the repo root.
# Quote PEM values containing spaces/newlines if sourcing the env file in a shell.
# 1. Build standalone + tools images, run migrations on both databases, and boot api-consent + web-consent (no clamav/AI)
docker compose -f docker-compose.self-hosted.yml --env-file .env --profile consent-only --profile tools build
docker compose -f docker-compose.self-hosted.yml --env-file .env --profile consent-only up -d --wait api-consent web-consent

# 2. Verify services & restricted DB role startup checks
docker compose -f docker-compose.self-hosted.yml --env-file .env --profile consent-only ps api-consent web-consent postgres redis migrate
docker compose -f docker-compose.self-hosted.yml --env-file .env --profile consent-only logs migrate
docker compose -f docker-compose.self-hosted.yml --env-file .env --profile consent-only logs api-consent | head -n 40
```

---

## 4. Create First Admin & Apply Consent-Only License

```bash
# 1. Create the first organization and ADMIN account (ADMIN_PASSWORD >= 14 chars from env)
docker compose -f docker-compose.self-hosted.yml --profile tools run --rm \
  -e ADMIN_EMAIL="$ADMIN_EMAIL" \
  -e ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  -e ORG_NAME="Standalone Health Corp" \
  tools npx ts-node -P apps/api/tsconfig.json scripts/create-first-admin.ts

# 2. Mint and apply a CONSENT_MANAGEMENT-only signed license (Ed25519 v2.0)
docker compose -f docker-compose.self-hosted.yml --profile tools run --rm \
  -e ADMIN_EMAIL="$ADMIN_EMAIL" \
  -e DEPLOYMENT_ID="$DEPLOYMENT_ID" \
  -e LICENSE_SIGNING_PRIVATE_KEY="$LICENSE_SIGNING_PRIVATE_KEY" \
  -e LICENSE_VERIFICATION_KEY_ID="$LICENSE_VERIFICATION_KEY_ID" \
  tools npx ts-node -P apps/api/tsconfig.json scripts/apply-consent-license.ts
```

---

## 5. Keys, Integration Steps & SDK Usage

1. Log in as the created `ADMIN` user. Only **Dashboard** (showing the `Consent Health` widget), **Consent**, **Audit Log**, and **Settings** appear in the sidebar.
2. Open **Consent > Purposes**, select a starter template pack (`healthcare`, `finance`, or `generic`) to import `DRAFT` purposes/notices (organization administrator must populate placeholders and confirm purpose definitions before activation), then activate purposes and publish notices (`ACTIVE`).
3. Open **Consent > Settings**:
   - Configure **Retention of Consent Records After Erasure** and **Default DSR Due Window**.
   - Create a **Publishable** key (`cmp_pk_live_...`, with strict browser `allowedOrigins`) and a **Secret** key (`cmp_sk_live_...`, server-side only).
4. In your client backend (server-side, using the Secret key):
   - Mint short-lived single-use capture or preference tokens via `POST /v1/consent/subject-token` (`{ subjectRef, guardianRef?, ttlSeconds, scope }`).
   - Enforce pre-processing consent checks via `POST /v1/consent/check` (`{ subjectRef, purposeCode }`).
5. In your browser application, serve/load `/sdk/consent.js`:
   - Initialize the banner with your `publishableKey` and `subjectToken` endpoint, and link users to `/consent/preferences?token=...`.
6. Optionally register downstream systems under **Consent > Integrations** (`WEBHOOK` requires HTTPS in `NODE_ENV=production`) and record processing outcomes via `POST /v1/consent/events/:id/ack`.

### Standalone (No-API) Quickstart

1. Open **Consent > Purposes**, apply the `healthcare` pack (`DRAFT`), review placeholders/legal bases, and activate purposes and the notice (`ACTIVE`).
2. Open **Consent > Standalone Ops > Subject Import**, download the CSV template (`externalRef,language,isMinor,guardianRef`), run **Dry-Run Preview**, and commit.
3. Open **Preference Links & QR** to generate signed expiring links (CSV or printable QR). Distribute via your own channel (OMNiGRC sends no SMS/email to subjects).
4. Open **Consent > Integrations > New Integration** and create a `MANUAL` integration (no endpoint; choose an assignee user or role and `slaHours`).
5. Open **Consent > Standalone Ops > Staff-Assisted Capture** to record `IN_PERSON`, `PAPER`, or `PHONE` consent/withdrawal (confirming the person was shown the notice).
6. Open **Consent > Deliveries > My Actions**, click **Act** on the `PENDING_ACTION` item, and mark `APPLIED` (`ACKNOWLEDGED`).
7. Open **Consent > Exports**, generate a `DO_NOT_PROCESS` CSV export for the purpose, and download it via the expiring link (SHA-256 recorded and audited).

---

## 6. Upgrade Procedure

```bash
git pull
docker compose -f docker-compose.self-hosted.yml --profile consent-only build
docker compose -f docker-compose.self-hosted.yml --profile consent-only up -d
```

The one-shot `migrate` service automatically runs `prisma migrate deploy` on both the main database and the consent ledger database before `api-consent` starts.

### Licence History Backfill (`everLicensedCapabilities`)

After upgrading from an earlier release that predates `everLicensedCapabilities` (migration `20261217000000_consent_readiness_license_history`), run the idempotent backfill script against the privileged `DIRECT_URL`:

```bash
docker compose -f docker-compose.self-hosted.yml --profile tools run --rm \
  -e DIRECT_URL="$DIRECT_URL" \
  tools npx ts-node -P apps/api/tsconfig.json apps/api/prisma/backfill-ever-licensed-capabilities.ts
```

**Limitation:** `system_license_state` stores only the latest `signedArtifactJson`, and `AuditLogEntry` rows may not list historical service codes if earlier licenses were applied before audit-metadata tracking or on fresh/truncated audit logs. Where neither the stored `signedArtifactJson` nor historical license/provisioning audit entries contain an older revoked capability code, `backfill-ever-licensed-capabilities.ts` cannot recover it automatically and historical read-only access for that module stays blocked (`403 Forbidden`) until an operator explicitly adds the capability code to `system_license_state."everLicensedCapabilities"`.
