// Board: a canvas that mirrors server strokes, and lets the artist add ink.
// Model rules are documented in docs/canvas-sync.md ("Client model").
import { LIMITS, clamp01, clampWidth, validColor, encodeDraw } from "./protocol.js";

const MIN_STEP = 0.003; // skip sub-pixel jitter (also keeps us far from the point budget)

const isPrefix = (a, b) => a.length <= b.length &&
  a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1]);

export class Board {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{send?: (msg) => void, canEdit?: () => boolean, onInk?: (used, max) => void}} opts
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.send = opts.send || null;
    this.canEdit = opts.canEdit || (() => false);
    this.onInk = opts.onInk || (() => {});
    this.round = null;
    this.strokes = new Map();   // id -> stroke, what is displayed (server view + own pending)
    this.pending = new Map();   // id -> {stroke, sent}: artist's strokes the server may not have fully
    this.ghost = [];
    this.used = 0;              // points on the board, for the per-round budget
    this.active = null;         // stroke currently under the pointer
    this.tool = { color: "#111111", width: 0.012 };

    new ResizeObserver(() => this.fit()).observe(canvas);
    if (this.send) {
      this._bindInput();
      this._timer = setInterval(() => this.flush(), LIMITS.flushMs);
    }
  }

  // ---------- Server → board ----------

  /** Replace the board with a server snapshot. */
  applySnapshot({ round, strokes, ghost = [], isArtist = false }) {
    if (round !== this.round) {
      this.round = round;
      this.pending.clear();
      this.active = null;
    }
    this.strokes = new Map(strokes.map((s) => [s.id, s]));
    if (isArtist) {
      // Keep own strokes the server hasn't fully seen yet (longest-prefix wins).
      for (const [id, p] of this.pending) {
        const srv = this.strokes.get(id);
        const local = p.stroke.points;
        if (!srv || isPrefix(srv.points, local)) {
          this.strokes.set(id, p.stroke);
          // After a reconnect, in-flight chunks may be lost: resend from what the server has.
          if (this._resync) p.sent = srv ? srv.points.length : 0;
          if (srv && srv.points.length === local.length && this.active !== p.stroke) this.pending.delete(id);
        } else {
          // Diverged (server rejected or rewrote ink): server copy wins.
          this.pending.delete(id);
          if (this.active === p.stroke) this.active = null;
        }
      }
    } else {
      this.pending.clear();
      this.active = null;
    }
    this._resync = false;
    this.ghost = ghost;
    this._recount();
    this.redraw();
  }

  /** Append a server delta (sent to everyone but the artist). */
  applyDelta(d) {
    let s = this.strokes.get(d.id);
    if (!s) { s = { id: d.id, color: d.color, width: d.width, points: [] }; this.strokes.set(d.id, s); }
    const from = s.points.length;
    for (const p of d.points) s.points.push([p[0], p[1]]);
    this.used += d.points.length;
    this._paintStroke(this.ctx, s, from);
  }

  clear() { this.applySnapshot({ round: null, strokes: [] }); }

  /** Call when a new socket opens: the next snapshot decides what to resend. */
  markResync() { this._resync = true; }

  // ---------- Rendering ----------

  fit() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = Math.round(this.canvas.clientWidth * dpr);
    if (size > 0 && this.canvas.width !== size) {
      this.canvas.width = size; this.canvas.height = size;
      this.redraw();
    }
  }

  redraw() {
    const c = this.ctx, size = this.canvas.width;
    c.clearRect(0, 0, size, size);
    if (this.ghost.length) {
      c.save(); c.globalAlpha = 0.3;
      for (const s of this.ghost) this._paintStroke(c, s, 0);
      c.restore();
    }
    for (const s of this.strokes.values()) this._paintStroke(c, s, 0);
  }

  _paintStroke(c, s, from) {
    const pts = s.points, size = this.canvas.width;
    if (!pts.length) return;
    c.lineCap = "round"; c.lineJoin = "round";
    c.strokeStyle = s.color; c.fillStyle = s.color;
    c.lineWidth = Math.max(1, s.width * size);
    const start = Math.max(0, from - 1);
    c.beginPath();
    if (pts.length - start === 1) {
      c.arc(pts[start][0] * size, pts[start][1] * size, c.lineWidth / 2, 0, Math.PI * 2);
      c.fill();
      return;
    }
    c.moveTo(pts[start][0] * size, pts[start][1] * size);
    for (let i = start + 1; i < pts.length; i++) c.lineTo(pts[i][0] * size, pts[i][1] * size);
    c.stroke();
  }

  // ---------- Artist input ----------

  get editable() { return !!this.send && this.round !== null && this.canEdit(); }

  _bindInput() {
    const cv = this.canvas;
    cv.addEventListener("pointerdown", (e) => {
      if (!this.editable || this.used >= LIMITS.roundPoints) return;
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      const id = Math.max(0, ...this.strokes.keys()) + 1; // can't collide with piggybacked ids
      const s = { id, color: validColor(this.tool.color), width: clampWidth(this.tool.width), points: [] };
      this.strokes.set(id, s);
      this.pending.set(id, { stroke: s, sent: 0 });
      this.active = s;
      this._add(this._pos(e));
    });
    cv.addEventListener("pointermove", (e) => {
      if (!this.active) return;
      if (!this.editable) return this._end();
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ce of evs) this._add(this._pos(ce));
    });
    for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) {
      cv.addEventListener(ev, () => this._end());
    }
  }

  _pos(e) {
    const r = this.canvas.getBoundingClientRect();
    return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)];
  }

  _add(p) {
    const s = this.active;
    const last = s.points[s.points.length - 1];
    if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < MIN_STEP) return;
    if (this.used >= LIMITS.roundPoints) { this.onInk(this.used, LIMITS.roundPoints); return this._end(); }
    s.points.push(p);
    this.used++;
    this._paintStroke(this.ctx, s, s.points.length - 1);
    this.onInk(this.used, LIMITS.roundPoints);
  }

  _end() {
    if (!this.active) return;
    this.flush();
    this.active = null;
  }

  /** Send every unsent point, in server-sized chunks. */
  flush() {
    if (!this.send) return;
    for (const p of this.pending.values()) {
      while (p.sent < p.stroke.points.length) {
        const chunk = p.stroke.points.slice(p.sent, p.sent + LIMITS.chunk);
        this.send(encodeDraw(p.stroke, chunk));
        p.sent += chunk.length;
      }
    }
  }

  _recount() {
    let n = 0;
    for (const s of this.strokes.values()) n += s.points.length;
    this.used = n;
    this.onInk(n, LIMITS.roundPoints);
  }

  /** Stats for tests / debugging. */
  summary() {
    return [...this.strokes.values()].map((s) => [s.id, s.color, s.points.length]);
  }
}
