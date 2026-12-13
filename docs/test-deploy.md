# Single-Host TEST Deployment Runbook

This runbook deploys the OMNiGRC Data Plane (`postgres`, `redis`, `migrate`, `api`, `web`, `nginx`) on a single host with synthetic demo data only.

## 1. Required Environment Variable Names

Set these variables in `.env` (or your shell) before starting Compose:

- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `POSTGRES_DB`
- `DATABASE_URL` (restricted runtime role, e.g. `omnigrc_app` with `NOSUPERUSER NOBYPASSRLS`)
- `DIRECT_URL` (privileged role for `migrate`, e.g. `postgres`)
- `OMNIGRC_APP_PASSWORD` (required by `migrate` to configure `LOGIN` and password for `omnigrc_app`)
- `REDIS_URL`
- `JWT_SECRET`
- `JWT_REFRESH_SECRET`
- `CONTROL_PLANE_PROVISIONING_SECRET`
- `CONTROL_PLANE_M2M_SECRET`
- `DEPLOYMENT_ID`
- `ORGANIZATION_ID`
- `LICENSE_VERIFICATION_PUBLIC_KEY`
- `LICENSE_VERIFICATION_KEY_ID`
- `REGISTRATION_SECRET`
- `AI_ENABLED` (`true` or `false`)
- `GEMINI_API_KEY` (optional; if omitted or `AI_ENABLED=false`, AI endpoints fail closed)
- `GEMINI_MODEL` (default `gemini-3.5-flash-lite`)
- `SCHEDULER_ENABLED` (`true` on one replica, `false` on additional replicas)

## 2. Build, Migrate from Empty DB, and Start

```sh
docker compose -f docker-compose.self-hosted.yml up -d --build
```

`migrate` runs `npx prisma migrate deploy --schema=/app/apps/api/prisma/schema.prisma` using `DIRECT_URL`, configures `LOGIN` and the password for `omnigrc_app` from `OMNIGRC_APP_PASSWORD`, and exits `0` before `api` starts with `DATABASE_URL`.

## 3. First Admin, Demo Seed & Import NIST Catalogs

For a self-hosted pod, the first organisation and admin user are created via `scripts/create-first-admin.ts` (SaaS M2M provisioning is `NOT PROVEN` in this release). Run via the one-shot `tools` compose profile (built from the `tools` stage with `ts-node`, `prisma`, `data/`, and `scripts/` included; works on a host with only Docker and `git`):

```sh
docker compose -f docker-compose.self-hosted.yml --profile tools build tools
docker compose -f docker-compose.self-hosted.yml --profile tools run --rm -e ADMIN_EMAIL=admin@example.com -e ADMIN_PASSWORD='<14+-char-secret>' -e ORG_NAME='Example Org' tools npx ts-node -P apps/api/tsconfig.json scripts/create-first-admin.ts
docker compose -f docker-compose.self-hosted.yml --profile tools run --rm tools npx ts-node -P apps/api/tsconfig.json apps/api/prisma/ingest-framework-catalog.ts
docker compose -f docker-compose.self-hosted.yml --profile tools run --rm tools npx ts-node -P apps/api/tsconfig.json apps/api/prisma/migrate-framework-references.ts
docker compose -f docker-compose.self-hosted.yml --profile tools run --rm tools npx ts-node -P apps/api/tsconfig.json scripts/import-nist.ts
```

For synthetic demo data only (`seed.ts` refuses `NODE_ENV=production` unless `ALLOW_DEMO_SEED=true`; `demo-sample-amendment.ts` refuses `NODE_ENV=production` unless `ALLOW_DEMO_AMENDMENT=true` and `FRAMEWORK_OPERATOR_ROUTES_ENABLED=true`):

```sh
docker compose -f docker-compose.self-hosted.yml --profile tools run --rm -e ALLOW_DEMO_SEED=true tools npx ts-node -P apps/api/tsconfig.json apps/api/prisma/seed.ts
```

## 4. Health Checks

```sh
curl -sS http://localhost:80/health
curl -sS -o /dev/null -w "%{http_code}\n" http://localhost:80/
```

## 5. 10-Step Smoke Test

1. **Login**:
   `POST http://localhost:80/auth/login` with `{"email":"admin@meridian.com","password":"<seed-password>"}` -> returns `access_token`.
2. **Framework list**:
   `GET http://localhost:80/frameworks` with `Authorization: Bearer <token>` -> returns entitled frameworks including `NIST_800_53` and `NIST_AI_RMF`.
3. **Import demo PDF**:
   Upload `apps/api/test/fixtures/document-intelligence/compressed-doc.pdf` via `POST http://localhost:80/evidence/upload` and `POST http://localhost:80/document-intelligence/analyze`.
4. **Map (AI on)**:
   `POST http://localhost:80/controls/<controlId>/suggest-mappings` with `AI_ENABLED=true` and `GEMINI_API_KEY` set -> returns job/suggestions using `GeminiProvider`.
5. **Approve**:
   `PATCH http://localhost:80/controls/<controlId>/mappings/<mappingId>` with `{"status":"APPROVED"}`.
6. **Audit log**:
   `GET http://localhost:80/audit-log` -> shows `MAPPING_SUGGESTED` with `providerName` and `modelTier`.
7. **AI-off behaviour**:
   Restart `api` with `AI_ENABLED=false` (or unset `GEMINI_API_KEY`), trigger mapping -> returns `503 AI unavailable` / job failed and creates zero mappings.
8. **Second-tenant isolation**:
   Register/login as a second organization and call `GET http://localhost:80/controls` -> zero Meridian Health records returned.
9. **Publish sample amendment**:
   Requires `NODE_ENV` != `production` (e.g. `NODE_ENV=development`):
   `NODE_ENV=development npx ts-node -P apps/api/tsconfig.json scripts/demo-sample-amendment.ts`
10. **Review queue**:
   `GET http://localhost:80/frameworks/mappings/review-queue` -> returns flagged `NEEDS_REVIEW` mappings; rollback afterwards with `--rollback`.
