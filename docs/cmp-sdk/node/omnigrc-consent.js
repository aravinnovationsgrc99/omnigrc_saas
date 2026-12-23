'use strict';

const crypto = require('crypto');

function verifyWebhookSignature({ secret, timestamp, rawBody, signature, maxAgeSeconds = 300, nowSec }) {
  if (!secret || !timestamp || !signature) {
    return { ok: false, status: 401, reason: 'Missing secret, X-Consent-Timestamp, or X-Consent-Signature' };
  }
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) {
    return { ok: false, status: 400, reason: 'Invalid X-Consent-Timestamp' };
  }
  const current = typeof nowSec === 'number' ? nowSec : Math.floor(Date.now() / 1000);
  if (Math.abs(current - ts) > maxAgeSeconds) {
    return { ok: false, status: 400, reason: `Stale timestamp (${Math.abs(current - ts)}s > ${maxAgeSeconds}s)` };
  }
  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const expected =
    'v1=' +
    crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${bodyStr}`, 'utf8')
      .digest('hex');
  const a = Buffer.from(signature, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, reason: 'Invalid HMAC signature' };
  }
  return { ok: true };
}

class ConsentClient {
  constructor({ baseUrl, secretKey, cacheTtlMs = 30_000, timeoutMs = 5_000 }) {
    if (!baseUrl) throw new Error('baseUrl is required');
    if (!secretKey) throw new Error('secretKey is required');
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.secretKey = secretKey;
    this.cacheTtlMs = cacheTtlMs;
    this.timeoutMs = timeoutMs;
    this.cache = new Map();
  }

  _headers() {
    return {
      'Content-Type': 'application/json',
      'X-API-Key': this.secretKey,
    };
  }

  async _fetchJson(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, ok: res.ok, data };
    } finally {
      clearTimeout(timer);
    }
  }

  async check(subjectRef, purposeCode, { sensitive = true, guardianRef } = {}) {
    const cacheKey = `${subjectRef}::${purposeCode}::${guardianRef || ''}`;
    const cached = this.cache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return { ...cached.value, fromCache: true };
    }

    try {
      const res = await this._fetchJson(`${this.baseUrl}/v1/consent/check`, {
        method: 'POST',
        headers: this._headers(),
        body: JSON.stringify({
          subjectRef,
          purposeCode,
          ...(guardianRef ? { guardianRef } : {}),
        }),
      });
      if (res.status === 503 || !res.ok) {
        if (sensitive) {
          return {
            allowed: false,
            state: 'UNAVAILABLE',
            reason: res.status === 503 ? 'CMP_503_DENY' : `CMP_HTTP_${res.status}`,
            fromCache: false,
          };
        }
        throw new Error(`Consent check failed with HTTP ${res.status}`);
      }
      this.cache.set(cacheKey, { value: res.data, expiresAt: now + this.cacheTtlMs });
      return { ...res.data, fromCache: false };
    } catch (err) {
      if (sensitive) {
        return {
          allowed: false,
          state: 'UNAVAILABLE',
          reason: 'CMP_UNREACHABLE_DENY',
          error: err.message,
          fromCache: false,
        };
      }
      throw err;
    }
  }

  async ack(eventId, { status = 'APPLIED', reason, appliedAt, integrationId } = {}) {
    const res = await this._fetchJson(
      `${this.baseUrl}/v1/consent/events/${encodeURIComponent(eventId)}/ack`,
      {
        method: 'POST',
        headers: this._headers(),
        body: JSON.stringify({
          status,
          ...(reason ? { reason } : {}),
          ...(integrationId ? { integrationId } : {}),
          appliedAt: appliedAt || new Date().toISOString(),
        }),
      },
    );
    if (!res.ok) {
      throw new Error(`Ack failed (${res.status}): ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async pullChanges({ since = 0, limit = 50 } = {}) {
    const qs = new URLSearchParams({ since: String(since), limit: String(limit) });
    const res = await this._fetchJson(`${this.baseUrl}/v1/consent/changes?${qs.toString()}`, {
      method: 'GET',
      headers: { 'X-API-Key': this.secretKey },
    });
    if (!res.ok) {
      throw new Error(`Pull changes failed (${res.status}): ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }
}

module.exports = { ConsentClient, verifyWebhookSignature };
