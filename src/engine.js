// EscapeMe — motor genérico de "bucles temporales".
// Cada vida dura LIFE_TICKS ticks. Las entradas del jugador se graban tick a tick
// y en las vidas siguientes se reproducen como "ecos" que vuelven a simular
// exactamente la misma física sobre el mundo reiniciado.
import { t } from './i18n.js';

export const FPS = 60;
export const LIFE_SECONDS = 45;
export const LIFE_TICKS = FPS * LIFE_SECONDS;
export const MAX_ECHOES = 4; // más ecos = más trabajo por cuadro; al pasarse se borra el más viejo
const MAX_STEPS_PER_FRAME = 4; // evita la "espiral de la muerte" si un cuadro se atrasa
const TRAIL_TICKS = FPS * 5;    // el rastro de los ecos muestra los próximos 5 s

const GRAVITY = 0.5;
const SPEED = 3.2;
const JUMP_V = 9;
const MAX_FALL = 12;
export const BODY_W = 22;
export const BODY_H = 46;

export const IN = { L: 1, R: 2, J: 4, E: 8 };

// ---------------------------------------------------------------- Input
export class Input {
  constructor() {
    this.down = new Set();
    this.pressed = new Set(); // flancos (solo el primer tick)
    this.typed = [];          // teclas para teclados numéricos (no se graban)
    this.handlers = {};
    addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      const k = e.key.toLowerCase();
      if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'backspace'].includes(k)) e.preventDefault();
      if (!this.down.has(k)) this.pressed.add(k);
      if (/^[0-9]$/.test(k) || k === 'backspace' || k === 'enter') this.typed.push(k);
      this.down.add(k);
      this.handlers[k]?.();
    });
    addEventListener('keyup', (e) => this.down.delete(e.key.toLowerCase()));
    addEventListener('blur', () => this.down.clear());
  }
  on(key, fn) { this.handlers[key] = fn; }
  any(...keys) { return keys.some((k) => this.down.has(k)); }
  anyPressed(...keys) { return keys.some((k) => this.pressed.has(k)); }
  sample() {
    let bits = 0;
    if (this.any('arrowleft', 'a')) bits |= IN.L;
    if (this.any('arrowright', 'd')) bits |= IN.R;
    if (this.any('arrowup', 'w', ' ')) bits |= IN.J;
    if (this.anyPressed('e')) bits |= IN.E;
    this.pressed.clear();
    return bits;
  }
  takeTyped() { const k = this.typed; this.typed = []; return k; }
  reset() { this.pressed.clear(); this.typed = []; }
}

// ---------------------------------------------------------------- Física
const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

function makeBody(spawn, ghost, index, rec) {
  return {
    x: spawn.x, y: spawn.y, w: BODY_W, h: BODY_H,
    vx: 0, vy: 0, dx: 0, onGround: false, facing: 1, walk: 0, riding: null,
    ghost, index, rec, alive: true,
  };
}

function simulate(b, inp, solids, platforms, nPlatforms = platforms.length) {
  const startX = b.x;
  const dir = (inp & IN.R ? 1 : 0) - (inp & IN.L ? 1 : 0);
  b.vx = dir * SPEED;
  if (dir) b.facing = dir;
  b.walk = dir && b.onGround ? b.walk + 1 : 0;
  if (inp & IN.J && b.onGround) b.vy = -JUMP_V;
  b.vy = Math.min(b.vy + GRAVITY, MAX_FALL);

  // Si viajo sobre la cabeza de otro eco, me arrastra.
  if (b.riding) b.x += b.riding.dx;

  b.x += b.vx;
  for (const s of solids) {
    if (!overlap(b, s)) continue;
    const pushL = b.x + b.w - s.x, pushR = s.x + s.w - b.x;
    b.x = pushL < pushR ? s.x - b.w : s.x + s.w;
  }

  const prevBottom = b.y + b.h;
  b.y += b.vy;
  b.onGround = false;
  b.riding = null;
  for (const s of solids) {
    if (!overlap(b, s)) continue;
    if (b.vy > 0) { b.y = s.y - b.h; b.onGround = true; }
    else { b.y = s.y + s.h; }
    b.vy = 0;
  }
  // Plataformas de un solo sentido: las cabezas de los ecos.
  if (b.vy >= 0) {
    for (let i = 0; i < nPlatforms; i++) {
      const p = platforms[i];
      if (p === b || !p.alive) continue;
      if (b.x + b.w > p.x + 2 && b.x < p.x + p.w - 2 && prevBottom <= p.y + 1 && b.y + b.h >= p.y) {
        b.y = p.y - b.h; b.vy = 0; b.onGround = true; b.riding = p;
      }
    }
  }
  b.dx = b.x - startX;
}

