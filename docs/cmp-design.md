# Consent Management Platform (CMP) Core — Design Note

## 1. Existing Multi-Client Pattern (`control-plane-api`)

OMNiGRC already generates and consumes a second isolated Prisma client for the Control Plane:

- **Schema Location**: `apps/control-plane-api/prisma/schema.prisma`
  ```prisma
  datasource db {
    provider  = "postgresql"
    url       = env("CONTROL_PLANE_DATABASE_URL")
    directUrl = env("CONTROL_PLANE_DIRECT_URL")
  }

  generator client {
    provider = "prisma-client-js"
    output   = "../node_modules/@prisma/control-plane-client"
  }
  ```
- **Generator Script**: `apps/control-plane-api/scripts/generate-prisma.js` (invoked by `npm run prisma:generate` and `npm run build` in `apps/control-plane-api/package.json`):
  ```js
  const { execSync } = require('child_process');
  const fs = require('fs');
  const path = require('path');

  // 1. Generate Control Plane Client (@prisma/control-plane-client)
  const controlPlaneSchemas = [
    path.join(__dirname, '..', 'prisma', 'schema.prisma'),
    path.join(process.cwd(), 'prisma', 'schema.prisma'),
    path.join(process.cwd(), 'apps', 'control-plane-api', 'prisma', 'schema.prisma'),
  ];

  const controlSchema = controlPlaneSchemas.find((p) => fs.existsSync(p));
  if (controlSchema) {
    console.log(`[generate-prisma] Generating Control Plane client from ${controlSchema}...`);
    try {
      execSync(`npx prisma generate --schema="${controlSchema}"`, { stdio: 'inherit' });
    } catch (err) {
      console.error('[generate-prisma] Error generating Control Plane client:', err.message);
      process.exit(1);
    }
  } else {
    console.error('[generate-prisma] Error: Could not find control-plane schema.prisma');
    process.exit(1);
  }

  // 2. Generate Data Plane Client (@prisma/client - needed by DataPlanePrismaService)
  const dataPlaneSchemas = [
    path.join(__dirname, '..', '..', 'api', 'prisma', 'schema.prisma'),
    path.join(process.cwd(), '..', 'api', 'prisma', 'schema.prisma'),
    path.join(process.cwd(), 'apps', 'api', 'prisma', 'schema.prisma'),
  ];

  const dataSchema = dataPlaneSchemas.find((p) => fs.existsSync(p));
  if (dataSchema) {
    console.log(`[generate-prisma] Generating Data Plane client from ${dataSchema}...`);
    try {
      execSync(`npx prisma generate --schema="${dataSchema}"`, { stdio: 'inherit' });
    } catch (err) {
      console.warn('[generate-prisma] Non-fatal: Failed to generate data plane client:', err.message);
    }
  } else {
    console.warn('[generate-prisma] Warning: Could not find data-plane schema.prisma at any expected location.');
  }
  ```
- **Runtime Usage**: `ControlPlanePrismaService` (`apps/control-plane-api/src/prisma/prisma.service.ts`) extends `PrismaClient` from `@prisma/control-plane-client` and binds `datasources.db.url` from `CONTROL_PLANE_TEST_DATABASE_URL || CONTROL_PLANE_DATABASE_URL || CONTROL_PLANE_DIRECT_URL`.

## 2. Consent Schema, Client & `CONSENT_DATABASE_URL`

Following the exact same isolation pattern inside `apps/api`:

- **Schema Location**: `apps/api/prisma/consent/schema.prisma` (with migrations in `apps/api/prisma/consent/migrations/`)
  - `datasource db`: `provider = "postgresql"`, `url = env("CONSENT_DATABASE_URL")` (optional `directUrl = env("CONSENT_DIRECT_URL")`). Locally configured as `?schema=consent` on the local Postgres database so migrations maintain an isolated `_prisma_migrations` table in the `consent` schema without touching the core `public` schema, while supporting deployment to a separate Postgres instance in production.
  - `generator client`: `output = "../../../node_modules/@prisma/consent-client"`.
- **Generator Script**: `apps/api/scripts/generate-consent-prisma.js`, wired into `apps/api/package.json` (`prisma:generate` and `build`) to run `npx prisma generate --schema="<consentSchema>"` alongside the main `prisma/schema.prisma`.
- **Service**: `ConsentPrismaService` (`apps/api/src/consent/consent-prisma.service.ts`) extends `PrismaClient` from `@prisma/consent-client` and resolves the connection URL via `process.env.CONSENT_DATABASE_URL` (or derives `?schema=consent` from `DATABASE_URL` if unset in local/test runs).
- **Models** (all carrying `organizationId`): `Purpose`, `Notice`, `Subject`, `ConsentEvent` (append-only ledger with `prevHash`/`hash`), and `ConsentState` (unique per `organizationId + subjectId + purposeId` current status).

## 3. `TenantContext` & Row-Level Security (RLS)

1. **Application-Layer `TenantContext` Middleware**:
   - Every incoming authenticated HTTP request passes through `TenantContextMiddleware`, binding `organizationId` and `isSystemContext` into `AsyncLocalStorage` (`TenantContext`).
   - `ConsentPrismaService` installs a Prisma `$use(...)` middleware covering all five consent models (`Purpose`, `Notice`, `Subject`, `ConsentEvent`, `ConsentState`):
     - Fails closed (`ForbiddenException`) if `!TenantContext.isSystemContext()` and `!TenantContext.getOrganizationId()`.
     - Injects `organizationId` into all `where` predicates and `data` payloads (`create`, `createMany`), converts `findUnique` to `findFirst`, and rejects explicit cross-tenant `organizationId` values.
     - Blocks all `update`, `updateMany`, `upsert`, `delete`, and `deleteMany` calls on `ConsentEvent` to guarantee append-only immutability.
2. **Transaction-Local RLS Variable (`app.current_tenant`)**:
   - Mirroring `PrismaService.withTenantTransaction`, `ConsentPrismaService` wraps model delegates in an ES `Proxy` that opens an interactive transaction on `@prisma/consent-client` and executes `SELECT set_config('app.current_tenant', $1, true);` before delegating the query.
   - `ConsentPrismaService` tracks its own active consent transaction in a separate `AsyncLocalStorage` (distinct from `TenantContext.getTxClient()`) so main-DB writes—such as `AuditLogsService.log(...)`—never collide with an open consent transaction.
3. **PostgreSQL RLS Policies**:
   - Every consent table has `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` with:
     ```sql
     USING ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')))
     WITH CHECK ("organizationId"::text = COALESCE(NULLIF(current_setting('app.current_tenant', true), ''), NULLIF(current_setting('app.current_organization_id', true), '')));
     ```
   - A PostgreSQL trigger on `consent_events` raises an exception on `UPDATE` or `DELETE` so immutability holds even at the database layer.
