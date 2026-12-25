# OMNiGRC CMP Requirements Matrix (From Provided Checklist f–k)

> **Source:** Generated line by line from the supplied requirements checklist (sections **f** through **k**).
> Every status, evidence citation, and client-safe wording reflects **verified repository code facts only** (Phases A–L and Closeout).

Allowed status values: `Covered` · `Covered by workflow` · `Via integration` · `Roadmap` · `Not in scope`.

---

## f. Consent Management Integration (Core Requirement)

### f.1 Bidirectional Integration

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Consume consent status, purpose, and validity | Covered | `apps/api/src/consent/consent-v1.controller.ts:85` (`POST /v1/consent/check`), `:101` (`GET /v1/consent/subjects/:ref/state`), `:139` (`GET /v1/consent/changes`); `apps/api/prisma/consent/schema.prisma:127`; `apps/api/test/consent-phase-e.e2e-spec.ts` | Client applications and internal modules consume consent status, purpose metadata, and validity windows via authenticated REST APIs (`/v1/consent/check`, `/state`, `/changes`). |
| Associate consent metadata with classified data entities | Covered | `apps/api/prisma/schema.prisma:3360` (`DataElement.purposeCodes[]`, `retentionScheduleId`); `apps/api/src/data-governance/data-governance.service.ts:2152` (consent coverage joins by `purposeCode` when licensed); `apps/api/test/data-governance.e2e-spec.ts` | Classified `DataElement` records bind to consent purposes via `purposeCodes[]` and display live aggregate consent grant counts/rates from the consent service when licensed (no cross-database foreign key). |
| Update consent status in near real time | Via integration | `apps/api/src/consent/consent-v1.controller.ts:157` (`POST /v1/consent/capture`); `apps/api/src/consent/consent-integrations.service.ts:774` (`@Cron('*/15 * * * * *')` webhook dispatch); `apps/api/src/consent/consent-v1.controller.ts:124` (`events/:id/ack`); `scripts/demo-golden-path.ts` (step 16) | Captures update the append-only ledger immediately; signed HMAC webhooks dispatch every 15 seconds (with pull-cursor and `MANUAL` queue options) so connected systems update near real time once integrated. |

### f.2 Consent-Aware Data Mapping

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Consent identifier | Via integration | `apps/api/prisma/schema.prisma:3360` (`DataElement` stores `purposeCodes[]`, no per-subject consent ID); `apps/api/src/consent/consent-v1.controller.ts:101` (`consent` schema holds subject/event IDs) | Per-subject consent identifiers are stored in the isolated `consent` schema and referenced through `subjectRef` + `purposeCode`; `DataElement` inventory records bind at the purpose level rather than storing personal identifiers. |
| Declared purpose of processing | Covered | `apps/api/prisma/schema.prisma:3371` (`DataElement.purposeCodes[]`); `apps/api/prisma/consent/schema.prisma:127` (`Purpose`); `apps/api/src/data-governance/data-discovery.service.ts:169` (`batchUpsertElements`) | Every data element supports declared `purposeCodes[]` mapped to active purposes in the Consent registry (and validated when `CONSENT_MANAGEMENT` is licensed). |
| Consent state (active, withdrawn, expired) | Covered | `apps/api/src/data-governance/data-governance.service.ts:2152`, `:2412` (`getSubjectDataMap`); `apps/api/src/consent/consent.service.ts:1476` (expiry cron); `apps/api/test/consent-phase-i.e2e-spec.ts` | Shows active, withdrawn, and expired states at aggregate level per data element (Data Inventory) and per subject in the inventory-based "Where Is Data?" view. |
| Applicable retention period | Covered | `apps/api/prisma/schema.prisma:3339` (`RetentionSchedule`), `:3373` (`DataElement.retentionScheduleId`, `retentionReferenceDate`); `apps/api/test/data-governance.e2e-spec.ts` | Each data element links to a `RetentionSchedule` defining `periodDays`, trigger (`COLLECTION`, `LAST_ACTIVITY`, `CONSENT_END`, `CONTRACT_END`), action, legal source, and approval flag. |

