"""Lobby manager: claims standby pods for new lobbies, keeps the pool sized, reaps
finished lobbies. The Kubernetes API is its only datastore.

Claiming (GDD "Standby pool and claiming"):
  1. A ReplicaSet keeps N ready pods labelled state=standby.
  2. Create lobby: relabel one to state=active,lobby=<code>. The JSON-patch
     ``test`` op makes the relabel atomic, so two manager replicas can never
     claim the same pod. Leaving the ReplicaSet selector makes it start a
     replacement, so the pool refills itself.
  3. Tell the pod its code (POST /_claim, authenticated with the shared secret).
  4. Pool empty: create a pod on demand from the ReplicaSet's template with
     LOBBY_CODE set; the client shows "Preparing lobby" until it is ready.

Reaping: a lobby pod's process exits when its game ends or it sits empty.
A bare on-demand pod uses restartPolicy Never and goes to Succeeded. A claimed
ReplicaSet pod must keep restartPolicy Always (a ReplicaSet requirement), so its
container restarts; the manager treats any restart of an active pod as "done"
and deletes it. Pods are never reused.
"""

from __future__ import annotations

import argparse
import asyncio
import copy
import logging
import math
import os
import random
import time

import aiohttp
from aiohttp import web

from .identity import Identity, load_secret
from .kube import (LOBBY_APP_LABEL, Conflict, Kube, KubeClient, NotFound, pod_ready,
                   pod_restarts)
from .server import new_code

log = logging.getLogger("speeddraw.manager")

STANDBY = f"{LOBBY_APP_LABEL},state=standby"
ACTIVE = f"{LOBBY_APP_LABEL},state=active"


