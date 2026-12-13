# OMNiGRC Bank Demo Runbook

## 1. Required Environment Variables

```bash
NODE_ENV=development
DEMO_PASSWORD=<strong-demo-password>
ENFORCE_LICENSE_IN_DEV=true
DEMO_MODE=true
NEXT_PUBLIC_DEMO_MODE=true
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_API_KEY=<valid-gemini-key>
AI_ENABLED=true
ENABLE_MALWARE_SCANNER=true
CLAMAV_HOST=localhost
CLAMAV_PORT=3310
DEPLOYMENT_ID=deploy-dev-100
```

## 2. Production Web Build

Build the web UI before starting so static fallback arrays are excluded and `NEXT_PUBLIC_DEMO_MODE=true` is embedded:

```bash
NODE_ENV=production DEMO_MODE=true NEXT_PUBLIC_DEMO_MODE=true npm run build --workspace=apps/web
```

## 3. Startup Order

1. **Infrastructure**: Start Postgres, Redis, and ClamAV (`docker compose up -d postgres redis` and ClamAV on port `3310`).
2. **Reset & Seed**:
   ```bash
   DEMO_PASSWORD=<strong-demo-password> ENABLE_MALWARE_SCANNER=true CLAMAV_HOST=localhost CLAMAV_PORT=3310 npm run demo:reset
   ```
   Offline fallback (loads `docs/demo/rbi-snapshot.json` with `"snapshot from <date>"` labels):
   ```bash
   DEMO_PASSWORD=<strong-demo-password> ENABLE_MALWARE_SCANNER=true CLAMAV_HOST=localhost CLAMAV_PORT=3310 npm run demo:reset -- --offline
   ```
3. **API**:
   ```bash
   cd apps/api && PORT=3001 NODE_ENV=development ENFORCE_LICENSE_IN_DEV=true SCHEDULER_ENABLED=false DEPLOYMENT_ID=deploy-dev-100 GEMINI_MODEL=gemini-3.5-flash-lite ENABLE_MALWARE_SCANNER=true CLAMAV_HOST=localhost CLAMAV_PORT=3310 node dist/src/main.js
   ```
4. **Web**:
   ```bash
   cd apps/web && PORT=3000 DEMO_MODE=true npm run start
   ```
5. **Preflight**:
   ```bash
   npm run demo:preflight
   ```

## 4. Demo Script & Expected Screens

1. **Login** (`admin@meridian.com` / `$DEMO_PASSWORD`) — lands on `Meridian Bank Ltd (Demo)` with topbar label `Demo environment: fictional bank, synthetic data`.
2. **Dashboard** — shows 28 assets, 45 controls (`~45.4%` headline coverage over DPDP, ISO27001, SOC2, GDPR, ISO42001), per-framework bars (7 entitled frameworks, no HIPAA), 16 risks on 5x5 heatmap, 12 vendors (`2` overdue), 24 compliance obligations, DPDP Readiness Audit (`74` score, `6` findings).
3. **Framework Library & Coverage** — 7 entitled frameworks (`DPDP 70.5%`, `ISO27001 60.2%`, `SOC2 41%`, `GDPR 35.4%`, `ISO42001 24.4%`, `NIST_800_53 2.3%`, `NIST_AI_RMF 20%`).
4. **Live CSV / Blocks PDF Import** — import `docs/demo/OMNiGRC_Demo_Bank_Control_Register_DPDP.csv` (`20` controls), approve `MB-04` (`Sec. 8`), override `MB-19` to `Sec. 7`.
5. **Risk, Vendors, Incidents, Policies, Evidence, Regulatory, Audit Log** — drill from heatmap -> risk -> asset, vendor overdue reviews, `Misdirected Customer Account Statements Email Batch` incident, policy AI draft + AI-off template, clean + EICAR evidence scan, DPDP Rules 2025 + RBI feed, and immutable audit log entries.

## 5. Recovery Procedures

- **AI Down / Quota Exhausted**: Set `AI_ENABLED=false` and restart API. Mapping jobs and AI policy/chat endpoints fail closed or emit visible `"AI unavailable"` deterministic labels with zero outbound AI calls.
- **ClamAV Scanner Down**: Restart ClamAV container (`docker restart omnigrc-clamav-local`). Do not disable `ENABLE_MALWARE_SCANNER` in production; uploads remain `PENDING_SCAN` / fail closed until ClamAV responds `PONG`.
- **RBI Feed Offline**: Run `npm run demo:reset -- --offline` to seed the verified snapshot in `docs/demo/rbi-snapshot.json`.
