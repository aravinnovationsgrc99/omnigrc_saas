# OMNiGRC Bank Demo Runbook

## 1. Required Environment Variables

```bash
NODE_ENV=development
DEMO_PASSWORD=<strong-demo-password>
ENFORCE_LICENSE_IN_DEV=true
DEMO_MODE=true
NEXT_PUBLIC_DEMO_MODE=true
GEMINI_MODEL=gemini-3.6-flash
AI_ENABLED=true
DEMO_LOCAL=true
ENABLE_MALWARE_SCANNER=true
CLAMAV_HOST=localhost
CLAMAV_PORT=3310
DEPLOYMENT_ID=deploy-dev-100
CONSENT_DATABASE_URL="postgresql://<role>:<password>@localhost:5432/omnigrc?schema=consent"
CONSENT_HMAC_KEY=<64 hex chars (openssl rand -hex 32) for per-tenant subject/proof HMACs>
CONSENT_SECRET_ENC_KEY=<64 hex chars (openssl rand -hex 32) for webhook signing secret encryption; must differ from CONSENT_HMAC_KEY>
CONSENT_SUBJECT_TOKEN_SECRET=<32+ char secret for short-lived capture subjectTokens>
```

> **Note:** `ENFORCE_LICENSE_IN_DEV=true` and `ENABLE_MALWARE_SCANNER=true` are required for full capability enforcement and ClamAV evidence scanning in demo/dev runs. Set `AI_ENABLED=false` to rehearse or operate in deterministic fallback mode (zero outbound calls to Gemini or Anthropic).

## 2. Production Web Build

Build the web UI before starting so static sample fallback arrays are excluded and `NEXT_PUBLIC_DEMO_MODE=true` is compiled in:

```bash
NODE_ENV=production DEMO_MODE=true NEXT_PUBLIC_DEMO_MODE=true npm run build --workspace=apps/web
```

## 3. Startup Order

1. **Infrastructure**: Start Postgres (`5432`), Redis (`6379`), and ClamAV (`3310`).
2. **Reset & Seed**:
   ```bash
   DEMO_PASSWORD=<strong-demo-password> ENABLE_MALWARE_SCANNER=true CLAMAV_HOST=localhost CLAMAV_PORT=3310 npm run demo:reset
   ```
   Offline fallback (loads `docs/demo/rbi-snapshot.json` with `"snapshot from <date>"` labels):
   ```bash
   DEMO_PASSWORD=<strong-demo-password> ENABLE_MALWARE_SCANNER=true CLAMAV_HOST=localhost CLAMAV_PORT=3310 npm run demo:reset -- --offline
   ```
3. **Warm up RAAI Document Text & Stored Impact Analysis** (optional before demo when online so UI opens stored result with zero extra AI call):
   ```bash
   GEMINI_MODEL=gemini-3.6-flash AI_ENABLED=true npm run demo:warm
   ```
4. **API**:
   ```bash
   cd apps/api && PORT=3001 NODE_ENV=development ENFORCE_LICENSE_IN_DEV=true DEMO_MODE=true SCHEDULER_ENABLED=false DEPLOYMENT_ID=deploy-dev-100 GEMINI_MODEL=gemini-3.6-flash AI_ENABLED=true ENABLE_MALWARE_SCANNER=true CLAMAV_HOST=localhost CLAMAV_PORT=3310 node dist/src/main.js
   ```
5. **Web**:
   ```bash
   cd apps/web && PORT=3000 DEMO_MODE=true NEXT_PUBLIC_DEMO_MODE=true npm run start
   ```
6. **Preflight** (run before every live session; set `DEMO_LOCAL=true` only on single-host local dev setups where Postgres uses a superuser role):
   ```bash
   DEMO_LOCAL=true npm run demo:preflight
   ```

## 4. Final 18-Minute Demo Script

