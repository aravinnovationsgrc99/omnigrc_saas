# OMNiGRC Consent Management — Mobile Guide (WebView & Deep Links)

> **No Native SDK**: OMNiGRC does not ship native iOS (Swift/Objective-C) or Android (Kotlin/Java) consent SDKs. Mobile apps integrate via the hosted preference centre inside a system browser view (`SFSafariViewController` / Chrome Custom Tabs), an allowlisted `WebView`, or deep links.

## Architecture (Recommended)

1. **Client backend mints a short-lived `subjectToken`** using the tenant `SECRET` API key (`POST /v1/consent/subject-token` with `scope: "PREFERENCES"`).
   - **Never embed a `SECRET` API key (`cmp_sk_live_...`) inside a mobile binary.**
2. **Mobile app opens the hosted preference centre**:
   ```text
   https://<your-cmp-host>/consent/preferences?token=<subjectToken>&lang=hi
   ```
   - Prefer `SFSafariViewController` (iOS) or Chrome Custom Tabs (Android) for strongest isolation.
   - If using an embedded `WebView`, restrict navigation to your exact CMP origin over HTTPS only, disable arbitrary JS bridges, and keep cookies scoped strictly to the origin.
3. **Deep Links / Universal Links / App Links**:
   - Configure your mobile app to intercept your own post-save callback route if needed, or let users return via the browser close control.
   - If distributing links out-of-band (SMS, email, WhatsApp via **your own** provider — OMNiGRC sends none), use HTTPS Universal Links / App Links that open the hosted preference URL with the signed token.
   - Keep link lifetimes short (default `30` days; configurable up to `365` days in Consent Settings, though `> 30` days carries a UI warning due to forwarding/leakage risk).

## Runtime Rules

- **Offline / `503` Handling**: If your app or backend receives `503 SERVICE_UNAVAILABLE` or cannot reach the CMP, treat sensitive purposes as **DENY** (`allowed: false`).
- **Branding & Zero External Requests**: Tenant branding (logo data URI, primary colour, contact/grievance text, footer links) is served directly inside the preference-centre payload with zero external CDN requests, so CSP policies inside `WebView` can restrict `img-src 'self' data:` and `connect-src 'self'`.
- **Revoked or Expired Tokens**: The preference centre shows an explicit error when a token expires or is revoked (`401`). Fetch a fresh `subjectToken` from your backend and reopen the view.
- **Rate Limits**: Public preference routes enforce per-IP (`60/min` default) and per-token (`30/min` default) rate limits with `429` + `Retry-After`. Respect `Retry-After` before retrying.
- **Keyboard & Accessibility**: The preference centre provides ARIA roles/labels, visible focus indicators, and clean contrast validation (`>= 4.5:1` WCAG AA against white on the configured primary colour).
