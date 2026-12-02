// Sala 1 — 221B Baker Street.
//
// Objetivos (la puerta necesita la LLAVE y la COMBINACIÓN del candado):
//  1. Caja fuerte: se abre si se tiran los dos cordones de las campanillas casi a la vez
//     (están demasiado lejos para una sola persona). Adentro está la clave del cifrado
//     de los "Hombres Danzantes", que queda en la libreta para las vidas siguientes.
//  2. Combinación: está escrita en la pared con Hombres Danzantes (aleatoria por partida).
//  3. Reja: la tabla suelta bajo la alfombra la levanta sólo mientras alguien la pisa.
//  4. Llave: en un estante alto; hay que subirse a la cabeza de un eco.
//
// Solución mínima (3 vidas, muy ajustada):
//  Vida 1: ir al cordón izquierdo, esperar ~2,4 s, tirar, y quedarse sobre la tabla suelta.
//  Vida 2: correr al cordón derecho y tirar a la vez → leer la clave en la caja fuerte →
//          cruzar la reja y quedarse debajo de la llave.
//  Vida 3: cruzar la reja, subirse al eco 2, tomar la llave e ingresar la combinación.
import { roundRect } from '../engine.js';
import { t, register } from '../i18n.js';

const FLOOR = 470, CEIL = 40;
const PLATE = { x: 150, w: 64 };
const GATE = { x: 500, w: 16, lift: 120 };
const KEY = { x: 705, y: 300, w: 16, h: 20 };
const DOOR = { x: 862, y: 378, w: 58, h: 92 };
const SAFE = { x: 436, y: 292, w: 40, h: 44 };
const CORD_A = 30, CORD_B = 487;
const CORD_TICKS = 72;      // cuánto tarda un cordón en volver a su lugar (1,2 s)
const CIPHER = { x: 548, y: 168, gap: 30 };

register({
  es: {
    'bs.name': '221B Baker Street', 'bs.era': 'Londres, 1891',
    'bs.intro.1': 'Niebla sobre Londres. Despertás en el estudio de Baker Street, con la puerta cerrada con llave y con candado… y un reloj de bolsillo que sólo marca {s} segundos.',
    'bs.intro.2': 'Cuando el tiempo se agota, todo vuelve a empezar. Pero tus vidas anteriores siguen ahí, repitiendo cada paso. Un caso que ningún detective podría resolver solo.',
    'bs.mycroft.t': 'Telegrama de Mycroft',
    'bs.mycroft.x': 'Sherlock: esta habitación se repite cada {s} segundos. Tus versiones anteriores repetirán exactamente lo que hiciste. No estás solo: estás contigo. — M.H.',
    'bs.watson.t': 'Nota de Watson',
    'bs.watson.x': 'Holmes, la tabla suelta bajo la alfombra persa levanta la reja de hierro… pero sólo mientras alguien la esté pisando.',
    'bs.hudson.t': 'Nota de la Sra. Hudson',
    'bs.hudson.x': 'Dejé la llave en el estante alto de la biblioteca: ni de un salto se alcanza, harían falta los hombros de un amigo. Y usted, Sr. Holmes, le puso a la puerta un candado de tres cifras y anotó la combinación en la pared con esos monigotes bailarines suyos.',
    'bs.safe.t': 'La caja fuerte',
    'bs.safe.x': 'Las dos campanillas de servicio están conectadas a la cerradura: hay que tirar de AMBOS cordones casi al mismo tiempo. Cada cordón vuelve a su lugar en poco más de un segundo.',
    'bs.legend.t': 'Clave de los Hombres Danzantes',
    'bs.legend.x': 'Cada figura representa un dígito:',
    'bs.safeOpen': '¡Clic! La caja fuerte se abrió.',
    'bs.keyGot': '¡La llave de la puerta!',
    'bs.codeOk': 'El candado se abrió.',
    'bs.codeBad': 'Combinación incorrecta.',
    'bs.needKey': 'Todavía falta la llave.',
    'bs.p.cord': '[E] Tirar del cordón',
    'bs.p.safe': '[E] Examinar la caja fuerte',
    'bs.p.padlock': '[E] Candado de combinación',
    'bs.p.open': '[E] Abrir la puerta',
    'bs.p.needKey': 'Falta la llave',
    'bs.kp.title': 'Combinación',
    'bs.kp.help': '0-9 ingresar · ⌫ borrar · E cerrar',
  },
  en: {
    'bs.name': '221B Baker Street', 'bs.era': 'London, 1891',
    'bs.intro.1': 'Fog over London. You wake up in the Baker Street study, the door locked and padlocked… and a pocket watch that only counts {s} seconds.',
    'bs.intro.2': 'When time runs out, everything starts again. But your previous lives are still there, repeating every step. A case no detective could solve alone.',
    'bs.mycroft.t': "Mycroft's telegram",
    'bs.mycroft.x': 'Sherlock: this room repeats every {s} seconds. Your previous selves will repeat exactly what you did. You are not alone: you are with yourself. — M.H.',
    'bs.watson.t': "Watson's note",
    'bs.watson.x': 'Holmes, the loose floorboard under the Persian rug raises the iron gate… but only while someone is standing on it.',
    'bs.hudson.t': "Mrs. Hudson's note",
    'bs.hudson.x': "I left the key on the high shelf of the bookcase: you can't reach it even by jumping, you'd need a friend's shoulders. And you, Mr. Holmes, put a three-digit padlock on the door and wrote the combination on the wall with those dancing stick figures of yours.",
    'bs.safe.t': 'The safe',
    'bs.safe.x': 'Both servant bells are wired to the lock: BOTH cords must be pulled at almost the same time. Each cord springs back in just over a second.',
    'bs.legend.t': 'Dancing Men key',
    'bs.legend.x': 'Each figure stands for a digit:',
    'bs.safeOpen': 'Click! The safe swung open.',
    'bs.keyGot': 'The door key!',
    'bs.codeOk': 'The padlock clicks open.',
    'bs.codeBad': 'Wrong combination.',
    'bs.needKey': 'You still need the key.',
    'bs.p.cord': '[E] Pull the bell cord',
    'bs.p.safe': '[E] Examine the safe',
    'bs.p.padlock': '[E] Combination padlock',
    'bs.p.open': '[E] Open the door',
    'bs.p.needKey': 'Key needed',
    'bs.kp.title': 'Combination',
    'bs.kp.help': '0-9 enter · ⌫ delete · E close',
  },
});

