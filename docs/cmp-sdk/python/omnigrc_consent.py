"""OMNiGRC Consent Management mini-client (Python 3 stdlib only)."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, Optional, Tuple


def verify_webhook_signature(
    secret: str,
    timestamp: str,
    raw_body: str | bytes,
    signature: str,
    max_age_seconds: int = 300,
    now_sec: Optional[float] = None,
) -> Tuple[bool, int, Optional[str]]:
    if not secret or not timestamp or not signature:
        return False, 401, "Missing secret, X-Consent-Timestamp, or X-Consent-Signature"
    try:
        ts = float(timestamp)
    except ValueError:
        return False, 400, "Invalid X-Consent-Timestamp"
    current = time.time() if now_sec is None else now_sec
    if abs(current - ts) > max_age_seconds:
        return False, 400, f"Stale timestamp ({int(abs(current - ts))}s > {max_age_seconds}s)"
    body_str = raw_body.decode("utf-8") if isinstance(raw_body, bytes) else str(raw_body)
    digest = hmac.new(
        secret.encode("utf-8"),
        f"{timestamp}.{body_str}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    expected = f"v1={digest}"
    if not hmac.compare_digest(signature, expected):
        return False, 401, "Invalid HMAC signature"
    return True, 200, None


class ConsentClient:
    def __init__(
        self,
        base_url: str,
        secret_key: str,
        cache_ttl_sec: float = 30.0,
        timeout_sec: float = 5.0,
    ) -> None:
        if not base_url:
            raise ValueError("base_url is required")
        if not secret_key:
            raise ValueError("secret_key is required")
        self.base_url = base_url.rstrip("/")
        self.secret_key = secret_key
        self.cache_ttl_sec = cache_ttl_sec
        self.timeout_sec = timeout_sec
        self._cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}

    def _request(
        self,
        method: str,
        path: str,
        payload: Optional[Dict[str, Any]] = None,
    ) -> Tuple[int, Dict[str, Any]]:
        url = f"{self.base_url}{path}"
        headers = {
            "X-API-Key": self.secret_key,
            "Accept": "application/json",
        }
        data = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
                raw = resp.read().decode("utf-8")
                return resp.status, json.loads(raw) if raw else {}
        except urllib.error.HTTPError as err:
            raw = err.read().decode("utf-8", errors="ignore")
            try:
                parsed = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                parsed = {"message": raw}
            return err.code, parsed

    def check(
        self,
        subject_ref: str,
        purpose_code: str,
        sensitive: bool = True,
        guardian_ref: Optional[str] = None,
    ) -> Dict[str, Any]:
        cache_key = f"{subject_ref}::{purpose_code}::{guardian_ref or ''}"
        now = time.time()
        cached = self._cache.get(cache_key)
        if cached and cached[0] > now:
            return {**cached[1], "fromCache": True}

        body: Dict[str, Any] = {"subjectRef": subject_ref, "purposeCode": purpose_code}
        if guardian_ref:
            body["guardianRef"] = guardian_ref
        try:
            status, data = self._request("POST", "/v1/consent/check", body)
        except Exception as err:
            if sensitive:
                return {
                    "allowed": False,
                    "state": "UNAVAILABLE",
                    "reason": "CMP_UNREACHABLE_DENY",
                    "error": str(err),
                    "fromCache": False,
                }
            raise

        if status == 503 or status < 200 or status >= 300:
            if sensitive:
                return {
                    "allowed": False,
                    "state": "UNAVAILABLE",
                    "reason": "CMP_503_DENY" if status == 503 else f"CMP_HTTP_{status}",
                    "fromCache": False,
                }
            raise RuntimeError(f"Consent check failed with HTTP {status}: {data}")

        self._cache[cache_key] = (now + self.cache_ttl_sec, data)
        return {**data, "fromCache": False}

    def ack(
        self,
        event_id: str,
        status: str = "APPLIED",
        reason: Optional[str] = None,
        applied_at: Optional[str] = None,
        integration_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "status": status,
            "appliedAt": applied_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }
        if reason:
            payload["reason"] = reason
        if integration_id:
            payload["integrationId"] = integration_id
        http_status, data = self._request(
            "POST",
            f"/v1/consent/events/{urllib.parse.quote(event_id, safe='')}/ack",
            payload,
        )
        if http_status < 200 or http_status >= 300:
            raise RuntimeError(f"Ack failed ({http_status}): {data}")
        return data

    def pull_changes(self, since: int = 0, limit: int = 50) -> Dict[str, Any]:
        qs = urllib.parse.urlencode({"since": since, "limit": limit})
        http_status, data = self._request("GET", f"/v1/consent/changes?{qs}")
        if http_status < 200 or http_status >= 300:
            raise RuntimeError(f"Pull changes failed ({http_status}): {data}")
        return data
