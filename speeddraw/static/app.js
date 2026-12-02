// SpeedDraw web client. Server is authoritative; this file only renders state,
// streams strokes and submits guesses. Canvas sync: see docs/canvas-sync.md.
import { canvasFromState, deltaFromDraw } from "./protocol.js";
import { Board } from "./canvas.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const CODE_RE = /^\/([A-Za-z2-9]{4})\/?$/;

const S = {
  code: null, ws: null, state: null, me: null,
  deadline: 0, total: 0,          // local performance.now() deadline and phase length
  retry: 0, closedForGood: false,
};

// ---------- Views ----------
function show(id) {
  $$(".view").forEach((v) => v.classList.toggle("on", v.id === id));
}
function toast(text, ms = 1600) {
  const t = $("#toast"); t.textContent = text; t.classList.add("on");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("on"), ms);
}
function message(text) { $("#msg-text").textContent = text; show("v-msg"); }
function esc(s) { const d = document.createElement("div"); d.textContent = s; return d.innerHTML; }

// ---------- Landing ----------
$("#btn-create").onclick = async () => {
  $("#btn-create").disabled = true;
  try {
    const r = await fetch("/api/lobbies", { method: "POST" });
    if (!r.ok) throw new Error(await r.text());
    const { code } = await r.json();
    history.pushState({}, "", "/" + code);
    enterLobby(code);
  } catch (e) {
    $("#landing-msg").textContent = "Could not create a lobby. Try again.";
  } finally { $("#btn-create").disabled = false; }
};
$("#f-join").onsubmit = (e) => {
  e.preventDefault();
  const code = $("#in-code").value.trim().toUpperCase();
  if (!/^[A-Z2-9]{4}$/.test(code)) { $("#landing-msg").textContent = "Codes are 4 letters/digits."; return; }
  history.pushState({}, "", "/" + code);
  enterLobby(code);
};

// ---------- Connection ----------
async function enterLobby(code) {
  S.code = code;
  $$(".lobby-code").forEach((e) => (e.textContent = code));
  show("v-wait");
  $("#wait-msg").textContent = "Preparing lobby…";
  // A freshly created lobby may still be booting (pool was empty): poll until it answers.
  for (let i = 0; i < 60; i++) {
    let r;
    try { r = await fetch(`/${code}/info`, { cache: "no-store" }); } catch { r = null; }
    if (r && r.ok) return connect();
    if (r && r.status === 404) return message("No lobby with that code.");
    await sleep(1000);
  }
  message("The lobby did not come up. Try again.");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  // Identity is per tab: the token lives in sessionStorage (survives refresh,
  // not shared with other tabs), so a new tab is a new player.
  const token = sessionStorage.getItem(tokenKey());
  const qs = token ? `?token=${encodeURIComponent(token)}` : "";
  const ws = new WebSocket(`${proto}//${location.host}/${S.code}/ws${qs}`);
  S.ws = ws;
  ws.onopen = () => { S.retry = 0; board.markResync(); };
  ws.onmessage = (ev) => onMessage(JSON.parse(ev.data));
  ws.onclose = async (ev) => {
    if (S.ws !== ws || S.closedForGood) return;
    if (ev.reason === "replaced") return message("This lobby is open in another tab.");
    // Re-check the lobby, then reconnect with backoff (phones drop sockets often).
    let r = null;
    try { r = await fetch(`/${S.code}/info`, { cache: "no-store" }); } catch {}
    if (r && r.status === 404) {
      if (S.state && S.state.phase === "over") return; // keep final scoreboard up
      return message("This lobby has closed.");
    }
    S.retry = Math.min(S.retry + 1, 6);
    toast("Reconnecting…");
    setTimeout(connect, 250 * 2 ** S.retry);
  };
}
const tokenKey = () => `sd_token_${S.code}`;
function send(msg) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(msg)); }

function onMessage(m) {
  switch (m.type) {
    case "need_name":
      if (m.over) { S.closedForGood = true; return message("This game has ended."); }
      if (m.full) { S.closedForGood = true; return message("Lobby full"); }
      show("v-name");
      $("#in-name").value = "";
      $("#in-name").focus();
      return;
    case "welcome": sessionStorage.setItem(tokenKey(), m.token); return;
    case "state": return onState(m);
    case "draw": return onDraw(m);
    case "guess_result": return onGuessResult(m);
    case "error":
      if (!S.state) { $("#name-msg").textContent = m.message; return; }
      $("#guess-msg").textContent = m.message; toast(m.message); return;
  }
}

$("#f-name").onsubmit = (e) => {
  e.preventDefault();
  const name = $("#in-name").value.trim();
  if (!name) return;
  $("#name-msg").textContent = "";
  send({ type: "join", name });
};