const NOTES = {
  mycroft: { id: 'mycroft', title: 'bs.mycroft.t', text: 'bs.mycroft.x' },
  watson: { id: 'watson', title: 'bs.watson.t', text: 'bs.watson.x' },
  hudson: { id: 'hudson', title: 'bs.hudson.t', text: 'bs.hudson.x' },
  safe: { id: 'safe', title: 'bs.safe.t', text: 'bs.safe.x' },
  legend: { id: 'legend', title: 'bs.legend.t', text: 'bs.legend.x', draw: drawLegend },
};

// Objetos con los que se interactúa: centro x y radio de alcance.
const SPOTS = [
  { id: 'cordA', cx: CORD_A, r: 18, echoes: true },
  { id: 'mycroft', cx: 88, r: 40 },
  { id: 'watson', cx: 258, r: 34 },
  { id: 'safe', cx: SAFE.x + SAFE.w / 2, r: 22 },
  { id: 'cordB', cx: CORD_B, r: 16, echoes: true },
  { id: 'hudson', cx: 560, r: 26 },
  { id: 'door', cx: DOOR.x + DOOR.w / 2, r: 38 },
];

function spotFor(b, ghost) {
  if (b.y + b.h < FLOOR - 60) return null;
  const c = b.x + b.w / 2;
  let best = null, bd = Infinity;
  for (const s of SPOTS) {
    if (ghost && !s.echoes) continue;
    const d = Math.abs(c - s.cx);
    if (d <= s.r + b.w / 2 && d < bd) { best = s; bd = d; }
  }
  return best;
}

const gateBottom = (open) => FLOOR - open * GATE.lift;

