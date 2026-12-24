# OMNiGRC Consent Management — Client Security Overview

This overview is derived strictly from implemented repository code and configuration. Cited paths are relative to the repository root.

---

## 1. Data Stored & Data Minimization

- **Schema isolation (`apps/api/prisma/consent/schema.prisma`)**: Consent Management uses a dedicated PostgreSQL schema (`consent`) via a separate Prisma client (`@prisma/consent-client`, `apps/api/src/consent/consent-prisma.service.ts`) connected through `CONSENT_DATABASE_URL`.
- **Tables and personal data scope (`apps/api/prisma/consent/schema.prisma`)**:
  - `subjects` (`Subject`): stores `organizationId`, `externalRef` (the client system's own subject reference), `identifierHashes` (per-tenant HMAC-SHA256 digests), `language`, `isMinor`, `guardianSubjectId`, `linkTokenVersion`, `linksRevokedBefore`, and `erasedAt`.
  - `consent_events` (`ConsentEvent`): append-only ledger recording `organizationId`, `subjectId`, `purposeId`, `seq`, `noticeId`, `noticeVersion`, `action` (`GRANT` / `DENY` / `WITHDRAW` / `EXPIRE`), `channel`, `actorType` (`SUBJECT` / `GUARDIAN` / `SYSTEM` / `STAFF`), `actorUserId`, `source` (`API` / `PORTAL` / `STAFF` / `IMPORTED`), `batchId`, `proofEvidenceId`, `proofEvidenceHash`, `guardianSubjectId`, `guardianVerificationMethod`, `guardianAssertedAt`, `proofTextHash`, `proofPayloadHash`, structured `proofMetadata`, `prevHash`, and `hash` (binding both `occurredAt` and `recordedAt` for `IMPORTED` events).
  - `consent_states` (`ConsentState`), `purposes` (`Purpose`), `notices` (`Notice`), `consent_dsr_requests` (`ConsentDsrRequest`), `consent_org_settings` (`ConsentOrgSettings`), `consent_api_keys` (`ConsentApiKey`), `consent_integrations` (`ConsentIntegration` — types `WEBHOOK`, `PULL`, `MANUAL`), `consent_outbox_events` (`ConsentOutboxEvent`), `consent_deliveries` (`ConsentDelivery` — incl. `PENDING_ACTION` for `MANUAL` assignee actions), `consent_acknowledgements` (`ConsentAcknowledgement`), `consent_token_nonces` (`ConsentTokenNonce`), and `consent_exports` (`ConsentExport` — SHA-256, row count, filters, expiring download token).
- **Connected & Standalone modes coexist (`apps/api/src/consent/consent-standalone.service.ts`)**: No org-level switch is required. Standalone CSV subject imports strictly reject personal data columns (names, emails, phones, national IDs, etc.); preference links expire and are revocable via `linkTokenVersion`/`linksRevokedBefore` without sending SMS/email to subjects; `MANUAL` integration notifications send in-app alerts via `NotificationsService` with `skipEmail: !notifyEmail`; export files are never emailed and expire after `CONSENT_EXPORT_TTL_HOURS` (default `24`).
- **No clinical/EHR payloads**: Consent tables do not store clinical records, diagnostic payloads, or arbitrary document blobs. Client applications are expected to pass pseudonymous `subjectRef` identifiers rather than raw national IDs or plaintext contact identifiers. Optional scanned forms attached during staff-assisted capture are stored and scanned in the Evidence Vault (`apps/api/src/evidence/evidence.service.ts`), with only the evidence ID and SHA-256 checksum recorded on `consent_events`.

---

## 2. Cryptographic Keys & Secret Storage

All consent cryptographic keys are injected from environment variables; no master key is stored in PostgreSQL:

| Purpose | Env Variable / Source | Derivation / Storage | Code Path |
| :--- | :--- | :--- | :--- |
| Subject identifiers & proof digests | `CONSENT_HMAC_KEY` (exact 64 hex chars / 32 bytes; startup fails if missing or equal to `CONSENT_SECRET_ENC_KEY`) | Per-tenant HMAC key derived in memory via `HMAC-SHA256(CONSENT_HMAC_KEY, "consent-tenant-key:<organizationId>")`; never written to DB | `apps/api/src/consent/consent-crypto.util.ts`, `apps/api/src/consent/consent.service.ts` |
| Webhook signing secrets at rest | `CONSENT_SECRET_ENC_KEY` (exact 64 hex chars / 32 bytes; startup fails if missing or equal to `CONSENT_HMAC_KEY`) | Per-tenant encryption key derived via `HMAC-SHA256(CONSENT_SECRET_ENC_KEY, "consent-webhook-enc-key:<organizationId>")`; integration secrets (`whsec_...`) encrypted with AES-256-GCM into `consent_integrations."signingSecretEncrypted"` | `apps/api/src/consent/consent-crypto.util.ts`, `apps/api/src/consent/consent-integrations.service.ts` |
| Short-lived capture/preference tokens | `CONSENT_SUBJECT_TOKEN_SECRET` (required >= 16 chars in `NODE_ENV=production`) | Signs `{ exp, iat, nonce, tenant, subjectRef, guardianRef?, scope }` with HMAC-SHA256 (`timingSafeEqual` verification); single-use `nonce` recorded in `consent_token_nonces` to block replay | `apps/api/src/consent/consent-crypto.util.ts`, `apps/api/src/consent/consent.service.ts` |
| Publishable & Secret API keys | Randomly generated (`cmp_pk_live_...` / `cmp_sk_live_...`) | Plaintext returned once at creation; only SHA-256 `keyHash` and non-secret `prefix` stored in `consent_api_keys` | `apps/api/src/consent/consent-crypto.util.ts`, `apps/api/src/consent/consent-api-key.guard.ts` |
| API JWT auth secrets | `JWT_SECRET`, `JWT_REFRESH_SECRET` | Standard required env secrets validated at startup | `packages/shared/src/index.ts`, `apps/api/src/auth/auth.service.ts` |

---

## 3. Tamper-Evident Hash Chain, Checkpoints & Database Isolation

- **Per-subject hash-chained ledger (`apps/api/src/consent/consent.service.ts`)**: Events are written in serializable/retried transactions with a monotonic per-subject `seq` (`@@unique([subjectId, seq])`). Each event links to the prior event via `prevHash` -> `hash` (`computeConsentEventHash`). `verifyChain` recomputes hashes and verifies sequence continuity.
- **Database immutability & restricted role (`apps/api/prisma/consent/migrations/`)**:
  - Consent runtime connects via `CONSENT_DATABASE_URL` as `omnigrc_consent_app` (`NOSUPERUSER NOBYPASSRLS`, privilege check on startup in `apps/api/src/consent/consent-prisma.service.ts` and `scripts/demo-preflight.ts`).
  - `omnigrc_consent_app` grants on `consent_events` are restricted to `INSERT`/`SELECT` only (no `UPDATE` or `DELETE` grants or application paths).
  - PostgreSQL Row-Level Security (RLS) policies on consent tables scope queries to `app.current_tenant` (`organizationId`) set inside tenant transactions (`apps/api/src/consent/consent-prisma.service.ts`).
- **Cross-DB Checkpoints & Outbox (`apps/api/src/consent/consent.service.ts`)**:
  - Scheduled job `checkpointLedgerHeads` (controlled by `SCHEDULER_ENABLED` and `SchedulerLockService` advisory locks) writes metadata-only per-tenant head-hash and event-count checkpoints (`CONSENT_CHAIN_CHECKPOINT`) to `audit_log_entries` in the main GRC DB. `verifyChain` checks the ledger against the latest checkpoint and reports mismatches.
  - Main-DB audit writes from consent mutations use `consent_audit_outbox` (`ConsentAuditOutbox`) so transient main-DB audit write errors do not silently roll back recorded consent events and are retried safely.

---

## 4. Roles, Tenant Isolation & API Key Scopes

- **Dashboard/Admin RBAC (`apps/api/src/consent/consent.controller.ts`, `apps/api/src/auth/guards/roles.guard.ts`)**:
  - `ADMIN`: Full consent configuration including API keys create/rotate/revoke (`POST /consent/api-keys`, `POST /consent/api-keys/:id/rotate`, `POST /consent/api-keys/:id/revoke`), integration creation/updates/secret rotation/deletion (`POST`/`PATCH`/`DELETE /consent/integrations`, `POST /consent/integrations/:id/rotate-secret`), and `PUT /consent/settings`.
  - `ANALYST`: Operational management (purposes, notices, record events, DSR management, integration test-send/dispatch/replay). Denied (`403`) from API key create/rotate/revoke, integration config changes, and settings updates.
  - `EXTERNAL_AUDITOR`: Strictly read-only across Consent records (`GET /consent/subjects`, `GET /consent/subjects/:ref/state`, `GET /consent/subjects/:ref/verify`, `GET /consent/subjects/:ref/export`), DSR requests (`GET /consent/dsr`), deliveries/integrations/API keys/metrics/settings `GET` routes, and `GET /audit-log` (`apps/api/src/audit-logs/audit-logs.controller.ts`).
- **API Key Separation (`apps/api/src/consent/consent-api-key.guard.ts`, `apps/api/src/consent/consent-v1.controller.ts`)**:
  - `PUBLISHABLE` keys (`cmp_pk_live_*`): Permitted on `POST /v1/consent/dsr` (`@RequireConsentKeyType('PUBLISHABLE')`) and `ANY`-key endpoints (`POST /v1/consent/capture`, `GET /v1/consent/state` with `subjectToken`, `GET /v1/consent/notices/active`), and strictly enforced against the key's `allowedOrigins` CORS allow-list (`403` on unlisted origin). Blocked (`403`) from `SECRET` endpoints. Static SDK script `/sdk/consent.js` is served from `apps/web/public/sdk/consent.js`, and Preference Centre endpoints (`GET /v1/consent/preferences`, `POST /v1/consent/preferences/submit`, `POST /v1/consent/preferences/dsr`) use `@BypassConsentApiKey()` with signed single-use `subjectToken` validation (`verifySubjectToken`).
  - `SECRET` keys (`cmp_sk_live_*`): Required on server-to-server enforcement, export, and integration endpoints (`POST /v1/consent/check`, `POST /v1/consent/subject-token`, `GET /v1/consent/subjects/:ref/state`, `GET /v1/consent/subjects/:ref/export`, `GET /v1/consent/changes`, `POST /v1/consent/events/:id/ack`).
  - Cross-tenant API keys and cross-tenant `subjectToken`s are rejected (`401`/`403`) by `ConsentApiKeyGuard` and `verifySubjectToken`.
- **Licence & Grace Period Enforcement (`apps/api/src/consent/consent-license.guard.ts`, `apps/api/src/license-verification/license-verification.service.ts`)**:
  - During an active grace window (`CONSENT_LICENSE_GRACE_DAYS`, default `30`), runtime capture/check/ack/pull continue while admin writes and new key creation return `403`.
  - After grace expiry, runtime `/v1/consent/check` and `/capture` fail closed with `503 SERVICE_UNAVAILABLE` (never `allowed: true`), while `ADMIN` and `EXTERNAL_AUDITOR` retain read-only UI/API/export access to consent records, DSR requests, and audit logs.

---

## 5. Webhook Signing & SSRF Protections

- **Endpoint Validation (`apps/api/src/regulatory-intelligence/security/ssrf-safe-http-client.service.ts`, `apps/api/src/consent/consent-integrations.service.ts`)**:
  - `WEBHOOK` URLs require `HTTPS` (`NODE_ENV=production` ignores `CONSENT_DEMO_WEBHOOK_ALLOWLIST`). Delivery to a **public HTTPS endpoint** is `NOT PROVEN` until tested against a real external receiver; local verification covers allowlisted loopback/container-host demo delivery and bad-certificate TLS rejection against `self-signed.badssl.com`.
  - Rejects private, loopback, link-local, cloud metadata, carrier-grade NAT, multicast, and reserved CIDR ranges (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`, etc.) both on hostname/DNS resolution and across redirects (`SsrfSecurityException`).
- **Signed Delivery (`apps/api/src/consent/consent-integrations.service.ts`, `apps/api/src/consent/consent-crypto.util.ts`)**:
  - Outbox payloads omit personal contact data (`eventId`, `tenant`, `subjectRef`, `purposeCode`, `action`, `occurredAt`, `noticeVersion`, `subjectSeq`).
  - Requests include `X-Consent-Event-Id`, `X-Consent-Timestamp`, and `X-Consent-Signature` (`v1=<HMAC-SHA256(secret, timestamp + "." + body)>`).
  - Delivery retries use exponential backoff with jitter up to `maxAttempts` (`5`), then mark `DEAD_LETTERED`. Per-subject delivery ordering holds sequence `seq N+1` until `seq N` reaches `ACKNOWLEDGED` or `DEAD_LETTERED`.
  - Unacknowledged `consent.withdrawn` deliveries breach integration SLA at `1x slaHours` (creating a `ComplianceTask` + `AuditLogEntry`) and `2x slaHours` (opening a `Risk` once per delivery).

---

## 6. Rate Limiting

- **API Key Sliding Window (`apps/api/src/consent/consent-api-key.guard.ts`)**: Each `ConsentApiKey` enforces `rateLimitPerMin` (default `120` requests per 60 seconds) in memory and responds with `429 Too Many Requests` + `Retry-After: 60`.
- **Subject Token Endpoint Limits (`apps/api/src/consent/consent-api-key.guard.ts`, `apps/api/src/consent/consent-v1.controller.ts`)**: Public `subjectToken` endpoints (`GET /v1/consent/preferences`, `POST /v1/consent/preferences/submit`, `POST /v1/consent/preferences/dsr`) enforce sliding-window per-IP limits (default `60` / 60s via `CONSENT_TOKEN_RATE_LIMIT_PER_IP_PER_MIN`, evaluated using Express `req.ip` honoring `TRUST_PROXY_HOPS`) before token verification and per-token limits (default `30` / 60s via `CONSENT_TOKEN_RATE_LIMIT_PER_TOKEN_PER_MIN`, keyed by SHA-256 digest of the token) after signature verification. Window size defaults to `60000` ms (`CONSENT_TOKEN_RATE_LIMIT_WINDOW_MS`). Limit breaches return `429 Too Many Requests` with a computed `Retry-After` header.
- **Global, Auth & Client IP Throttling (`apps/api/src/app.module.ts`, `apps/api/src/auth/auth.controller.ts`, `apps/api/src/main.ts`, `apps/api/src/common/proxy-config.ts`)**: Nest `ThrottlerModule` limits general IP-throttled routes to `500` req / `60s` per IP; `/auth/login`, `/auth/register`, `/auth/refresh`, and `/auth/invitations/accept` enforce `@Throttle` limits (`10` req / `60s`). `ConsentV1Controller` uses `@SkipThrottle()` so external consent API calls remain governed by per-key `rateLimitPerMin`. API trusts proxy forwarding headers strictly up to `TRUST_PROXY_HOPS` (`0`/disabled by default unless configured, `1` in `docker-compose.self-hosted.yml`).

---

## 7. Logging Redaction

- **HTTP Request Logs (`apps/api/src/common/middleware/request-context.middleware.ts`)**: `safePath` replaces subject path parameters matching `/consent/subjects/<ref>` with `/consent/subjects/[redacted]`. The HTTP access logger writes only `[requestId] method safePath statusCode - durationms` (not headers or request bodies). Query parameters on `/consent/preferences?token=...` are stripped before logging because `safePath` splits on `?`, though `subjectToken`s should still avoid intermediate server/proxy URL query logging where possible.
- **Integration & Secret Redaction (`apps/api/src/consent/consent-integrations.service.ts`, `apps/api/src/audit-logs/audit-logs.service.ts`)**: `sanitizeIntegration` strips `signingSecretEncrypted` from API responses; consent audit log entries record entity IDs, action codes, and metadata counts without secret keys or raw payloads; DB startup checks (`prisma.service.ts`, `consent-prisma.service.ts`) log only role names and `rolsuper`/`rolbypassrls` flags without database passwords or connection URLs.

---

## 8. Retention & Post-Erasure Pseudonymisation

- Organization administrators configure `dsrDefaultDueDays` (default `30`) and `postErasureRetentionDays` (default `1095`) under **Consent > Settings** (`apps/api/src/consent/consent-governance.service.ts`).
- Completing an `ERASURE` DSR request (`updateDsrRequest` in `apps/api/src/consent/consent-governance.service.ts`) replaces the subject's `identifierHashes` in place with a pseudonymous `erased:<hmac>` marker and stamps `erasedAt`, while retaining the hash-chained `ConsentEvent` ledger for auditability.
- Applicable statutory retention periods must be determined and set by the client's own legal counsel; OMNiGRC does not automatically delete records inside downstream client databases.

---

## 9. Backup, Restore & Web Proxy Boundaries

- **Web API Proxy (`apps/web/src/pages/api/[...path].ts`, `apps/web/src/lib/api-proxy.ts`)**: Next.js Pages API proxy resolves upstream URL strictly from server env (`INTERNAL_API_URL`, `NEXT_PUBLIC_API_URL`, or `http://localhost:3001`), sets `X-Forwarded-For` from the connecting TCP socket address (`TRUST_PROXY=true` only when behind a known reverse proxy such as nginx, picking the rightmost valid hop), allows only `GET, POST, PUT, PATCH, DELETE, OPTIONS`, rejects traversal/encoded escapes/schemes/`@`, filters inbound and outbound headers via explicit allow-lists, enforces `WEB_PROXY_MAX_BODY_BYTES` (default `25 MiB`, `413` on overflow), and blocks upstream `3xx` redirects (`502`).
- **Backup & Restore (`docker-compose.self-hosted.yml`)**: Both `public` and `consent` schemas reside in PostgreSQL (`pg_dump --schema=public --schema=consent` when run by an operator; no automated backup job is bundled in this repository). Restoring a pod requires preserving both PostgreSQL schemas consistently (so consent audit checkpoints remain aligned) plus backing up the deployment environment secrets (`CONSENT_HMAC_KEY`, `CONSENT_SECRET_ENC_KEY`, `CONSENT_SUBJECT_TOKEN_SECRET`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `LICENSE_VERIFICATION_PUBLIC_KEY`).

---

## 10. Hosting Options, Regions & Subprocessors

- **Hosting (`docker-compose.self-hosted.yml`, `apps/api/Dockerfile`, `apps/web/Dockerfile`)**:
  - **Standalone Consent Mode (`--profile consent-only`)**: Runs `api-consent`, `web-consent`, `postgres`, `redis`, and `nginx-consent` without `clamav` or AI enabled (`AI_ENABLED="false"`, `ENABLE_MALWARE_SCANNER="false"`).
  - **Full OMNiGRC Mode**: Runs `api`, `web`, `postgres`, `redis`, `clamav`, and `nginx` (plus `migrate` init and optional `tools` profile).
  - **Region Metadata (`packages/shared/src/index.ts`)**: Defines `PodRegion` enum values (`INDIA`, `EU`, `UK`, `US`, `UAE`, `SINGAPORE`, `AUSTRALIA`, `GLOBAL`). UI fonts (`IBM_Plex_Sans`, `IBM_Plex_Mono`) are bundled at **build time** via `next/font/google` (`apps/web/src/app/layout.tsx`) and served self-hosted at runtime without runtime browser requests to Google Fonts.
- **Subprocessors in Standalone Consent Mode (`docs/cmp-standalone.md`, `docker-compose.self-hosted.yml`)**: **None** when operated in `consent-only` mode with `AI_ENABLED=false`, `ENABLE_MALWARE_SCANNER=false`, and no Resend/Slack credentials configured. All consent capture, preference centre UI (`/consent/preferences`), browser SDK (`/sdk/consent.js`), and enforcement checks execute strictly within the deployed API, Web, PostgreSQL, and Redis containers.

---

## 11. Explicit Exclusions (What Is NOT Covered)

- **No formal compliance certifications**: OMNiGRC has not completed SOC 2, ISO/IEC 27001, HIPAA, or GDPR certification/audit attestations.
- **No external penetration test**: No independent third-party penetration test report exists for this deployment.
- **No ABDM integration**: Does not implement Ayushman Bharat Digital Mission (ABDM) / ABHA / HIU-HIP consent artefact protocols.
- **No automated downstream erasure**: Completing a `CONSENT` erasure DSR pseudonymises OMNiGRC's consent ledger subject reference only; downstream EHR/CRM/billing deletion depends on client acknowledgement via webhooks/pull feeds and `/v1/consent/events/:id/ack`.
- **Standalone mode cannot technically block downstream systems**: In standalone (no-API) mode, OMNiGRC records consent decisions, tracks manual stop-processing actions/SLAs, and exports suppression lists; enforcement inside downstream systems relies on human execution until an API/webhook integration is connected.
- **Public HTTPS webhook delivery NOT PROVEN**: End-to-end delivery and acknowledgement against a real public CA-signed HTTPS receiver is `NOT PROVEN` until tested with a real receiver.

---

## 12. Standalone (No-API) Feature Claim / Evidence Table

| Claim | Code / Test Evidence |
| :--- | :--- |
| Subject CSV import strictly rejects personal data columns (`name`, `email`, `phone`, `aadhaar`, `pan`, etc.) and enforces max row limit (`CONSENT_IMPORT_MAX_ROWS`, default `1000`) | `apps/api/src/consent/consent-standalone.service.ts:38`, `apps/api/src/consent/consent-standalone.service.ts:164`, `apps/api/src/consent/consent-standalone.service.ts:216`, `apps/api/src/consent/consent-standalone.service.ts:242`; `apps/api/test/consent-phase-b.e2e-spec.ts:230` |
| Subject CSV import and legacy event CSV import are `ADMIN`/`MSSP_ADMIN` only (`ANALYST` and `EXTERNAL_AUDITOR` get `403`) | `apps/api/src/consent/consent.controller.ts:191`, `apps/api/src/consent/consent.controller.ts:223`; `apps/api/test/consent-phase-b.e2e-spec.ts:230`, `apps/api/test/consent-phase-b.e2e-spec.ts:477` |
| Preference links expire (max 30 days for standalone links), are revocable per subject via `linkTokenVersion` / `linksRevokedBefore`, reject wrong `subjectRef`, and block replay on single-use tokens | `apps/api/src/consent/consent-standalone.service.ts:81`, `apps/api/src/consent/consent-standalone.service.ts:446`, `apps/api/src/consent/consent-standalone.service.ts:553`, `apps/api/src/consent/consent.controller.ts:279`; `apps/api/test/consent-phase-b.e2e-spec.ts:316` |
| OMNiGRC sends no SMS or email to subjects during preference link generation | `apps/api/src/consent/consent-standalone.service.ts:446` (returns link list / CSV only, no mailer call) |
| Staff-assisted capture restricts channels to `IN_PERSON`, `PAPER`, `PHONE`, requires confirmation (`confirmedNoticeShown`), records `actorType: STAFF` + `actorUserId`, denies `EXTERNAL_AUDITOR` (`403`), and stores scanned form evidence ID + checksum via `EvidenceService` | `apps/api/src/consent/consent-standalone.service.ts:80`, `apps/api/src/consent/consent-standalone.service.ts:599`, `apps/api/src/consent/consent-standalone.service.ts:622`, `apps/api/src/consent/consent.controller.ts:292`; `apps/api/test/consent-phase-b.e2e-spec.ts:409` |
| Legacy CSV import tags events with `source: IMPORTED` and `batchId`, and binds both `occurredAt` and `recordedAt` into the SHA-256 hash chain | `apps/api/src/consent/consent-standalone.service.ts:752`, `apps/api/src/consent/consent-crypto.util.ts:136`, `apps/api/src/consent/consent-crypto.util.ts:172`; `apps/api/test/consent-phase-b.e2e-spec.ts:477` |
| `MANUAL` integrations require `assigneeUserId` or `assigneeRole`, create `PENDING_ACTION` deliveries for withdrawals/expiries, send in-app notifications with `skipEmail: !notifyEmail` (no email by default), enforce per-subject ordering (`409`), and write append-only `ConsentAcknowledgement` receipts | `apps/api/src/consent/consent-integrations.service.ts:143`, `apps/api/src/consent/consent-integrations.service.ts:527`, `apps/api/src/consent/consent-integrations.service.ts:545`, `apps/api/src/consent/consent-integrations.service.ts:938`, `apps/api/src/notifications/notifications.service.ts:15`, `apps/api/src/notifications/notifications.service.ts:121`, `apps/api/src/consent/consent.controller.ts:614`; `apps/api/test/consent-phase-b.e2e-spec.ts:540` |
| `MANUAL` unacknowledged withdrawals reuse SLA breach evaluation (`1x slaHours` Compliance Task + audit log, `2x slaHours` Risk, idempotent on rerun) | `apps/api/src/consent/consent-integrations.service.ts:1216`; `apps/api/test/consent-phase-b.e2e-spec.ts:540` |
| `consent_exports` table enforces PostgreSQL RLS (`FORCE ROW LEVEL SECURITY`) with least-privilege runtime grants (`omnigrc_app`, `omnigrc_consent_app`) | `apps/api/prisma/consent/migrations/20261221100000_consent_phase_b_standalone/migration.sql:45`, `apps/api/prisma/consent/migrations/20261221100000_consent_phase_b_standalone/migration.sql:65`, `apps/api/prisma/consent/migrations/20261221100000_consent_phase_b_standalone/migration.sql:81` |
| Suppression (`DO_NOT_PROCESS`) and `CHANGES_SINCE` exports are `ADMIN`/`ANALYST` only (`EXTERNAL_AUDITOR` gets `403`), record SHA-256 + metadata audit entry, verify HMAC-signed expiring download tokens (`403` tampered, `410` expired), and never email files | `apps/api/src/consent/consent-standalone.service.ts:962`, `apps/api/src/consent/consent-standalone.service.ts:1159`, `apps/api/src/consent/consent-crypto.util.ts:241`, `apps/api/src/consent/consent-crypto.util.ts:259`, `apps/api/src/consent/consent.controller.ts:792`, `apps/api/src/consent/consent.controller.ts:801`, `apps/api/src/consent/consent.controller.ts:814`; `apps/api/test/consent-phase-b.e2e-spec.ts:640` |
| API key create/rotate/revoke restricted strictly to `ADMIN`/`MSSP_ADMIN` (`ANALYST` and `EXTERNAL_AUDITOR` get `403`) | `apps/api/src/consent/consent.controller.ts:453`, `apps/api/src/consent/consent.controller.ts:462`, `apps/api/src/consent/consent.controller.ts:475`, `apps/api/src/consent/consent.controller.ts:488` |

---

## Phase K: `PRIVACY_OFFICER` Permission Matrix, OIDC SSO, TOTP MFA & Session Controls

> **Directory sync / SCIM:** SCIM 2.0 provisioning is **not included** in this release. Organizations use OIDC SSO with group-to-role mapping and optional per-org auto-provisioning (least-privilege default role `EXTERNAL_AUDITOR`).

### `PRIVACY_OFFICER` Permission Matrix (K2)

| Endpoint Family | `ADMIN` | `ANALYST` | `PRIVACY_OFFICER` | `EXTERNAL_AUDITOR` |
| --- | :---: | :---: | :---: | :---: |
| Consent Notices (`request-approval`, `decision`, `publish`) | Allow | Allow | **Allow** | Deny (`403`) |
| DSR Workflows (`create`, `patch`, `select-systems`, `actions`, `access-export`, `evaluate-sla`) | Allow | Allow | **Allow** | Deny (`403`) |
| Consent Exports & Compliance Reports (`exports`, `reports/compliance`, `checkpoint`) | Allow | Allow | **Allow** | Read / Report |
| Retention Reviews (`run-sweep`, `complete`, `decide`) & Purpose Reuse (`decide`) | Allow | Allow | **Allow** | Deny (`403`) |
| Breach Impact Assessments & Counsel Decisions (`/incidents/:id/breach-assessment*`) | Allow | Allow | **Allow** | Read only |
| Discovery Findings Review Queue (`/data-inventory/findings/*`) | Allow | Allow | **Allow** | Read only |
| View All Consent & Data Governance Data (`GET`) | Allow | Allow | **Allow** | Read only |
| Manage API Keys (`POST`, `rotate`, `revoke`) | Allow | Deny (`403`) | **Deny (`403`)** | Deny (`403`) |
| Manage Integrations (`POST`, `PATCH`, `DELETE`, `rotate-secret`) | Allow | Deny (`403`) | **Deny (`403`)** | Deny (`403`) |
| Consent Settings (`PUT /consent/settings`, logo upload, `retention/purge`) | Allow | Deny (`403`) | **Deny (`403`)** | Deny (`403`) |
| Users, Invitations, SSO Config & Security Policy (`PUT`) | Allow | Deny (`403`) | **Deny (`403`)** | Deny (`403`) |

### Phase K Claim & Evidence Table (K6)

| Security Claim | Implementation | Verification Evidence |
| --- | --- | --- |
| Least-privilege `PRIVACY_OFFICER` role enforced server-side & hidden in UI | `packages/shared/src/index.ts`, `consent.controller.ts`, `data-governance.controller.ts`, `breach-impact.controller.ts`, `data-discovery.controller.ts`, `approval-engine.service.ts` | `apps/api/test/phase-k.e2e-spec.ts` (allowed & denied families), `scripts/k6-verify.ts` |
| OIDC SSO with PKCE (`S256`), `state`, `nonce`, and `RS256` JWKS validation (`iss`, `aud`, `exp`, `signature`) | `apps/api/src/auth/oidc.service.ts`, `apps/api/src/auth/oidc-mfa.controller.ts` | `apps/api/test/phase-k.e2e-spec.ts` against `docs/cmp-demo/mock-oidc-idp.js` |
| Per-tenant encrypted OIDC client secret & TOTP secrets (`AES-256-GCM`, HMAC-SHA256 derived per-org key) | `apps/api/src/auth/mfa.service.ts`, `oidc.service.ts` (`clientSecretEncrypted` omitted from GET responses) | `apps/api/test/phase-k.e2e-spec.ts` |
| No auto-provisioning unless explicitly enabled; optional `enforceSso` with audited break-glass admin | `apps/api/src/auth/oidc.service.ts`, `apps/api/src/auth/auth.service.ts` (`BREAK_GLASS_LOGIN`) | `apps/api/test/phase-k.e2e-spec.ts` |
| TOTP MFA (RFC 6238), single-use hashed recovery codes, per-user rate limits, org policy for `ADMIN` & `PRIVACY_OFFICER` | `apps/api/src/auth/mfa.service.ts` (reusing control-plane `OperatorSecurityService` algorithm) | `apps/api/test/phase-k.e2e-spec.ts`, `scripts/k6-verify.ts` |
| Refresh-token rotation with family revocation on reuse & configurable idle timeout | `apps/api/src/auth/auth.service.ts`, `refresh_token_sessions` (`FORCE ROW LEVEL SECURITY`) | `apps/api/test/phase-k.e2e-spec.ts` |
| Metadata-only authentication auditing (no passwords, secrets, or tokens logged) | `AuditLogsService` events: `USER_LOGIN`, `USER_LOGIN_FAILED`, `OIDC_LOGIN_SUCCESS`, `OIDC_LOGIN_DENIED`, `BREAK_GLASS_LOGIN`, `MFA_ENROLLED`, `MFA_VERIFIED`, `MFA_VERIFY_FAILED`, `MFA_DISABLED`, `REFRESH_TOKEN_REUSE_DETECTED`, `SESSION_IDLE_TIMEOUT` | `apps/api/test/phase-k.e2e-spec.ts` |
| PostgreSQL `FORCE ROW LEVEL SECURITY` on `oidc_configs`, `oidc_auth_states`, `refresh_token_sessions` | `apps/api/prisma/migrations/20261224193000_phase_k_auth_sso_mfa/migration.sql` | `apps/api/test/phase-k.e2e-spec.ts` + direct `psql` check |

---

## What We Do Not Claim

- **No certification:** This software does not hold SOC 2, ISO 27001, HIPAA, GDPR, or DPDP certifications.
- **No penetration test:** No third-party penetration test report has been produced for this release.
- **No automated scanning:** Data Inventory and "Where Is Data?" are strictly **inventory-based (not scanned)** against live databases or object stores.
- **No account provisioning:** Access Governance records, approves, and tracks grants, revocations, certifications, and leavers; it does **not** provision or deprovision external accounts.
- **No automatic deletion in client systems:** Retention schedules, DSR fan-out, and discovery hygiene actions generate review tasks, approvals, and signed events; they never delete or move client data.
- **No ABDM integration:** Ayushman Bharat Digital Mission / ABHA connectivity is not included.
- **Not a registered Consent Manager:** OMNiGRC is software deployed for Data Fiduciaries; it is not registered as a Consent Manager under the DPDP Act.
- **No SCIM 2.0:** Automated SCIM user/group sync is not included in this release.
