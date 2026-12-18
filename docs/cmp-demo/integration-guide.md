# Consent Management Integration Guide

This guide covers safe integration with OMNiGRC Consent webhooks, enforcement checks, and acknowledgements.

## 1. Enforcement Check, `503` Fail-Closed Handling & Cache TTL Guidance

Call `POST /v1/consent/check` (with a `SECRET` key) before executing downstream processing:

- **Treat HTTP `503` (e.g., `SERVICE_UNAVAILABLE` after consent license grace expiry or CMP outage) strictly as `DENY` (`false`) for sensitive or consent-gated purposes.** Never fail open or interpret a `503` / network error as consent.
- **Cache TTL guidance**:
  - Limit positive (`allowed: true`) cache entries to **15–30 seconds** (`15_000–30_000` ms) for standard processing, or **`0` ms (uncached)** for high-risk transfers/marketing.
  - Evict cached entries **immediately** upon receiving `consent.withdrawn` or `consent.expired` webhooks instead of waiting for TTL expiry.
  - Do **not** cache `503` / transient errors as `allowed: true`, and fail closed immediately for `SENSITIVE_PURPOSES`.

```ts
const checkCache = new Map<string, { allowed: boolean; state: string; expiresAt: number }>();
const SENSITIVE_PURPOSES = new Set(['CLINICAL_RESEARCH', 'INSURER_SHARING', 'MARKETING_OUTREACH']);
const CACHE_TTL_MS = 15_000; // Recommended 15–30s maximum for standard purposes

export async function canProcess(subjectRef: string, purposeCode: string): Promise<boolean> {
  const key = `${subjectRef}:${purposeCode}`;
  const cached = checkCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.allowed;
  }

  try {
    const res = await fetch(`${CMP_API_URL}/v1/consent/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': CMP_SECRET_KEY },
      body: JSON.stringify({ subjectRef, purposeCode }),
      signal: AbortSignal.timeout(2500),
    });

    if (res.status === 503) {
      // License grace expired or CMP unavailable: treat 503 strictly as DENY for sensitive purposes
      checkCache.delete(key);
      if (SENSITIVE_PURPOSES.has(purposeCode)) return false;
      return false;
    }

    if (!res.ok) throw new Error(`CMP HTTP ${res.status}`);
    const json = await res.json();
    checkCache.set(key, {
      allowed: Boolean(json.allowed),
      state: json.state,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return Boolean(json.allowed);
  } catch {
    // Fail closed for sensitive or consent-gated purposes if CMP is unreachable
    if (SENSITIVE_PURPOSES.has(purposeCode)) return false;
    return false;
  }
}
```

## 2. Webhook Verification & Replay Protection

Every outbound webhook `POST` carries three headers and a minimal payload (zero personal data):

- `X-Consent-Event-Id`: Unique outbox event UUID (use as idempotency key)
- `X-Consent-Timestamp`: Unix epoch seconds when signed
- `X-Consent-Signature`: `v1=<hex(HMAC-SHA256(signingSecret, timestamp + "." + rawBody))>`

1. **Validate replay window**: parse `X-Consent-Timestamp` and reject requests older than 300 seconds (`Math.abs(nowSec - ts) > 300`).
2. **Verify signature**: compute `v1=` + HMAC-SHA256 over `${timestamp}.${rawBody}` and compare with `crypto.timingSafeEqual`.
3. **Replay & idempotency rules**:
   - Store `X-Consent-Event-Id` (`payload.eventId`) in your idempotency table with a unique index.
   - If the same `eventId` arrives again (due to retry backoff or manual operator replay from the Deliveries view), skip duplicate side effects and return `200 OK`; if your downstream action has not yet been acknowledged back to `/ack`, re-ensure acknowledgement is sent once.
   - Process per-subject events strictly in monotonic `subjectSeq` order when reconciling out-of-order replays.

## 3. Receipt vs. Applied Acknowledgement

Returning HTTP `2xx` from your webhook tells OMNiGRC only that the event was **RECEIVED** (`DELIVERED`), not that processing stopped.

After stopping processing or erasing downstream data (and evicting any local cache), call:

```http
POST /v1/consent/events/{eventId}/ack
X-API-Key: <cmp_sk_live_...>
Content-Type: application/json

{
  "status": "APPLIED",
  "reason": "Stopped downstream processing and cleared active job queue",
  "appliedAt": "2026-12-16T09:15:00.000Z"
}
```

- Webhook deliveries for the same subject stay strictly ordered (`seq N+1` is held until `seq N` is `ACKNOWLEDGED` or `DEAD_LETTERED`).
- Pull integrations poll `GET /v1/consent/changes?since=<cursor>&limit=50` with the same `SECRET` key and submit the same `/ack` call per applied event.
- Unacknowledged `consent.withdrawn` events trigger a Compliance Board task at `1x` SLA and open an escalated Risk at `2x` SLA.