export const bakerStreet = {
  id: 'baker-street',
  name: 'bs.name',
  era: 'bs.era',
  intro: ['bs.intro.1', 'bs.intro.2'],
  available: true,
  par: 3,
  notes: NOTES,
  spawn: { x: 60, y: FLOOR - 46 },

  createSession() {
    let code;
    do { code = Array.from({ length: 3 }, () => Math.floor(Math.random() * 10)); } while (code[0] === code[1] && code[1] === code[2]);
    return { code };
  },

  createState(session) {
    return {
      session, gate: 0, plate: false, jammed: false, key: false, door: 0,
      cordA: 0, cordB: 0, safe: false, codeOk: false, keypad: null, kpErr: 0,
    };
  },

  solids(s) {
    return [
      { x: 0, y: FLOOR, w: 960, h: 70 },
      { x: 0, y: 0, w: 960, h: CEIL },
      { x: 0, y: 0, w: 20, h: 540 },
      { x: 940, y: 0, w: 20, h: 540 },
      { x: GATE.x, y: CEIL, w: GATE.w, h: gateBottom(s.gate) - CEIL },
    ];
  },

  update(s, bodies, game) {
    // Tabla suelta → reja
    s.plate = bodies.some((b) => b.alive && b.x + b.w > PLATE.x + 4 && b.x < PLATE.x + PLATE.w - 4 && Math.abs(b.y + b.h - FLOOR) < 0.5);
    s.jammed = false;
    if (s.plate) s.gate = Math.min(1, s.gate + 0.06);
    else if (s.gate > 0) {
      const next = Math.max(0, s.gate - 0.04);
      const blocked = bodies.some((b) => b.alive && b.x + b.w > GATE.x && b.x < GATE.x + GATE.w && b.y < gateBottom(next));
      if (blocked) s.jammed = true; else s.gate = next;
    }
    // Cordones → caja fuerte
    if (s.cordA > 0) s.cordA--;
    if (s.cordB > 0) s.cordB--;
    if (!s.safe && s.cordA > 0 && s.cordB > 0) { s.safe = true; game.toast(t('bs.safeOpen')); }
    // Llave
    const p = game.player;
    if (!s.key && p.x < KEY.x + KEY.w && p.x + p.w > KEY.x && p.y < KEY.y + KEY.h && p.y + p.h > KEY.y) {
      s.key = true;
      game.toast(t('bs.keyGot'));
    }
    if (s.kpErr > 0) s.kpErr--;
  },

  updateWon(s) { s.door = Math.min(1, s.door + 0.03); },

  playerHasItem: (s) => s.key,

  capturesInput: (s) => s.keypad !== null,

  onKey(s, k, game) {
    if (k === 'backspace') { s.keypad = s.keypad.slice(0, -1); return; }
    if (!/^[0-9]$/.test(k)) return;
    s.keypad += k;
    if (s.keypad.length < 3) return;
    if (s.keypad === s.session.code.join('')) {
      s.codeOk = true; s.keypad = null;
      if (s.key) game.win();
      else game.toast(t('bs.codeOk') + ' ' + t('bs.needKey'));
    } else {
      s.keypad = ''; s.kpErr = 40;
      game.toast(t('bs.codeBad'), 70);
    }
  },

  prompt(s, p, game) {
    if (s.keypad !== null) return null;
    const spot = spotFor(p, false);
    if (!spot) return null;
    switch (spot.id) {
      case 'cordA': case 'cordB': return t('bs.p.cord');
      case 'safe':
        if (!s.safe) return t('bs.p.safe');
        return t('game.read', { t: t('bs.legend.t') });
      case 'door':
        if (!s.codeOk) return t('bs.p.padlock');
        return s.key ? t('bs.p.open') : t('bs.p.needKey');
      default: return t('game.read', { t: t(NOTES[spot.id].title) });
    }
  },

  interact(s, b, game) {
    if (!b.ghost && s.keypad !== null) { s.keypad = null; return; }
    const spot = spotFor(b, b.ghost);
    if (!spot) return;
    switch (spot.id) {
      case 'cordA': s.cordA = CORD_TICKS; break;
      case 'cordB': s.cordB = CORD_TICKS; break;
      case 'safe': game.addNote(s.safe ? NOTES.legend : NOTES.safe); break;
      case 'door':
        if (!s.codeOk) s.keypad = '';
        else if (s.key) game.win();
        else game.toast(t('bs.needKey'));
        break;
      default: game.addNote(NOTES[spot.id]);
    }
  },

  // ============================================================== Dibujo
  // Capa estática: se dibuja una sola vez por partida.
  drawStatic(ctx, session) {
    // Papel tapiz
    ctx.fillStyle = '#3d2a22'; ctx.fillRect(0, 0, 960, 540);
    for (let x = 0; x < 960; x += 28) {
      ctx.fillStyle = '#47322a'; ctx.fillRect(x, CEIL, 12, 330);
      ctx.fillStyle = 'rgba(201,164,92,0.10)';
      for (let y = CEIL + 20; y < 360; y += 40) {
        ctx.beginPath(); ctx.arc(x + 20, y + ((x / 28) % 2) * 20, 3, 0, 7); ctx.fill();
      }
    }
    // Moldura del techo
    ctx.fillStyle = '#1e140e'; ctx.fillRect(0, 0, 960, CEIL);
    ctx.fillStyle = '#5a4228'; ctx.fillRect(0, CEIL - 6, 960, 6);
    // Zócalo
    ctx.fillStyle = '#2b1c13'; ctx.fillRect(0, 360, 960, 110);
    ctx.fillStyle = '#5a4228'; ctx.fillRect(0, 356, 960, 5);
    ctx.strokeStyle = '#3c281b'; ctx.lineWidth = 2;
    for (let x = 30; x < 940; x += 90) ctx.strokeRect(x, 375, 70, 80);
    // Piso
    ctx.fillStyle = '#4e321e'; ctx.fillRect(0, FLOOR, 960, 70);
    ctx.strokeStyle = '#3a2414'; ctx.lineWidth = 1;
    for (let y = FLOOR + 12; y < 540; y += 14) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(960, y); ctx.stroke(); }

    drawDesk(ctx);
    drawRug(ctx);
    drawArmchair(ctx);
    drawFireplace(ctx);
    drawShelf(ctx);
    // Hombres Danzantes con tiza: la combinación de esta partida
    ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.fillRect(CIPHER.x - 22, CIPHER.y - 12, CIPHER.gap * 3 + 14, 62);
    session.code.forEach((d, i) => drawDancer(ctx, CIPHER.x + i * CIPHER.gap, CIPHER.y, 1, d, 'rgba(235,230,215,.85)', 2));
    ctx.strokeStyle = 'rgba(235,230,215,.5)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(CIPHER.x - 14, CIPHER.y + 46); ctx.lineTo(CIPHER.x + CIPHER.gap * 2 + 14, CIPHER.y + 46); ctx.stroke();
  },

  drawBackground(ctx, s, game) {
    const f = game.frame;
    drawWindow(ctx, f);
    drawPlate(ctx, s);
    drawFire(ctx, f);
    drawClock(ctx, f);
    drawSafe(ctx, s, f);
    drawCord(ctx, CORD_A, s.cordA);
    drawCord(ctx, CORD_B, s.cordB);
    drawWallNote(ctx, 548, 300, game.notes.includes('hudson'));
    if (!game.notes.includes('mycroft')) drawMark(ctx, 95, 392);
    if (!game.notes.includes('watson')) drawMark(ctx, 262, 404);
    drawKey(ctx, s, f);
    drawDoor(ctx, s);
  },

  drawForeground(ctx, s, game) {
    drawGate(ctx, s);
    const fl = 0.5 + 0.5 * Math.sin(game.frame * 0.13) * Math.sin(game.frame * 0.07);
    ctx.globalAlpha = 0.75 + fl * 0.25;
    ctx.drawImage(sprite('fireLight', 760, 760, (g) => {
      const gr = g.createRadialGradient(380, 380, 10, 380, 380, 380);
      gr.addColorStop(0, 'rgba(255,150,60,.16)'); gr.addColorStop(1, 'rgba(255,150,60,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 760, 760);
    }), 360 - 380, 430 - 380);
    ctx.globalAlpha = 1;
    ctx.drawImage(sprite('vignette', 960, 540, (g) => {
      const v = g.createRadialGradient(480, 290, 250, 480, 290, 620);
      v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.55)');
      g.fillStyle = v; g.fillRect(0, 0, 960, 540);
    }), 0, 0);
  },

  drawOverlay(ctx, s) {
    if (s.keypad === null) return;
    const w = 220, h = 120, x = DOOR.x - w + 20, y = 250;
    ctx.fillStyle = 'rgba(20,12,6,0.92)';
    roundRect(ctx, x, y, w, h, 10); ctx.fill();
    ctx.strokeStyle = s.kpErr ? '#d85a4a' : '#c9a45c'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#c9a45c'; ctx.font = 'bold 15px Georgia, serif'; ctx.textAlign = 'center';
    ctx.fillText(t('bs.kp.title'), x + w / 2, y + 24);
    for (let i = 0; i < 3; i++) {
      const sx = x + w / 2 - 75 + i * 52;
      ctx.fillStyle = '#2b2018'; roundRect(ctx, sx, y + 36, 46, 46, 6); ctx.fill();
      ctx.strokeStyle = '#8c7650'; ctx.lineWidth = 1; ctx.stroke();
      const d = s.keypad[i];
      if (d !== undefined) {
        ctx.fillStyle = '#f3e3c0'; ctx.font = 'bold 28px Georgia, serif';
        ctx.fillText(d, sx + 23, y + 70);
      }
    }
    ctx.fillStyle = '#a8977a'; ctx.font = '12px Georgia, serif';
    ctx.fillText(t('bs.kp.help'), x + w / 2, y + 104);
  },
};

