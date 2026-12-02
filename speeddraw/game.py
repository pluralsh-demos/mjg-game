"""SpeedDraw game rules for a single lobby.

This module is pure: no I/O, no asyncio, no wall clock. Every entry point takes
``now`` (seconds, monotonic) so the server owns the clock and tests can drive it
exactly. Outbound messages go through an ``Outbox`` the server implements.

Because the server is a single asyncio thread, calls arrive here one at a time
in arrival order; that is the "ordered in exactly one place" rule for guesses.
"""

from __future__ import annotations

import random
import re
import unicodedata
from dataclasses import dataclass, field
from enum import Enum
from typing import Protocol

# --- Tunables (seconds / points) -------------------------------------------------

PREVIEW_SECONDS = 2.0
DRAW_SECONDS = 5.0
BREAK_AFTER_GUESS_SECONDS = 10.0
SCOREBOARD_AFTER_MISS_SECONDS = 3.0
DISCONNECT_GRACE_SECONDS = 60.0
EMPTY_LOBBY_TIMEOUT_SECONDS = 120.0
GAME_OVER_LINGER_SECONDS = 60.0

MAX_PLAYERS = 20
MIN_PLAYERS_TO_START = 2
NAME_MAX_LEN = 16
GUESS_MAX_LEN = 40
WIN_SCORE = 1000

GUESS_POINTS = (100, 50, 25)  # 1st, 2nd, 3rd correct guess; then the round locks
ARTIST_POINTS = 75
PIGGYBACK_POINTS = 50

# Drawing limits keep a misbehaving client from bloating every state snapshot.
MAX_POINTS_PER_ROUND = 4000
MAX_POINTS_PER_CHUNK = 200


class Phase(str, Enum):
    LOBBY = "lobby"  # waiting room, host has not started
    PREVIEW = "preview"  # artist reads prompt / makes piggyback choice
    DRAWING = "drawing"  # 5-second draw-and-guess window
    RESULTS = "results"  # prompt reveal + leaderboard
    PAUSED = "paused"  # started, but fewer than two connected players
    OVER = "over"  # someone reached WIN_SCORE


class Outbox(Protocol):
    def send(self, player_id: str, msg: dict) -> None: ...
    def broadcast(self, msg: dict) -> None: ...


class GameError(Exception):
    """A rejected player action; the message is shown to that player."""


@dataclass
class Player:
    id: str
    name: str
    score: int = 0
    connected: bool = True
    disconnected_at: float | None = None


@dataclass
class Stroke:
    id: int
    color: str
    width: float
    points: list[list[float]] = field(default_factory=list)

    def to_json(self) -> dict:
        return {"id": self.id, "color": self.color, "width": self.width, "points": self.points}


@dataclass
class Round:
    number: int
    artist_id: str
    prompt: str
    piggyback_offered: bool
    piggyback_from: str | None = None  # previous artist, set only if the artist chose it
    strokes: list[Stroke] = field(default_factory=list)
    point_count: int = 0
    correct: list[str] = field(default_factory=list)  # guesser ids in arrival order
    awards: list[dict] = field(default_factory=list)

    @property
    def has_ink(self) -> bool:
        return any(s.points for s in self.strokes)


_PUNCT = re.compile(r"[^\w\s]|_", re.UNICODE)
_SPACES = re.compile(r"\s+")


def normalize_guess(text: str) -> str:
    """Case-, punctuation- and spacing-insensitive form. No typo tolerance."""
    text = unicodedata.normalize("NFKC", text).casefold()
    text = _PUNCT.sub("", text)
    return _SPACES.sub(" ", text).strip()


