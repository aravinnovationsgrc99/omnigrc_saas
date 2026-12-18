const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.HOSPITAL_PORT || 4200);
const BIND_HOST = process.env.HOSPITAL_BIND_HOST || '127.0.0.1';
const CMP_API_URL = (process.env.CMP_API_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const CMP_SECRET_KEY = process.env.CMP_SECRET_KEY || '';
const CMP_WEBHOOK_SECRET = process.env.CMP_WEBHOOK_SECRET || '';
const CMP_INTEGRATION_ID = process.env.CMP_INTEGRATION_ID || '';

const processedEventIds = new Set();
const stoppedProcessing = new Map();
const eventLog = [];

function verifySignature(secret, timestamp, rawBody, signatureHeader, maxAgeSeconds = 300) {
  if (!timestamp || !signatureHeader) {
    return { ok: false, status: 401, reason: 'Missing X-Consent-Timestamp or X-Consent-Signature' };
  }
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) {
    return { ok: false, status: 400, reason: 'Invalid X-Consent-Timestamp' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > maxAgeSeconds) {
    return { ok: false, status: 400, reason: `Stale timestamp (${Math.abs(nowSec - ts)}s > ${maxAgeSeconds}s)` };
  }
  const expected =
    'v1=' +
    crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`, 'utf8')
      .digest('hex');
  const a = Buffer.from(signatureHeader, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, reason: 'Invalid HMAC signature' };
  }
  return { ok: true };
}

async function sendAcknowledgement(event) {
  if (!CMP_SECRET_KEY) return null;
  const ackUrl = `${CMP_API_URL}/v1/consent/events/${encodeURIComponent(event.eventId)}/ack`;
  const r = await fetch(ackUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': CMP_SECRET_KEY,
    },
    body: JSON.stringify({
      ...(CMP_INTEGRATION_ID ? { integrationId: CMP_INTEGRATION_ID } : {}),
      status: 'APPLIED',
      reason:
        event.eventType === 'consent.withdrawn'
          ? `Stopped processing ${event.purposeCode} for ${event.subjectRef}`
          : `Processed ${event.eventType}`,
      appliedAt: new Date().toISOString(),
    }),
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, body: json };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        ok: true,
        processedCount: processedEventIds.size,
        stoppedProcessing: Array.from(stoppedProcessing.entries()).map(([k, v]) => ({ key: k, ...v })),
        events: eventLog,
      }),
    );
  }

  if (req.method === 'POST' && url.pathname === '/webhook/consent') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const timestamp = req.headers['x-consent-timestamp'];
      const signature = req.headers['x-consent-signature'];
      const eventIdHeader = req.headers['x-consent-event-id'];

      const check = verifySignature(
        CMP_WEBHOOK_SECRET,
        Array.isArray(timestamp) ? timestamp[0] : timestamp,
        rawBody,
        Array.isArray(signature) ? signature[0] : signature,
        300,
      );
      if (!check.ok) {
        console.warn(`[HospitalWebhook] Rejected webhook: ${check.reason}`);
        res.writeHead(check.status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: check.reason }));
      }

      let payload;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      }

      const eventId = eventIdHeader || payload.eventId;
      if (processedEventIds.has(eventId)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ received: true, deduplicated: true, eventId }));
      }
      processedEventIds.add(eventId);

      if (payload.eventType === 'consent.withdrawn') {
        console.log(
          `Hospital system: stopped processing ${payload.purposeCode} for subject ${payload.subjectRef}`,
        );
        stoppedProcessing.set(`${payload.subjectRef}:${payload.purposeCode}`, {
          eventId,
          stoppedAt: new Date().toISOString(),
        });
      } else {
        console.log(
          `Hospital system: received ${payload.eventType} (${payload.purposeCode || 'NOTICE'}) for ${payload.subjectRef || 'ORG'}`,
        );
      }

      // 2xx HTTP response acknowledges RECEIPT only; APPLIED ack happens asynchronously
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ received: true, eventId }));

      if (!payload.test) {
        sendAcknowledgement({ ...payload, eventId })
          .then((ackRes) => {
            eventLog.push({ eventId, eventType: payload.eventType, subjectRef: payload.subjectRef, ackRes });
          })
          .catch((err) => {
            eventLog.push({ eventId, eventType: payload.eventType, subjectRef: payload.subjectRef, ackError: err.message });
          });
      }
    });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, BIND_HOST, () => {
  console.log(`Mock hospital system listening on http://${BIND_HOST}:${PORT}`);
});
