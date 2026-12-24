# OMNiGRC Consent Management — Client Handover Guide

This document describes how to operate OMNiGRC Consent Management in production/pilot environments, covering both **Standalone (no-API)** and **Connected (API/webhook)** operating modes.

---

## 1. Operating Modes (No Org-Level Switch Required)

Both modes coexist inside the same organization and share the same subjects, purposes, notices, tamper-evident hash-chained ledger, DSR queue, and SLA tracking:

- **Standalone Mode (No API Required)**:
  - Import subjects via CSV (`externalRef, language, isMinor, guardianRef` — no names, emails, phones, or national IDs accepted).
  - Generate signed, expiring, revocable preference links as CSV or printable QR codes (OMNiGRC sends **no SMS or email** to subjects; distribute links via your own channel).
  - Record consent gathered face-to-face, on paper, or by phone using **Staff-Assisted Capture** (`IN_PERSON`, `PAPER`, `PHONE`, `actorType: STAFF`, confirmation checkbox, optional scanned form stored & checksummed in Evidence Vault).
  - Import historical consents via **Legacy Event Import** (`source: IMPORTED`, `batchId`, hash binds both `occurredAt` and `recordedAt`).
  - Route withdrawals and expiries to internal operators via **MANUAL** integrations (`PENDING_ACTION` queue under **Deliveries > My Actions**; in-app notifications always sent, email sent only when explicitly enabled).
  - Export **Do-Not-Process** suppression lists (`externalRef, state, since`) and **Changes Since** feeds (CSV/JSON) with SHA-256 checksums, audit records, and expiring download links (files are never emailed).

- **Connected Mode (API / Webhook / Pull)**:
  - Manage Publishable (`cmp_pk_live_*`) and Secret (`cmp_sk_live_*`) API keys (`ADMIN` only).
  - Embed the static browser SDK (`/sdk/consent.js`) and Hosted Preference Centre (`/consent/preferences?token=...`).
  - Enforce pre-processing consent decisions server-side via `POST /v1/consent/check` (fail closed on `503` for sensitive purposes).
  - Propagate consent events via signed SSRF-safe `WEBHOOK` integrations or cursor-based `PULL` feeds (`GET /v1/consent/changes`), closing the loop with `POST /v1/consent/events/:id/ack`.

---

## 2. Roles & Access Matrix

| Capability | `ADMIN` / `MSSP_ADMIN` | `ANALYST` / `MSSP_ANALYST` | `EXTERNAL_AUDITOR` |
| :--- | :---: | :---: | :---: |
| View purposes, notices, subjects, chain verification, deliveries, DSR, metrics, settings | Yes | Yes | Yes |
| Create/update purposes, notices, DSRs, record events | Yes | Yes | No (`403`) |
| Staff-assisted capture (`IN_PERSON`/`PAPER`/`PHONE`) | Yes | Yes | No (`403`) |
| Generate preference links & QR codes | Yes | Yes | No (`403`) |
| Revoke a subject's preference links | Yes | No (`403`) | No (`403`) |
| Subject CSV import & Legacy event CSV import | Yes | No (`403`) | No (`403`) |
| Create/update/delete integrations & rotate signing secrets | Yes | No (`403`) | No (`403`) |
| Test-send webhooks, dispatch, replay, record `MANUAL` actions | Yes | Yes | No (`403`) |
| Create/list/download `Do-Not-Process` & `Changes Since` exports | Yes | Yes | No (`403`) |
| Create/rotate/revoke API keys | Yes | No (`403`) | No (`403`) |
| Update retention & DSR due-day settings | Yes | No (`403`) | No (`403`) |
| Read-only archive access after license grace expires | Yes | No | Yes |

---

## 3. SLA Behaviour & Per-Subject Ordering

