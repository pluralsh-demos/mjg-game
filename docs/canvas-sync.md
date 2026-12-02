# Canvas sync: how the web client mirrors the server

Status: living plan. The backend is still moving; this records the *current*
contract (as read from `speeddraw/game.py` + `server.py`) and where the client
is built to absorb changes. Update it whenever the wire format changes.

## Principles

1. **Server is the only source of truth.** The client never decides what is on
   the canvas, it only predicts the artist's own ink until the server confirms.
2. **One adapter owns the wire format.** `static/protocol.js` is the only file
   that knows message shapes. `canvas.js` and `app.js` consume normalized
   objects. A backend change should mean editing `protocol.js` (and this doc).
3. **Snapshots heal everything.** Any `state` message fully specifies the
   canvas. Deltas are an optimisation between snapshots, so dropped or
   reordered deltas cost at most one round of drift, never permanent drift.
4. **Editability is derived, never stored.** `editable = phase == drawing &&
   round.artist == you && local clock < deadline`. Everyone else gets the same
   board with input disabled.

## Current wire contract (v0, implicit)

| Direction | Message | Canvas meaning |
|---|---|---|
| S→C | `state.round.strokes: [{id,color,width,points}]` | Full canvas for this round. Guessers get `[]` during `preview`. |
| S→C | `state.round.previous` | Artist-only, preview: last failed drawing, for the piggyback choice. |
| S→C | `state.result.strokes` | Final canvas, shown on the results screen. |
| S→C | `draw {stroke,color,width,points}` | Append points to a stroke. Sent to everyone **except** the artist. |
| C→S | `draw {stroke,color,width,points}` | Artist appends ≤200 points to stroke `id` (int). Color/width fixed at stroke creation. |
| C→S | `choose {piggyback}` | Preview only: seed the canvas with the previous drawing or blank. |

Coordinates are normalized `[x,y]` in `0..1`, rounded to 4 dp; width is a
fraction of canvas side (server clamps to 0.003–0.05); colors are `#rrggbb`.

Implicit server rules the client must mirror (currently hard-coded in
`protocol.js` `LIMITS`, overridable if the server ever sends `state.limits`):

- ≤ 200 points per `draw` message (extra points silently truncated).
- ≤ 4000 points per round (a chunk that would exceed it is silently dropped).
- 80 messages/s per socket (excess silently dropped). Client flushes every 40 ms.
- Draws outside `drawing` or from a non-artist are silently ignored.

## Client model (`static/canvas.js`)

```
Board
  committed : Map<id, Stroke>   last server view (snapshot + deltas)
  pending   : Map<id, Stroke>   artist's own strokes not yet seen in a snapshot
  ghost     : Stroke[]          faint underlay (piggyback preview)
  round     : number            clears everything when it changes
```

- **Snapshot** (`state`): `committed = snapshot`. For the artist, each pending
  stroke survives only if the server's copy is a strict prefix of it
  (longest-prefix wins); otherwise the server copy wins. Full redraw.
- **Delta** (`draw`): append to `committed`, draw only the new segment.
- **Local input**: points are clamped/rounded exactly like the server, so local
  and server copies are byte-identical prefixes. Stroke ids are
  `max(existing id) + 1`, which can't collide with piggybacked strokes and
  stays valid across reconnects.
- **Budget**: the board counts points the server already holds plus points
  sent, and stops inking at the round limit instead of letting the server
  silently drop chunks.
- **Render**: device-pixel-ratio aware; full redraw on resize/snapshot,
  incremental segments for deltas and local ink.

## Known gaps / proposed backend changes (not done, backend owner's call)

Ordered by value. Each is additive; the adapter is written to accept both forms.

1. **Seq numbers on deltas** (`draw.seq`, `state.canvas_seq`). Lets the client
   drop deltas already covered by a snapshot, and detect gaps → send `sync`.
   Today ordering on a single socket makes this unnecessary, but it breaks if
   deltas ever go through a different channel (e.g. a broadcast fan-out pod).
2. **Echo or ack to the artist** (`draw_ack {stroke, count}` or rejected
   chunks). Removes the "silent drop" divergence; the client would then
   re-render the server's truth immediately instead of at the next snapshot.
3. **Send limits in state** (`state.limits = {chunk, round_points, rate}`), so
   the client stops hard-coding them.
4. **Stroke-level ops**: `undo {stroke}` / `clear`. Model already keys strokes
   by id, so this is a `committed.delete(id)` + redraw on the client.
5. **Explicit `stroke_end`** if the server ever smooths or simplifies strokes.

## Testing

- Manual: `python -m speeddraw.server --mode dev`, open two browsers (separate
  cookie jars / one incognito), create + join, start, draw as artist.
- Playwright: two contexts on the same lobby; assert the guesser's board
  stroke/point counts equal the artist's after a draw (exposed via
  `window.__sd.boards`).
