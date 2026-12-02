import random

import pytest

from speeddraw import game as G
from speeddraw.game import Game, GameError, Phase, normalize_guess


class Box:
    def __init__(self):
        self.sent: list[tuple[str, dict]] = []

    def send(self, pid, msg):
        self.sent.append((pid, msg))

    def broadcast(self, msg):
        self.sent.append(("*", msg))

    def last(self, pid, type_):
        for p, m in reversed(self.sent):
            if p == pid and m["type"] == type_:
                return m
        return None


def make(names, words=("cat",), t=0.0):
    box = Box()
    g = Game("ABCD", list(words), box, t, rng=random.Random(1))
    for n in names:
        g.join(n.lower(), n, t)
    return g, box


def run_preview(g, t):
    """Advance from PREVIEW into DRAWING; return the drawing start time."""
    assert g.phase == Phase.PREVIEW
    t = g.deadline
    g.tick(t)
    assert g.phase == Phase.DRAWING
    return t


def ink(g, t):
    g.draw(g.round.artist_id, 1, [[0.1, 0.1], [0.2, 0.2]], t)


def scores(g):
    return {p.name: p.score for p in g.players.values()}


def test_normalize_guess():
    assert normalize_guess("  Ice   Cream!! ") == "ice cream"
    assert normalize_guess("HOT-DOG") == "hotdog"
    assert normalize_guess("cat") != normalize_guess("cats")  # no typo tolerance


def test_names_unique_case_insensitive_and_length():
    g, _ = make(["Ana"])
    with pytest.raises(GameError):
        g.join("x", "ana", 0)
    with pytest.raises(GameError):
        g.join("y", "", 0)
    with pytest.raises(GameError):
        g.join("z", "x" * 17, 0)
    g.join("z", "x" * 16, 0)


def test_capacity_20():
    g, _ = make([f"p{i}" for i in range(20)])
    with pytest.raises(GameError, match="Lobby full"):
        g.join("late", "late", 0)


def test_start_requires_host_and_two_players():
    g, _ = make(["Ana"])
    with pytest.raises(GameError):
        g.start("ana", 0)
    g.join("ben", "Ben", 0)
    with pytest.raises(GameError):
        g.start("ben", 0)  # not host
    g.start("ana", 0)
    assert g.phase == Phase.PREVIEW and g.round.artist_id == "ana"


def test_only_artist_sees_prompt():
    g, _ = make(["Ana", "Ben"])
    g.start("ana", 0)
    assert g.state_for("ana")["round"]["prompt"] == "cat"
    assert g.state_for("ben")["round"]["prompt"] is None


def test_round_timing_and_guess_scoring():
    g, box = make(["Ana", "Ben", "Cy", "Di", "Eli"])
    g.start("ana", 0)
    assert g.deadline == pytest.approx(2.0)
    t = run_preview(g, 0)
    assert g.deadline == pytest.approx(7.0)
    with pytest.raises(GameError, match="first stroke"):
        g.guess("ben", "cat", t)
    ink(g, t + 0.1)
    g.guess("ben", "dog", t + 0.2)
    assert box.last("ben", "guess_result")["correct"] is False
    g.guess("ben", "CAT!", t + 0.3)
    g.guess("cy", "cat", t + 0.4)
    assert g.phase == Phase.DRAWING
    g.guess("di", "cat", t + 0.5)
    # Third correct guess ends the round immediately.
    assert g.phase == Phase.RESULTS
    assert scores(g) == {"Ana": 75, "Ben": 100, "Cy": 50, "Di": 25, "Eli": 0}
    assert g.deadline == pytest.approx(t + 0.5 + G.BREAK_AFTER_GUESS_SECONDS)
    with pytest.raises(GameError):
        g.guess("eli", "cat", t + 0.6)  # locked
    assert g.last_result["prompt"] == "cat"


def test_late_guess_and_strokes_ignored_after_deadline():
    g, box = make(["Ana", "Ben"])
    g.start("ana", 0)
    t = run_preview(g, 0)
    ink(g, t)
    with pytest.raises(GameError):
        g.guess("ben", "cat", t + G.DRAW_SECONDS)  # exactly at the deadline
    assert g.phase == Phase.RESULTS
    assert scores(g) == {"Ana": 0, "Ben": 0}
    before = len(g.last_result["strokes"][0]["points"])
    g.draw("ana", 1, [[0.5, 0.5]], t + 5.1)
    assert len(g.last_result["strokes"][0]["points"]) == before