// ---------------------------------------------------------------- Sprites cacheados
const sprites = new Map();
function sprite(name, w, h, paint) {
  let c = sprites.get(name);
  if (!c) {
    c = document.createElement('canvas'); c.width = w; c.height = h;
    paint(c.getContext('2d'));
    sprites.set(name, c);
  }
  return c;
}

// ---------------------------------------------------------------- Hombres Danzantes
const ARMS = [[[-8, -8], [8, -8]], [[-6, 8], [6, 8]], [[-8, -8], [6, 8]], [[-6, 8], [8, -8]], [[-10, 0], [10, 0]]];
const LEGS = [[[-7, 12], [7, 12]], [[-2, 13], [10, 5]]];

export function drawDancer(ctx, x, y, k, digit, color, lw) {
  const arms = ARMS[digit % 5], legs = LEGS[Math.floor(digit / 5)];
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = lw; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(x, y + 5 * k, 4 * k, 0, 7); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x, y + 9 * k); ctx.lineTo(x, y + 24 * k);
  for (const [ax, ay] of arms) { ctx.moveTo(x, y + 13 * k); ctx.lineTo(x + ax * k, y + 13 * k + ay * k); }
  for (const [lx, ly] of legs) { ctx.moveTo(x, y + 24 * k); ctx.lineTo(x + lx * k, y + 24 * k + ly * k); }
  ctx.stroke();
  ctx.lineCap = 'butt';
}

