# Access Governance, Discovery & Event Reuse Design

> **Scope note:** OMNiGRC records, approves, and tracks access, retention, and data-hygiene actions. It **does not** provision or deprovision external accounts, and it **does not** delete or move client data.

## 1. Capability & Licensing

A new commercial capability **`ACCESS_GOVERNANCE`** is introduced and wired identically to `CONSENT_MANAGEMENT` and `DATA_GOVERNANCE`:

- Registered in `KNOWN_CAPABILITY_CODES` (`apps/api/src/service-control/effective-service-state-resolver.service.ts`) and `control-plane-api` service catalog.
- Included in standalone privacy capability sets so tenants may license `CONSENT_MANAGEMENT`, `DATA_GOVERNANCE`, and/or `ACCESS_GOVERNANCE` independently without `GRC_CORE_ASSETS`.
- Enforced server-side with `@RequireCapability('ACCESS_GOVERNANCE')` on all `/access-governance/*` routes.
- Hidden in the web sidebar, page router, and dashboard widgets unless licensed for the current tenant.

For tenants licensed for `CONSENT_MANAGEMENT` or `DATA_GOVERNANCE` **without** `GRC_CORE_ASSETS`, a minimal **`RegisteredSystem`** register (`name`, `owner`, `type`, `environment`) provides system references for Data Inventory elements, DSR fan-out, and access resources.

## 2. Reusing Existing Services & Event Delivery

No parallel webhook, task, approval, or lock infrastructure is added. Existing services are reused or minimally generalised:

| Concern | Reused Component | Minimal Generalisation |
|---|---|---|
| Outbound signed events & retries | `ConsentIntegrationsService` (`ConsentOutboxEvent`, `ConsentDelivery`, `ConsentAcknowledgement`) | Extend `CONSENT_EVENT_TYPES` with `access.granted`, `access.revoked`, `access.expired`, and `retention.action_required`. Allow nullable `subjectId`/`purposeCode` and pass event-specific non-PII `metadata` in `payload`. Allow `MANUAL` integrations to create action items for these events when subscribed, reusing existing HMAC signing (`X-Consent-Signature`), SSRF protection, retries, pull cursor (`/v1/consent/changes`), acknowledgement (`/v1/consent/events/:id/ack`), and SLA rules (`1x` task, `2x` risk). |
| Inbound machine API keys | `ConsentApiKeyGuard` & `ConsentApiKey` | Enforce `scopes` (`data:write` required on `/v1/data/*` endpoints). Existing secret keys keep backward compatibility on `/v1/consent/*`. |
| Approvals & SoD | `ApprovalEngineService` | Register `DATA_FINDING_ACTION` and `ACCESS_REQUEST` resource types. Enforce `requesterId !== approverId`; `ADMIN` override on `ACCESS_REQUEST` requires an explicit justification and logs `ACCESS_REQUEST_ADMIN_OVERRIDE`. |
| Tasks, risks & evidence | `ComplianceTasksService`, `RisksService`, `EvidenceVault` | Reuse for DSR SLA escalation, certification campaign overdue escalation (`1x` task, `2x` risk), leaver revocation tasks, and scanned evidence hashes. |
| Scheduling & locking | `SchedulerLockService` + `@Cron` | Add advisory lock keys for `ACCESS_EXPIRY_EVALUATION` and `ACCESS_CAMPAIGN_SLA_EVALUATION` (idempotent daily/periodic runs). |
| Audit trail | `AuditLogsService` | Log metadata-only records (no personal data) for all discovery imports, finding reviews, access requests/overrides/revocations, campaigns, and leavers. |

## 3. Data Model (Additive Migrations, Tenant RLS)

### Consent schema (`consent`, role `omnigrc_consent_app`, `FORCE ROW LEVEL SECURITY`)
- `DsrStatus`: add `NEEDS_SYSTEM_SELECTION`.
- `consent_dsr_requests`: add `warningNote` (records when fan-out is capped at `DSR_FANOUT_MAX_ACTIONS`, default `50`).
- `consent_dsr_system_actions`: add nullable `systemRef` (references `RegisteredSystem.id` when `GRC_CORE_ASSETS` is absent).
- `dsr_purpose_system_preferences`: stores last privacy-officer-selected systems per `(organizationId, purposeCode)`.

### Main schema (`public`, role `omnigrc_app`, `FORCE ROW LEVEL SECURITY`)
- `registered_systems`: minimal standalone system register (`name`, `owner`, `type`, `environment`).
- `data_elements`: add nullable `externalId` (unique per org when set, for idempotent discovery upserts) and nullable `registeredSystemId`.
- `data_discovery_findings`: inbound findings (`STALE_DATA`, `DUPLICATE_COPY`, `CLASSIFICATION_SUGGESTION`, `UNLABELLED_REPOSITORY`), review status (`PENDING`, `ACCEPTED`, `EDITED`, `REJECTED`), action type (`NONE`, `ARCHIVE_REVIEW`, `DEDUPE_REVIEW`), evidence hash, approval link, reviewer metadata, and idempotency key.
- `access_resources`: governed resources (`APP`, `DATA`, `GROUP`), `ownerUserId`, optional `assetId`/`registeredSystemId`/`elementId`, `sensitivity`.
- `access_requests`: requester, resource, justification, permanent or JIT time-bound window (`startsAt`, `endsAt`), approval link, status (`PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`).
- `access_grants`: active/historical grants (`ACTIVE`, `EXPIRED`, `REVOKED`), `expiresAt`, `reminderSentAt`, `expiredEmittedAt`, `revokedAt`, `leaverFlaggedAt`.
- `access_certification_campaigns` & `access_certification_items`: monthly/quarterly/annual campaigns, one item per active grant, owner decision (`CERTIFY`, `REVOKE`) with note, SLA task/risk IDs.
- `access_leavers`: imported leaver rows (`userId` or `emailHash`, `leaveDate`, nothing else) linked to flagged grants and owner revocation tasks.

## 4. Roles & Permissions

- **`ADMIN`**: Full access across discovery queue, system register, access governance, campaigns, leavers, and audited override approvals.
- **`ANALYST`**: Manages system register, discovery finding reviews, access resources, campaigns, and leavers; submits requests (cannot self-approve).
- **`AUDITOR`**: Strictly read-only on all `DATA_GOVERNANCE` and `ACCESS_GOVERNANCE` endpoints (`403` on mutations).
- **Standard Users**: Can view available resources, submit `ACCESS_REQUEST`s, and view/act on their own approvals (when resource owner) and active grants.
- **Machine Key (`SECRET` + scope `data:write`)**: Tenant-scoped, sliding-window rate limited, idempotent access to `POST /v1/data/elements/batch` and `POST /v1/data/findings` only. PII validation rejects personal data before persistence.

## 5. Failure & Safety Guarantees

- **DSR fan-out fail-safe**: If inventory holds no systems for a subject's purposes, the DSR enters `NEEDS_SYSTEM_SELECTION` instead of fanning out to every asset; fan-out is capped at `50` (configurable) with a warning.
- **No silent automation**: `CLASSIFICATION_SUGGESTION` never overwrites `DataElement` sensitivity/category without human review; `STALE_DATA` and `DUPLICATE_COPY` only create review items with approvals.
- **Separation of duties**: `requesterId === approverId` is blocked in both the Approval Engine and Access Governance service.
- **Idempotency**: Discovery batch upserts key on `(organizationId, externalId)`; findings deduplicate on `(organizationId, idempotencyKey)`; expiry/reminder jobs guard with `reminderSentAt` / `expiredEmittedAt` and advisory locks.