### f.3 Consent Enforcement

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Flag or restrict processing when consent is withdrawn | Via integration | `apps/api/src/consent/consent-v1.controller.ts:85` (`POST /v1/consent/check` returns `allowed: false` on withdrawal); `apps/api/src/consent/consent-standalone.service.ts` (`DO_NOT_PROCESS` export); `scripts/demo-golden-path.ts` (steps 16, 23) | `/v1/consent/check` flips to `allowed: false` upon withdrawal, and standalone mode exports audited Do-Not-Process lists. Downstream client systems must enforce the block; OMNiGRC cannot technically halt external processing on its own. |
| Trigger deletion, anonymization, or quarantine workflows | Covered by workflow | `apps/api/prisma/consent/schema.prisma:127` (`withdrawalAction` enum: `STOP_PROCESSING`, `ANONYMISE`, `DELETE`, `QUARANTINE`, `ARCHIVE`); `apps/api/src/consent/consent.service.ts:1007`; `apps/api/src/consent/consent-integrations.service.ts:774`; `apps/api/test/consent-phase-g.e2e-spec.ts` | Withdrawal events emit `requiredAction` in webhooks, OpenAPI, SDK snippets, and `MANUAL` assignee tasks with SLA escalation (`1x` task, `2x` risk). OMNiGRC triggers and tracks workflows; it **never deletes data automatically** in client systems. |
| Support legitimate-use exceptions where legally applicable | Covered | `apps/api/prisma/consent/schema.prisma:128` (`Purpose.exceptionNote`); `apps/api/src/consent/consent.service.ts:181`, `:238`; `apps/api/prisma/schema.prisma:3372` (`DataElement.legalBasisNote`); `apps/api/test/consent-phase-g.e2e-spec.ts` | Purposes record an optional `exceptionNote` and data elements record `legalBasisNote` to document lawful-basis or legitimate-use exceptions as defined by customer counsel (the tool does not make legal determinations). |

### f.4 Self-Service Access Requests and Entitlement Reviews

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Intuitive web interface for end users to request access to data resources, applications, and security groups, routed to identified data owners for approval | Covered by workflow | `apps/api/prisma/schema.prisma:3664` (`AccessResource` type `APP`/`DATA`/`GROUP`), `:3691` (`AccessRequest`); `apps/api/src/access-governance/access-governance.service.ts:284` (`createRequest`), `:367` (`decideRequest`); `apps/api/test/phase-j.e2e-spec.ts` | Users request access to `APP`, `DATA`, or `GROUP` resources via the Access UI; requests route to the designated resource owner through the Approval Engine with Separation of Duties (requester cannot approve own request; ADMIN override is audited). |
| Data owners empowered to grant time-bound or permanent access without IT intervention for routine requests | Covered by workflow | `apps/api/src/access-governance/access-governance.service.ts:284` (`createRequest`), `:367` (`decideRequest`), `:84` (`emitEvent`); `apps/api/prisma/schema.prisma:3719` (`AccessGrant`); `apps/api/test/phase-j.e2e-spec.ts` | Resource owners approve permanent or time-bound access grants and trigger signed `access.granted` outbound events or `MANUAL` fulfilment tasks. **OMNiGRC records, approves, and tracks grants; it does not provision external accounts.** |
| Periodic entitlement reviews scheduled automatically based on organizational policy, prompting data owners and line managers to certify or revoke existing grants | Covered by workflow | `apps/api/prisma/schema.prisma:3750` (`AccessCertificationCampaign`), `:3773` (`AccessCertificationItem`); `apps/api/src/access-governance/access-governance.service.ts:733` (`createCampaign`), `:806` (`decideCampaignItem`), `:873` (`@Cron('0 */6 * * *')`), `:962` (`exportCampaignReport`); `apps/api/test/phase-j.e2e-spec.ts` | Supports monthly, quarterly, and annual certification campaigns with one review item per active grant, owner certify/revoke decisions with notes, `1x` task / `2x` risk SLA escalation, and CSV/PDF reports. |
| Users identified as no longer requiring access (role change, project completion, departure) automatically flagged for access removal with owners notified for confirmation | Covered by workflow | `apps/api/src/access-governance/access-governance.service.ts:1031` (`importLeavers`); `apps/api/test/phase-j.e2e-spec.ts` | Leavers are imported via PII-free CSV (`userId` or SHA-256 `emailHash` + `leaveDate`), flagging active grants and creating revocation tasks for resource owners to confirm. Automated HRIS/SCIM sync is **not included**. |
| Just-in-time access provisioning supported for privileged scenarios, granting elevated access for a defined window before automatic revocation | Covered by workflow | `apps/api/src/access-governance/access-governance.service.ts:585` (`@Cron('0 3 * * *')` `scheduledExpiryEvaluation`), `:523` (`revokeGrant`); `apps/api/test/phase-j.e2e-spec.ts` | Supports time-bound JIT requests with start/end windows; a daily advisory-locked scheduler emits expiry reminders and idempotent `access.expired` events. Because OMNiGRC does not connect directly to IAM directories, actual account revocation occurs via webhook integration or manual owner action. |

