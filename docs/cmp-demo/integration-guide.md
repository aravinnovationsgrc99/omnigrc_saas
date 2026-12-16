# Consent Management Integration Guide

This guide covers safe integration with OMNiGRC Consent webhooks, enforcement checks, and acknowledgements.

## 1. Enforcement Check Caching & Fail-Closed Sensitive Purposes

Call `POST /v1/consent/check` (with a `SECRET` key) before executing downstream processing:

```ts
const checkCache = new Map<string, { allowed: boolean; state: string; expiresAt: number }>();
const SENSITIVE_PURPOSES = new Set(['CLINICAL_RESEARCH', 'INSURER_SHARING', 'MARKETING_OUTREACH']);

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
    if (!res.ok) throw new Error(`CMP HTTP ${res.status}`);
    const json = await res.json();
    // Cache allowed/denied decisions briefly (e.g. 15–30s); invalidate immediately on webhook delivery
    checkCache.set(key, {
      allowed: Boolean(json.allowed),
      state: json.state,
      expiresAt: Date.now() + 15_000,
    });
    return Boolean(json.allowed);
  } catch {
    // Fail closed for sensitive or consent-gated purposes if CMP is unreachable
    if (SENSITIVE_PURPOSES.has(purposeCode)) return false;
    return false;
  }
}
```

Wait for webhook events (`consent.withdrawn`, `consent.expired`) to evict `checkCache.delete(`${subjectRef}:${purposeCode}`)` immediately instead of waiting for TTL expiry.

## 2. Webhook Verification & Replay Protection

Every outbound webhook `POST` carries three headers and a minimal payload (zero personal data):

- `X-Consent-Event-Id`: Unique outbox event UUID (use as idempotency key)
- `X-Consent-Timestamp`: Unix epoch seconds when signed
- `X-Consent-Signature`: `v1=<hex(HMAC-SHA256(signingSecret, timestamp + "." + rawBody))>`

1. **Validate replay window**: parse `X-Consent-Timestamp` and reject requests older than 300 seconds (`Math.abs(nowSec - ts) > 300`).
2. **Verify signature**: compute `v1=` + HMAC-SHA256 over `${timestamp}.${rawBody}` and compare with `crypto.timingSafeEqual`.
3. **Deduplicate**: store `X-Consent-Event-Id` (`payload.eventId`) in your idempotency table; return `200 OK` immediately on duplicate delivery.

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