def valid_color(c: object) -> str:
    if isinstance(c, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", c):
        return c.lower()
    return "#111111"


class Game:
    def __init__(self, code: str, words: list[str], outbox: Outbox, now: float,
                 rng: random.Random | None = None) -> None:
        if not words:
            raise ValueError("word list is empty")
        self.code = code
        self.outbox = outbox
        self.rng = rng or random.Random()
        self._deck: list[str] = []
        self._words = list(words)

        self.players: dict[str, Player] = {}
        self.order: list[str] = []  # artist rotation, in join order
        self.host_id: str | None = None
        self.phase = Phase.LOBBY
        self.deadline: float | None = None
        self.round: Round | None = None
        self.round_count = 0
        self._last_artist: str | None = None

        # The active prompt persists across failed rounds.
        self.prompt: str | None = None
        self.prompt_artists: set[str] = set()
        self.prev_strokes: list[Stroke] = []  # drawing of the last failed round
        self.prev_artist: str | None = None

        self.last_result: dict | None = None
        self.winner_id: str | None = None
        self.empty_since: float | None = now
        self.finished = False  # server should shut the lobby down

    # --- Roster ------------------------------------------------------------------

    def connected_ids(self) -> list[str]:
        return [pid for pid in self.order if self.players[pid].connected]

    def has_player(self, pid: str) -> bool:
        return pid in self.players

    def join(self, pid: str, name: str, now: float) -> None:
        """Add a new player (a returning tab with a valid token uses ``connect`` instead)."""
        self.tick(now)
        if pid in self.players:
            raise GameError("You are already in this lobby.")
        if self.phase == Phase.OVER:
            raise GameError("This game has ended.")
        if len(self.players) >= MAX_PLAYERS:
            raise GameError("Lobby full")
        name = _SPACES.sub(" ", unicodedata.normalize("NFKC", name or "")).strip()
        if not 1 <= len(name) <= NAME_MAX_LEN:
            raise GameError(f"Pick a name of 1 to {NAME_MAX_LEN} characters.")
        if any(p.name.casefold() == name.casefold() for p in self.players.values()):
            raise GameError("That name is taken. Pick another.")
        self.players[pid] = Player(id=pid, name=name)
        self.order.append(pid)  # late joiners enter the rotation at the end
        if self.host_id is None:
            self.host_id = pid
        self.empty_since = None
        self._after_roster_change(now)

    def connect(self, pid: str, now: float) -> None:
        self.tick(now)
        p = self.players.get(pid)
        if p is None:
            raise GameError("Unknown player.")
        p.connected = True
        p.disconnected_at = None
        self.empty_since = None
        self._after_roster_change(now)

    def disconnect(self, pid: str, now: float) -> None:
        self.tick(now)
        p = self.players.get(pid)
        if p is None or not p.connected:
            return
        p.connected = False
        p.disconnected_at = now
        live = self.connected_ids()
        if not live:
            self.empty_since = now
        elif self.host_id == pid:
            # Don't leave the lobby stuck behind an absent host.
            self.host_id = live[0]
        r = self.round
        if r and r.artist_id == pid and self.phase in (Phase.PREVIEW, Phase.DRAWING):
            self._resolve(now, artist_left=True)
            return
        self._broadcast_state()

    def _drop(self, pid: str) -> None:
        self.players.pop(pid, None)
        if pid in self.order:
            idx = self.order.index(pid)
            self.order.remove(pid)
            # Keep the rotation pointer on the same next player.
            if self._last_artist == pid:
                self._last_artist = self.order[idx - 1] if self.order and idx > 0 else (
                    self.order[-1] if self.order else None)
        self.prompt_artists.discard(pid)
        if self.prev_artist == pid:
            self.prev_artist = None
        if self.host_id == pid:
            live = self.connected_ids()
            self.host_id = live[0] if live else (self.order[0] if self.order else None)

    def _after_roster_change(self, now: float) -> None:
        if self.phase == Phase.PAUSED and len(self.connected_ids()) >= MIN_PLAYERS_TO_START:
            self._begin_round(now)
            return
        self._broadcast_state()

    # --- Host controls -----------------------------------------------------------

    def start(self, pid: str, now: float) -> None:
        self.tick(now)
        if pid != self.host_id:
            raise GameError("Only the host can start the game.")
        if self.phase != Phase.LOBBY:
            raise GameError("The game has already started.")
        if len(self.connected_ids()) < MIN_PLAYERS_TO_START:
            raise GameError("Waiting for at least one more player.")
        self._begin_round(now)

    # --- Round flow --------------------------------------------------------------

    def _draw_word(self) -> str:
        if not self._deck:
            self._deck = list(self._words)
            self.rng.shuffle(self._deck)
        return self._deck.pop()

    def _next_artist(self) -> str | None:
        if not self.order:
            return None
        start = 0
        if self._last_artist in self.order:
            start = self.order.index(self._last_artist) + 1
        n = len(self.order)
        for i in range(n):
            pid = self.order[(start + i) % n]
            if self.players[pid].connected:
                return pid
        return None

    def _begin_round(self, now: float) -> None:
        if len(self.connected_ids()) < MIN_PLAYERS_TO_START:
            self.phase = Phase.PAUSED
            self.round = None
            self.deadline = None
            self._broadcast_state()
            return
        artist = self._next_artist()
        assert artist is not None
        self._last_artist = artist

        # A carried-over prompt is retired once rotation comes back to someone
        # who already drew it: every available player has had a turn.
        if self.prompt is not None and artist in self.prompt_artists:
            self._retire_prompt()
        if self.prompt is None:
            self.prompt = self._draw_word()
        self.prompt_artists.add(artist)

        piggyback_ok = (
            bool(self.prev_strokes)
            and self.prev_artist is not None
            and self.prev_artist != artist
        )
        self.round_count += 1
        self.round = Round(number=self.round_count, artist_id=artist, prompt=self.prompt,
                           piggyback_offered=piggyback_ok)
        self.phase = Phase.PREVIEW
        self.deadline = now + PREVIEW_SECONDS
        self._broadcast_state()

    def _retire_prompt(self) -> None:
        self.prompt = None
        self.prompt_artists.clear()
        self.prev_strokes = []
        self.prev_artist = None

    def choose(self, pid: str, piggyback: bool, now: float) -> None:
        self.tick(now)
        r = self.round
        if self.phase != Phase.PREVIEW or r is None or r.artist_id != pid:
            raise GameError("There is no choice to make right now.")
        if piggyback and not r.piggyback_offered:
            raise GameError("There is no drawing to build on.")
        if piggyback:
            r.piggyback_from = self.prev_artist
            r.strokes = [Stroke(s.id, s.color, s.width, [list(pt) for pt in s.points])
                         for s in self.prev_strokes]
            r.point_count = sum(len(s.points) for s in r.strokes)
        else:
            r.piggyback_from = None
            r.strokes = []
            r.point_count = 0
        self._broadcast_state()

    def draw(self, pid: str, stroke_id: object, points: object, now: float,
             color: object = None, width: object = None) -> None:
        """Append points to a stroke. Silently ignores anything out of turn or late."""
        self.tick(now)
        r = self.round
        if self.phase != Phase.DRAWING or r is None or r.artist_id != pid:
            return
        if not isinstance(stroke_id, int) or not isinstance(points, list):
            return
        clean: list[list[float]] = []
        for pt in points[:MAX_POINTS_PER_CHUNK]:
            if (isinstance(pt, (list, tuple)) and len(pt) == 2
                    and all(isinstance(v, (int, float)) for v in pt)):
                clean.append([round(min(max(float(pt[0]), 0.0), 1.0), 4),
                              round(min(max(float(pt[1]), 0.0), 1.0), 4)])
        if not clean or r.point_count + len(clean) > MAX_POINTS_PER_ROUND:
            return
        stroke = next((s for s in r.strokes if s.id == stroke_id), None)
        if stroke is None:
            w = width if isinstance(width, (int, float)) else 0.012
            stroke = Stroke(id=stroke_id, color=valid_color(color),
                            width=min(max(float(w), 0.003), 0.05))
            r.strokes.append(stroke)
        stroke.points.extend(clean)
        r.point_count += len(clean)
        msg = {"type": "draw", "stroke": stroke.id, "color": stroke.color,
               "width": stroke.width, "points": clean}
        for gid in self.connected_ids():
            if gid != pid:
                self.outbox.send(gid, msg)

    def guess(self, pid: str, text: str, now: float) -> None:
        self.tick(now)
        r = self.round
        if self.phase != Phase.DRAWING or r is None:
            raise GameError("Guesses are closed.")
        if pid == r.artist_id:
            raise GameError("You are the artist.")
        if pid not in self.players:
            raise GameError("Unknown player.")
        if pid in r.correct:
            raise GameError("You already got it.")
        if pid in self.prompt_artists:
            # Earlier artists of a carried-over prompt already know the answer.
            raise GameError("You drew this prompt already. Sit this one out!")
        if not r.has_ink:
            raise GameError("Wait for the first stroke.")
        if not isinstance(text, str):
            raise GameError("Bad guess.")
        text = text[:GUESS_MAX_LEN]
        if not normalize_guess(text) or normalize_guess(text) != normalize_guess(r.prompt):
            self.outbox.send(pid, {"type": "guess_result", "correct": False, "guess": text})
            return

        rank = len(r.correct)
        r.correct.append(pid)
        points = GUESS_POINTS[rank]
        self._award(r, pid, points, f"{_ordinal(rank + 1)} correct guess")
        if rank == 0:
            self._award(r, r.artist_id, ARTIST_POINTS, "Drawing produced a correct guess")
            if r.piggyback_from and r.piggyback_from in self.players:
                self._award(r, r.piggyback_from, PIGGYBACK_POINTS,
                            "Drawing was built upon and guessed")
        self.outbox.send(pid, {"type": "guess_result", "correct": True, "guess": text,
                               "points": points, "rank": rank + 1})
        if len(r.correct) >= len(GUESS_POINTS):
            self._resolve(now)

    def _award(self, r: Round, pid: str, points: int, reason: str) -> None:
        p = self.players.get(pid)
        if p is None:
            return
        p.score += points
        r.awards.append({"player": pid, "name": p.name, "points": points, "reason": reason})

    def _resolve(self, now: float, artist_left: bool = False) -> None:
        r = self.round
        assert r is not None
        guessed = bool(r.correct)
        # A missed prompt stays secret while it is still in play; it is revealed
        # once guessed, or when every available player has drawn it (retiring).
        retiring = not guessed and all(pid in self.prompt_artists
                                       for pid in self.connected_ids())
        artist_name = self.players[r.artist_id].name if r.artist_id in self.players else "?"
        self.last_result = {
            "round": r.number,
            "prompt": r.prompt if guessed or retiring else None,
            "guessed": guessed,
            "prompt_retired": guessed or retiring,
            "artist": r.artist_id,
            "artist_name": artist_name,
            "artist_left": artist_left,
            "piggyback_from": r.piggyback_from,
            "awards": r.awards,
            "strokes": [s.to_json() for s in r.strokes],
        }
        if guessed:
            self._retire_prompt()
            linger = BREAK_AFTER_GUESS_SECONDS
        else:
            # Artist is demoted; the prompt stays active and this drawing can be built on.
            self.prev_strokes = r.strokes if r.has_ink else []
            self.prev_artist = r.artist_id if r.has_ink else None
            linger = SCOREBOARD_AFTER_MISS_SECONDS

        leaders = [p for p in self.players.values() if p.score >= WIN_SCORE]
        if leaders:
            # Highest total wins; ties go to whoever joined first.
            best = max(p.score for p in leaders)
            self.winner_id = next(pid for pid in self.order
                                  if self.players[pid].score == best)
            self.phase = Phase.OVER
            self.deadline = now + GAME_OVER_LINGER_SECONDS
        else:
            self.phase = Phase.RESULTS
            self.deadline = now + linger
        self._broadcast_state()

    # --- Clock -------------------------------------------------------------------

    def tick(self, now: float) -> None:
        """Advance every timer that has expired by ``now``. Idempotent."""
        for _ in range(8):  # bounded: each pass handles at most one phase change
            if not self._tick_once(now):
                break

    def _tick_once(self, now: float) -> bool:
        changed = False
        for p in list(self.players.values()):
            if (not p.connected and p.disconnected_at is not None
                    and now - p.disconnected_at >= DISCONNECT_GRACE_SECONDS):
                self._drop(p.id)
                changed = True
        if changed:
            if self.phase in (Phase.RESULTS, Phase.PAUSED, Phase.LOBBY):
                self._broadcast_state()

        if (self.empty_since is not None and not self.finished
                and now - self.empty_since >= EMPTY_LOBBY_TIMEOUT_SECONDS):
            self.finished = True
            return False

        if self.deadline is None or now < self.deadline:
            return changed
        if self.phase == Phase.PREVIEW:
            self.phase = Phase.DRAWING
            self.deadline = self.deadline + DRAW_SECONDS
            self._broadcast_state()
            return True
        if self.phase == Phase.DRAWING:
            self._resolve(self.deadline)
            return True
        if self.phase == Phase.RESULTS:
            self._begin_round(self.deadline)
            return True
        if self.phase == Phase.OVER:
            self.deadline = None
            self.finished = True
            return False
        return changed

    # --- Views -------------------------------------------------------------------

    def _broadcast_state(self) -> None:
        for pid in self.connected_ids():
            self.outbox.send(pid, self.state_for(pid))

    def state_for(self, pid: str | None, now: float | None = None) -> dict:
        r = self.round
        is_artist = r is not None and r.artist_id == pid
        roster = [{
            "id": p.id, "name": p.name, "score": p.score, "connected": p.connected,
            "host": p.id == self.host_id,
        } for p in (self.players[i] for i in self.order)]
        state: dict = {
            "type": "state",
            "code": self.code,
            "phase": self.phase.value,
            "you": pid,
            "host": self.host_id,
            "players": roster,
            "max_players": MAX_PLAYERS,
            "win_score": WIN_SCORE,
            "deadline": self.deadline,  # server-monotonic; the server rewrites to ms remaining
            "result": self.last_result if self.phase in (Phase.RESULTS, Phase.OVER) else None,
            "winner": self.winner_id,
        }
        if r is not None and self.phase in (Phase.PREVIEW, Phase.DRAWING):
            state["round"] = {
                "number": r.number,
                "artist": r.artist_id,
                "artist_name": self.players[r.artist_id].name if r.artist_id in self.players else "?",
                "prompt": r.prompt if is_artist else None,
                "piggyback_offered": r.piggyback_offered if is_artist else False,
                "piggyback": r.piggyback_from is not None,
                # Guessers only see the canvas once the clock starts.
                "strokes": ([s.to_json() for s in r.strokes]
                            if is_artist or self.phase == Phase.DRAWING else []),
                "you_guessed": pid in r.correct,
            }
            if is_artist and r.piggyback_offered:
                state["round"]["previous"] = [s.to_json() for s in self.prev_strokes]
        else:
            state["round"] = None
        return state


def _ordinal(n: int) -> str:
    return {1: "1st", 2: "2nd", 3: "3rd"}.get(n, f"{n}th")
