"""Bot players for smoke and load testing a SpeedDraw deployment.

Creates a lobby (or joins --code), connects N bots, starts the game, and plays:
the artist streams strokes the whole five seconds; guessers spam wrong guesses
and some guess right (bots cheat by knowing the word list, not the prompt, so
correct guesses come from brute force). Reports message rates and latencies.

    python tools/loadtest.py --url http://localhost:8080 --players 20 --rounds 6
"""

from __future__ import annotations

import argparse
import asyncio
import math
import random
import statistics
import sys
import time
from pathlib import Path

import aiohttp

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from speeddraw.words import WORDS  # noqa: E402


class Stats:
    def __init__(self) -> None:
        self.sent = 0
        self.recv = 0
        self.draw_recv = 0
        self.correct = 0
        self.rounds_seen: set[int] = set()
        self.state_lag: list[float] = []
        self.errors: list[str] = []


async def bot(i: int, url: str, code: str, stats: Stats, start: asyncio.Event,
              done: asyncio.Event, is_host: bool, guess_rate: float) -> None:
    ws_url = url.replace("http", "ws", 1) + f"/{code}/ws"
    async with aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as s:
        async with s.ws_connect(ws_url, heartbeat=20) as ws:
            first = await ws.receive_json()
            if first["type"] == "need_name":
                await ws.send_json({"type": "join", "name": f"bot{i:02d}"})
            me = None
            drawing_task: asyncio.Task | None = None
            guessing_task: asyncio.Task | None = None
            words = WORDS[:]
            random.Random(i).shuffle(words)

            async def draw(deadline: float) -> None:
                sid = random.randrange(1 << 30)
                t0 = time.monotonic()
                while time.monotonic() < deadline:
                    pts = []
                    for _ in range(4):  # ~100 points/second, like a fast finger
                        a = (time.monotonic() - t0) * 6
                        pts.append([round(0.5 + 0.3 * math.cos(a), 4), round(0.5 + 0.3 * math.sin(a), 4)])
                    await ws.send_json({"type": "draw", "stroke": sid, "points": pts})
                    stats.sent += 1
                    await asyncio.sleep(0.04)

            async def guess(deadline: float) -> None:
                k = 0
                while time.monotonic() < deadline:
                    await ws.send_json({"type": "guess", "text": words[k % len(words)]})
                    stats.sent += 1
                    k += 1
                    await asyncio.sleep(1 / guess_rate)

            async for msg in ws:
                if msg.type != aiohttp.WSMsgType.TEXT:
                    break
                stats.recv += 1
                m = msg.json()
                t = m["type"]
                if t == "draw":
                    stats.draw_recv += 1
                elif t == "guess_result" and m["correct"]:
                    stats.correct += 1
                elif t == "error" and "first stroke" not in m["message"] and "closed" not in m["message"] and "already got" not in m["message"]:
                    stats.errors.append(m["message"])
                elif t == "state":
                    me = m["you"]
                    if m["phase"] == "lobby" and m["host"] == me:
                        if len([p for p in m["players"] if p["connected"]]) >= start._n:  # type: ignore[attr-defined]
                            await ws.send_json({"type": "start"})
                    r = m.get("round")
                    if r:
                        stats.rounds_seen.add(r["number"])
                    if m["phase"] == "drawing" and r:
                        deadline = time.monotonic() + (m["remaining_ms"] or 0) / 1000
                        if r["artist"] == me and not drawing_task:
                            drawing_task = asyncio.create_task(draw(deadline))
                        elif r["artist"] != me and not guessing_task:
                            guessing_task = asyncio.create_task(guess(deadline))
                    if m["phase"] != "drawing":
                        for task in (drawing_task, guessing_task):
                            if task:
                                task.cancel()
                        drawing_task = guessing_task = None
                    if m["phase"] == "over" or done.is_set():
                        break


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://localhost:8080")
    ap.add_argument("--code")
    ap.add_argument("--players", type=int, default=20)
    ap.add_argument("--rounds", type=int, default=6)
    ap.add_argument("--guess-rate", type=float, default=4.0, help="guesses/second per bot")
    args = ap.parse_args()
    url = args.url.rstrip("/")
    code = args.code
    if not code:
        async with aiohttp.ClientSession() as s:
            async with s.post(url + "/api/lobbies") as r:
                body = await r.json()
                code = body["code"]
                print(f"created lobby {code} ({body.get('status')})")
            for _ in range(60):  # wait out "Preparing lobby"
                async with s.get(f"{url}/{code}/info") as r:
                    if r.status == 200:
                        break
                await asyncio.sleep(1)

    stats = Stats()
    start = asyncio.Event()
    start._n = args.players  # type: ignore[attr-defined]
    done = asyncio.Event()
    t0 = time.monotonic()
    bots = [asyncio.create_task(bot(i, url, code, stats, start, done, i == 0, args.guess_rate))
            for i in range(args.players)]
    while len(stats.rounds_seen) <= args.rounds and not all(b.done() for b in bots):
        await asyncio.sleep(0.25)
    done.set()
    elapsed = time.monotonic() - t0
    for b in bots:
        b.cancel()
    await asyncio.gather(*bots, return_exceptions=True)
    print(f"lobby {code}: {args.players} bots, {len(stats.rounds_seen)} rounds in {elapsed:.1f}s")
    print(f"  sent {stats.sent} msgs ({stats.sent / elapsed:.0f}/s), "
          f"received {stats.recv} ({stats.recv / elapsed:.0f}/s), draw chunks {stats.draw_recv}")
    print(f"  correct guesses: {stats.correct}")
    if stats.errors:
        print(f"  errors: {len(stats.errors)}, e.g. {statistics.mode(stats.errors)!r}")
    for b in bots:
        if b.done() and not b.cancelled() and b.exception():
            print("  bot failed:", repr(b.exception()))


if __name__ == "__main__":
    asyncio.run(main())
