"""Player identity: a signed per-tab session token.

Each browser tab is its own player. On join the lobby issues a token
(``<code>:<player id>`` + HMAC); the tab keeps it in sessionStorage and presents
it as ``?token=`` when it reconnects, so a dropped socket or a page refresh
rejoins as the same player with the same score. A new tab has no token and is
asked for a name. The secret is shared by every pod (it also signs lobby claims).
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets




def load_secret() -> bytes:
    s = os.environ.get("SPEEDDRAW_SECRET")
    if s:
        return s.encode()
    # Dev fallback: tokens stop validating when the process restarts. In a
    # cluster every pod must share SPEEDDRAW_SECRET or lobby claims fail.
    return secrets.token_bytes(32)


class Identity:
    def __init__(self, secret: bytes) -> None:
        self.secret = secret

    def sign(self, value: str) -> str:
        mac = hmac.new(self.secret, value.encode(), hashlib.sha256).hexdigest()[:32]
        return f"{value}.{mac}"

    def verify(self, token: str | None) -> str | None:
        if not token or "." not in token:
            return None
        value, _, _ = token.rpartition(".")
        if hmac.compare_digest(self.sign(value), token):
            return value
        return None

    def claim_token(self, code: str) -> str:
        """Shared-secret token the lobby manager presents when claiming a pod."""
        return self.sign(f"claim:{code}").rpartition(".")[2]

    def session_token(self, code: str, pid: str) -> str:
        """Per-tab credential: binds a player ID to one lobby."""
        return self.sign(f"{code}:{pid}")

    def verify_session(self, code: str, token: str | None) -> str | None:
        value = self.verify(token)
        if value is None:
            return None
        tcode, _, pid = value.partition(":")
        return pid if tcode == code and pid else None
