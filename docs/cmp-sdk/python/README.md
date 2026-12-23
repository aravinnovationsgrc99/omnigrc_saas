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
if page["changes"]:
    client.ack(page["changes"][0]["eventId"], status="APPLIED", reason="Updated downstream")
```
