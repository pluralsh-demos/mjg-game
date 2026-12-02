import asyncio

import aiohttp
import pytest
from aiohttp.test_utils import TestClient, TestServer

from speeddraw import game as G
from speeddraw.identity import Identity
from speeddraw.server import HOST_KEY, make_app

SECRET = b"test-secret"


@pytest.fixture(autouse=True)
def fast_clock(monkeypatch):
    monkeypatch.setattr(G, "PREVIEW_SECONDS", 0.2)
    monkeypatch.setattr(G, "DRAW_SECONDS", 0.6)
    monkeypatch.setattr(G, "BREAK_AFTER_GUESS_SECONDS", 0.3)
    monkeypatch.setattr(G, "SCOREBOARD_AFTER_MISS_SECONDS", 0.3)


async def client(app_or_server) -> TestClient:
    server = app_or_server if isinstance(app_or_server, TestServer) else TestServer(app_or_server)
    c = TestClient(server, cookie_jar=aiohttp.CookieJar(unsafe=True))
    await c.start_server()
    return c


async def recv_until(ws, pred, timeout=3.0):
    async def go():
        while True:
            m = await ws.receive_json()
            if pred(m):
                return m
    return await asyncio.wait_for(go(), timeout)


async def test_full_round_over_websockets():
    app = make_app("dev", Identity(SECRET))
    ana = await client(app)
    try:
        r = await ana.post("/api/lobbies")
        code = (await r.json())["code"]
        # Ben is just another tab in the SAME browser: identity is per tab, not per cookie.
        ben = ana

        info = await (await ana.get(f"/{code}/info")).json()
        assert info["phase"] == "lobby"
        assert (await ana.get("/ZZZZ/info")).status == 404

        wa = await ana.ws_connect(f"/{code}/ws")
        assert (await wa.receive_json())["type"] == "need_name"
        await wa.send_json({"type": "join", "name": "Ana"})
        st = await recv_until(wa, lambda m: m["type"] == "state")
        assert st["host"] == st["you"]

        wb = await ben.ws_connect(f"/{code}/ws")
        await wb.receive_json()
        await wb.send_json({"type": "join", "name": "ana"})
        err = await recv_until(wb, lambda m: m["type"] == "error")
        assert "taken" in err["message"]
        await wb.send_json({"type": "join", "name": "Ben"})
        welcome = await recv_until(wb, lambda m: m["type"] == "welcome")
        ben_token, ben_id = welcome["token"], welcome["you"]

        await wa.send_json({"type": "start"})
        pv = await recv_until(wa, lambda m: m["type"] == "state" and m["phase"] == "preview")
        prompt = pv["round"]["prompt"]
        assert prompt and 0 < pv["remaining_ms"] <= 200
        bpv = await recv_until(wb, lambda m: m["type"] == "state" and m["phase"] == "preview")
        assert bpv["round"]["prompt"] is None

        await recv_until(wa, lambda m: m["type"] == "state" and m["phase"] == "drawing")
        await wa.send_json({"type": "draw", "stroke": 1, "points": [[0.1, 0.2], [0.3, 0.4]]})
        d = await recv_until(wb, lambda m: m["type"] == "draw")
        assert d["points"] == [[0.1, 0.2], [0.3, 0.4]]

        await wb.send_json({"type": "guess", "text": "definitely wrong"})
        res = await recv_until(wb, lambda m: m["type"] == "guess_result")
        assert res["correct"] is False
        await wb.send_json({"type": "guess", "text": prompt.upper() + "!"})
        res = await recv_until(wb, lambda m: m["type"] == "guess_result")
        assert res == {"type": "guess_result", "correct": True, "guess": prompt.upper() + "!",
                       "points": 100, "rank": 1}

        rs = await recv_until(wa, lambda m: m["type"] == "state" and m["phase"] == "results")
        assert rs["result"]["prompt"] == prompt
        assert {p["name"]: p["score"] for p in rs["players"]} == {"Ana": 75, "Ben": 100}

        # Ben's tab drops and reconnects with its token: same player, same score.
        await wb.close()
        wb = await ben.ws_connect(f"/{code}/ws?token={ben_token}")
        st = await recv_until(wb, lambda m: m["type"] == "state")
        assert st["you"] == ben_id
        assert {p["name"]: p["score"] for p in st["players"]}["Ben"] == 100
        # Next round: Ben is the artist (the first state may already be that preview).
        pv = st if st["phase"] == "preview" else await recv_until(
            wb, lambda m: m["type"] == "state" and m["phase"] == "preview")
        assert pv["round"]["artist"] == pv["you"]
        await wa.close()
        await wb.close()
    finally:
        await ana.close()