// Dibujo de la clave para la libreta (canvas del DOM).
function drawLegend(canvas) {
  canvas.width = 220; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.textAlign = 'center'; ctx.font = 'bold 13px Georgia, serif';
  for (let d = 0; d < 10; d++) {
    const cx = 22 + (d % 5) * 44, cy = 6 + Math.floor(d / 5) * 64;
    drawDancer(ctx, cx, cy, 0.95, d, '#2a1c12', 2);
    ctx.fillStyle = '#8c2a2a'; ctx.fillText(String(d), cx, cy + 56);
  }
}

// ---------------------------------------------------------------- Partes estáticas
function drawDesk(ctx) {
  const x = 40;
  ctx.fillStyle = '#5c3a1f'; ctx.fillRect(x, 418, 95, 10);
  ctx.fillStyle = '#3e2613'; ctx.fillRect(x + 4, 428, 8, 42); ctx.fillRect(x + 83, 428, 8, 42); ctx.fillRect(x + 4, 428, 87, 16);
  ctx.fillStyle = 'rgba(140,220,160,.7)'; ctx.fillRect(x + 10, 402, 6, 16);
  ctx.fillStyle = 'rgba(220,120,200,.7)'; ctx.fillRect(x + 20, 406, 6, 12);
  ctx.strokeStyle = '#ccc'; ctx.lineWidth = 1; ctx.strokeRect(x + 10, 398, 6, 20); ctx.strokeRect(x + 20, 402, 6, 16);
  ctx.fillStyle = '#efe2c4'; ctx.save(); ctx.translate(x + 55, 412); ctx.rotate(-0.08); ctx.fillRect(-14, -5, 28, 9); ctx.restore();
  ctx.fillStyle = '#b08a3e'; ctx.fillRect(x + 78, 396, 4, 22);
  ctx.fillStyle = '#2f5a3a'; ctx.beginPath(); ctx.moveTo(x + 70, 398); ctx.lineTo(x + 90, 398); ctx.lineTo(x + 86, 386); ctx.lineTo(x + 74, 386); ctx.fill();
}

function drawRug(ctx) {
  ctx.fillStyle = '#7b2224'; ctx.fillRect(130, FLOOR - 3, 180, 6);
  ctx.fillStyle = '#c9a45c';
  for (let x = 134; x < 306; x += 8) ctx.fillRect(x, FLOOR - 2, 3, 2);
}

function drawArmchair(ctx) {
  const x = 224;
  ctx.fillStyle = '#7a1e1e'; roundRect(ctx, x, 388, 64, 60, 10); ctx.fill();
  ctx.fillStyle = '#922727'; roundRect(ctx, x + 8, 420, 48, 20, 5); ctx.fill();
  ctx.fillStyle = '#5c1414'; ctx.fillRect(x - 4, 410, 12, 40); ctx.fillRect(x + 56, 410, 12, 40);
  ctx.fillStyle = '#2b1a0e'; ctx.fillRect(x + 4, 448, 6, 22); ctx.fillRect(x + 54, 448, 6, 22);
  ctx.fillStyle = '#efe2c4'; ctx.fillRect(x + 26, 414, 16, 10);
}

