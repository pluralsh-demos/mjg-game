"""Lobby server: serves the web client and the WebSocket game for its lobbies.

Two modes share this code:

* ``pod``  - production. One process serves exactly one lobby. It boots as a
  standby, waits for the lobby manager to claim it (``POST /_claim``), and exits
  when the game ends or the lobby sits empty. ``LOBBY_CODE`` pre-claims it.
* ``dev``  - local play. One process hosts any number of lobbies and also
  answers ``POST /api/lobbies`` itself, so no Kubernetes is needed.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import re
import secrets
import time
from dataclasses import dataclass, field
from pathlib import Path

from aiohttp import WSMsgType, web

from .game import MAX_PLAYERS, Game, GameError, Phase
from .identity import Identity, load_secret
from .words import WORDS

log = logging.getLogger("speeddraw")

STATIC_DIR = Path(__file__).parent / "static"
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O/1/I
CODE_RE = re.compile(r"^[A-Za-z2-9]{4}$")
TICK_SECONDS = 0.05
MSG_RATE = 80  # messages per second per socket before we start dropping
MAX_MSG_BYTES = 16 * 1024

now = time.monotonic
HOST_KEY: web.AppKey["LobbyHost"] = web.AppKey("host")


def new_code(taken: set[str] | None = None) -> str:
    while True:
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(4))
        if not taken or code not in taken:
            return code


def normalize_code(code: str) -> str | None:
    return code.upper() if CODE_RE.match(code or "") else None


@dataclass
class Conn:
    ws: web.WebSocketResponse
    queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(maxsize=2000))
    writer: asyncio.Task | None = None
    tokens: float = MSG_RATE
    last_refill: float = field(default_factory=now)

    def allow(self) -> bool:
        t = now()
        self.tokens = min(MSG_RATE, self.tokens + (t - self.last_refill) * MSG_RATE)
        self.last_refill = t
        if self.tokens < 1:
            return False
        self.tokens -= 1
        return True


class Lobby:
    """A Game plus its sockets. Implements the game's Outbox."""

    def __init__(self, code: str, identity: Identity, on_finished) -> None:
        self.code = code
        self.identity = identity
        self.game = Game(code, WORDS, self, now())
        self.conns: dict[str, Conn] = {}
        self._on_finished = on_finished
        self._ticker = asyncio.get_running_loop().create_task(self._tick_loop())
        self.created = now()

    # Outbox -----------------------------------------------------------------
    def send(self, player_id: str, msg: dict) -> None:
        conn = self.conns.get(player_id)
        if conn is None:
            return
        if msg.get("type") == "state":
            dl = msg.get("deadline")
            msg = {**msg, "deadline": None,
                   "remaining_ms": None if dl is None else max(0, int((dl - now()) * 1000))}
        try:
            conn.queue.put_nowait(json.dumps(msg, separators=(",", ":")))
        except asyncio.QueueFull:
            # A client that cannot keep up gets cut off; it can reconnect and resync.
            asyncio.get_running_loop().create_task(conn.ws.close(message=b"slow consumer"))

    def broadcast(self, msg: dict) -> None:
        for pid in list(self.conns):
            self.send(pid, msg)

    # Lifecycle --------------------------------------------------------------
    async def _tick_loop(self) -> None:
        try:
            while not self.game.finished:
                await asyncio.sleep(TICK_SECONDS)
                self.game.tick(now())
        except Exception:  # pragma: no cover - a bug here must not hang the pod
            log.exception("tick loop crashed in lobby %s", self.code)
        await self.close()
        self._on_finished(self)

    async def close(self) -> None:
        for conn in list(self.conns.values()):
            await conn.ws.close(message=b"lobby closed")
        self.conns.clear()

    def stop(self) -> None:
        self._ticker.cancel()

    # Socket handling --------------------------------------------------------
    async def handle_ws(self, request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(heartbeat=20, max_msg_size=MAX_MSG_BYTES)
        await ws.prepare(request)
        # A valid token for a player still on the roster resumes that player;
        # anything else (new tab, stale or forged token) gets a fresh ID.
        pid = self.identity.verify_session(self.code, request.query.get("token"))
        if pid is None or not self.game.has_player(pid):
            pid = secrets.token_urlsafe(12)
        conn = Conn(ws)
        conn.writer = asyncio.get_running_loop().create_task(self._writer(conn))
        joined = False
        try:
            if self.game.has_player(pid):
                joined = self._attach(pid, conn)
            else:
                await ws.send_json({"type": "need_name", "code": self.code,
                                    "full": len(self.game.players) >= MAX_PLAYERS,
                                    "over": self.game.phase == Phase.OVER})
            async for raw in ws:
                if raw.type != WSMsgType.TEXT:
                    continue
                if not conn.allow():
                    continue
                try:
                    msg = json.loads(raw.data)
                    if not isinstance(msg, dict):
                        continue
                except ValueError:
                    continue
                kind = msg.get("type")
                try:
                    if not joined:
                        if kind == "join":
                            if self.game.has_player(pid):
                                joined = self._attach(pid, conn)
                            else:
                                self.conns[pid] = self._replace(pid, conn)
                                try:
                                    self.game.join(pid, str(msg.get("name", "")), now())
                                except GameError:
                                    self.conns.pop(pid, None)
                                    raise
                                joined = True
                                self.send(pid, {"type": "welcome", "you": pid,
                                                "token": self.identity.session_token(self.code, pid)})
                        continue
                    self._dispatch(pid, kind, msg)
                except GameError as e:
                    await ws.send_json({"type": "error", "message": str(e)})
        finally:
            if self.conns.get(pid) is conn:
                del self.conns[pid]
                if joined:
                    self.game.disconnect(pid, now())
            conn.writer.cancel()
        return ws

    def _replace(self, pid: str, conn: Conn) -> Conn:
        old = self.conns.get(pid)
        if old is not None and old is not conn:
            # Same token in two tabs (e.g. a duplicated tab): the newest wins.
            asyncio.get_running_loop().create_task(old.ws.close(message=b"replaced"))
        return conn

    def _attach(self, pid: str, conn: Conn) -> bool:
        self.conns[pid] = self._replace(pid, conn)
        self.game.connect(pid, now())
        return True

    def _dispatch(self, pid: str, kind: object, msg: dict) -> None:
        t = now()
        if kind == "draw":
            self.game.draw(pid, msg.get("stroke"), msg.get("points"), t,
                           color=msg.get("color"), width=msg.get("width"))
        elif kind == "guess":
            self.game.guess(pid, str(msg.get("text", "")), t)
        elif kind == "choose":
            self.game.choose(pid, bool(msg.get("piggyback")), t)
        elif kind == "start":
            self.game.start(pid, t)
        elif kind == "sync":
            self.send(pid, self.game.state_for(pid))

    async def _writer(self, conn: Conn) -> None:
        try:
            while True:
                data = await conn.queue.get()
                await conn.ws.send_str(data)
        except (ConnectionResetError, asyncio.CancelledError):
            pass
        except Exception:  # pragma: no cover
            log.exception("socket writer failed")


class LobbyHost:
    def __init__(self, mode: str, identity: Identity) -> None:
        assert mode in ("pod", "dev")
        self.mode = mode
        self.identity = identity
        self.lobbies: dict[str, Lobby] = {}
        self.standby = mode == "pod"
        self.done = asyncio.Event()

    def create(self, code: str) -> Lobby:
        lobby = Lobby(code, self.identity, self._finished)
        self.lobbies[code] = lobby
        log.info("lobby %s created", code)
        return lobby

    def _finished(self, lobby: Lobby) -> None:
        self.lobbies.pop(lobby.code, None)
        log.info("lobby %s finished", lobby.code)
        if self.mode == "pod":
            self.done.set()  # main() exits the process; the manager reaps the pod

    # Handlers ---------------------------------------------------------------
    async def index(self, request: web.Request) -> web.StreamResponse:
        return web.FileResponse(STATIC_DIR / "index.html",
                                headers={"Cache-Control": "no-cache"})

    async def create_lobby(self, request: web.Request) -> web.Response:
        if self.mode != "dev":
            raise web.HTTPNotFound()
        code = new_code(set(self.lobbies))
        self.create(code)
        return web.json_response({"code": code, "status": "ready"})

    async def claim(self, request: web.Request) -> web.Response:
        body = await request.json()
        code = normalize_code(str(body.get("code", "")))
        if self.mode != "pod" or code is None:
            raise web.HTTPBadRequest()
        if request.headers.get("X-Claim-Token") != self.identity.claim_token(code):
            raise web.HTTPForbidden()
        if not self.standby:
            if code in self.lobbies:
                return web.json_response({"code": code})  # idempotent retry
            raise web.HTTPConflict(text="already claimed")
        self.standby = False
        self.create(code)
        return web.json_response({"code": code})

    def _lobby(self, request: web.Request) -> Lobby:
        code = normalize_code(request.match_info["code"])
        lobby = self.lobbies.get(code or "")
        if lobby is None:
            raise web.HTTPNotFound(text="No such lobby")
        return lobby

    async def lobby_page(self, request: web.Request) -> web.StreamResponse:
        code = request.match_info["code"]
        if code.upper() != code and normalize_code(code):
            raise web.HTTPFound(f"/{code.upper()}")
        return await self.index(request)

    async def lobby_info(self, request: web.Request) -> web.Response:
        lobby = self._lobby(request)
        g = lobby.game
        return web.json_response({"code": lobby.code, "phase": g.phase.value,
                                  "players": len(g.players), "full": len(g.players) >= MAX_PLAYERS})

    async def lobby_ws(self, request: web.Request) -> web.StreamResponse:
        return await self._lobby(request).handle_ws(request)

    async def healthz(self, request: web.Request) -> web.Response:
        return web.json_response({
            "ok": True, "mode": self.mode, "standby": self.standby,
            "lobbies": sorted(self.lobbies),
            "finished": self.mode == "pod" and not self.standby and not self.lobbies,
        })


def make_app(mode: str = "dev", identity: Identity | None = None,
             lobby_code: str | None = None) -> web.Application:
    identity = identity or Identity(load_secret())
    host = LobbyHost(mode, identity)
    app = web.Application(client_max_size=64 * 1024)
    app[HOST_KEY] = host

    async def on_startup(app: web.Application) -> None:
        if lobby_code:
            host.standby = False
            host.create(lobby_code)

    async def on_cleanup(app: web.Application) -> None:
        for lobby in list(host.lobbies.values()):
            lobby.stop()

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    add_static_routes(app)
    app.router.add_get("/", host.index)
    app.router.add_get("/healthz", host.healthz)
    app.router.add_post("/api/lobbies", host.create_lobby)
    app.router.add_post("/_claim", host.claim)
    app.router.add_get(r"/{code:[A-Za-z2-9]{4}}", host.lobby_page)
    app.router.add_get(r"/{code:[A-Za-z2-9]{4}}/info", host.lobby_info)
    app.router.add_get(r"/{code:[A-Za-z2-9]{4}}/ws", host.lobby_ws)
    return app


def add_static_routes(app: web.Application) -> None:
    app.router.add_static("/static/", STATIC_DIR, append_version=False)
    app.on_response_prepare.append(_revalidate_static)


async def _revalidate_static(request: web.Request, response: web.StreamResponse) -> None:
    # Make browsers revalidate (cheap 304) instead of running stale JS after a deploy.
    if request.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"


async def _serve(mode: str, host: str, port: int, lobby_code: str | None) -> None:
    app = make_app(mode, lobby_code=lobby_code)
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, host, port).start()
    log.info("speeddraw %s listening on %s:%d", mode, host, port)
    try:
        await app[HOST_KEY].done.wait()
        await asyncio.sleep(0.5)  # let close frames flush
    finally:
        await runner.cleanup()


def main() -> None:
    ap = argparse.ArgumentParser(description="SpeedDraw lobby server")
    ap.add_argument("--mode", choices=["dev", "pod"], default=os.environ.get("MODE", "dev"))
    ap.add_argument("--host", default=os.environ.get("HOST", "0.0.0.0"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    code = normalize_code(os.environ.get("LOBBY_CODE", "")) if args.mode == "pod" else None
    asyncio.run(_serve(args.mode, args.host, args.port, code))


if __name__ == "__main__":
    main()