async def test_lobby_full_message():
    app = make_app("dev", Identity(SECRET))
    c = await client(app)
    try:
        code = (await (await c.post("/api/lobbies")).json())["code"]
        game = app[HOST_KEY].lobbies[code].game
        for i in range(G.MAX_PLAYERS):
            game.join(f"p{i}", f"p{i}", 0)
        ws = await c.ws_connect(f"/{code}/ws")
        m = await ws.receive_json()
        assert m["type"] == "need_name" and m["full"] is True
        await ws.close()
    finally:
        await c.close()


async def test_pod_mode_claim_and_exit(monkeypatch):
    ident = Identity(SECRET)
    app = make_app("pod", ident)
    c = await client(app)
    try:
        assert (await c.post("/api/lobbies")).status == 404  # only the manager creates lobbies
        h = await (await c.get("/healthz")).json()
        assert h["standby"] is True and h["finished"] is False

        bad = await c.post("/_claim", json={"code": "WXYZ"}, headers={"X-Claim-Token": "nope"})
        assert bad.status == 403
        ok = await c.post("/_claim", json={"code": "WXYZ"},
                          headers={"X-Claim-Token": ident.claim_token("WXYZ")})
        assert ok.status == 200
        again = await c.post("/_claim", json={"code": "QRST"},
                             headers={"X-Claim-Token": ident.claim_token("QRST")})
        assert again.status == 409
        assert (await c.get("/wxyz/info")).status == 200  # codes are case-insensitive

        # Game over -> lobby finishes -> host signals the process to exit.
        lobby = app[HOST_KEY].lobbies["WXYZ"]
        lobby.game.finished = True
        await asyncio.wait_for(app[HOST_KEY].done.wait(), 2)
        h = await (await c.get("/healthz")).json()
        assert h["finished"] is True
    finally:
        await c.close()


async def test_new_tab_is_new_player_and_bad_tokens_rejected():
    ident = Identity(SECRET)
    app = make_app("dev", ident)
    c = await client(app)
    try:
        code = (await (await c.post("/api/lobbies")).json())["code"]
        other = (await (await c.post("/api/lobbies")).json())["code"]
        w1 = await c.ws_connect(f"/{code}/ws")
        await w1.receive_json()
        await w1.send_json({"type": "join", "name": "Ana"})
        tok = (await recv_until(w1, lambda m: m["type"] == "welcome"))["token"]

        # Same browser, no token: a fresh name prompt (not Ana again).
        w2 = await c.ws_connect(f"/{code}/ws")
        assert (await w2.receive_json())["type"] == "need_name"
        # Forged token, or Ana's token used on another lobby: also a fresh prompt.
        w3 = await c.ws_connect(f"/{code}/ws?token=" + ident.session_token(code, "x")[:-1] + "0")
        assert (await w3.receive_json())["type"] == "need_name"
        w4 = await c.ws_connect(f"/{other}/ws?token={tok}")
        assert (await w4.receive_json())["type"] == "need_name"
        # Ana's token on her own lobby resumes her.
        w5 = await c.ws_connect(f"/{code}/ws?token={tok}")
        st = await recv_until(w5, lambda m: m["type"] == "state")
        assert [p["name"] for p in st["players"] if p["id"] == st["you"]] == ["Ana"]
        for w in (w1, w2, w3, w4, w5):
            await w.close()
    finally:
        await c.close()


async def test_static_assets_revalidate():
    c = await client(make_app("dev", Identity(SECRET)))
    try:
        r = await c.get("/static/app.js")
        assert r.status == 200 and r.headers["Cache-Control"] == "no-cache"
        assert "Last-Modified" in r.headers or "ETag" in r.headers
    finally:
        await c.close()
