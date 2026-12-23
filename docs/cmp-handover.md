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