def test_artist_cannot_guess_and_no_double_guess():
    g, _ = make(["Ana", "Ben", "Cy"])
    g.start("ana", 0)
    t = run_preview(g, 0)
    ink(g, t)
    with pytest.raises(GameError):
        g.guess("ana", "cat", t)
    g.guess("ben", "cat", t)
    with pytest.raises(GameError):
        g.guess("ben", "cat", t)


def test_worked_example_piggyback():
    """GDD worked example: Ana misses, Ben piggybacks, Cy/Di/Eli score, Fay locked out."""
    g, _ = make(["Ana", "Ben", "Cy", "Di", "Eli", "Fay"], words=["cat", "dog"])
    g.start("ana", 0)
    prompt = g.round.prompt
    t = run_preview(g, 0)
    ink(g, t)
    g.tick(t + 5)  # nobody guesses
    assert g.phase == Phase.RESULTS
    assert g.last_result["guessed"] is False
    assert g.last_result["prompt"] is None  # still in play, kept secret
    g.tick(g.deadline)
    assert g.phase == Phase.PREVIEW and g.round.artist_id == "ben"
    assert g.round.prompt == prompt  # same prompt carries over
    assert g.state_for("ben")["round"]["piggyback_offered"]
    g.choose("ben", True, g.deadline - 1)
    assert g.round.strokes  # starts from Ana's drawing
    t = run_preview(g, 0)
    # The canvas already has ink, so guesses are open from the start.
    with pytest.raises(GameError, match="drew this prompt"):
        g.guess("ana", prompt, t)  # Ana knows the answer
    for i, pid in enumerate(["cy", "di", "eli"]):
        g.guess(pid, prompt, t + 0.1 * (i + 1))
    with pytest.raises(GameError):
        g.guess("fay", prompt, t + 0.5)
    assert scores(g) == {"Ana": 50, "Ben": 75, "Cy": 100, "Di": 50, "Eli": 25, "Fay": 0}
    # Prompt is retired: next round has a new prompt and no piggyback offer.
    g.tick(g.deadline)
    assert g.round.artist_id == "cy"
    assert g.round.prompt != prompt
    assert not g.round.piggyback_offered


def test_start_fresh_gives_no_piggyback_credit():
    g, _ = make(["Ana", "Ben", "Cy"])
    g.start("ana", 0)
    t = run_preview(g, 0)
    ink(g, t)
    g.tick(t + 5)
    g.tick(g.deadline)
    g.choose("ben", False, g.round and g.deadline - 1)
    t = run_preview(g, 0)
    assert not g.round.strokes
    ink(g, t)
    g.guess("cy", "cat", t + 1)
    assert scores(g) == {"Ana": 0, "Ben": 75, "Cy": 100}


def test_default_choice_is_fresh():
    g, _ = make(["Ana", "Ben", "Cy"])
    g.start("ana", 0)
    t = run_preview(g, 0)
    ink(g, t)
    g.tick(g.deadline)
    g.tick(g.deadline)
    t = run_preview(g, 0)  # Ben never chose
    assert g.round.piggyback_from is None and not g.round.strokes


def test_piggyback_only_one_back():
    g, _ = make(["Ana", "Ben", "Cy", "Di"])
    g.start("ana", 0)
    for artist in ["ana", "ben"]:
        assert g.round.artist_id == artist
        if artist == "ben":
            g.choose("ben", True, g.deadline - 1)
        t = run_preview(g, 0)
        g.draw(artist, hash(artist) % 1000, [[0.3, 0.3], [0.4, 0.4]], t)
        g.tick(g.deadline)
        g.tick(g.deadline)
    assert g.round.artist_id == "cy"
    g.choose("cy", True, g.deadline - 1)
    t = run_preview(g, 0)
    assert len(g.round.strokes) == 2  # Ana's and Ben's ink both visible
    g.guess("di", "cat", t + 1)
    s = scores(g)
    assert s["Ben"] == 50 and s["Ana"] == 0 and s["Cy"] == 75


def test_prompt_retires_after_everyone_has_drawn_it():
    g, _ = make(["Ana", "Ben", "Cy"], words=["cat", "dog", "sun"])
    g.start("ana", 0)
    first = g.round.prompt
    for artist in ["ana", "ben", "cy"]:
        assert g.round.artist_id == artist and g.round.prompt == first
        t = run_preview(g, 0)
        ink(g, t)
        g.tick(g.deadline)
        if artist == "cy":
            assert g.last_result["prompt"] == first  # revealed once it retires
        g.tick(g.deadline)
    assert g.round.artist_id == "ana"
    assert g.round.prompt != first
    assert not g.round.piggyback_offered