### f.5 Retention Management and Storage Optimization

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Enforce granular retention schedules derived from legal obligations under the DPDP Act and departmental data management policies | Covered by workflow | `apps/api/prisma/schema.prisma:3339` (`RetentionSchedule`); `apps/api/src/data-governance/data-governance.service.ts:1423` (`createSchedule`); `apps/api/test/data-governance.e2e-spec.ts` | Granular schedules store `periodDays`, trigger event, action (`REVIEW`/`ARCHIVE`/`DELETE`/`ANONYMISE`), `legalSource` text, and `requiresApproval`. Healthcare/bank starter templates are provided; legal applicability is set by customer counsel. |
| Data exceeding mandated retention period automatically identified and queued for review, archival, or secure deletion, subject to approval workflow | Covered by workflow | `apps/api/prisma/schema.prisma:3405` (`RetentionReview`); `apps/api/src/data-governance/data-governance.service.ts:1517` (`@Cron('0 2 * * *')` `scheduledRetentionReviewSweep`), `:1870` (`decideRetentionReviewApproval`); `apps/api/test/data-governance.e2e-spec.ts` | Daily advisory-locked scheduler creates `RetentionReview` items and Compliance Board tasks when retention periods lapse; completion requires ClamAV-scanned evidence and Approval Engine sign-off when `requiresApproval=true`. **No automatic deletion occurs.** |
| Stale data automatically transferred to a designated secure archival location | Covered by workflow | `apps/api/src/data-governance/data-discovery.service.ts:30` (`STALE_DATA`), `:322` (`ingestFinding`), `:395` (`ARCHIVE_REVIEW`); `apps/api/test/phase-j.e2e-spec.ts` | **Does not automatically transfer or archive files.** External discovery tools report `STALE_DATA` findings via `POST /v1/data/findings`, which open `ARCHIVE_REVIEW` items with evidence and approval tracking for client IT teams to execute. |
| Storage consolidation policies enabling administrators to identify and remove duplicate or redundant copies of personal data | Covered by workflow | `apps/api/src/data-governance/data-discovery.service.ts:31` (`DUPLICATE_COPY`), `:322` (`ingestFinding`), `:397` (`DEDUPE_REVIEW`); `apps/api/test/phase-j.e2e-spec.ts` | **Does not scan or delete duplicates directly.** External discovery tools submit `DUPLICATE_COPY` findings via `POST /v1/data/findings`, creating `DEDUPE_REVIEW` items with approval tracking and dashboard counts. |

---

## g. Purpose Limitation & Retention Controls

### g.1 Purpose Binding

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Every dataset must be tagged with its processing purpose | Covered | `apps/api/prisma/schema.prisma:3371` (`DataElement.purposeCodes[]`); `apps/api/src/data-governance/data-governance.service.ts:2064` (dashboard flags elements with no purpose); `apps/api/test/data-governance.e2e-spec.ts` | Data elements tag processing purposes via `purposeCodes[]`, and the dashboard surfaces elements missing a declared purpose as coverage gaps. |
| Alerts must be generated for purpose deviation | Covered | `apps/api/src/consent/consent.service.ts:2032` (`detectDeviationReason`), `:2114`, `:2157`, `:2255`; `apps/api/test/consent-phase-g.e2e-spec.ts` | When an API key calls `/v1/consent/check` or `/capture` with an unknown or unregistered `purposeCode`, OMNiGRC logs a PII-free deviation alert, increments the dashboard counter, and opens a daily deduplicated compliance task linked to affected inventory elements. |
| Purpose reuse must be explicitly authorized | Covered by workflow | `apps/api/prisma/schema.prisma:3439` (`PurposeReuseRequest`); `apps/api/src/data-governance/data-governance.service.ts:1931` (`createReuseRequest`), `:2017` (`decideReuseRequest`); `apps/api/test/data-governance.e2e-spec.ts` | Using an existing `DataElement` for a new purpose is blocked until a `PurposeReuseRequest` with justification is approved through the Approval Engine. |