// ---------------------------------------------------------------- Juego
export class Game {
  constructor(canvas, input, hooks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.input = input;
    this.hooks = hooks; // { onHud, onNote }
    this.room = null;
    this.running = false;
    this.acc = 0;
    this.last = 0;
    this.frame = 0;
    requestAnimationFrame((ts) => this.loop(ts));
  }

  load(room) {
    this.room = room;
    this.session = room.createSession?.() ?? {}; // datos fijos de la partida (p. ej. un código)
    this.history = [];
    this.life = 1;
    this.notes = [];
    this.toastMsg = null;
    this.bg = null;
    this.startLife();
    this.running = true;
  }

  startLife() {
    this.tick = 0;
    this.state = this.room.createState(this.session);
    this.recording = { inputs: [], path: [], life: this.life };
    this.echoes = this.history.map((rec, i) => makeBody(this.room.spawn, true, i, rec));
    this.player = makeBody(this.room.spawn, false, this.history.length, null);
    this.bodies = [...this.echoes, this.player];
    this.phase = 'play';
    this.phaseT = 0;
    this.input.reset();
    this.hooks.onLifeStart?.(this.life);
  }

  endLife() {
    if (this.phase !== 'play') return;
    this.phase = 'dying';
    this.phaseT = 75;
    this.hooks.onDeath?.();
  }

  win() {
    if (this.phase !== 'play') return;
    this.phase = 'won';
    this.phaseT = 0;
    this.hooks.onWin?.();
  }

  toast(text, ticks = 150) { this.toastMsg = { text, t: ticks }; }

  addNote(note) {
    if (!this.notes.includes(note.id)) {
      this.notes.push(note.id);
      this.hooks.onNote?.(note);
    }
    this.toast(t('game.noted', { t: t(note.title) }));
  }

  step() {
    this.frame++;
    if (this.toastMsg && --this.toastMsg.t <= 0) this.toastMsg = null;
    const room = this.room;

    if (this.phase === 'dying') {
      if (--this.phaseT <= 0) {
        // Si la vida terminó antes (K), el eco se queda quieto hasta los 10 s.
        const rec = this.recording;
        const last = rec.path[rec.path.length - 1] || [room.spawn.x, room.spawn.y];
        while (rec.inputs.length < LIFE_TICKS) { rec.inputs.push(0); rec.path.push(last); }
        this.history.push(rec);
        if (this.history.length > MAX_ECHOES) {
          this.history.shift();
          this.toast(t('game.faded'));
        }
        this.life++;
        this.startLife();
      }
      return;
    }
    if (this.phase === 'won') { this.phaseT++; room.updateWon?.(this.state, this); return; }

    let pIn = this.input.sample();
    const typed = this.input.takeTyped();
    if (room.capturesInput?.(this.state)) {
      for (const k of typed) room.onKey(this.state, k, this);
      pIn &= IN.E; // con un teclado abierto, el detective se queda quieto
    }
    this.recording.inputs.push(pIn);

    const solids = room.solids(this.state);
    // Ecos primero, en orden: cada uno sólo puede pararse sobre los anteriores
    // (los posteriores no existían cuando se grabó, y así la repetición es exacta).
    for (const e of this.echoes) {
      if (!e.alive) continue;
      if (this.tick >= e.rec.inputs.length) { e.alive = false; continue; }
      const inp = e.rec.inputs[this.tick];
      simulate(e, inp, solids, this.echoes, e.index);
      if (inp & IN.E) room.interact(this.state, e, this);
    }
    simulate(this.player, pIn, solids, this.echoes);
    if (pIn & IN.E) room.interact(this.state, this.player, this);
    this.recording.path.push([this.player.x, this.player.y]);

    room.update(this.state, this.bodies, this);

    this.tick++;
    if (this.tick >= LIFE_TICKS) this.endLife();
  }