def test_rotation_skips_disconnected_and_late_joiner_goes_last():
    g, _ = make(["Ana", "Ben", "Cy"], words=["cat", "dog", "sun", "car"])
    g.start("ana", 0)
    g.disconnect("ben", 0.5)
    g.join("dan", "Dan", 0.6)
    t = run_preview(g, 0)
    ink(g, t)
    g.guess("cy", g.round.prompt, t + 1)
    g.tick(g.deadline)  # draw clock runs out
    g.tick(g.deadline)  # break ends
    assert g.round.artist_id == "cy"  # Ben skipped
    t = run_preview(g, 0)
    ink(g, t)
    g.guess("ana", g.round.prompt, t + 1)
    g.tick(g.deadline)
    g.tick(g.deadline)
    assert g.round.artist_id == "dan"


def test_artist_disconnect_mid_round_is_a_miss():
    g, _ = make(["Ana", "Ben", "Cy"])
    g.start("ana", 0)
    t = run_preview(g, 0)
    ink(g, t)
    g.disconnect("ana", t + 1)
    assert g.phase == Phase.RESULTS
    assert g.last_result["guessed"] is False and g.last_result["artist_left"]
    g.tick(g.deadline)
    assert g.round.artist_id == "ben"


def test_reconnect_keeps_score_and_grace_drop():
    g, _ = make(["Ana", "Ben", "Cy"])
    g.players["ben"].score = 300
    g.disconnect("ben", 1)
    g.connect("ben", 10)
    assert g.players["ben"].score == 300
    g.disconnect("ben", 20)
    g.tick(20 + G.DISCONNECT_GRACE_SECONDS)
    assert "ben" not in g.players and "ben" not in g.order


def test_host_reassigned_when_dropped():
    g, _ = make(["Ana", "Ben"])
    g.disconnect("ana", 0)
    g.tick(G.DISCONNECT_GRACE_SECONDS)
    assert g.host_id == "ben"


def test_pause_and_resume():
    g, _ = make(["Ana", "Ben"])
    g.start("ana", 0)
    t = run_preview(g, 0)
    g.disconnect("ben", t + 1)
    g.tick(g.deadline)
    g.tick(g.deadline)
    assert g.phase == Phase.PAUSED
    g.connect("ben", 20)
    assert g.phase == Phase.PREVIEW and g.round.artist_id == "ben"


def test_game_ends_at_win_score_highest_total_wins():
    g, _ = make(["Ana", "Ben", "Cy"])
    g.players["ben"].score = 950
    g.players["cy"].score = 980
    g.start("ana", 0)
    t = run_preview(g, 0)
    ink(g, t)
    g.guess("ben", "cat", t + 1)  # 1050
    g.guess("cy", "cat", t + 2)  # 1030
    assert g.phase == Phase.DRAWING  # the round still plays out
    g.tick(g.deadline)
    assert g.phase == Phase.OVER and g.winner_id == "ben"
    with pytest.raises(GameError):
        g.join("dan", "Dan", t + 3)
    g.tick(g.deadline)
    assert g.finished


def test_empty_lobby_times_out():
    g, _ = make(["Ana"])
    g.disconnect("ana", 1)
    g.tick(1 + G.EMPTY_LOBBY_TIMEOUT_SECONDS)
    assert g.finished


def test_strokes_stream_to_guessers_only_and_are_clamped():
    g, box = make(["Ana", "Ben"])
    g.start("ana", 0)
    t = run_preview(g, 0)
    g.draw("ben", 1, [[0.1, 0.1]], t)  # not the artist: ignored
    assert not g.round.strokes
    g.draw("ana", 7, [[2, -1], "junk", [0.5]], t, color="red")
    s = g.round.strokes[0]
    assert s.points == [[1.0, 0.0]] and s.color == "#111111"
    assert box.last("ben", "draw")["points"] == [[1.0, 0.0]]
    assert box.last("ana", "draw") is None


def test_late_joiner_sees_current_drawing():
    g, _ = make(["Ana", "Ben"])
    g.start("ana", 0)
    t = run_preview(g, 0)
    ink(g, t)
    g.join("cy", "Cy", t + 1)
    assert g.state_for("cy")["round"]["strokes"]
    g.guess("cy", "cat", t + 2)
    assert g.players["cy"].score == 100


def test_host_passes_on_disconnect():
    g, _ = make(["Ana", "Ben", "Cy"])
    g.disconnect("ana", 1)
    assert g.host_id == "ben"
    g.start("ben", 2)
    g.connect("ana", 3)
    assert g.host_id == "ben"
