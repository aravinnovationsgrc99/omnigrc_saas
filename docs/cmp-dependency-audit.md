# OMNiGRC CMP — Dependency Security Audit (`npm audit --omit=dev`)

Date: 2026-12-25 (Node 24)

## Summary

| Run | Critical | High | Moderate | Low | Total |
| --- | --- | --- | --- | --- | --- |
| Before `npm audit fix --omit=dev` | 4 | 14 | 20 | 3 | 41 |
| After `npm audit fix --omit=dev` (non-breaking only) | 2 | 12 | 18 | 3 | 35 |

Non-breaking fixes resolved **2 critical** (`cross-spawn`, `proxy-addr`) and **2 high** (`brace-expansion`, `source-map-js`) advisories, plus 2 moderate advisories, without breaking major version bumps (`--force` was **not** used).

## Remaining Critical & High Advisories (14)

| Package | Severity | Range | Affected Path | Advisory ID(s) | Reachability | Fix Version / Remediation Plan |
| --- | --- | --- | --- | --- | --- | --- |
| `passport-saml` | CRITICAL | `*` | `node_modules/passport-saml` (direct in `apps/api`) | `GHSA-4mxg-3p6v-xgq3` (plus transitive `@xmldom/xmldom`, `xml-crypto`, `xml-encryption`, `xml2js`) | **Unreachable** — registered only as `SamlStrategyStub` (`apps/api/src/auth/sso/saml.strategy.ts`) with no controller route mounted. Active SSO uses OIDC. | `fixAvailable: false` (deprecated). Remove `passport-saml` and `SamlStrategyStub`, or migrate to `@node-saml/passport-saml` when SAML SSO is scheduled. |
| `tar` | CRITICAL | `<=8.0.1` | `node_modules/tar` (via `bcrypt@5.1.1` → `@mapbox/node-pre-gyp@1.0.11`, which requires `tar@"^6.1.11"`) | `GHSA-34x7-hfp2-rc4v`, `GHSA-8qq5-rm4j-mr97`, `GHSA-83g3-92jg-28cx`, `GHSA-qffp-2rhf-9h96`, `GHSA-9ppj-qmqm-q256`, `GHSA-r6q2-hw4h-h46w`, `GHSA-vmf3-w455-68vh`, `GHSA-w8wr-v893-vjvp`, `GHSA-23hp-3jrh-7fpw`, `GHSA-8x88-c5mf-7j5w`, `GHSA-gvwx-54wh-qm9j`, `GHSA-r292-9mhp-454m`, `GHSA-mhqm-9wj8-w7r4`, `GHSA-hqgx-p3r3-2cfg`, `GHSA-gvrf-jx37-rjv5`, `GHSA-wpwg-r92p-fjjh`, `GHSA-qv2w-fc3h-pm27`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-ffhw-4r4q-5cwv`, `GHSA-7c32-79xj-j3jp`, `GHSA-xm6h-2993-3ch9`, `GHSA-9hmx-4f52-v64x`, `GHSA-5qxq-cgm8-6j7r`, `GHSA-343g-5v7x-x325`, `GHSA-9239-v992-p74f` | **Build-only** — invoked only when fetching/extracting prebuilt native `bcrypt` binary during `npm ci`. Not called by any OMNiGRC runtime path. | npm reports `fixAvailable: true` only via parent lockfile override; `@mapbox/node-pre-gyp@1.0.11` pins `tar@"^6.1.11"`, so no non-breaking in-range fix resolves `<=8.0.1`. Plan: migrate password hashing to `bcrypt@6` or `argon2` (already installed). |
| `@mapbox/node-pre-gyp` | HIGH | `<=1.0.11` | `node_modules/@mapbox/node-pre-gyp` (via `bcrypt@5.1.1`) | Transitive via `tar` | **Build-only** — native binary fetcher during `npm ci` only. | Same as `tar`: migrate off `bcrypt@5.x` to `argon2` / `bcrypt@6`. |
| `@xmldom/xmldom` | HIGH | `<=0.8.14` | `node_modules/@xmldom/xmldom` (via `passport-saml@3.2.4` → `xml-crypto@2.1.6`, `xml-encryption@2.0.0`; `mammoth@1.13.0` uses `0.8.15`, above range) | `GHSA-wh4c-j3r5-mjhp`, `GHSA-2v35-w6hq-6mfw`, `GHSA-f6ww-3ggp-fr8h`, `GHSA-x6wf-f3px-wcqx`, `GHSA-j759-j44w-7fr8`, `GHSA-6gmq-8vp8-gcm6`, `GHSA-w2rr-34g9-rvrj`, `GHSA-4w3w-2rp5-g8jm`, `GHSA-c7q8-3ch8-vqpv`, `GHSA-27p8-2357-5qqv`, `GHSA-6h8r-xr42-gp59`, `GHSA-8344-3jmq-59r6`, `GHSA-x4fp-j954-r2f4`, `GHSA-965w-775f-mr7g`, `GHSA-93r5-fhx6-vmg9` | **Unreachable** — only reachable through unused `SamlStrategyStub`. | `fixAvailable: false` on `passport-saml@3.2.4`. Cleared when `passport-saml` is removed or replaced. |
| `@nestjs/platform-express` | HIGH | `<=11.1.14` | `node_modules/@nestjs/platform-express` (direct in `apps/api`) | Transitive via `@nestjs/core`, `body-parser`, `multer` | **Runtime** — Express HTTP adapter. | Major upgrade to `@nestjs/platform-express@12.7.6`. Mitigated meanwhile via Nginx body-size limits and rate limiting. |
| `body-parser` | HIGH | `<=1.20.8` | `node_modules/body-parser` (via `@nestjs/platform-express`) | `GHSA-v422-hmwv-36x6`, `GHSA-27r3-jxmh-p828` | **Runtime** — HTTP JSON/urlencoded body parsing. | Major upgrade tied to `@nestjs/platform-express@12.7.6`. Mitigated at reverse proxy (Nginx `client_max_body_size`). |
| `multer` | HIGH | `<=2.4.0` | `node_modules/multer` (via `@nestjs/platform-express`) | `GHSA-xf7r-hgr6-v32p`, `GHSA-v52c-386h-88mc`, `GHSA-5528-5vmv-3xc2`, `GHSA-72gw-mp4g-v24j`, `GHSA-3p4h-7m6x-2hcm`, `GHSA-wc9g-mqfw-jrwm`, `GHSA-qvfw-j98x-7q72`, `GHSA-535w-7cp7-47q4`, `GHSA-q7qp-rjg7-q26m` | **Runtime** — multipart uploads (evidence & consent logos). | Major upgrade tied to `@nestjs/platform-express@12.7.6`. Mitigated by auth, upload size/MIME checks, and ClamAV scanning (`ENABLE_MALWARE_SCANNER=true`; fail-closed `PENDING_SCAN` when disabled). |
| `exceljs` | HIGH | `>=1.8.0` | `node_modules/exceljs` (direct in `apps/api`) | Transitive via `unzipper`, `uuid` | **Runtime** — XLSX export/import (`vendor-import`, `control-import`, `document-extraction`, `excel-export`). | npm suggests breaking downgrade to `exceljs@3.4.0`. Keep `4.4.0` with authenticated size-limited uploads and ClamAV scanning; evaluate replacement during major refresh. |
| `unzipper` | HIGH | `<=0.12.4` | `node_modules/unzipper` (via `exceljs@4.4.0`) | `GHSA-2756-j7rr-9464` | **Runtime** — XLSX archive parsing inside `exceljs`. | Same as `exceljs` (`exceljs@3.4.0` downgrade is breaking). OMNiGRC does not extract zip entries to attacker-controlled filesystem paths. |
| `@nestjs/cli` | HIGH | `2.0.0-rc.1 - 11.0.16` | `node_modules/@nestjs/cli` (direct in `apps/api`) | Transitive via `@angular-devkit/*`, `@nestjs/schematics`, `glob`, `inquirer`, `webpack` | **Build-only** — CLI build tool; never executed at runtime in `omnigrc-api`. | Move `@nestjs/cli` to `devDependencies` and upgrade to `@nestjs/cli@12.1.0`. |
| `glob` | HIGH | `9.0.0 - 13.0.7` | `node_modules/glob` (via `@nestjs/cli`) | `GHSA-5j98-mcp5-4vw2`, `GHSA-3g3m-2fjr-6pw4`, transitive `minimatch` | **Build-only**. | Tied to `@nestjs/cli@12.1.0`. |
| `picomatch` | HIGH | `4.0.0 - 4.0.3` | `node_modules/picomatch` (via `@nestjs/cli` → `@angular-devkit/core`) | `GHSA-3v7f-55p6-f55p`, `GHSA-c2c7-rcm5-vvqj` | **Build-only**. | Tied to `@nestjs/cli@12.1.0`. |
| `tmp` | HIGH | `<=0.2.5` | `node_modules/tmp` (via `@nestjs/cli` → `external-editor` → `inquirer`) | `GHSA-52f5-9888-hmc6`, `GHSA-ph9p-34f9-6g65` | **Build-only**. | Tied to `@nestjs/cli@12.1.0`. |
| `postcss` | HIGH | `<=8.5.22` | `node_modules/next/node_modules/postcss` (via `next@15.5.28`) | `GHSA-qx2v-qp2m-jg93`, `GHSA-6g55-p6wh-862q`, `GHSA-fxqj-rqcc-2cmp`, `GHSA-r28c-9q8g-f849` | **Build-only** — CSS build pipeline; not invoked on runtime HTTP requests. | Tied to `next@16.5.3` (breaking). Builds only trusted repository CSS. |

## Runtime Image Licence Verification

Checked against rebuilt Linux images (`omnigrc-api:v1.0.0`, `omnigrc-web:v1.0.0`):
- **`jszip`**: dual-licensed **MIT or GPL-3.0**. OMNiGRC elects the **MIT** licence option (`node_modules/jszip/LICENSE.markdown`).
- **`@img/sharp-libvips-darwin-arm64`** (LGPL darwin optional dependency present in macOS developer `node_modules`): **absent** from both Linux Alpine runtime images.
- **Self-hosted fonts**: `@fontsource` WOFF2 packages (SIL OFL 1.1 / MIT) bundled into `apps/web` with zero network fetches to Google Fonts at build or runtime.