### g.2 Retention Lifecycle Management

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Retention policies linked to purpose and consent | Covered | `apps/api/prisma/schema.prisma:3339` (`RetentionSchedule` trigger `CONSENT_END`), `:3371`–`:3374` (`DataElement`); `apps/api/test/data-governance.e2e-spec.ts` | Retention schedules support `CONSENT_END` alongside `COLLECTION`, `LAST_ACTIVITY`, and `CONTRACT_END`, and link to purpose-tagged `DataElement` records. |
| Automated expiry tracking | Covered | `apps/api/src/data-governance/data-governance.service.ts:1517` (`@Cron('0 2 * * *')` retention sweep); `apps/api/src/consent/consent.service.ts:1476` (consent expiry cron); `apps/api/src/access-governance/access-governance.service.ts:585` (grant expiry cron) | Scheduled advisory-locked jobs automatically track consent expiry, retention review due dates, and time-bound access grant expiry. |
| Secure deletion or anonymization workflows | Covered by workflow | `apps/api/src/data-governance/data-governance.service.ts:1525` (`runRetentionReviewSweep`), `:1870` (`decideRetentionReviewApproval`); `apps/api/prisma/consent/schema.prisma:127` (`DELETE`, `ANONYMISE`); `apps/api/test/data-governance.e2e-spec.ts` | Creates evidence-gated, approval-controlled review tasks and outbound `retention.action_required` / `consent.withdrawn` events. Actual deletion/anonymization executes in client systems, not inside OMNiGRC. |

---

## h. Data Principal Rights Enablement

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Rapid discovery of all data tied to a Data Principal | Covered | `apps/api/src/data-governance/data-governance.service.ts:2412` (`getSubjectDataMap`); `apps/api/src/data-governance/data-governance.controller.ts:289`; `apps/api/test/consent-phase-i.e2e-spec.ts` | Per-subject "Where Is Data?" view lists granted/withdrawn purposes, linked systems, processors, and retention review dates. Clearly labelled **inventory-based, not scanned**. |
| Automated workflows for access, correction, and erasure | Covered by workflow | `apps/api/src/consent/consent-governance.service.ts:1360` (`NEEDS_SYSTEM_SELECTION`), `:1487`; `apps/api/test/consent-phase-i.e2e-spec.ts`; `apps/api/test/phase-j.e2e-spec.ts` | `ACCESS`, `CORRECTION`, `ERASURE`, and `WITHDRAWAL` DSRs fan out one tracked action per inventory-matched system (or pause in `NEEDS_SYSTEM_SELECTION` if none match, with remembered choices and configurable cap default `50`), escalate at `1x`/`2x` SLA, and block `RESPONDED` until every action closes. |
| Evidence generation for request fulfilment timelines | Covered | `apps/api/src/consent/consent-governance.service.ts:2210` (`exportDsrTimeline`); `apps/api/test/consent-phase-i.e2e-spec.ts` | Exports timestamped DSR fulfilment timelines (CSV and PDF) including optional scanned acknowledgement evidence refs. |

---

## i. Breach Impact Assessment Support

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Identify affected Data Principals | Covered | `apps/api/src/data-governance/breach-impact.service.ts:514` (`importAffectedSubjectsCsv`); `apps/api/test/consent-phase-i.e2e-spec.ts` | Accepts PII-free CSV import of affected `subjectRef` identifiers, matching them against consent records (incl. minor flags) without storing personal contact details. |
| Assess volume and sensitivity of impacted data | Covered | `apps/api/src/data-governance/breach-impact.service.ts:106` (`computeMetrics`), `:368` (`upsertAssessment`), `:718` (`generateReport`); `apps/api/test/consent-phase-i.e2e-spec.ts` | Computes matched subject counts, minors, breakdown by purpose/consent state/sensitivity category, cross-border elements, and a documented severity formula; exports PDF and CSV reports. |
| Support breach notification decision-making | Covered by workflow | `apps/api/prisma/schema.prisma:3501` (`BreachNotificationChecklistItem`), `:3524` (`BreachDecisionLog`); `apps/api/src/data-governance/breach-impact.service.ts:238`, `:615`, `:675`; `apps/api/test/consent-phase-i.e2e-spec.ts` | Provides a configurable notification checklist (Board intimation and 72-hour detailed report, data principal notices) and an Approval Engine decision log (notify or not, rationale, approver). Legal notification thresholds remain customer counsel's decision. |

