# OMNiGRC Consent Python Mini-Client (stdlib only)

```python
from omnigrc_consent import ConsentClient, verify_webhook_signature

ok, status, reason = verify_webhook_signature(
    secret=webhook_secret,
    timestamp=headers["x-consent-timestamp"],
    raw_body=raw_body,
    signature=headers["x-consent-signature"],
)
if not ok:
    raise RuntimeError(reason)

client = ConsentClient(base_url="http://127.0.0.1:3001", secret_key=secret_key, cache_ttl_sec=30)
decision = client.check("SUBJ-1001", "MARKETING", sensitive=True)
page = client.pull_changes(since=0, limit=50)
for ev in page["changes"]:
    if ev.get("eventType") in ("consent.withdrawn", "consent.expired"):
        # requiredAction: STOP_PROCESSING | ANONYMISE | DELETE | QUARANTINE | ARCHIVE
        required_action = ev.get("requiredAction") or "STOP_PROCESSING"
        apply_downstream_action(ev.get("subjectRef"), ev.get("purposeCode"), required_action)
    client.ack(ev["eventId"], status="APPLIED", reason=f"Applied {ev.get('requiredAction') or 'STOP_PROCESSING'}")
```