class Manager:
    def __init__(self, kube: Kube, identity: Identity, replicaset: str,
                 pod_port: int = 8080, pool_min: int = 2, pool_max: int = 20,
                 pool_lead_minutes: float = 2.0, not_ready_timeout: float = 300.0,
                 http: aiohttp.ClientSession | None = None, claim_url=None) -> None:
        self.kube = kube
        self.identity = identity
        self.replicaset = replicaset
        self.pod_port = pod_port
        self.pool_min = pool_min
        self.pool_max = pool_max
        self.pool_lead_minutes = pool_lead_minutes
        self.not_ready_timeout = not_ready_timeout
        self._http = http
        self._claim_url = claim_url or (lambda pod: f"http://{pod['status']['podIP']}:{self.pod_port}/_claim")
        self.claims: list[float] = []  # monotonic times of recent lobby creations
        self._lock = asyncio.Lock()
        self._last_replicas: int | None = None

    @property
    def http(self) -> aiohttp.ClientSession:
        if self._http is None:
            self._http = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=5))
        return self._http

    # --- Create lobby ------------------------------------------------------------

    async def create_lobby(self) -> dict:
        self.claims.append(time.monotonic())
        active = await self.kube.list_pods(ACTIVE)
        taken = {p["metadata"].get("labels", {}).get("lobby") for p in active}
        code = new_code({c for c in taken if c})

        standby = [p for p in await self.kube.list_pods(STANDBY) if pod_ready(p)]
        random.shuffle(standby)  # spread concurrent managers across the pool
        for pod in standby:
            name = pod["metadata"]["name"]
            try:
                await self.kube.patch_pod(name, [
                    {"op": "test", "path": "/metadata/labels/state", "value": "standby"},
                    {"op": "replace", "path": "/metadata/labels/state", "value": "active"},
                    {"op": "add", "path": "/metadata/labels/lobby", "value": code},
                ])
            except (Conflict, NotFound):
                continue  # someone else claimed it, or it vanished
            if await self._tell_pod(pod, code):
                log.info("lobby %s claimed standby pod %s", code, name)
                return {"code": code, "status": "ready", "pod": name}
            log.warning("pod %s refused claim for %s; deleting it", name, code)
            await self.kube.delete_pod(name)

        name = await self._create_on_demand(code)
        log.info("lobby %s: pool empty, created pod %s on demand", code, name)
        return {"code": code, "status": "preparing", "pod": name}

    async def _tell_pod(self, pod: dict, code: str) -> bool:
        try:
            async with self.http.post(self._claim_url(pod), json={"code": code},
                                      headers={"X-Claim-Token": self.identity.claim_token(code)}) as r:
                return r.status == 200
        except (aiohttp.ClientError, asyncio.TimeoutError, KeyError):
            return False

    async def _create_on_demand(self, code: str) -> str:
        rs = await self.kube.get_replicaset(self.replicaset)
        tmpl = copy.deepcopy(rs["spec"]["template"])
        meta = tmpl.setdefault("metadata", {})
        meta["generateName"] = f"speeddraw-lobby-{code.lower()}-"
        labels = meta.setdefault("labels", {})
        labels.update({"app": "speeddraw-lobby", "state": "active", "lobby": code})
        spec = tmpl["spec"]
        spec["restartPolicy"] = "Never"  # allowed for a bare pod, unlike in the ReplicaSet
        for c in spec["containers"]:
            env = [e for e in c.get("env", []) if e.get("name") != "LOBBY_CODE"]
            env.append({"name": "LOBBY_CODE", "value": code})
            c["env"] = env
        body = {"apiVersion": "v1", "kind": "Pod", "metadata": meta, "spec": spec}
        pod = await self.kube.create_pod(body)
        return pod["metadata"]["name"]

    # --- Reaper and pool sizing --------------------------------------------------

    async def reap_once(self) -> list[str]:
        reaped = []
        for pod in await self.kube.list_pods(ACTIVE):
            meta, st = pod["metadata"], pod.get("status", {})
            if meta.get("deletionTimestamp"):
                continue
            done = st.get("phase") in ("Succeeded", "Failed") or pod_restarts(pod) > 0
            if not done and not pod_ready(pod):
                age = _age_seconds(meta.get("creationTimestamp"))
                done = age is not None and age > self.not_ready_timeout
            if done:
                await self.kube.delete_pod(meta["name"])
                reaped.append(meta["name"])
                log.info("reaped lobby %s (pod %s)", meta.get("labels", {}).get("lobby"), meta["name"])
        return reaped

    def desired_pool(self, now: float | None = None) -> int:
        """Fixed minimum, raised by claim rate: keep `lead` minutes of claims warm."""
        now = time.monotonic() if now is None else now
        window = 300.0
        self.claims = [t for t in self.claims if now - t < window]
        per_minute = len(self.claims) / (window / 60)
        want = math.ceil(per_minute * self.pool_lead_minutes)
        return max(self.pool_min, min(self.pool_max, want))

    async def size_pool_once(self) -> int:
        want = self.desired_pool()
        if want != self._last_replicas:
            await self.kube.scale_replicaset(self.replicaset, want)
            self._last_replicas = want
            log.info("standby pool target set to %d", want)
        return want

    async def run_loops(self, interval: float = 5.0) -> None:
        while True:
            for step in (self.reap_once, self.size_pool_once):
                try:
                    await step()
                except Exception:
                    log.exception("%s failed", step.__name__)
            await asyncio.sleep(interval)

    # --- HTTP --------------------------------------------------------------------

    async def handle_create(self, request: web.Request) -> web.Response:
        try:
            return web.json_response(await self.create_lobby())
        except Exception:
            log.exception("create lobby failed")
            return web.json_response({"error": "could not create lobby"}, status=503)

    async def handle_health(self, request: web.Request) -> web.Response:
        return web.json_response({"ok": True})


def _age_seconds(ts: str | None) -> float | None:
    if not ts:
        return None
    from datetime import datetime, timezone
    try:
        t = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None
    return (datetime.now(timezone.utc) - t).total_seconds()


def make_app(manager: Manager, background: bool = True) -> web.Application:
    app = web.Application()
    app.router.add_post("/lobbies", manager.handle_create)
    app.router.add_get("/healthz", manager.handle_health)

    async def loops(app: web.Application):
        task = asyncio.get_running_loop().create_task(manager.run_loops())
        yield
        task.cancel()

    if background:
        app.cleanup_ctx.append(loops)
    return app


def main() -> None:
    ap = argparse.ArgumentParser(description="SpeedDraw lobby manager")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    mgr = Manager(
        KubeClient(), Identity(load_secret()),
        replicaset=os.environ.get("STANDBY_REPLICASET", "speeddraw-standby"),
        pod_port=int(os.environ.get("LOBBY_POD_PORT", "8080")),
        pool_min=int(os.environ.get("POOL_MIN", "2")),
        pool_max=int(os.environ.get("POOL_MAX", "20")),
        pool_lead_minutes=float(os.environ.get("POOL_LEAD_MINUTES", "2")),
    )
    web.run_app(make_app(mgr), port=args.port)


if __name__ == "__main__":
    main()
