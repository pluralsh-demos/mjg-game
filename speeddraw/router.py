"""Router: stateless front door. Finds the pod that owns a lobby code and proxies
HTTP and WebSocket traffic to it; forwards "Create lobby" to the manager.

It serves the landing page and static assets itself so the home screen works
even with zero lobbies; everything under /<CODE>/ is proxied to the lobby pod.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import os
import time

import aiohttp
from aiohttp import WSMsgType, web

from .kube import LOBBY_APP_LABEL, Kube, KubeClient, pod_ready
from .server import STATIC_DIR, add_static_routes, normalize_code

log = logging.getLogger("speeddraw.router")

HOP_BY_HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te",
              "trailers", "transfer-encoding", "upgrade", "host", "content-length"}
CACHE_TTL = 5.0


class NotReady(Exception):
    pass


class Resolver:
    """lobby code -> pod base URL, by listing pods labelled lobby=<code>."""

    def __init__(self, kube: Kube, port: int = 8080, url_for=None) -> None:
        self.kube = kube
        self.port = port
        self._url_for = url_for or (lambda pod: f"http://{pod['status']['podIP']}:{self.port}")
        self._cache: dict[str, tuple[float, str]] = {}

    async def resolve(self, code: str) -> str | None:
        hit = self._cache.get(code)
        if hit and time.monotonic() - hit[0] < CACHE_TTL:
            return hit[1]
        pods = await self.kube.list_pods(f"{LOBBY_APP_LABEL},state=active,lobby={code}")
        live = [p for p in pods if not p["metadata"].get("deletionTimestamp")]
        if not live:
            self._cache.pop(code, None)
            return None
        ready = [p for p in live if pod_ready(p)]
        if not ready:
            raise NotReady(code)
        url = self._url_for(ready[0])
        self._cache[code] = (time.monotonic(), url)
        return url

    def forget(self, code: str) -> None:
        self._cache.pop(code, None)


class Router:
    def __init__(self, resolver: Resolver, manager_url: str) -> None:
        self.resolver = resolver
        self.manager_url = manager_url.rstrip("/")
        self._http: aiohttp.ClientSession | None = None

    @property
    def http(self) -> aiohttp.ClientSession:
        if self._http is None:
            # No overall timeout: WebSocket upgrades and their sessions are long-lived.
            self._http = aiohttp.ClientSession(
                timeout=aiohttp.ClientTimeout(total=None, connect=3, sock_read=None),
                cookie_jar=aiohttp.DummyCookieJar(), auto_decompress=False)
        return self._http

    async def close(self) -> None:
        if self._http is not None:
            await self._http.close()

    def _upstream_headers(self, request: web.Request) -> dict[str, str]:
        h = {k: v for k, v in request.headers.items() if k.lower() not in HOP_BY_HOP}
        h["X-Forwarded-For"] = request.remote or ""
        h["X-Forwarded-Proto"] = request.headers.get("X-Forwarded-Proto", request.scheme)
        return h

    # --- Handlers ----------------------------------------------------------------

    async def index(self, request: web.Request) -> web.StreamResponse:
        return web.FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})

    async def create_lobby(self, request: web.Request) -> web.Response:
        try:
            async with self.http.post(f"{self.manager_url}/lobbies",
                                      timeout=aiohttp.ClientTimeout(total=15)) as r:
                body = await r.json()
                body.pop("pod", None)  # internal detail
                return web.json_response(body, status=r.status)
        except (aiohttp.ClientError, asyncio.TimeoutError):
            log.exception("manager unreachable")
            return web.json_response({"error": "could not create lobby"}, status=503)

    async def healthz(self, request: web.Request) -> web.Response:
        return web.json_response({"ok": True})

    async def lobby(self, request: web.Request) -> web.StreamResponse:
        raw = request.match_info["code"]
        code = normalize_code(raw)
        if code is None:
            raise web.HTTPNotFound()
        if raw != code and request.match_info.get("rest", "") == "":
            raise web.HTTPFound(f"/{code}")
        try:
            base = await self.resolver.resolve(code)
        except NotReady:
            return web.json_response({"status": "preparing"}, status=503,
                                     headers={"Retry-After": "1"})
        if base is None:
            if request.match_info.get("rest", "") == "":
                return await self.index(request)  # page shows "no such lobby" via /info
            raise web.HTTPNotFound(text="No such lobby")
        try:
            if request.headers.get("Upgrade", "").lower() == "websocket":
                return await self._proxy_ws(request, base, code)
            return await self._proxy_http(request, base)
        except (aiohttp.ClientConnectionError, asyncio.TimeoutError):
            self.resolver.forget(code)
            raise web.HTTPBadGateway(text="Lobby unavailable")

    async def _proxy_http(self, request: web.Request, base: str) -> web.StreamResponse:
        body = await request.read() if request.can_read_body else None
        async with self.http.request(request.method, base + request.rel_url.raw_path_qs,
                                     headers=self._upstream_headers(request), data=body,
                                     allow_redirects=False,
                                     timeout=aiohttp.ClientTimeout(total=15)) as up:
            resp = web.StreamResponse(status=up.status)
            for k, v in up.headers.items():
                if k.lower() not in HOP_BY_HOP:
                    resp.headers.add(k, v)
            await resp.prepare(request)
            async for chunk in up.content.iter_chunked(64 * 1024):
                await resp.write(chunk)
            await resp.write_eof()
            return resp

    async def _proxy_ws(self, request: web.Request, base: str, code: str) -> web.StreamResponse:
        headers = self._upstream_headers(request)
        for k in list(headers):
            if k.lower().startswith("sec-websocket"):
                del headers[k]
        up = await self.http.ws_connect(base.replace("http", "ws", 1) + request.rel_url.raw_path_qs,
                                        headers=headers, autoping=True, heartbeat=None,
                                        max_msg_size=64 * 1024)
        down = web.WebSocketResponse(heartbeat=20, max_msg_size=64 * 1024)
        await down.prepare(request)

        closed: dict = {}

        async def pump(src, dst, upstream: bool) -> None:
            while True:
                msg = await src.receive()
                if msg.type == WSMsgType.TEXT:
                    await dst.send_str(msg.data)
                elif msg.type == WSMsgType.BINARY:
                    await dst.send_bytes(msg.data)
                else:
                    if upstream and msg.type == WSMsgType.CLOSE:
                        # Keep the lobby's close code/reason (e.g. "replaced").
                        closed["code"], closed["reason"] = msg.data, msg.extra
                    return

        tasks = [asyncio.ensure_future(pump(down, up, False)),
                 asyncio.ensure_future(pump(up, down, True))]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for t in tasks:
                t.cancel()
            await up.close()
            if not down.closed:
                reason = closed.get("reason") or ""
                await down.close(code=closed.get("code") or aiohttp.WSCloseCode.OK,
                                 message=reason.encode() if isinstance(reason, str) else reason)
        return down


def make_app(router: Router) -> web.Application:
    app = web.Application(client_max_size=64 * 1024)
    add_static_routes(app)
    app.router.add_get("/", router.index)
    app.router.add_get("/healthz", router.healthz)
    app.router.add_post("/api/lobbies", router.create_lobby)
    app.router.add_route("*", r"/{code:[A-Za-z0-9]{4}}", router.lobby)
    app.router.add_route("*", r"/{code:[A-Za-z0-9]{4}}/{rest:.*}", router.lobby)

    async def cleanup(app: web.Application) -> None:
        await router.close()

    app.on_cleanup.append(cleanup)
    return app


def main() -> None:
    ap = argparse.ArgumentParser(description="SpeedDraw router")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    router = Router(Resolver(KubeClient(), port=int(os.environ.get("LOBBY_POD_PORT", "8080"))),
                    os.environ.get("MANAGER_URL", "http://speeddraw-manager"))
    web.run_app(make_app(router), port=args.port)


if __name__ == "__main__":
    main()