- Every integration (`WEBHOOK`, `PULL`, or `MANUAL`) specifies its own `slaHours` acknowledgement window.
- When a `consent.withdrawn` event occurs for a subscribed purpose:
  - A delivery row is created (`PENDING` for `WEBHOOK`/`PULL`, `PENDING_ACTION` for `MANUAL`) with `slaDueAt = occurredAt + slaHours`.
  - **2xx webhook HTTP response means RECEIVED only** — it does not stop the SLA clock. Only an explicit acknowledgement (`APPLIED` / `NOT_APPLICABLE` via `/v1/consent/events/:id/ack` or **Deliveries > My Actions > Act**) transitions the delivery to `ACKNOWLEDGED`.
  - **1x SLA breach**: Creates a Compliance Board task (`CONSENT_WITHDRAWAL_SLA`) and metadata-only `AuditLogEntry` (`CONSENT_WITHDRAWAL_SLA_BREACH`). Idempotent per delivery.
  - **2x SLA breach**: Opens a `Risk` record (`Privacy & Consent Compliance`) and metadata-only `AuditLogEntry` (`CONSENT_WITHDRAWAL_2X_SLA_RISK`). Idempotent per delivery.
- **Strict per-subject ordering**: Event `seq N+1` for a given subject and integration is held until `seq N` reaches `ACKNOWLEDGED` or `DEAD_LETTERED`. For `MANUAL` integrations, attempting to act on `seq N+1` early returns `409 Conflict`.
- Background jobs (`dispatchPendingDeliveries`, `evaluateSlaBreaches`, `checkpointLedgerHeads`, `retryAuditOutbox`) respect `SCHEDULER_ENABLED` and hold PostgreSQL advisory locks so multi-replica deployments never duplicate tasks or risks.

---

## 4. Operational Limits

> **Standalone mode records and tracks; it cannot technically block downstream systems.**

- In standalone (no-API) mode, stopping processing in EHR, CRM, billing, or analytics systems depends on human operators acting on `MANUAL` queue items or applying exported `Do-Not-Process` suppression CSV/JSON lists.
- Completing an `ERASURE` DSR pseudonymises subject identifiers inside OMNiGRC's consent ledger and stamps `erasedAt` while retaining the hash-chained ledger for auditability. It does **not** automatically delete data inside downstream client systems.
- OMNiGRC sends **no SMS or email** to data subjects; signed preference links and QR codes are delivered through the client's own communication channels.
- Export files are never emailed and expire automatically (`CONSENT_EXPORT_TTL_HOURS`, default `24`).
- Retention periods for consent records after erasure and legal bases for each purpose must be set by the client's own legal counsel.

---

## 5. What Is Not Included

- **No AI features** in the `consent-only` standalone profile (`AI_ENABLED=false`).
- **No compliance framework modules** (ISO 27001, SOC 2, GDPR, DPDP, ISO 42001, NIST 800-53, NIST AI RMF endpoints return `403`).
- **No GRC Core / TPRM / Vulnerability / Policy / Audit / Reporting** modules in the `consent-only` license (`403`).
- **No ClamAV malware scanner** in `consent-only` (`ENABLE_MALWARE_SCANNER=false`; enable full profile if scanning uploaded paper consent forms with ClamAV).
- **No formal compliance certifications** (SOC 2, ISO 27001, HIPAA, GDPR), **no external penetration test report**, and **no ABDM / ABHA integration**.
- **Public HTTPS webhook delivery** to an external CA-signed receiver is `NOT PROVEN` until tested with a real receiver.

---

## 6. Transitioning Later When the Client Provides an API

When the client is ready to connect an engineering system later:

1. Create a `PUBLISHABLE` and/or `SECRET` API key under **Consent > Settings** (`ADMIN` only).
2. Add a **`WEBHOOK`** (HTTPS endpoint + signing secret) or **`PULL`** integration under **Consent > Integrations** subscribed to the relevant purposes and events.
3. **Nothing else changes**: existing subjects, imported records, staff-assisted events, hash chains, purposes, notices, DSRs, exports, and prior `MANUAL` action history remain intact and continue working unchanged. Both `MANUAL` and `WEBHOOK`/`PULL` integrations can run side by side during cutover, and you can pause or disable the `MANUAL` integration once automated acknowledgements are verified.

---

## 7. Backup, Restore, RPO/RTO & Retention Purge