function drawFireplace(ctx) {
  const x = 300;
  ctx.fillStyle = '#6b6258'; ctx.fillRect(x, 330, 120, 140);
  ctx.fillStyle = '#857a6c'; ctx.fillRect(x - 8, 322, 136, 12);
  ctx.fillStyle = '#120a06'; ctx.fillRect(x + 22, 380, 76, 90);
  ctx.fillStyle = '#8a3a6a'; ctx.beginPath(); ctx.ellipse(x + 14, 316, 12, 6, 0, 0, 7); ctx.fill(); // babucha persa
  ctx.fillStyle = '#2e1d10'; ctx.fillRect(x + 50, 296, 24, 26); // reloj
  ctx.fillStyle = '#efe2c4'; ctx.beginPath(); ctx.arc(x + 62, 306, 8, 0, 7); ctx.fill();
  // "V.R." a balazos
  ctx.fillStyle = '#140c08';
  const holes = [[0, 0], [3, 10], [6, 20], [9, 10], [12, 0], [24, 0], [24, 10], [24, 20], [30, 0], [35, 5], [30, 10], [35, 20]];
  for (const [hx, hy] of holes) { ctx.beginPath(); ctx.arc(x + 40 + hx, 222 + hy, 2, 0, 7); ctx.fill(); }
  // violín
  ctx.save(); ctx.translate(x + 104, 262); ctx.rotate(0.4);
  ctx.fillStyle = '#8a4a1a'; ctx.beginPath(); ctx.ellipse(0, 8, 8, 10, 0, 0, 7); ctx.ellipse(0, -6, 6, 8, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#2a1608'; ctx.fillRect(-1.5, -30, 3, 20);
  ctx.restore();
}

function drawShelf(ctx) {
  const x = 630, w = 180;
  ctx.fillStyle = '#3a2414'; ctx.fillRect(x, 140, w, 330);
  ctx.fillStyle = '#24160b'; ctx.fillRect(x + 8, 148, w - 16, 314);
  const colors = ['#6e1f1f', '#2f4a3a', '#3b3f6b', '#7a5a2a', '#4a2a4a', '#5a5a5a'];
  [200, 260, 322, 384, 446].forEach((sy, r) => {
    ctx.fillStyle = '#5a3a20'; ctx.fillRect(x + 4, sy, w - 8, 6);
    let bx = x + 12, i = r * 3;
    while (bx < x + w - 18) {
      const bw = 7 + ((i * 7) % 6), bh = 34 + ((i * 13) % 18);
      if (!(sy === 322 && bx > KEY.x - 30 && bx < KEY.x + 30)) { // hueco de la llave
        ctx.fillStyle = colors[i % colors.length]; ctx.fillRect(bx, sy - bh, bw, bh);
        ctx.fillStyle = 'rgba(201,164,92,.5)'; ctx.fillRect(bx, sy - bh + 6, bw, 2);
      }
      bx += bw + 1; i++;
    }
  });
}

// ---------------------------------------------------------------- Partes animadas
function drawWindow(ctx, f) {
  const x = 62, y = 120, w = 84, h = 150;
  ctx.fillStyle = '#4a5a66'; ctx.fillRect(x, y, w, h);
  ctx.drawImage(sprite('lamp', 90, 90, (g) => {
    const gr = g.createRadialGradient(45, 45, 2, 45, 45, 45);
    gr.addColorStop(0, 'rgba(255,220,140,.9)'); gr.addColorStop(1, 'rgba(255,220,140,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 90, 90);
  }), x + 20, y + 15);
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.fillStyle = 'rgba(210,220,225,.13)';
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const fx = x + ((f * 0.2 + i * 37) % (w + 40)) - 20;
    ctx.moveTo(fx + 26, y + 30 + i * 22); ctx.ellipse(fx, y + 30 + i * 22, 26, 9, 0, 0, 7);
  }
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = '#1e140e'; ctx.lineWidth = 6; ctx.strokeRect(x, y, w, h);
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w / 2, y + h); ctx.moveTo(x, y + h / 2); ctx.lineTo(x + w, y + h / 2); ctx.stroke();
  ctx.fillStyle = '#6e1f1f';
  ctx.fillRect(x - 12, y - 10, 14, h + 30); ctx.fillRect(x + w - 2, y - 10, 14, h + 30);
  ctx.fillStyle = '#4a1414'; ctx.fillRect(x - 16, y - 14, w + 32, 10);
}

