// Wire-format adapter. The ONLY file that knows server message shapes.
// Everything else consumes the normalized objects returned here.
// See docs/canvas-sync.md for the contract and planned backend changes.

// Mirrors of implicit server limits (speeddraw/game.py). Overridden by
// `state.limits` if the backend ever sends it.
export const LIMITS = {
  chunk: 200,          // MAX_POINTS_PER_CHUNK
  roundPoints: 4000,   // MAX_POINTS_PER_ROUND
  flushMs: 40,         // well under the 80 msg/s socket rate limit
  minWidth: 0.003,
  maxWidth: 0.05,
};

// Same normalization the server applies, so local and server copies match exactly.
export const clamp01 = (v) => Math.round(Math.min(Math.max(v, 0), 1) * 1e4) / 1e4;
export const clampWidth = (w) => Math.min(Math.max(w, LIMITS.minWidth), LIMITS.maxWidth);
export const validColor = (c) => (/^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : "#111111");

function stroke(s) {
  return {
    id: s.id,
    color: validColor(s.color),
    width: clampWidth(+s.width || 0.012),
    points: (s.points || []).map((p) => [p[0], p[1]]),
  };
}

/** Canvas-relevant view of a `state` message. */
export function canvasFromState(st) {
  if (st.limits) Object.assign(LIMITS, {
    chunk: st.limits.chunk ?? LIMITS.chunk,
    roundPoints: st.limits.round_points ?? LIMITS.roundPoints,
  });
  const r = st.round;
  const live = r && (st.phase === "preview" || st.phase === "drawing");
  return {
    round: live ? r.number : null,
    isArtist: !!(live && r.artist === st.you),
    drawing: st.phase === "drawing",
    strokes: live ? (r.strokes || []).map(stroke) : [],
    ghost: live && r.previous && !r.piggyback ? r.previous.map(stroke) : [],
    seq: st.canvas_seq ?? null,            // future: see plan item 1
    result: st.result ? {
      round: st.result.round,
      strokes: (st.result.strokes || []).map(stroke),
    } : null,
  };
}

/** Normalize a `draw` delta. */
export function deltaFromDraw(m) {
  return {
    id: m.stroke,
    color: validColor(m.color),
    width: clampWidth(+m.width || 0.012),
    points: m.points || [],
    seq: m.seq ?? null,                    // future: see plan item 1
  };
}

/** Encode outgoing ink. */
export function encodeDraw(s, points) {
  return { type: "draw", stroke: s.id, color: s.color, width: s.width, points };
}