// ---------- State rendering ----------
function onState(st) {
  const prev = S.state;
  S.state = st; S.me = st.you;
  if (st.remaining_ms != null) {
    S.deadline = performance.now() + st.remaining_ms;
    S.total = { preview: 2000, drawing: 5000 }[st.phase] || st.remaining_ms;
  } else S.deadline = 0;

  const ph = st.phase;
  if (ph === "lobby" || ph === "paused") return renderLobby(st);
  if (ph === "preview" || ph === "drawing") return renderPlay(st, prev);
  if (ph === "results" || ph === "over") return renderResults(st);
}

function rosterHTML(players, sorted) {
  const list = sorted ? [...players].sort((a, b) => b.score - a.score) : players;
  return list.map((p, i) => `<li class="${p.id === S.me ? "me" : ""} ${p.connected ? "" : "off"}">
      <span>${sorted ? i + 1 + ". " : ""}${esc(p.name)}${p.host ? " 👑" : ""}${p.connected ? "" : " (away)"}</span>
      <span class="score">${p.score}</span></li>`).join("");
}

function renderLobby(st) {
  show("v-lobby");
  const live = st.players.filter((p) => p.connected).length;
  const isHost = st.host === S.me;
  $("#roster").innerHTML = rosterHTML(st.players, st.phase === "paused");
  if (st.phase === "paused") {
    $("#lobby-status").textContent = "Paused: waiting for another player…";
    $("#btn-start").style.display = "none";
  } else {
    $("#lobby-status").textContent = live < 2 ? "Waiting for players…"
      : isHost ? `${live} players. Ready?` : "Waiting for the host to start…";
    $("#btn-start").style.display = isHost ? "" : "none";
    $("#btn-start").disabled = live < 2;
  }
}
$("#btn-start").onclick = () => send({ type: "start" });
$("#btn-share").onclick = async () => {
  const url = `${location.origin}/${S.code}`;
  try {
    if (navigator.share) await navigator.share({ title: "SpeedDraw", url });
    else { await navigator.clipboard.writeText(url); toast("Link copied"); }
  } catch {}
};

function isArtist() { const r = S.state && S.state.round; return r && r.artist === S.me; }

function renderPlay(st, prev) {
  show("v-play");
  const r = st.round;
  const artist = r.artist === S.me;
  const newRound = !prev || !prev.round || prev.round.number !== r.number;
  $("#play-who").textContent = artist ? "You're drawing!" : `${r.artist_name} is drawing`;

  if (artist) {
    $("#prompt-box").innerHTML = `Draw<b>${esc(r.prompt)}</b>`;
  } else {
    $("#prompt-box").textContent = r.piggyback && st.phase === "drawing" ? "Building on the last drawing" : "";
  }
  const choosing = artist && st.phase === "preview" && r.piggyback_offered;
  $("#choice").style.display = choosing ? "" : "none";
  if (choosing) {
    $("#btn-piggy").classList.toggle("primary", r.piggyback);
    $("#btn-fresh").classList.toggle("primary", !r.piggyback);
  }

  // Canvas contents are fully specified by the snapshot.
  const cv = canvasFromState(st);
  board.applySnapshot({ ...cv, ghost: choosing ? cv.ghost : [] });
  const overlay = $("#canvas-overlay");
  if (st.phase === "preview") {
    overlay.textContent = artist ? (choosing ? "Same prompt as last round. Build on it?" : "Get ready…")
                                 : "Get ready to guess!";
  } else overlay.textContent = "";
  $("#tools").style.display = artist ? "" : "none";
  $(".canvas-wrap").classList.toggle("live", artist && st.phase === "drawing");

  const guessing = !artist && st.phase === "drawing";
  $("#f-guess").style.display = artist ? "none" : "";
  $("#in-guess").disabled = !guessing || r.you_guessed;
  $("#f-guess button").disabled = !guessing || r.you_guessed;
  if (newRound) { $("#in-guess").value = ""; $("#guess-msg").textContent = ""; }
  if (r.you_guessed) $("#guess-msg").innerHTML = `<span class="good">You got it!</span>`;
  if (guessing && !r.you_guessed && prev && prev.phase === "preview") $("#in-guess").focus();
}

$("#btn-fresh").onclick = () => send({ type: "choose", piggyback: false });
$("#btn-piggy").onclick = () => send({ type: "choose", piggyback: true });

$("#f-guess").onsubmit = (e) => {
  e.preventDefault();
  const text = $("#in-guess").value.trim();
  if (!text) return;
  send({ type: "guess", text });
  $("#in-guess").select();
};