- **Script**: [consent-backup-restore.sh](../scripts/consent-backup-restore.sh) dumps the `consent` schema via `pg_dump` (with SHA-256 checksum), restores it into a clean scratch database, and prints table counts.
- **Suggested Targets**:
  - **RPO**: <= 15 minutes using continuous WAL archiving / PITR (or <= 24 hours with daily `pg_dump` snapshots in pilot deployments).
  - **RTO**: <= 60 minutes for full schema restore and chain verification on a clean PostgreSQL instance.
  - **Drill Cadence**: Run the backup/restore + chain-verification script quarterly and record the dump SHA-256 and `checkedSubjects`/`brokenSubjects`.
- **Explicit Retention Purge Job**: `POST /consent/retention/purge` (`ADMIN` only) removes residual `identifierHashes` from subjects whose `erasedAt` is older than `postErasureRetentionDays`, while preserving the hash-chained `consent_events` ledger for auditability and emitting `CONSENT_RETENTION_PURGE_EXECUTED`.

---

## 8. Sizing Notes (Per 1 Million Subjects)

Assumptions: ~5 active purposes per subject, ~2–3 consent lifecycle events per purpose over 2 years.

| Table | Expected Rows / 1M Subjects | Notes |
| :--- | ---: | :--- |
| `consent.subjects` | 1,000,000 | Indexed by unique `(organizationId, externalRef)`. |
| `consent.consent_states` | ~5,000,000 | Hot read table for `POST /v1/consent/check`; unique index `(organizationId, subjectId, purposeId)`. |
| `consent.consent_events` | ~10,000,000–15,000,000 | Append-only hash-chained ledger; indexed by `(organizationId, subjectId, seq)` and `(organizationId, purposeId)`. |
| `consent.consent_outbox_events` | ~10,000,000–15,000,000 | Cursor-indexed `(organizationId, cursor)` for `PULL` consumers. |
| `consent.consent_deliveries` | ~10M × integration count | Monitor dead-lettered/pending counts; archive acknowledged rows older than policy window if needed. |

Hot-path indexes verified via `EXPLAIN ANALYZE` in Postgres (`subjects_organizationId_externalRef_key`, `consent_states_organizationId_subjectId_purposeId_key`, `consent_api_keys_keyHash_key`).

Measured local single-replica load test (`POST /v1/consent/check`, real NestJS + Postgres, Node 24 paced client):

| Target RPS | Duration | Total Requests | Errors | p50 | p95 | p99 | Max | DB Conns |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |

---

## 9. Phases G–K Operational Summary

- **Phase G (Release Hardening)**: Self-hosted `@fontsource` fonts (zero build-time Google Font network fetches), parameterised Compose stacks (`omnigrc-*`), `Purpose.withdrawalAction` + `exceptionNote`, purpose deviation alerts with daily deduplicated tasks, HMAC-signed `/audit-log/stream`, and daily audit digests in `consent_checkpoints`.
- **Phase H (`DATA_GOVERNANCE`)**: Metadata-only Data Inventory, retention schedules and evidence-gated reviews, Approval Engine purpose-reuse requests, consent-aware views, dashboard drill-throughs, and healthcare template pack.
- **Phase I (Rights Fan-Out & Breach Impact)**: DSR per-system fan-out with SLA escalation (`1x` task, `2x` risk) and CSV/PDF timelines, inventory-based "Where Is Data?" subject map, privacy-breach impact assessments with PII-free subject CSV import, severity formula, 72h checklist, Approval Engine decision log, DPIA input packs, and SDF checklist.
- **Phase J (`ACCESS_GOVERNANCE` & Discovery API)**: DSR `NEEDS_SYSTEM_SELECTION` fail-safe with remembered choices and configurable cap (`50`), standalone `RegisteredSystem` register, inbound discovery API (`/v1/data/elements/batch`, `/v1/data/findings` with `data:write` scope and human review queue), access resources/requests/JIT grants/certifications/leavers, and generalised signed outbound events (`access.granted`, `access.revoked`, `access.expired`, `retention.action_required`).
- **Phase K (`PRIVACY_OFFICER`, OIDC SSO, TOTP MFA & Sessions)**: Dedicated least-privilege `PRIVACY_OFFICER` role, per-org OIDC SSO (PKCE `S256`, `RS256` JWKS validation, opt-in auto-provisioning, optional `enforceSso` with audited break-glass admin), RFC 6238 TOTP MFA with recovery codes and org policy, refresh-token rotation with family revocation on reuse, and configurable idle timeout.

