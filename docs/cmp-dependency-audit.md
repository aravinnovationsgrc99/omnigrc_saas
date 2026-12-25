# OMNiGRC CMP — Dependency Security Audit (`npm audit --omit=dev`)

Date: 2026-12-25 (Node 24)

## Summary

| Run | Critical | High | Moderate | Low | Total |
|-----|----------|------|----------|-----|-------|
| Before `npm audit fix --omit=dev` | 4 | 14 | 20 | 3 | 41 |
| After `npm audit fix --omit=dev` (non-breaking only) | 2 | 12 | 18 | 3 | 35 |

Non-breaking fixes resolved **2 critical** (`cross-spawn`, `proxy-addr`) and **2 high** (`brace-expansion`, `source-map-js`) advisories, plus 2 moderate advisories, without breaking major version bumps (`--force` was **not** used).

## Remaining Critical & High Advisories (14)

| Package | Severity | Direct / Via | Reachability | Why Not Fixed Here | Remediation Plan |
|---------|----------|--------------|--------------|--------------------|------------------|
| `passport-saml` (`3.2.4`) | Critical | Direct (`apps/api`) | **Unreachable** — registered only as `SamlStrategyStub` in `apps/api/src/auth/sso/saml.strategy.ts` with no controller route mounted. Active SSO uses OIDC (`oidc.service.ts`). | `fixAvailable: false` (package deprecated in favour of `@node-saml/passport-saml`). | Remove unused `passport-saml` and `SamlStrategyStub` (or migrate to `@node-saml/passport-saml` when SAML SSO is scheduled). |
| `tar` (`6.2.1`) | Critical | Transitive via `bcrypt@5.1.1` → `@mapbox/node-pre-gyp@1.0.11` | **Build-only** — invoked only when installing prebuilt native `bcrypt` binary during `npm ci`. Never called by runtime API request paths. | Nested transitive inside `@mapbox/node-pre-gyp@1.0.11` (npm reports `fixAvailable: true` only via parent lockfile override/major bump of `bcrypt`). | Migrate password hashing to `bcrypt@6` / `argon2` (already installed) to eliminate `@mapbox/node-pre-gyp` and `tar@6`. |
| `@mapbox/node-pre-gyp` (`1.0.11`) | High | Transitive via `bcrypt@5.1.1` | **Build-only** — native binary fetcher during `npm ci` only; not imported by OMNiGRC code. | Same as `tar`. | Same as `tar`: migrate off `bcrypt@5.x`. |
| `@xmldom/xmldom` (`0.7.13`) | High | Transitive via `passport-saml@3.2.4` (`xml-crypto`, `xml-encryption`) | **Unreachable** — only reachable via unused `SamlStrategyStub`. (`mammoth@1.13.0` resolves `@xmldom/xmldom@0.8.15`, above the vulnerable `<=0.8.14` range.) | `fixAvailable: false` on `passport-saml@3.2.4` dependency chain. | Eliminated automatically when `passport-saml` is removed or replaced. |
| `@nestjs/platform-express` (`10.x`) | High | Direct (`apps/api`) | **Runtime** — Express HTTP adapter. | Fix requires breaking major upgrade to `@nestjs/platform-express@12.7.6`. | Plan NestJS 11/12 upgrade window with full regression run; enforce Nginx body-size limits and rate limiting meanwhile. |
| `body-parser` (`<=1.20.8`) | High | Transitive via `@nestjs/platform-express` | **Runtime** — Express JSON/urlencoded body parsing. | Fix tied to `@nestjs/platform-express@12.7.6` major upgrade. | Mitigated at reverse proxy (Nginx `client_max_body_size`); resolved in NestJS major upgrade. |
| `multer` (`<=2.4.0`) | High | Transitive via `@nestjs/platform-express` | **Runtime** — multipart upload handling (evidence & consent logo uploads). | Fix tied to `@nestjs/platform-express@12.7.6` major upgrade. | Mitigated by strict upload size/MIME checks and ClamAV scanning (`ENABLE_MALWARE_SCANNER=true`); resolved in NestJS major upgrade. |
| `exceljs` (`4.4.0`) | High | Direct (`apps/api`) | **Runtime** — XLSX export and import (`vendor-import`, `control-import`, `document-extraction`, `excel-export`). | npm suggests downgrading to `exceljs@3.4.0` (breaking). | Keep `4.4.0`; restrict import file sizes, validate MIME/magic bytes, and scan uploads with ClamAV. Evaluate replacement (e.g., maintained fork or CSV-only import) during major dependency refresh. |
| `unzipper` (`0.10.14`) | High | Transitive via `exceljs@4.4.0` | **Runtime** — XLSX archive parsing inside `exceljs`. | Same as `exceljs` (`fixAvailable` proposes breaking downgrade to `exceljs@3.4.0`). | Same mitigation: uploads are authenticated, size-limited, and ClamAV-scanned; `exceljs` never extracts zip entries to disk paths controlled by archive headers in OMNiGRC. |
| `@nestjs/cli` (`10.4.9`) | High | Direct (`apps/api`) | **Build-only** — CLI build tool; never executed at runtime in `omnigrc-api`. | Fix requires breaking `@nestjs/cli@12.1.0`. | Move `@nestjs/cli` to `devDependencies` and upgrade during NestJS major upgrade. |
| `glob` (`10.4.5`) | High | Transitive via `@nestjs/cli` | **Build-only**. | Fix tied to `@nestjs/cli@12.1.0`. | Cleared when `@nestjs/cli` moves to `devDependencies` / upgrades. |
| `picomatch` (`4.0.x`) | High | Transitive via `@nestjs/cli` → `@angular-devkit/core` | **Build-only**. | Fix tied to `@nestjs/cli@12.1.0`. | Cleared when `@nestjs/cli` moves to `devDependencies` / upgrades. |
| `tmp` (`<=0.2.5`) | High | Transitive via `@nestjs/cli` → `external-editor` → `inquirer` | **Build-only** (interactive CLI prompts). | Fix tied to `@nestjs/cli@12.1.0`. | Cleared when `@nestjs/cli` moves to `devDependencies` / upgrades. |
| `postcss` (`<=8.5.22`) | High | Transitive via `next@15.5.28` | **Build-only** — CSS processing during `next build`; not invoked on HTTP requests at runtime. | Fix requires breaking `next@16.5.3`. | Schedule Next.js 16 upgrade separately; build only trusted repository CSS. |

## Runtime Image Licence Verification

Checked against rebuilt Linux images (`omnigrc-api:v1.0.0`, `omnigrc-web:v1.0.0`):
- **`jszip`**: dual-licensed **MIT or GPL-3.0**. OMNiGRC elects the **MIT** licence option (see `node_modules/jszip/LICENSE.markdown`).
- **`@img/sharp-libvips-darwin-arm64`** (LGPL darwin optional dependency present in macOS developer `node_modules`): **absent** from both Linux Alpine runtime images (verified via image filesystem inspection in Closeout output).
- **Self-hosted fonts**: `@fontsource` WOFF2 packages (SIL OFL 1.1 / MIT) bundled into `apps/web` with zero runtime/build fetches to Google Fonts.