function onGuessResult(m) {
  if (m.correct) {
    $("#guess-msg").innerHTML = `<span class="good">Correct! +${m.points}</span>`;
    $("#in-guess").disabled = true; $("#f-guess button").disabled = true;
    toast(`#${m.rank} correct! +${m.points}`);
    if (navigator.vibrate) navigator.vibrate(60);
  } else {
    $("#guess-msg").innerHTML = `<span class="bad">“${esc(m.guess)}” is not it</span>`;
  }
}

function renderResults(st) {
  show("v-results");
  const res = st.result || {};
  const over = st.phase === "over";
  let head;
  if (over) {
    const w = st.players.find((p) => p.id === st.winner);
    head = w ? (w.id === S.me ? "🏆 You win!" : `🏆 ${w.name} wins!`) : "Game over";
  } else if (res.guessed) head = `${res.artist_name}'s drawing was guessed!`;
  else if (res.artist_left) head = `${res.artist_name} left. Nobody scores.`;
  else head = `Nobody got it. ${res.artist_name} is demoted.`;
  $("#res-head").textContent = head;
  $("#res-prompt").textContent = res.prompt
    ? res.prompt : "Still secret: the next artist gets the same prompt.";
  $("#res-prompt").style.fontSize = res.prompt ? "" : "1rem";
  $("#res-awards").innerHTML = (res.awards || []).map((a) =>
    `<li><span>${esc(a.name)} · ${esc(a.reason)}</span><b>+${a.points}</b></li>`).join("");
  $("#leaders").innerHTML = rosterHTML(st.players, true);
  $("#res-home").style.display = over ? "" : "none";
  const cv = canvasFromState(st);
  resultBoard.applySnapshot({ round: cv.result ? cv.result.round : null,
                              strokes: cv.result ? cv.result.strokes : [] });
  if (over) S.closedForGood = true;
}

// ---------- Timer ----------
function frame() {
  const st = S.state;
  if (st && S.deadline) {
    const left = Math.max(0, S.deadline - performance.now());
    if (st.phase === "preview" || st.phase === "drawing") {
      $("#play-timer").textContent = (left / 1000).toFixed(1);
      $("#timebar-fill").style.width = `${(100 * left) / (S.total || 1)}%`;
      $("#timebar-fill").style.background = st.phase === "preview" ? "var(--muted)" : "var(--accent)";
      if (!left) $(".canvas-wrap").classList.remove("live");
    } else if (st.phase === "results") {
      $("#res-next").textContent = `Next round in ${Math.ceil(left / 1000)}…`;
    } else if (st.phase === "over") {
      $("#res-next").textContent = `First to ${st.win_score} points.`;
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- Canvas ----------
// The board is the same for everyone; only the artist's copy accepts input.
function canDraw() {
  return S.state && S.state.phase === "drawing" && isArtist() && performance.now() < S.deadline;
}
const board = new Board($("#canvas"), {
  send, canEdit: canDraw,
  onInk: (used, max) => { $("#ink-fill").style.width = `${100 * Math.max(0, 1 - used / max)}%`; },
});
const resultBoard = new Board($("#res-canvas"));
function onDraw(m) {
  if (isArtist()) return; // the artist's own ink is already local
  board.applyDelta(deltaFromDraw(m));
}

// Tools: color + width are fixed per stroke on the server, so they apply to the next stroke.
const COLORS = ["#111111", "#e0384b", "#f28c28", "#ffcc00", "#26a65b", "#2d7ff9", "#8e44ad", "#ffffff"];
const SIZES = [0.006, 0.012, 0.024, 0.045];
function toolButtons(el, items, cls, make, pick) {
  el.innerHTML = "";
  items.forEach((v, i) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = cls + (i === (cls === "swatch" ? 0 : 1) ? " on" : "");
    make(b, v);
    b.onclick = () => { el.querySelectorAll("button").forEach((x) => x.classList.remove("on"));
                        b.classList.add("on"); pick(v); };
    el.appendChild(b);
  });
}
toolButtons($("#swatches"), COLORS, "swatch",
  (b, c) => { b.style.background = c; b.setAttribute("aria-label", `Color ${c}`); },
  (c) => (board.tool.color = c));
toolButtons($("#sizes"), SIZES, "size",
  (b, w) => { const d = Math.round(4 + w * 400); b.innerHTML = `<i style="width:${d}px;height:${d}px"></i>`;
              b.setAttribute("aria-label", `Brush ${w}`); },
  (w) => (board.tool.width = w));

window.__sd = { S, boards: { board, resultBoard } }; // test/debug hook

// ---------- Boot ----------
function route() {
  const m = location.pathname.match(CODE_RE);
  if (m) enterLobby(m[1].toUpperCase());
  else { show("v-landing"); }
}
window.addEventListener("popstate", () => location.reload());
route();