  loop(ts) {
    const dt = Math.min(100, ts - (this.last || ts));
    this.last = ts;
    if (this.running) {
      this.acc += dt;
      let n = 0;
      while (this.acc >= 1000 / FPS && n < MAX_STEPS_PER_FRAME) { this.step(); this.acc -= 1000 / FPS; n++; }
      if (n === MAX_STEPS_PER_FRAME) this.acc = 0;
      this.render();
      this.hooks.onHud?.(this);
    }
    requestAnimationFrame((tt) => this.loop(tt));
  }

  // ------------------------------------------------------------ Render
  staticLayer() {
    if (!this.bg) {
      this.bg = document.createElement('canvas');
      this.bg.width = this.canvas.width; this.bg.height = this.canvas.height;
      this.room.drawStatic(this.bg.getContext('2d'), this.session);
    }
    return this.bg;
  }

  render() {
    const { ctx, room, state } = this;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.save();
    ctx.drawImage(this.staticLayer(), 0, 0);
    room.drawBackground(ctx, state, this);

    // Rastro de los ecos: dónde van a estar en los próximos segundos (un trazo por eco).
    const trailEnd = this.tick + TRAIL_TICKS;
    for (const e of this.echoes) {
      if (!e.alive) continue;
      const path = e.rec.path;
      ctx.fillStyle = `hsla(${echoHue(e.rec.life)},80%,75%,0.2)`;
      ctx.beginPath();
      for (let i = this.tick - (this.tick % 6) + 6; i < path.length && i < trailEnd; i += 6) {
        ctx.rect(path[i][0] + BODY_W / 2 - 1.5, path[i][1] + BODY_H - 3, 3, 3);
      }
      ctx.fill();
    }
    for (const e of this.echoes) if (e.alive) drawDetective(ctx, e, this.frame);
    drawDetective(ctx, this.player, this.frame, room.playerHasItem?.(state));

    room.drawForeground?.(ctx, state, this);

    // Indicación de interacción.
    const prompt = this.phase === 'play' && room.prompt?.(state, this.player, this);
    if (prompt) {
      const p = this.player;
      ctx.font = 'bold 13px Georgia, serif';
      const tw = ctx.measureText(prompt).width + 16;
      const bx = Math.max(4, Math.min(W - tw - 4, p.x + p.w / 2 - tw / 2));
      ctx.fillStyle = 'rgba(20,12,6,0.85)';
      roundRect(ctx, bx, p.y - 34, tw, 22, 5); ctx.fill();
      ctx.strokeStyle = '#c9a45c'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#f3e3c0'; ctx.textAlign = 'center';
      ctx.fillText(prompt, bx + tw / 2, p.y - 18);
    }

    room.drawOverlay?.(ctx, state, this);

    if (this.toastMsg) {
      ctx.globalAlpha = Math.min(1, this.toastMsg.t / 20);
      ctx.font = 'italic 16px Georgia, serif';
      const tw = ctx.measureText(this.toastMsg.text).width + 30;
      ctx.fillStyle = 'rgba(20,12,6,0.88)';
      roundRect(ctx, W / 2 - tw / 2, 52, tw, 32, 8); ctx.fill();
      ctx.strokeStyle = '#c9a45c'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#f3e3c0'; ctx.textAlign = 'center';
      ctx.fillText(this.toastMsg.text, W / 2, 73);
      ctx.globalAlpha = 1;
    }

    // Últimos segundos: la habitación se desdibuja.
    const left = LIFE_TICKS - this.tick;
    if (this.phase === 'play' && left < 120) {
      ctx.fillStyle = `rgba(120,160,220,${(1 - left / 120) * 0.25})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (this.phase === 'dying') {
      const k = 1 - this.phaseT / 75;
      ctx.fillStyle = `rgba(225,235,255,${Math.min(0.92, k * 1.4)})`;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = Math.min(1, k * 2);
      ctx.fillStyle = '#2a2a40'; ctx.textAlign = 'center';
      ctx.font = 'bold 34px Georgia, serif';
      ctx.fillText(t('game.repeat'), W / 2, H / 2 - 10);
      ctx.font = 'italic 18px Georgia, serif';
      ctx.fillText(t('game.becomes', { a: this.life, b: this.life + 1 }), W / 2, H / 2 + 24);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }
}

// Color estable por número de vida (no cambia cuando se borra el eco más viejo).
export const echoHue = (life) => (153 + life * 47) % 360;

export function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Halo de los ecos pre-renderizado (shadowBlur por figura era muy caro).
const glowCache = new Map();
function glowSprite(hue) {
  let c = glowCache.get(hue);
  if (!c) {
    c = document.createElement('canvas');
    c.width = 64; c.height = 80;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 42, 4, 32, 42, 36);
    grad.addColorStop(0, `hsla(${hue},90%,70%,.45)`);
    grad.addColorStop(1, `hsla(${hue},90%,70%,0)`);
    g.fillStyle = grad; g.fillRect(0, 0, 64, 80);
    glowCache.set(hue, c);
  }
  return c;
}

// Detective con gorro de cazador, capa y pipa. Los ecos se dibujan translúcidos.
function drawDetective(ctx, b, frame, carrying) {
  const g = b.ghost;
  const hue = echoHue(b.rec ? b.rec.life : b.index + 1);
  const x = b.x, y = b.y, f = b.facing;
  const cx = x + b.w / 2;
  if (g) {
    ctx.drawImage(glowSprite(hue), cx - 32, y - 18);
    ctx.globalAlpha = 0.6;
  }
  const C = g
    ? { coat: `hsl(${hue},60%,70%)`, dark: `hsl(${hue},50%,45%)`, skin: `hsl(${hue},70%,88%)`, hat: `hsl(${hue},55%,62%)` }
    : { coat: '#6b5238', dark: '#2b2018', skin: '#ecc9a0', hat: '#8c7650' };
  // piernas
  const sw = b.walk ? Math.sin(b.walk * 0.35) * 4 : 0;
  ctx.fillStyle = C.dark;
  ctx.fillRect(cx - 6 + sw, y + 34, 5, 12);
  ctx.fillRect(cx + 1 - sw, y + 34, 5, 12);
  // abrigo
  ctx.fillStyle = C.coat;
  ctx.beginPath();
  ctx.moveTo(cx - 7, y + 15); ctx.lineTo(cx + 7, y + 15);
  ctx.lineTo(cx + 10, y + 37); ctx.lineTo(cx - 10, y + 37); ctx.closePath(); ctx.fill();
  // capa
  ctx.fillStyle = C.hat;
  ctx.beginPath();
  ctx.moveTo(cx - 9, y + 16); ctx.lineTo(cx + 9, y + 16);
  ctx.lineTo(cx + 11, y + 25); ctx.lineTo(cx - 11, y + 25); ctx.closePath(); ctx.fill();
  // cabeza
  ctx.fillStyle = C.skin;
  ctx.beginPath(); ctx.arc(cx + f, y + 9, 6, 0, Math.PI * 2); ctx.fill();
  // gorro deerstalker
  ctx.fillStyle = C.hat;
  ctx.beginPath(); ctx.ellipse(cx + f, y + 4, 7, 4.5, 0, Math.PI, 0); ctx.fill();
  ctx.fillRect(cx - 9, y + 3, 18, 2.5);
  if (!g) {
    // pipa
    ctx.strokeStyle = '#3a2412'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx + f * 5, y + 12); ctx.lineTo(cx + f * 10, y + 14); ctx.stroke();
    ctx.fillStyle = '#3a2412'; ctx.fillRect(cx + f * 10 - 2, y + 10, 4, 5);
    if (frame % 90 < 45) {
      ctx.fillStyle = 'rgba(220,220,220,.35)';
      ctx.beginPath(); ctx.arc(cx + f * 11, y + 5 - (frame % 45) / 6, 2 + (frame % 45) / 20, 0, 7); ctx.fill();
    }
  }
  if (carrying) {
    ctx.fillStyle = '#ffd86b';
    ctx.beginPath(); ctx.arc(cx + f * 11, y + 27, 3, 0, 7); ctx.fill();
    ctx.fillRect(cx + f * 11 - (f > 0 ? 0 : 7), y + 26, 7, 2);
  }
  ctx.globalAlpha = 1;
  if (g) {
    ctx.font = 'bold 11px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = `hsla(${hue},90%,80%,.9)`;
    ctx.fillText(t('hud.life', { n: b.rec.life }), cx, y - 6);
  }
}