function drawPlate(ctx, s) {
  const d = s.plate ? 3 : 0;
  ctx.fillStyle = s.plate ? '#8a5a2a' : '#6a4424';
  ctx.fillRect(PLATE.x, FLOOR - 4 + d, PLATE.w, 5);
  ctx.strokeStyle = s.plate ? '#ffcf6b' : '#3a2414'; ctx.lineWidth = 1;
  ctx.strokeRect(PLATE.x + 0.5, FLOOR - 4 + d + 0.5, PLATE.w - 1, 4);
  ctx.strokeStyle = s.plate ? 'rgba(255,207,107,.6)' : 'rgba(120,100,70,.5)';
  ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(PLATE.x + PLATE.w, FLOOR + 6); ctx.lineTo(GATE.x, FLOOR + 6); ctx.stroke(); ctx.setLineDash([]);
}

function drawFire(ctx, f) {
  const x = 300;
  ctx.beginPath();
  for (let i = 0; i < 7; i += 2) flame(ctx, x, i, f);
  ctx.fillStyle = '#ffcf4a'; ctx.fill();
  ctx.beginPath();
  for (let i = 1; i < 7; i += 2) flame(ctx, x, i, f);
  ctx.fillStyle = '#ff8a2a'; ctx.fill();
}
function flame(ctx, x, i, f) {
  const h = 22 + 14 * Math.abs(Math.sin(f * 0.15 + i * 1.7));
  ctx.moveTo(x + 28 + i * 10, 470); ctx.lineTo(x + 33 + i * 10, 470 - h); ctx.lineTo(x + 38 + i * 10, 470);
}

function drawClock(ctx, f) {
  const a = f * 0.05;
  ctx.strokeStyle = '#222'; ctx.lineWidth = 1.5; ctx.beginPath();
  ctx.moveTo(362, 306); ctx.lineTo(362 + Math.cos(a) * 6, 306 + Math.sin(a) * 6); ctx.stroke();
}

function drawCord(ctx, x, pulled) {
  const k = pulled / CORD_TICKS;
  const end = 340 + k * 26;
  ctx.strokeStyle = '#7a1e1e'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(x, CEIL); ctx.lineTo(x, end); ctx.stroke();
  ctx.fillStyle = '#c9a45c';
  ctx.beginPath(); ctx.moveTo(x - 6, end + 18); ctx.lineTo(x, end); ctx.lineTo(x + 6, end + 18); ctx.fill();
  if (pulled > 0) {
    ctx.strokeStyle = '#ffcf6b'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, end + 10, 14, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2); ctx.stroke();
  }
}

function drawSafe(ctx, s, f) {
  const { x, y, w, h } = SAFE;
  // campanillas sobre la caja fuerte: una por cordón
  [[x + 8, s.cordA], [x + w - 8, s.cordB]].forEach(([bx, c]) => {
    const sh = c > 0 ? Math.sin(f * 0.9) * 0.35 : 0;
    ctx.save(); ctx.translate(bx, y - 22); ctx.rotate(sh);
    ctx.fillStyle = c > 0 ? '#ffd86b' : '#a8873e';
    ctx.beginPath(); ctx.moveTo(-6, 10); ctx.quadraticCurveTo(-6, -2, 0, -2); ctx.quadraticCurveTo(6, -2, 6, 10); ctx.closePath(); ctx.fill();
    ctx.restore();
    if (c > 0) {
      ctx.strokeStyle = 'rgba(255,216,107,.5)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(bx, y - 18, 10 + (f % 20) / 2, -2.4, -0.7); ctx.stroke();
    }
  });
  ctx.fillStyle = '#2a2a2e'; ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
  if (s.safe) {
    ctx.fillStyle = '#0d0d0f'; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#efe2c4'; ctx.fillRect(x + 10, y + 26, 20, 12);
    ctx.fillStyle = '#4a4a50'; ctx.fillRect(x - 12, y, 10, h); // puerta abierta
  } else {
    ctx.fillStyle = '#4a4a50'; ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#6a6a70'; ctx.lineWidth = 1; ctx.strokeRect(x + 4, y + 4, w - 8, h - 8);
    ctx.fillStyle = '#c9a45c'; ctx.beginPath(); ctx.arc(x + w / 2, y + h / 2, 7, 0, 7); ctx.fill();
    ctx.fillStyle = '#4a4a50'; ctx.beginPath(); ctx.arc(x + w / 2, y + h / 2, 3, 0, 7); ctx.fill();
  }
}