---

## j. Reporting, Audit & Compliance

### j.1 Compliance Visibility

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Personal data inventory dashboard and reports | Covered | `apps/api/src/data-governance/data-governance.service.ts:2064` (`getDashboard`); `apps/api/src/data-governance/data-governance.controller.ts:59`; `apps/api/test/data-governance.e2e-spec.ts` | Data Inventory dashboard reports element counts by category, sensitivity, source, unlabelled/missing-purpose/missing-retention gaps, CSV export, and drill-through filters. |
| Consent coverage gaps | Covered | `apps/api/src/data-governance/data-governance.service.ts:2152`–`:2195` (`consentCoverageGaps`), `:2268`; `apps/api/test/data-governance.e2e-spec.ts` | Surfaces purposes without inventory elements and elements lacking consent coverage or retention schedules with drill-through links. |
| High-risk data repositories | Covered | `apps/api/src/data-governance/data-governance.service.ts:2214` (`highRiskRepositories`), `:2270`; `apps/api/test/data-governance.e2e-spec.ts` | Ranks high-risk repositories combining asset criticality, open risks, and sensitive data element counts. |
| Children's data processing | Covered | `apps/api/src/data-governance/data-governance.service.ts:2259` (`childrensDataCount`); `apps/api/prisma/consent/schema.prisma` (`Subject.isMinor`, `guardianSubjectId`); `apps/api/src/data-governance/breach-impact.service.ts:106` | Tracks `CHILDREN`-category elements in the Data Inventory dashboard and minor/guardian consent records in the consent ledger and breach impact metrics. |

### j.2 Audit & Evidence Readiness

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Tamper-proof audit logs | Covered | `apps/api/src/consent/consent.service.ts:1163`–`:1321` (hash-chain verification & daily checkpoint); `apps/api/prisma/consent/migrations/` (`omnigrc_consent_app` `INSERT`/`SELECT` only on `consent_events`); `apps/api/test/consent-phase-g.e2e-spec.ts` | Described as **tamper-evident** (not "tamper-proof"): append-only per-subject SHA-256 hash chain, `INSERT`/`SELECT`-only restricted DB role on `consent_events`, daily cross-DB checkpoints, and daily SHA-256 digest of main audit log IDs and timestamps. |
| Regulator-ready compliance reports | Covered | `scripts/demo-golden-path.ts` (step 27 PDF download `%PDF-1.4`); `apps/api/src/data-governance/breach-impact.service.ts:718`; `apps/api/src/access-governance/access-governance.service.ts:962`; `apps/api/src/consent/consent-governance.service.ts:2210` | Generates audited PDF and CSV reports for consent compliance (incl. chain checkpoints and daily audit digests), DSR timelines, breach impact assessments, and access certification campaigns. |
| Inputs for DPIAs and Significant Data Fiduciary obligations | Covered | `apps/api/src/data-governance/data-governance.service.ts:2577` (`generateDpiaInputPack`), `:2789` (`getSdfChecklist`); `apps/api/src/data-governance/data-governance.controller.ts:320`; `apps/api/test/consent-phase-i.e2e-spec.ts` | Exports factual DPIA input packs (elements, purposes, retention, processors, cross-border flags, linked risks/controls, consent stats — no legal conclusions) and synthesizes DPO/DPIA/independent-audit readiness for SDF tracking. |

---

## k. Security & Governance Controls

