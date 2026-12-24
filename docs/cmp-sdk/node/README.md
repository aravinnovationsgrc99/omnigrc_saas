# OMNiGRC Consent Node.js Mini-Client (Node 24, zero dependencies)

```js
const { ConsentClient, verifyWebhookSignature } = require('./omnigrc-consent');

// 1. Verify webhook signature (rejects timestamps older than 5 minutes)
const checkSig = verifyWebhookSignature({
  secret: process.env.CMP_WEBHOOK_SECRET,
  timestamp: req.headers['x-consent-timestamp'],
  rawBody,
  signature: req.headers['x-consent-signature'],
});
if (!checkSig.ok) throw new Error(checkSig.reason);

// 2. Check consent with short cache; 503/network failures return allowed:false for sensitive purposes
const client = new ConsentClient({
  baseUrl: process.env.CMP_API_URL,
  secretKey: process.env.CMP_SECRET_KEY,
  cacheTtlMs: 30_000,
});
const decision = await client.check('SUBJ-1001', 'MARKETING', { sensitive: true });

// 3. Pull changes by cursor, execute requiredAction, & acknowledge APPLIED
const page = await client.pullChanges({ since: 0, limit: 50 });
for (const ev of page.changes) {
  if (ev.eventType === 'consent.withdrawn' || ev.eventType === 'consent.expired') {
    // ev.requiredAction: STOP_PROCESSING | ANONYMISE | DELETE | QUARANTINE | ARCHIVE
    await applyDownstreamAction(ev.subjectRef, ev.purposeCode, ev.requiredAction || 'STOP_PROCESSING');
  }
  await client.ack(ev.eventId, {
    status: 'APPLIED',
    reason: `Applied ${ev.requiredAction || 'STOP_PROCESSING'}`,
  });
}
```
