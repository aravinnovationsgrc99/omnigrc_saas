# OMNiGRC CMP Release Notes — `v1.0.0-cmp` (Phases G–L)

Release candidate prepared locally on **Node 24** (`v24.24.0`). No commits or tags have been created automatically.

## Highlights

- **Release Hardening (Phase G)**: Self-hosted `@fontsource` fonts (offline web Docker builds), parameterised Compose stacks (`omnigrc-*`), `Purpose.withdrawalAction` & `exceptionNote`, purpose deviation alerting with daily deduplicated tasks, HMAC-signed `/audit-log/stream`, and daily audit digests in `consent_checkpoints`.
- **Data Inventory & Purpose Binding (Phase H)**: Standalone `DATA_GOVERNANCE` capability, metadata-only Data Inventory with dry-run CSV import/export, retention schedules & evidence-gated reviews, Approval Engine purpose-reuse requests, consent-aware views, dashboard drill-throughs, and healthcare template pack.
- **Rights Fan-Out & Breach Impact (Phase I)**: DSR per-system fan-out with SLA escalation (`1x` task, `2x` risk) & CSV/PDF timelines, inventory-based "Where Is Data?" subject map, privacy-breach impact assessments with PII-free subject CSV import, severity formula, 72-hour checklist, Approval Engine decision log, DPIA input packs, and SDF checklist.
- **Access Governance & Discovery API (Phase J)**: Standalone `ACCESS_GOVERNANCE` capability, DSR `NEEDS_SYSTEM_SELECTION` fail-safe with remembered choices & configurable cap (`50`), minimal `RegisteredSystem` register, inbound discovery API (`/v1/data/elements/batch`, `/v1/data/findings` with `data:write` scope and human review queue), access requests/JIT grants/certifications/leavers, and generalised signed outbound events (`access.granted`, `access.revoked`, `access.expired`, `retention.action_required`).
- **Role Separation, OIDC SSO, TOTP MFA & Session Controls (Phase K)**: Least-privilege `PRIVACY_OFFICER` role, per-org OIDC SSO (PKCE `S256`, `RS256` JWKS validation, opt-in auto-provision, optional `enforceSso` with audited break-glass admin, local mock IdP in `docs/cmp-demo/mock-oidc-idp.js`), RFC 6238 TOTP MFA with recovery codes and org policy, refresh-token rotation with family revocation on reuse, and configurable idle timeout.

## Bug Fixes Identified During Verification

- Fixed `detectExternalRefPii` truthiness check (`[]` is truthy) and added embedded PII regex checks in `DataDiscoveryService.assertNoPiiText`.
- Fixed refresh-token reuse revocation rollback by committing the family revocation and `REFRESH_TOKEN_REUSE_DETECTED` audit record before throwing `401`.
- Fixed pre-tenant OIDC state/config lookups under `omnigrc_app` (`FORCE ROW LEVEL SECURITY`) using `public.lookup_oidc_state_org(text)` and `withTenantTransaction`.

## Explicit Non-Claims

See [cmp-handover.md](./cmp-handover.md#10-what-we-do-not-claim) and [cmp-security-overview.md](./cmp-security-overview.md#what-we-do-not-claim): no certification, no pen test, no automated data scanning, no external account provisioning, no automatic deletion in client systems, no ABDM, not a registered Consent Manager, and no SCIM 2.0.

## Manual Release Tag Instructions (Do Not Execute Automatically)

When ready to commit and tag after reviewing `git status` and `git diff`:

```bash
git add -A
git status
git commit -m "feat(cmp): complete Phases G-L release candidate"
git tag -a v1.0.0-cmp -m "OMNiGRC CMP v1.0.0 release candidate (Phases G-L)"
git show v1.0.0-cmp --stat
```

Push only when authorized by the repository owner:

```bash
git push origin HEAD
git push origin v1.0.0-cmp
```