function drawWallNote(ctx, x, y, read) {
  ctx.fillStyle = '#efe2c4'; ctx.fillRect(x, y, 24, 30);
  ctx.fillStyle = '#b33'; ctx.beginPath(); ctx.arc(x + 12, y + 3, 3, 0, 7); ctx.fill();
  ctx.fillStyle = '#7a6a50';
  for (let i = 0; i < 4; i++) ctx.fillRect(x + 4, y + 10 + i * 5, 16, 1.5);
  if (!read) drawMark(ctx, x + 12, y - 6);
}

function drawMark(ctx, x, y) {
  ctx.fillStyle = '#ffcf6b'; ctx.font = 'bold 14px Georgia'; ctx.textAlign = 'center';
  ctx.fillText('?', x, y);
}

function drawKey(ctx, s, f) {
  if (s.key) return;
  const bob = Math.sin(f * 0.08) * 2;
  ctx.drawImage(sprite('keyGlow', 56, 56, (g) => {
    const gr = g.createRadialGradient(28, 28, 1, 28, 28, 26);
    gr.addColorStop(0, 'rgba(255,216,107,.55)'); gr.addColorStop(1, 'rgba(255,216,107,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 56, 56);
  }), KEY.x - 20, KEY.y - 18);
  ctx.strokeStyle = '#ffd86b'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(KEY.x + 8, KEY.y + 5 + bob, 5, 0, 7); ctx.stroke();
  ctx.fillStyle = '#ffd86b';
  ctx.fillRect(KEY.x + 6.5, KEY.y + 9 + bob, 3, 11);
  ctx.fillRect(KEY.x + 9, KEY.y + 15 + bob, 4, 2); ctx.fillRect(KEY.x + 9, KEY.y + 18 + bob, 3, 2);
}

function drawDoor(ctx, s) {
  const { x, y, w, h } = DOOR;
  ctx.fillStyle = '#1b120b'; ctx.fillRect(x - 8, y - 10, w + 16, h + 10);
  if (s.door > 0) { ctx.fillStyle = '#d9d2b8'; ctx.fillRect(x, y, w, h); }
  const dw = w * (1 - s.door * 0.8);
  ctx.fillStyle = '#1f3b2c'; ctx.fillRect(x, y, dw, h);
  ctx.strokeStyle = '#132619'; ctx.lineWidth = 2;
  ctx.strokeRect(x + 6, y + 8, dw - 12, 34); ctx.strokeRect(x + 6, y + 50, dw - 12, 34);
  if (s.door > 0) return;
  ctx.fillStyle = '#c9a45c';
  ctx.beginPath(); ctx.arc(x + w - 10, y + 50, 3.5, 0, 7); ctx.fill();
  ctx.font = 'bold 13px Georgia'; ctx.textAlign = 'center'; ctx.fillText('221B', x + w / 2, y - 16);
  if (!s.codeOk) { // candado
    ctx.strokeStyle = '#b8a060'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(x + w - 10, y + 60, 5, Math.PI, 0); ctx.stroke();
    ctx.fillStyle = '#b8a060'; ctx.fillRect(x + w - 17, y + 60, 14, 11);
  }
}

function drawGate(ctx, s) {
  const bottom = gateBottom(s.gate);
  const x = GATE.x - 8, w = GATE.w + 16;
  ctx.fillStyle = '#1a1a1a'; ctx.fillRect(x - 4, CEIL, w + 8, 10);
  ctx.strokeStyle = s.jammed ? '#a86' : '#3a3a3e'; ctx.lineWidth = 4;
  ctx.beginPath();
  for (let bx = x + 3; bx <= x + w; bx += 8) { ctx.moveTo(bx, CEIL); ctx.lineTo(bx, bottom); }
  ctx.stroke();
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let by = bottom - 6; by > CEIL + 10; by -= 46) { ctx.moveTo(x, by); ctx.lineTo(x + w, by); }
  ctx.stroke();
  ctx.fillStyle = '#5a5a5e';
  ctx.beginPath();
  for (let bx = x + 3; bx <= x + w; bx += 8) { ctx.moveTo(bx - 3, bottom - 4); ctx.lineTo(bx, bottom + 4); ctx.lineTo(bx + 3, bottom - 4); }
  ctx.fill();
}