| Time | Screen / Action | Expected Result |
|---|---|---|
| 0:00–2:00 | **Login & Dashboard** (`admin@meridian.com` / `$DEMO_PASSWORD`) | Opens `Meridian Bank Ltd (Demo)` with topbar pill `Demo environment: fictional bank, synthetic data`. Dashboard headlines `DPDP 70.5% (31 of 44 clauses covered)`, lists `ISO27001`, `SOC2`, `GDPR`, `ISO42001` below (`clauses covered`), shows `45 controls in control register`, 16 risks on 5x5 heatmap, 12 vendors (`2` overdue), 24 obligations, DPDP Readiness Audit (`74` score, `6` findings). Sidebar hides unlicensed modules (`Vulnerabilities`, `Integrations`, `MSSP`). |
| 2:00–4:30 | **Dashboard Cross-Links & Framework Library** | Click `Inspect High Risks` -> Risk Register (`Back` returns); `Inspect Overdue Items` -> Compliance Board (`Back` returns); `Needs review →` -> Control Mapping (`Back` returns); `Open Incidents →` -> Incidents (`Back` returns). Open `Framework Library`: 7 entitled frameworks (`NIST_AI_RMF Version 1.1.0 · Active`, `NIST_800_53` 1,216 refs, no HIPAA). Open `Coverage & Gap Analysis` -> click `Map controls →` on a DPDP gap. |
| 4:30–8:30 | **Live Control Import (CSV + Blocks PDF) & Governance Sign-Off** | In `Control Mapping`, click `Import & Map File` -> select `DPDP` -> upload `docs/demo/OMNiGRC_Demo_Bank_Control_Register_DPDP.csv`. Watch `Analysing X of 20...` progress (bounded concurrency 4, < 12 s) -> click `Persist Accepted Controls (20)`. Re-open import -> upload `docs/demo/OMNiGRC_Demo_Bank_Control_Register_DPDP_blocks.pdf` -> verify 20 controls detected (analysis only, cancel without persisting). Search `MB-04` (`Personal Data Breach Response`) -> `Approve` (`APPROVED`). Search `MB-19` (`Employee Personal Data Processing`) -> `Override Reference` -> select exact `Sec. 7` (`OVERRIDDEN`). |
| 8:30–11:30 | **Risk, Vendors & Incidents Traceability** | Open `Risk Register` -> `Customer Personal Data Leak` -> show `Inspect Asset →`, `Open Vendor →`, and `Open Control →`. Open `Vendor Risk` -> filter `Overdue Review` -> show 2 overdue vendors (`Pramana Identity Systems`, `SandeshReach Messaging`). Open `Incidents` -> `Misdirected Customer Account Statements Email Batch` -> show `Inspect Asset →`, `Related Risks →`, and `Vendors →`. |
| 11:30–13:30 | **Policies (AI Draft) & Evidence Vault (ClamAV Clean + EICAR)** | Open `Policy Mgmt` -> click `Draft with AI` -> generate draft (or show clear `"AI unavailable"` fallback if `AI_ENABLED=false`). Open `Evidence Vault` -> upload clean PDF (`ACTIVE` / `CLEAN`) and EICAR test string (`QUARANTINED`). |
| 13:30–16:30 | **Regulatory Intelligence (3-Step RBI RAAI Moment)** | Open `Regulatory Intelligence` -> show 3 steps (`1. Sources` with `Live feed` / `Library loaded` / `Monitored / manual`, `2. Updates & Obligations`, `3. Impact & Actions`) + `Advanced ▾`. In `2. Updates & Obligations`, click `AI Impact` on RBI `"Guidance on Responsible Adoption of Artificial Intelligence (RAAI Guidance) in the Financial Sector, 2026"` -> verify all findings are `PENDING_REVIEW` -> click `Create Remediation Task →` to land in Step 3 with pre-filled `Linked Gap Assessment *`. |
| 16:30–18:00 | **Audit Log & Verification** | Open `Audit Log` -> confirm immutable records for control creation, mapping approval (`MB-04`), mapping override (`MB-19`), and evidence quarantine. |

## 5. Recovery Procedures

- **AI Down / Quota Exhausted**: Set `AI_ENABLED=false` and restart the API. Control mapping jobs fail closed with `"AI unavailable"`, while Policy draft/validation, Regulatory Impact, and GRC Intelligence render deterministic outputs visibly labeled `"AI unavailable"` with zero outbound AI calls.
- **ClamAV Scanner Down**: Restart ClamAV (`docker restart omnigrc-clamav-local`) and verify `demo:preflight` shows ClamAV `GREEN`. Do not disable `ENABLE_MALWARE_SCANNER`; uploads remain fail-closed (`PENDING_SCAN`) while ClamAV is unreachable.
- **RBI Feed Offline**: Run `npm run demo:reset -- --offline` to seed the verified snapshot in `docs/demo/rbi-snapshot.json` with visible `"snapshot from <date>"` provenance.
- **Control Import Slow**: Verify `IMPORT_CONCURRENCY=4` build is running on `apps/api`, confirm network latency to `generativelanguage.googleapis.com`, or set `AI_ENABLED=false` to skip external LLM calls and complete deterministic extraction immediately.

## 6. Claims We Make / Do Not Make

| Claims We Make | Claims We Do Not Make |
|---|---|
| Tenant isolation is enforced by PostgreSQL Row-Level Security (`app.current_tenant`) under restricted role `omnigrc_app` plus JWT/org guards. | We do not claim external AI calls are zero-retention (ZDR) unless covered by an explicit enterprise API agreement; tenant control text and policy prompts leave the pod when `AI_ENABLED=true`. |
| AI outputs are strictly advisory (`SUGGESTED` / `PENDING_REVIEW`) and never auto-approve mappings, policies, or regulatory findings. | Without fetched document text, regulatory impact analysis refuses with `422 Document text not available for this publication` rather than substituting built-in text; with `AI_ENABLED=false`, it reports no analysis (`Not assessed`). |
| Evidence uploads are scanned synchronously by ClamAV (`ENABLE_MALWARE_SCANNER=true`) and quarantined on EICAR/malware detection. | We do not claim self-hosted control-plane multi-org SaaS provisioning is verified; the first pod organisation is created via `scripts/create-first-admin.ts` or `demo:reset`. |
| Control import persists idempotently (duplicates by name/external ID are skipped) and processes suggestions with bounded concurrency (`4`). | We do not claim `Incident` records have direct foreign keys to `Risk` or `Vendor`; cross-links filter via `affectedAssetId` or open the target register. |
| Local consent webhook demo delivery and bad-certificate TLS rejection (`self-signed.badssl.com`) are verified. | Consent webhook delivery to a **public HTTPS endpoint** is `NOT PROVEN` until tested with a real receiver. |
