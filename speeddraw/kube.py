"""Minimal async Kubernetes API client: just the calls the router and manager need.

Uses the in-cluster service account. Kept dependency-free (aiohttp only) so the
lobby image stays small; ``Kube`` is a Protocol so tests can swap in a fake.
"""

from __future__ import annotations

import json
import os
import ssl
from pathlib import Path
from typing import Any, Protocol

import aiohttp

SA_DIR = Path("/var/run/secrets/kubernetes.io/serviceaccount")
# Labels from the GDD: pods carry app=speeddraw-lobby plus state=standby|active and lobby=<code>.
LOBBY_APP_LABEL = "app=speeddraw-lobby"


class Conflict(Exception):
    """Optimistic-concurrency failure (HTTP 409/422 on a JSON-patch test op)."""


class NotFound(Exception):
    pass


class Kube(Protocol):
    async def list_pods(self, selector: str) -> list[dict]: ...
    async def patch_pod(self, name: str, ops: list[dict]) -> dict: ...
    async def create_pod(self, body: dict) -> dict: ...
    async def delete_pod(self, name: str) -> None: ...
    async def get_replicaset(self, name: str) -> dict: ...
    async def scale_replicaset(self, name: str, replicas: int) -> None: ...


class KubeClient:
    def __init__(self, namespace: str | None = None, base_url: str | None = None,
                 token: str | None = None, ca_file: str | None = None) -> None:
        host = os.environ.get("KUBERNETES_SERVICE_HOST")
        port = os.environ.get("KUBERNETES_SERVICE_PORT", "443")
        self.base = base_url or (f"https://{host}:{port}" if host else "https://kubernetes.default.svc")
        self._token_file = SA_DIR / "token"
        self._token = token
        self.namespace = namespace or os.environ.get("POD_NAMESPACE") or _read(SA_DIR / "namespace") or "default"
        ca = ca_file or (str(SA_DIR / "ca.crt") if (SA_DIR / "ca.crt").exists() else None)
        self._ssl = ssl.create_default_context(cafile=ca) if ca else None
        self._session: aiohttp.ClientSession | None = None

    def _headers(self, content_type: str | None = None) -> dict[str, str]:
        # Bound service-account tokens rotate; re-read the file on every call.
        token = self._token or _read(self._token_file) or ""
        h = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
        if content_type:
            h["Content-Type"] = content_type
        return h

    async def _req(self, method: str, path: str, body: Any = None,
                   content_type: str = "application/json", params: dict | None = None) -> Any:
        if self._session is None:
            self._session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10))
        data = json.dumps(body) if body is not None else None
        async with self._session.request(method, self.base + path, data=data, params=params,
                                         headers=self._headers(content_type if data else None),
                                         ssl=self._ssl if self._ssl is not None else True) as r:
            text = await r.text()
            if r.status == 404:
                raise NotFound(path)
            if r.status in (409, 422):
                raise Conflict(text)
            if r.status >= 400:
                raise RuntimeError(f"{method} {path}: {r.status} {text[:300]}")
            return json.loads(text) if text else None

    def _ns(self, kind: str, name: str = "", group: str = "") -> str:
        prefix = f"/apis/{group}" if group else "/api/v1"
        return f"{prefix}/namespaces/{self.namespace}/{kind}" + (f"/{name}" if name else "")

    async def list_pods(self, selector: str) -> list[dict]:
        out = await self._req("GET", self._ns("pods"), params={"labelSelector": selector})
        return out.get("items", [])

    async def patch_pod(self, name: str, ops: list[dict]) -> dict:
        return await self._req("PATCH", self._ns("pods", name), ops,
                               content_type="application/json-patch+json")

    async def create_pod(self, body: dict) -> dict:
        return await self._req("POST", self._ns("pods"), body)

    async def delete_pod(self, name: str) -> None:
        try:
            await self._req("DELETE", self._ns("pods", name), {"gracePeriodSeconds": 5})
        except NotFound:
            pass

    async def get_replicaset(self, name: str) -> dict:
        return await self._req("GET", self._ns("replicasets", name, group="apps/v1"))

    async def scale_replicaset(self, name: str, replicas: int) -> None:
        await self._req("PATCH", self._ns("replicasets", name, group="apps/v1"),
                        {"spec": {"replicas": replicas}},
                        content_type="application/merge-patch+json")

    async def close(self) -> None:
        if self._session is not None:
            await self._session.close()


def _read(p: Path) -> str | None:
    try:
        return p.read_text().strip()
    except OSError:
        return None


# --- Pod helpers shared by router and manager -------------------------------------

def pod_ready(pod: dict) -> bool:
    st = pod.get("status", {})
    if st.get("phase") != "Running" or pod.get("metadata", {}).get("deletionTimestamp"):
        return False
    return any(c.get("type") == "Ready" and c.get("status") == "True"
               for c in st.get("conditions", []))


def pod_restarts(pod: dict) -> int:
    return sum(c.get("restartCount", 0)
               for c in pod.get("status", {}).get("containerStatuses", []))


def label_path(key: str) -> str:
    """JSON-pointer path for a label key (escapes '/' and '~')."""
    return "/metadata/labels/" + key.replace("~", "~0").replace("/", "~1")