| Requirement Line | Status | Evidence (`file:line` / test) | Client-Safe Wording |
| --- | --- | --- | --- |
| Role-based access controls (RBAC) | Covered | `apps/api/src/auth/guards/roles.guard.ts`; `apps/api/src/auth/oidc.service.ts`; `apps/api/test/phase-k.e2e-spec.ts` | Enforces `ADMIN`, `PRIVACY_OFFICER`, `ANALYST`, `EXTERNAL_AUDITOR`, `MSSP_ADMIN`, and `MSSP_ANALYST` roles across API routes and UI controls; supports OIDC SSO (PKCE `S256`, JWKS validation, group-to-role mapping, optional SSO enforcement with break-glass admin). |
| Least-privilege enforcement | Covered | `apps/api/src/auth/guards/jwt-auth.guard.ts`; `apps/api/src/auth/guards/mfa-enrolment.guard.ts`; `apps/api/src/consent/consent-api-key.guard.ts:172` (`RequireConsentKeyCapability`); `apps/api/test/closeout.e2e-spec.ts`; `apps/api/test/phase-k.e2e-spec.ts` | `PRIVACY_OFFICER` is denied API keys/integrations/users/SSO/licences; `EXTERNAL_AUDITOR` is read-only; `/v1/data/*` requires `DATA_GOVERNANCE` + `data:write` scope; `requireMfaForPrivileged` restricts unenrolled local `ADMIN`/`PRIVACY_OFFICER` sessions with `403 MFA_ENROLMENT_REQUIRED` (SSO exempt); PostgreSQL `FORCE ROW LEVEL SECURITY` runs under non-superuser roles (`omnigrc_app`, `omnigrc_consent_app`). |
| Encryption of metadata and classifications | Roadmap | `apps/api/src/consent/consent-crypto.util.ts:374` (`encryptWebhookSecret`, AES-256-GCM); `apps/api/src/auth/mfa.service.ts:55` (`encryptSecret`, AES-256-GCM); `apps/api/src/auth/oidc.service.ts:95` (`clientSecretEncrypted`); `apps/api/prisma/schema.prisma:3360` (`DataElement` plain columns) | Application-layer AES-256-GCM encryption (per-tenant derived keys) covers webhook signing secrets, OIDC client secrets, and TOTP MFA secrets. **`DataElement` metadata and classification columns are currently stored as standard PostgreSQL columns** — rely on infrastructure volume/RDS encryption at rest; app-layer column encryption is on the roadmap if required. |
| Integration with enterprise security tools | Via integration | `apps/api/src/audit-logs/audit-logs.controller.ts:67`, `:106` (`GET /audit-log/stream` HMAC-signed JSON lines, `ADMIN` scope); `apps/api/src/data-governance/data-discovery.controller.ts:51` (`POST /v1/data/elements/batch`, `POST /v1/data/findings`); `apps/api/src/consent/consent-v1.controller.ts` | Integrates with SIEMs via HMAC-signed JSON-lines pull (`GET /audit-log/stream`), external discovery/classification tools via `data:write` API keys, and enterprise IdPs via OIDC SSO. SCIM 2.0 provisioning is **not included**. |

---

## Explicitly Out of Scope / Not Claimed

| Area | Status | Notes |
| --- | --- | --- |
| Automated database PII scanning | Not in scope | Inventory and "Where Is Data?" are metadata-based; external scanners feed `POST /v1/data/elements/batch` and `POST /v1/data/findings`. |
| Automatic deletion, archival, or IAM provisioning in client systems | Not in scope | OMNiGRC records, approves, emits signed outbound events, and tracks tasks; client systems or operators perform deletion, archival, and account changes. |
| SCIM 2.0 user/group sync | Not in scope | OIDC SSO group-to-role mapping and opt-in auto-provisioning are supported; SCIM 2.0 is not implemented. |
| ABDM / ABHA integration & DPDP registered Consent Manager status | Not in scope | Software for Data Fiduciaries; not integrated with ABDM and not a registered Consent Manager. |
| External certifications / third-party penetration test | Roadmap | No SOC 2, ISO 27001, HIPAA certification or third-party pen test report is claimed for this release. |
| Runtime licence private signing key | Covered (Closeout #1) | `packages/shared/dev/dev-license-key.ts` is excluded from `omnigrc-api:v1.0.0` and `omnigrc-web:v1.0.0`; startup throws in `production`/`staging` if `LICENSE_VERIFICATION_PUBLIC_KEY` is unset or equals `DEV_LICENSE_PUBLIC_KEY`. |