---

## 10. What We Do Not Claim

- **No formal compliance certification** (e.g., SOC 2 Type II, ISO 27001, HIPAA, GDPR, DPDP certification).
- **No external penetration test report** or third-party security attestation.
- **No automated data scanning** of client databases or file stores ("Where Is Data?" is explicitly inventory-based, not scanned).
- **No account provisioning or deprovisioning** in external IAM, SaaS, or database systems (Access Governance records, approves, and tracks only).
- **No automatic deletion or movement of client data** inside downstream systems (retention schedules and hygiene findings generate tasks/approvals only).
- **No ABDM / ABHA integration.**
- **Not a registered Consent Manager** under the DPDP Act (OMNiGRC is software operated by a Data Fiduciary).
- **No SCIM 2.0 provisioning** in this release.
| 50 | 120 s | 6,000 | 0 (0%) | 10.22 ms | 13.78 ms | 18.77 ms | 57.27 ms | 20 |
| 200 | 120 s | 24,000 | 0 (0%) | 5.72 ms | 6.65 ms | 9.46 ms | 29.04 ms | 20 |

Note: single-host warm dataset (small table); re-run against representative multi-million-row datasets and production TLS/proxy hops before sizing final hardware.

---

## 9. High-Availability Topology & Client Failure Behaviour

- **Two API Replicas**: Run 2+ stateless `api` replicas behind Nginx/load balancer against primary PostgreSQL and Redis.
  - All consent scheduled jobs (`ConsentWebhookDispatch`, `ConsentSlaEvaluation`, `ConsentLedgerCheckpoint`, `ConsentAuditOutboxRetry`, `ConsentExpiryJob`) respect `SCHEDULER_ENABLED` and use PostgreSQL advisory locks (`SchedulerLockService`) so only one replica executes each job per tick.
- **Database Backups**: Keep `CONSENT_DATABASE_URL` backups encrypted at rest alongside point-in-time recovery; **never** store `CONSENT_HMAC_KEY`, `CONSENT_SECRET_ENC_KEY`, or `CONSENT_SUBJECT_TOKEN_SECRET` inside the database backup.
- **Client Failure Behaviour**:
  - `503 SERVICE_UNAVAILABLE` (licence expired past grace) or network timeout on `POST /v1/consent/check`: clients **must fail closed (`allowed: false`) for sensitive purposes** (implemented in `docs/cmp-sdk/node/` and `docs/cmp-sdk/python/`).
  - Use a short check cache (recommended 30s) to absorb brief blips without holding stale grants after withdrawals.

---

## 10. Monitoring Checklist

- [ ] `POST /v1/consent/check` p95/p99 latency, `429` rate-limit hits, and `5xx`/`503` error rate.
- [ ] Consent delivery queue: `pending`, `failed`, `dead_lettered`, and `overdue` withdrawal counts.
- [ ] SLA escalations: newly opened Compliance Board tasks (`1x SLA`) and risks (`2x SLA`).
- [ ] Ledger chain verification status (`VERIFIED` vs `TAMPERED`) and daily checkpoint freshness (`lastCheckpointAt`).
- [ ] Audit outbox backlog (`consent_audit_outbox` `PENDING`/`FAILED`).
- [ ] PostgreSQL active connections (`pg_stat_activity`), replication lag, disk growth, and backup job exit codes/SHA-256.
- [ ] Consent licence status (`ACTIVE`, `IN_GRACE`, `AFTER_GRACE`) and expiry window alerts.
- [ ] Advisory-lock cron execution logs (`SCHEDULER_ENABLED=true`).
