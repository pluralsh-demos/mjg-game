'use strict';
// Embercrown — a single-player side-scrolling kingdom-builder.
// Ride your mount, spend coins, recruit wanderers, raise walls and survive the nights.
(() => {
// ---------------------------------------------------------------- constants
const VW = 480, VH = 270, GY = 200, HALF = 2400;
const DAY_LEN = 110, NIGHT_LEN = 60, CYCLE = DAY_LEN + NIGHT_LEN;
const WALL_SLOTS = [190, 420, 700, 1000];
const SLOT_REQ = [1, 2, 2, 3];          // town level needed to build at each slot
const WALL_COST = [2, 4, 7];            // cost to reach level 1/2/3
const WALL_HP = [0, 30, 70, 150];
const WALL_BUILD_TIME = [0, 5, 8, 12];
const TC_COST = [3, 6, 10];
const TC_NAMES = ['Campfire', 'Encampment', 'Timber Hall', 'Stone Keep'];
const SPIRE_COST = 30, SPIRE_WORK = 45;
const MAX_COINS = 40;
const PORTAL_X = 2290;
const CAMP_XS = [-1600, -900, 900, 1600];
const SHOPS = [
  { kind: 'bow', x: -45, cost: 2, req: 1, role: 'archer', name: 'Bowyer' },
  { kind: 'hammer', x: 45, cost: 3, req: 1, role: 'builder', name: 'Toolsmith' },
  { kind: 'scythe', x: 85, cost: 3, req: 2, role: 'farmer', name: 'Scythe Shed' },
];
const FARM_XS = [-140, 140];

// ---------------------------------------------------------------- helpers
const rand = (a, b) => a + Math.random() * (b - a);
const irand = (a, b) => Math.floor(rand(a, b + 1));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sign = v => (v < 0 ? -1 : 1);
const lerp = (a, b, t) => a + (b - a) * t;
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return `rgb(${Math.round(lerp(A[0], B[0], t))},${Math.round(lerp(A[1], B[1], t))},${Math.round(lerp(A[2], B[2], t))})`;
}
function hash(n) { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }

// ---------------------------------------------------------------- canvases
const screen = document.getElementById('game');
const sc = screen.getContext('2d');
const view = document.createElement('canvas'); view.width = VW; view.height = VH;
const v = view.getContext('2d');
const light = document.createElement('canvas'); light.width = VW; light.height = GY;
const lc = light.getContext('2d');
let S = 2;
function resize() {
  const fit = Math.min(innerWidth / VW, innerHeight / VH);
  S = fit >= 2 ? Math.floor(fit) : Math.max(1, fit);
  screen.width = Math.round(VW * S); screen.height = Math.round(VH * S);
}
addEventListener('resize', resize); resize();

// ---------------------------------------------------------------- input
const keys = {};
addEventListener('keydown', e => {
  Sound.init();
  if (['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Space'].includes(e.code)) e.preventDefault();
  if (!keys[e.code]) onPress(e.code);
  keys[e.code] = true;
});
addEventListener('keyup', e => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
// camera zoom (persists across reigns): +/- keys, 0 to reset, or mouse wheel
const ZOOM_MIN = 1, ZOOM_MAX = 3, ZOOM_DEFAULT = 1.8;
let userZoom = ZOOM_DEFAULT;
const setZoom = z => { userZoom = clamp(z, ZOOM_MIN, ZOOM_MAX); };
addEventListener('wheel', e => { e.preventDefault(); setZoom(userZoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); }, { passive: false });
const kLeft = () => keys.ArrowLeft || keys.KeyA;
const kRight = () => keys.ArrowRight || keys.KeyD;
const kDrop = () => keys.ArrowDown || keys.KeyS;
const kGallop = () => keys.ShiftLeft || keys.ShiftRight;

// ---------------------------------------------------------------- audio (see audio.js)
const sfx = Sound.sfx;

// ---------------------------------------------------------------- game state
let G = null;
let scene = 'title';            // title | play | paused | lost | won
let titleT = 0;

function makeWall(x) { return { x, side: sign(x), idx: WALL_SLOTS.indexOf(Math.abs(x)), lvl: 0, hp: 0, pending: 0, progress: 0, _paid: 0, shake: 0 }; }

function newGame() {
  G = {
    t: 0, time: 8, day: 1, camX: 0,
    player: { x: 0, vx: 0, dir: 1, coins: 6, stamina: 100, anim: 0, inv: 0, dropT: 0, paying: null, tired: false },
    tc: { x: 0, level: 0, _paid: 0, spire: { started: false, progress: 0, done: false } },
    shops: SHOPS.map(s => ({ ...s, stock: 0, _paid: 0 })),
    walls: [],
    farms: FARM_XS.map(x => ({ x, built: false, farmer: null, timer: 0, _paid: 0, growth: 0 })),
    trees: [], camps: CAMP_XS.map(x => ({ x, timer: rand(5, 20) })),
    units: [], enemies: [], arrows: [], coins: [], particles: [], rabbits: [], floaters: [],
    portals: [{ x: -PORTAL_X }, { x: PORTAL_X }],
    chest: { x: (Math.random() < 0.5 ? -1 : 1) * rand(1150, 1450), open: false },
    wave: null, payTarget: null, msg: '', msgT: 0, nextId: 1, archerSide: 1,
    bloodMoon: false, lostT: 0, stats: { recruited: 0, killed: 0 },
  };
  for (const s of WALL_SLOTS) { G.walls.push(makeWall(-s)); G.walls.push(makeWall(s)); }
  // forests
  for (const side of [-1, 1]) {
    let x = 255;
    while (x < 2200) {
      const nearCamp = CAMP_XS.some(c => Math.abs(c - side * x) < 50);
      const nearChest = Math.abs(G.chest.x - side * x) < 30;
      const clearing = Math.sin(x * 0.006 + side * 3) > 0.75; // grass clearings for rabbits
      if (!nearCamp && !nearChest && !clearing) G.trees.push({ x: side * x, h: rand(26, 44), seed: Math.random() * 1000, marked: false, chop: 0, _paid: 0 });
      x += rand(14, 30);
    }
  }
  addUnit('vagrant', -70); addUnit('vagrant', 85);
  say('Hold ↓ (or S) near the campfire to pay coins', 6);
}

function addUnit(kind, x) {
  const u = { id: G.nextId++, kind, x, dir: Math.random() < 0.5 ? -1 : 1, anim: Math.random() * 10, timer: 0, wx: x, carry: 0, shootT: 0, side: 1, task: null, deliverT: 0, home: nearestCamp(x) };
  if (kind === 'archer') { u.side = G.archerSide; G.archerSide *= -1; }
  G.units.push(u); return u;
}
function nearestCamp(x) { let b = G.camps[0]; for (const c of G.camps) if (Math.abs(c.x - x) < Math.abs(b.x - x)) b = c; return b; }
function say(m, t = 4) { G.msg = m; G.msgT = t; }

// ---------------------------------------------------------------- world queries
const isNight = () => G.time >= DAY_LEN;
function darkness() {
  const t = G.time;
  if (t < 8) return 1 - t / 8;
  if (t < DAY_LEN - 14) return 0;
  if (t < DAY_LEN) return (t - (DAY_LEN - 14)) / 14;
  if (t > CYCLE - 4) return 1 - (t - (CYCLE - 4)) / 8; // pre-dawn glow
  return 1;
}
function outerWall(side) {
  let best = null;
  for (const w of G.walls) if (w.side === side && w.lvl > 0 && (!best || Math.abs(w.x) > Math.abs(best.x))) best = w;
  return best;
}
function safeEdge(side) { const w = outerWall(side); return w ? Math.abs(w.x) : 60; }
function isSafe(x) { return Math.abs(x) <= safeEdge(sign(x)) - 4; }
function treeNear(x, r) { return G.trees.some(t => Math.abs(t.x - x) < r); }
function maxHp(lvl) { return WALL_HP[lvl]; }

// ---------------------------------------------------------------- payables
function payables() {
  const L = [], tc = G.tc, lv = tc.level;
  if (lv < 3) L.push({ obj: tc, x: 0, cost: TC_COST[lv], range: 22, label: `Upgrade to ${TC_NAMES[lv + 1]}`, h: 30 + lv * 12, onPaid: upgradeTC });
  else if (!tc.spire.started) L.push({ obj: tc, x: 0, cost: SPIRE_COST, range: 22, label: 'Raise the Sunspire (victory)', h: 70, onPaid: startSpire });
  for (const s of G.shops) if (lv >= s.req && s.stock < 4)
    L.push({ obj: s, x: s.x, cost: s.cost, range: 12, label: `${s.name}: buy a ${s.kind} (${s.stock}/4)`, h: 26, onPaid: () => { s.stock++; sfx.build(s.x); } });
  for (const w of G.walls) {
    if (w.pending || w.lvl >= 3 || lv < SLOT_REQ[w.idx] || w.lvl + 1 > Math.max(1, lv)) continue;
    if (treeNear(w.x, 45)) {
      if (!w.lvl) L.push({ obj: w, x: w.x, cost: 0, range: 14, label: 'Wall site blocked by forest — mark nearby trees for clearing', h: 14, blocked: true, onPaid: () => {} });
      continue;
    }
    const names = ['Build a wooden barricade', 'Raise a palisade', 'Build a stone wall'];
    L.push({ obj: w, x: w.x, cost: WALL_COST[w.lvl], range: 14, label: names[w.lvl], h: 14 + w.lvl * 10 + 10, onPaid: () => { w.pending = w.lvl + 1; w.progress = 0; sfx.build(w.x); if (!G.units.some(u => u.kind === 'builder')) say('Builders are needed to construct walls — buy hammers at the Toolsmith', 5); } });
  }
  for (const f of G.farms) if (!f.built && lv >= 2)
    L.push({ obj: f, x: f.x, cost: 4, range: 18, label: 'Till a farm field', h: 12, onPaid: () => { f.built = true; sfx.build(f.x); } });
  if (lv >= 1) for (const t of G.trees) if (!t.marked)
    L.push({ obj: t, x: t.x, cost: 1, range: 9, label: 'Mark tree for clearing', h: t.h + 6, onPaid: () => { t.marked = true; sfx.thunk(t.x); } });
  for (const u of G.units) if (u.kind === 'vagrant')
    L.push({ obj: u, x: u.x, cost: 1, range: 12, label: 'Recruit wanderer', h: 16, onPaid: () => recruit(u) });
  return L;
}
function upgradeTC() {
  const tc = G.tc; tc.level++; sfx.build(0); burst(0, GY - 20, '#ffcf5a', 30);
  const notes = ['', 'Shops open: Bowyer and Toolsmith. Walls can be built.', 'Farms, Scythe Shed and palisades unlocked.', 'Stone walls unlocked. Raise the Sunspire to win!'];
  say(`${TC_NAMES[tc.level]} built! ${notes[tc.level]}`, 6);
}
function startSpire() { G.tc.spire.started = true; sfx.build(0); say('The Sunspire is begun! Builders must finish it.', 6); }
function recruit(u) { u.kind = 'peasant'; u.home = null; sfx.recruit(u.x); G.stats.recruited++; burst(u.x, GY - 10, '#ffe27a', 8); }

// ---------------------------------------------------------------- particles & coins
function burst(x, y, color, n, spread = 40) {
  for (let i = 0; i < n; i++) G.particles.push({ x, y, vx: rand(-spread, spread), vy: rand(-spread * 1.5, -5), life: rand(0.4, 1), max: 1, color, g: 120, size: Math.random() < 0.3 ? 2 : 1 });
}
function spawnCoin(x, y, vx, vy, src) { G.coins.push({ x, y, vx, vy, src, age: 0, grounded: false }); }
function floater(x, y, text, color) { G.floaters.push({ x, y, text, color, life: 1.2 }); }

// ---------------------------------------------------------------- player
function updatePlayer(dt) {
  const p = G.player;
  const mv = (kRight() ? 1 : 0) - (kLeft() ? 1 : 0);
  if (p.stamina <= 0 && !p.tired) { p.tired = true; sfx.snort(); }
  if (p.tired && p.stamina > 35) p.tired = false;
  const galloping = kGallop() && mv !== 0 && !p.tired;
  const maxSp = galloping ? 115 : 55;
  if (mv) { p.dir = mv; p.vx += mv * 220 * dt; } else p.vx *= Math.pow(0.01, dt);
  if (Math.abs(p.vx) > maxSp) p.vx -= sign(p.vx) * 160 * dt;
  if (!mv && Math.abs(p.vx) < 3) p.vx = 0;
  p.stamina = galloping ? Math.max(0, p.stamina - 14 * dt) : Math.min(100, p.stamina + (mv ? 7 : 16) * dt);
  p.x = clamp(p.x + p.vx * dt, -HALF + 30, HALF - 30);
  const prevStep = Math.floor(p.anim / (Math.PI * 0.6));
  p.anim += Math.abs(p.vx) * dt * 0.18;
  const hoofStep = Math.floor(p.anim / (Math.PI * 0.6));
  if (hoofStep !== prevStep && Math.abs(p.vx) > 8) sfx.hoof(Math.abs(p.vx) > 70, hoofStep % 2 === 0);
  p.inv -= dt;

  // paying / dropping
  const target = findPayable();
  G.payTarget = target;
  if (p.paying && (!target || target.obj !== p.paying.obj)) refund();
  if (kDrop()) {
    p.dropT -= dt;
    if (p.dropT <= 0 && p.coins > 0 && !p.lockPay && !(target && target.blocked)) {
      p.dropT = 0.2;
      p.coins--;
      if (target) {
        p.paying = target; target.obj._paid = (target.obj._paid || 0) + 1; sfx.pay(target.x);
        G.particles.push({ x: p.x, y: GY - 26, vx: (target.x - p.x) * 2, vy: -60, life: 0.4, max: 0.4, color: '#ffd34d', g: 200, size: 4 });
        if (target.obj._paid >= target.cost) { target.obj._paid = 0; p.paying = null; p.lockPay = true; target.onPaid(); }
      } else { spawnCoin(p.x, GY - 24, p.dir * rand(10, 25), -40, 'player'); sfx.drop(); }
    }
  } else { p.dropT = 0; p.lockPay = false; if (p.paying) refund(); }

  // pick up coins
  for (const c of G.coins) {
    if (c.dead || p.coins >= MAX_COINS) continue;
    const minAge = c.src === 'player' ? 1.2 : 0.25;
    if (c.age > minAge && Math.abs(c.x - p.x) < 10 && c.y > GY - 30) { c.dead = true; p.coins++; sfx.coin(); }
  }
  // chest
  const ch = G.chest;
  if (!ch.open && Math.abs(ch.x - p.x) < 10) {
    ch.open = true; say('A forgotten chest of coins!', 3); sfx.chest();
    for (let i = 0; i < 10; i++) spawnCoin(ch.x, GY - 8, rand(-30, 30), rand(-110, -60), 'chest');
  }
}
function refund() { const p = G.player; if (!p.paying) return; p.coins += p.paying.obj._paid || 0; p.paying.obj._paid = 0; p.paying = null; }
function findPayable() {
  const p = G.player; let best = null, bd = 1e9;
  for (const q of payables()) { const d = Math.abs(q.x - p.x); if (d < q.range && d < bd) { bd = d; best = q; } }
  return best;
}

// ---------------------------------------------------------------- units
function moveTo(u, tx, speed, dt) {
  const dx = tx - u.x;
  if (Math.abs(dx) < 2) return true;
  u.dir = sign(dx); u.x += u.dir * Math.min(Math.abs(dx), speed * dt); u.anim += dt * speed * 0.25;
  return false;
}
function wander(u, cx, r, speed, dt) {
  u.timer -= dt;
  if (u.timer <= 0) { u.wx = cx + rand(-r, r); u.timer = rand(2, 6); }
  moveTo(u, u.wx, speed, dt);
}
function nearestEnemy(x, range) {
  let best = null, bd = range;
  for (const e of G.enemies) { const d = Math.abs(e.x - x); if (d < bd && !e.dead) { bd = d; best = e; } }
  return best;
}

function updateUnits(dt) {
  const night = isNight();
  const p = G.player;
  for (const u of G.units) {
    switch (u.kind) {
      case 'vagrant': {
        const home = u.home || (u.home = nearestCamp(u.x));
        wander(u, home.x, 50, 14, dt);
        for (const c of G.coins) if (!c.dead && c.age > 0.3 && Math.abs(c.x - u.x) < 5 && c.y > GY - 6) { c.dead = true; recruit(u); break; }
        break;
      }
      case 'peasant': {
        let shop = null, bd = 1e9;
        for (const s of G.shops) if (s.stock > 0 && Math.abs(s.x - u.x) < bd) { bd = Math.abs(s.x - u.x); shop = s; }
        if (shop) {
          if (moveTo(u, shop.x, 32, dt) && shop.stock > 0) {
            shop.stock--; u.kind = shop.role; u.timer = 0; u.task = null;
            if (u.kind === 'archer') { u.side = G.archerSide; G.archerSide *= -1; }
            burst(u.x, GY - 12, '#ffffff', 6, 20); sfx.tool(u.x);
          }
        } else wander(u, 0, 45, 18, dt);
        break;
      }
      case 'archer': updateArcher(u, dt, night); break;
      case 'builder': updateBuilder(u, dt, night); break;
      case 'farmer': updateFarmer(u, dt, night); break;
    }
    // archers hand coins to the ruler
    if (u.carry > 0 && Math.abs(p.x - u.x) < 26) {
      u.deliverT -= dt;
      if (u.deliverT <= 0) { u.deliverT = 0.12; u.carry--; spawnCoin(u.x, GY - 12, (p.x - u.x) * 2, -70, 'gift'); }
    }
  }
}

function shoot(u, target, speed = 150) {
  const sx = u.x, sy = GY - 9;
  const dx0 = target.x - sx, T = Math.max(0.15, Math.abs(dx0) / speed);
  const tx = target.x + (target.vx || 0) * T * 0.9;
  const ty = GY - (target.h || 4) * 0.6;
  const g = 160;
  const vx = (tx - sx) / T, vy = (ty - sy - 0.5 * g * T * T) / T;
  G.arrows.push({ x: sx, y: sy, vx, vy, g, life: 3, stuck: false });
  u.dir = sign(dx0); sfx.shoot(u.x);
}

function updateArcher(u, dt, night) {
  u.shootT -= dt;
  const edge = safeEdge(u.side);
  const enemy = nearestEnemy(u.x, night ? 165 : 130);
  const guardX = u.side * (edge - 10 - (u.id % 5) * 4);
  if (night || enemy && Math.abs(enemy.x) < edge + 160) {
    moveTo(u, guardX, 36, dt);
    if (enemy && u.shootT <= 0) { shoot(u, enemy); u.shootT = rand(1.3, 1.8); }
    return;
  }
  // daytime: hunt rabbits outside the walls, pick up game coins
  const coin = G.coins.find(c => !c.dead && c.src === 'rabbit' && Math.abs(c.x - u.x) < 120 && c.age > 0.4);
  if (coin && u.carry < 5) {
    if (moveTo(u, coin.x, 34, dt)) { coin.dead = true; u.carry++; }
    return;
  }
  let prey = null, bd = 220;
  for (const r of G.rabbits) { const d = Math.abs(r.x - u.x); if (d < bd && sign(r.x) === u.side) { bd = d; prey = r; } }
  if (prey && G.time < DAY_LEN - 18) {
    if (bd > 80) moveTo(u, prey.x, 30, dt);
    else if (u.shootT <= 0) { shoot(u, prey, 140); u.shootT = rand(1.8, 2.6); }
    return;
  }
  wander(u, u.side * (edge + 25), 30, 16, dt);
}

function builderTask(b, night) {
  let best = null, bd = 1e9;
  const consider = (x, task) => {
    if (night && !isSafe(x - sign(x) * 8)) return;
    if (nearestEnemy(x, 40)) return;
    const d = Math.abs(x - b.x); if (d < bd) { bd = d; best = task; }
  };
  for (const w of G.walls) if (w.pending) consider(w.x, { type: 'build', w, x: w.x - w.side * 6 });
  if (!best) for (const w of G.walls) if (w.lvl > 0 && w.hp < maxHp(w.lvl)) consider(w.x, { type: 'repair', w, x: w.x - w.side * 6 });
  if (!best && G.tc.spire.started && !G.tc.spire.done) consider(0, { type: 'spire', x: rand(-14, 14) });
  if (!best && !night) for (const t of G.trees) if (t.marked) consider(t.x, { type: 'chop', t, x: t.x - sign(t.x) * 5 });
  return best;
}
function updateBuilder(u, dt, night) {
  u.timer -= dt;
  const t = u.task;
  const stale = !t || (t.type === 'build' && !t.w.pending) || (t.type === 'repair' && (t.w.lvl === 0 || t.w.hp >= maxHp(t.w.lvl))) || (t.type === 'chop' && t.t.dead) || (t.type === 'spire' && G.tc.spire.done);
  if (stale || u.timer <= 0) { u.task = builderTask(u, night); u.timer = 2; }
  const task = u.task;
  if (!task) { u.working = false; wander(u, rand(-1, 1) < 0 ? -25 : 25, 30, 18, dt); return; }
  if (!moveTo(u, task.x, 34, dt)) { u.working = false; return; }
  u.working = true; u.dir = sign(task.type === 'spire' ? -u.x || 1 : (task.w || task.t).x - u.x);
  u.anim += dt * 6;
  if (Math.floor(u.anim * 0.5) !== Math.floor((u.anim - dt * 6) * 0.5)) { sfx.thunk(task.x); burst(task.x + u.dir * 5, GY - 8, '#c8a06a', 2, 15); }
  if (task.type === 'build') {
    const w = task.w; w.progress += dt;
    if (w.progress >= WALL_BUILD_TIME[w.pending]) { w.lvl = w.pending; w.hp = maxHp(w.lvl); w.pending = 0; sfx.build(w.x); burst(w.x, GY - 15, '#d9c19a', 14); }
  } else if (task.type === 'repair') {
    const w = task.w; w.hp = Math.min(maxHp(w.lvl), w.hp + 6 * dt);
  } else if (task.type === 'chop') {
    const tr = task.t; tr.chop += dt; tr.shake = 0.2;
    if (tr.chop >= 7 && !tr.dead) {
      tr.dead = true; sfx.treeFall(tr.x); burst(tr.x, GY - 20, '#2f5d34', 20);
      for (let i = 0; i < 2; i++) spawnCoin(tr.x, GY - 10, rand(-25, 25), -80, 'tree');
    }
  } else if (task.type === 'spire') {
    const sp = G.tc.spire; sp.progress += dt;
    if (sp.progress >= SPIRE_WORK && !sp.done) { sp.done = true; winGame(); }
  }
}
function updateFarmer(u, dt, night) {
  let farm = G.farms.find(f => f.farmer === u);
  if (!farm) { farm = G.farms.find(f => f.built && !f.farmer); if (farm) farm.farmer = u; }
  if (!farm) { wander(u, 0, 40, 16, dt); return; }
  const tx = farm.x + Math.sin(G.t * 0.3 + u.id) * 14;
  moveTo(u, tx, 14, dt);
  if (!night) {
    farm.growth = Math.min(1, farm.growth + dt / 14);
    if (farm.growth >= 1) { farm.growth = 0; spawnCoin(farm.x, GY - 8, rand(-15, 15), -70, 'farm'); sfx.coin(farm.x); }
  }
}

// ---------------------------------------------------------------- rabbits
function updateRabbits(dt) {
  if (G.rabbits.length < 8 && Math.random() < dt * 0.15) {
    const side = Math.random() < 0.5 ? -1 : 1;
    const x = side * rand(safeEdge(side) + 40, 1900);
    G.rabbits.push({ x, y: GY, vy: 0, vx: 0, dir: side, hopT: rand(0.5, 2), h: 4, hp: 1 });
  }
  for (const r of G.rabbits) {
    r.hopT -= dt;
    if (r.y >= GY && r.hopT <= 0) { r.dir = Math.random() < 0.5 ? -1 : 1; r.vx = r.dir * rand(20, 40); r.vy = -60; r.hopT = rand(0.6, 2.5); }
    r.vy += 260 * dt; r.y += r.vy * dt; r.x += r.vx * dt;
    if (r.y >= GY) { r.y = GY; r.vy = 0; r.vx = 0; }
    if (isSafe(r.x)) r.dir = sign(r.x), r.x += sign(r.x) * 20 * dt; // stay away from town
  }
  G.rabbits = G.rabbits.filter(r => !r.dead);
}

// ---------------------------------------------------------------- enemies
function startNight() {
  const n = G.day;
  G.bloodMoon = n % 5 === 0;
  let count = Math.floor(3 + n * 1.7);
  if (G.bloodMoon) count = Math.floor(count * 2.2);
  G.wave = { remaining: count, timer: 2 };
  sfx.horn();
  say(G.bloodMoon ? 'A BLOOD MOON rises. The Hollows come in force!' : 'Night falls. The Hollows stir...', 4);
}
function spawnEnemy(side) {
  const day = G.day;
  const bruteChance = day >= 4 ? Math.min(0.35, 0.06 + day * 0.025) + (G.bloodMoon ? 0.1 : 0) : 0;
  const brute = Math.random() < bruteChance;
  G.enemies.push(brute
    ? { kind: 'brute', x: side * PORTAL_X, side, hp: 9, speed: rand(15, 19), dmg: 9, w: 12, h: 16, atkT: 0, carry: null, vx: 0, anim: 0, flash: 0 }
    : { kind: 'imp', x: side * PORTAL_X, side, hp: 2, speed: rand(26, 34), dmg: 2, w: 6, h: 8, atkT: 0, carry: null, vx: 0, anim: Math.random() * 6, flash: 0 });
}
function updateEnemies(dt) {
  const night = isNight();
  if (night && G.wave && G.wave.remaining > 0 && G.time < CYCLE - 12) {
    G.wave.timer -= dt;
    if (G.wave.timer <= 0) {
      const side = Math.random() < 0.5 ? -1 : 1;
      const g = Math.min(G.wave.remaining, irand(1, 2 + Math.floor(G.day / 4)));
      for (let i = 0; i < g; i++) spawnEnemy(side);
      G.wave.remaining -= g; G.wave.timer = rand(2.5, 6) * (G.bloodMoon ? 0.6 : 1);
    }
  }
  const p = G.player;
  for (const e of G.enemies) {
    e.anim += dt * 8; e.flash -= dt;
    if (Math.random() < dt * (e.kind === 'brute' ? 0.25 : 0.12)) sfx.growl(e.x, e.kind === 'brute');
    const fleeing = !night || e.carry;
    if (!night) { e.hp -= dt * 0.8; if (Math.random() < dt * 8) G.particles.push({ x: e.x + rand(-3, 3), y: GY - rand(0, e.h), vx: 0, vy: -20, life: 0.6, max: 0.6, color: '#3a2a44', g: -10, size: 1 }); }
    if (e.hp <= 0) { killEnemy(e); continue; }
    let dir = fleeing ? sign(e.side * PORTAL_X - e.x) : -sign(e.x);
    if (fleeing) {
      e.vx = dir * e.speed * 1.4; e.x += e.vx * dt;
      if (Math.abs(e.x) >= PORTAL_X) { e.dead = true; if (e.carry === 'crown') {} }
      continue;
    }
    // blocking wall?
    let wall = null, wd = 1e9;
    for (const w of G.walls) {
      if (w.lvl <= 0 || w.side !== sign(e.x)) continue;
      const d = (e.x - w.x) * w.side;
      if (d > -2 && d < wd) { wd = d; wall = w; }
    }
    if (wall && wd < 7 + e.w / 2) {
      e.vx = 0; e.atkT -= dt;
      if (e.atkT <= 0) {
        e.atkT = e.kind === 'brute' ? 1.4 : 1;
        wall.hp -= e.dmg; wall.shake = 0.2; sfx.wallHit(wall.x); burst(wall.x + wall.side * 4, GY - 10, '#8a6a4a', 4, 20);
        if (wall.hp <= 0) {
          wall.lvl--; wall.hp = wall.lvl > 0 ? maxHp(wall.lvl) * 0.5 : 0; sfx.wallBreak(wall.x); burst(wall.x, GY - 14, '#b08a5a', 25, 60);
          say(wall.lvl > 0 ? 'A wall has been breached!' : 'A wall has fallen!', 3);
        }
      }
      continue;
    }
    e.vx = dir * e.speed; e.x += e.vx * dt;
    // grab units
    for (const u of G.units) {
      if (u.kind === 'vagrant' || Math.abs(u.x - e.x) > 5) continue;
      if (u.kind === 'peasant') { u.kind = 'vagrant'; u.home = nearestCamp(u.x); e.carry = 'peasant'; floater(u.x, GY - 20, 'fled!', '#ccc'); }
      else { const lost = { archer: 'bow', builder: 'hammer', farmer: 'scythe' }[u.kind]; if (u.kind === 'farmer') for (const f of G.farms) if (f.farmer === u) f.farmer = null; u.kind = 'peasant'; u.task = null; e.carry = lost; floater(u.x, GY - 20, `-${lost}`, '#f88'); }
      sfx.steal(e.x); break;
    }
    if (e.carry) continue;
    // grab the ruler
    if (Math.abs(p.x - e.x) < 9 && p.inv <= 0) {
      if (p.coins > 0) {
        const lose = Math.min(p.coins, e.kind === 'brute' ? 4 : 2);
        p.coins -= lose; p.inv = 1.5; p.vx = -sign(e.x - p.x) * 90; e.carry = 'coin';
        floater(p.x, GY - 34, `-${lose}`, '#ff6b6b'); sfx.hurt();
        for (let i = 0; i < lose; i++) G.particles.push({ x: p.x, y: GY - 22, vx: rand(-30, 30), vy: -80, life: 0.6, max: 0.6, color: '#ffd34d', g: 200, size: 4 });
      } else loseCrown(e);
    }
  }
  G.enemies = G.enemies.filter(e => !e.dead);
}
function killEnemy(e) {
  e.dead = true; G.stats.killed++; sfx.enemyDie(e.x);
  burst(e.x, GY - e.h / 2, '#2a1a33', e.kind === 'brute' ? 24 : 10, 40);
  burst(e.x, GY - e.h / 2, '#b48cff', 4, 30);
  if (e.carry === 'coin') spawnCoin(e.x, GY - 10, rand(-20, 20), -60, 'loot');
}
function loseCrown(e) {
  if (scene !== 'play') return;
  e.carry = 'crown'; G.player.crownless = true; sfx.crown(); scene = 'lost'; G.lostT = 0;
}
function winGame() { scene = 'won'; G.lostT = 0; sfx.win(); burst(0, GY - 120, '#fff2a8', 80, 80); }

// ---------------------------------------------------------------- misc updates
function updateArrows(dt) {
  for (const a of G.arrows) {
    if (a.stuck) { a.life -= dt; continue; }
    a.vy += a.g * dt; a.x += a.vx * dt; a.y += a.vy * dt;
    for (const e of G.enemies) {
      if (!e.dead && Math.abs(e.x - a.x) < e.w / 2 + 1 && a.y > GY - e.h && a.y < GY + 1) {
        e.hp -= 1; e.flash = 0.12; a.life = 0; sfx.arrowHit(a.x); burst(a.x, a.y, '#1a0f22', 4, 20);
        if (e.hp <= 0) killEnemy(e);
        break;
      }
    }
    if (a.life > 0) for (const r of G.rabbits) {
      if (!r.dead && Math.abs(r.x - a.x) < 4 && Math.abs(a.y - (r.y - 2)) < 4) {
        r.dead = true; a.life = 0; sfx.squeak(r.x); burst(r.x, r.y - 2, '#eeeeee', 5, 20);
        spawnCoin(r.x, r.y - 4, 0, -50, 'rabbit'); break;
      }
    }
    if (a.y >= GY) { a.y = GY; a.stuck = true; a.life = 1.5; }
  }
  G.arrows = G.arrows.filter(a => a.life > 0);
}
function updateCoins(dt) {
  for (const c of G.coins) {
    c.age += dt;
    if (!c.grounded) {
      c.vy += 260 * dt; c.x += c.vx * dt; c.y += c.vy * dt;
      if (c.y >= GY - 1) { c.y = GY - 1; if (Math.abs(c.vy) > 40) { c.vy *= -0.35; c.vx *= 0.5; } else { c.vy = 0; c.vx = 0; c.grounded = true; } }
    }
  }
  G.coins = G.coins.filter(c => !c.dead);
}
function updateParticles(dt) {
  for (const q of G.particles) { q.vy += q.g * dt; q.x += q.vx * dt; q.y += q.vy * dt; q.life -= dt; if (q.y > GY && q.g > 0) { q.y = GY; q.vx *= 0.5; q.vy = 0; } }
  G.particles = G.particles.filter(q => q.life > 0);
  for (const f of G.floaters) { f.y -= 12 * dt; f.life -= dt; }
  G.floaters = G.floaters.filter(f => f.life > 0);
}
function updateCamps(dt) {
  for (const c of G.camps) {
    c.timer -= dt;
    if (c.timer <= 0) {
      c.timer = rand(25, 40);
      const n = G.units.filter(u => u.kind === 'vagrant' && u.home === c).length;
      if (n < 2) { const u = addUnit('vagrant', c.x + rand(-10, 10)); u.home = c; }
    }
  }
  for (const t of G.trees) if (t.shake > 0) t.shake -= 0.016;
  G.trees = G.trees.filter(t => !t.dead);
  for (const w of G.walls) if (w.shake > 0) w.shake -= 0.016;
}

function update(dt) {
  G.t += dt;
  if (G.msgT > 0) G.msgT -= dt;
  if (scene === 'play') {
    const wasNight = isNight();
    G.time += dt;
    if (G.time >= CYCLE) { G.time -= CYCLE; G.day++; G.bloodMoon = false; G.wave = null; sfx.dawn(); say(`Day ${G.day} — the Hollows retreat from the light.`, 4); }
    if (!wasNight && isNight()) startNight();
    if (G.time > DAY_LEN - 15 && G.time < DAY_LEN - 15 + dt) say('Dusk approaches. Get behind your walls!', 3);
    updatePlayer(dt);
  } else {
    G.player.vx *= Math.pow(0.05, dt); G.player.x += G.player.vx * dt;
    G.lostT += dt;
  }
  updateUnits(dt); updateEnemies(dt); updateArrows(dt); updateCoins(dt);
  updateRabbits(dt); updateParticles(dt); updateCamps(dt);
  // camera: follow the rider with a little look-ahead; zoom eases out slightly at a gallop
  const target = G.player.x + G.player.vx * 0.4 - VW / 2;
  G.camX = lerp(G.camX, target, Math.min(1, dt * 4));
  G.camX = clamp(G.camX, -HALF - VW / 2, HALF - VW / 2);
  const zt = userZoom * (1 - 0.15 * Math.min(1, Math.abs(G.player.vx) / 115));
  G.zoom = lerp(G.zoom || zt, zt, Math.min(1, dt * 3));
}

function onPress(code) {
  if (code === 'KeyM') { Sound.toggleMute(); return; }
  if (code === 'KeyN') { Sound.toggleMusic(); return; }
  if (code === 'Equal' || code === 'NumpadAdd') { setZoom(userZoom * 1.15); return; }
  if (code === 'Minus' || code === 'NumpadSubtract') { setZoom(userZoom / 1.15); return; }
  if (code === 'Digit0' || code === 'Numpad0') { setZoom(ZOOM_DEFAULT); return; }
  if (scene === 'title' && (code === 'Enter' || code === 'Space')) { newGame(); scene = 'play'; sfx.dawn(); sfx.neigh(); return; }
  if ((scene === 'lost' || scene === 'won') && (code === 'Enter' || code === 'Space') && G.lostT > 1.5) { newGame(); scene = 'play'; return; }
  if (code === 'KeyP' || code === 'Escape') { if (scene === 'play') scene = 'paused'; else if (scene === 'paused') scene = 'play'; }
}

// ================================================================ RENDERING
let camX = 0;
const sx = x => Math.round(x - camX);
function R(x, y, w, h, c) { v.fillStyle = c; v.fillRect(Math.round(x), Math.round(y), w, h); }
// flipped rect relative to a center point facing dir
function F(cx, dir, x, y, w, h, c) { v.fillStyle = c; v.fillRect(Math.round(dir > 0 ? cx + x : cx - x - w), Math.round(y), w, h); }

function ridge(x, seed, freq) {
  return Math.sin(x * freq + seed) * 0.55 + Math.sin(x * freq * 2.3 + seed * 1.7) * 0.3 + Math.sin(x * freq * 5.1 + seed * 0.3) * 0.15;
}
function drawLayer(par, baseY, amp, freq, seed, color, spiky = false) {
  v.fillStyle = color; v.beginPath(); v.moveTo(0, GY);
  for (let x = 0; x <= VW + 4; x += 3) {
    const wx = camX * par + x;
    let y = baseY - ridge(wx, seed, freq) * amp;
    if (spiky) y -= Math.abs(Math.sin(wx * 0.35 + seed)) * 7 + (hash(Math.floor(wx / 6)) * 5);
    v.lineTo(x, y);
  }
  v.lineTo(VW, GY); v.closePath(); v.fill();
}

function skyColors(d) {
  const tw = 1 - Math.abs(2 * d - 1);
  const blood = G && G.bloodMoon && isNight();
  let top = mix('#6aa6d8', blood ? '#12030a' : '#070a1a', d);
  let bot = mix('#f3dcae', blood ? '#4a0d14' : '#1b2440', d);
  if (tw > 0) { top = blendRgb(top, '#3b2b5e', tw * 0.6); bot = blendRgb(bot, '#e8805f', tw * 0.7); }
  return [top, bot];
}
function blendRgb(rgb, hex, t) {
  const a = rgb.match(/\d+/g).map(Number), b = hexToRgb(hex);
  return `rgb(${Math.round(lerp(a[0], b[0], t))},${Math.round(lerp(a[1], b[1], t))},${Math.round(lerp(a[2], b[2], t))})`;
}

function drawSky(d) {
  const [top, bot] = skyColors(d);
  const gr = v.createLinearGradient(0, 0, 0, GY);
  gr.addColorStop(0, top); gr.addColorStop(1, bot);
  v.fillStyle = gr; v.fillRect(0, 0, VW, GY);
  // stars
  if (d > 0.3) {
    v.globalAlpha = (d - 0.3) / 0.7;
    for (let i = 0; i < 70; i++) {
      const x = ((hash(i) * VW * 3 - camX * 0.02) % VW + VW) % VW, y = hash(i + 99) * 120;
      const tw = 0.5 + 0.5 * Math.sin(G.t * 2 + i);
      R(x, y, 1, 1, tw > 0.3 ? '#ffffff' : '#8890b0');
    }
    v.globalAlpha = 1;
  }
  // sun / moon
  const t = G.time;
  if (t < DAY_LEN) {
    const k = t / DAY_LEN, x = lerp(40, VW - 40, k), y = 150 - Math.sin(k * Math.PI) * 120;
    v.fillStyle = 'rgba(255,240,180,0.25)'; v.beginPath(); v.arc(x, y, 16, 0, 7); v.fill();
    v.fillStyle = '#fff4c4'; v.beginPath(); v.arc(x, y, 9, 0, 7); v.fill();
  } else {
    const k = (t - DAY_LEN) / NIGHT_LEN, x = lerp(40, VW - 40, k), y = 150 - Math.sin(k * Math.PI) * 115;
    const col = G.bloodMoon ? '#ff4a3a' : '#e8ecff';
    v.fillStyle = G.bloodMoon ? 'rgba(255,60,40,0.25)' : 'rgba(200,210,255,0.15)'; v.beginPath(); v.arc(x, y, 18, 0, 7); v.fill();
    v.fillStyle = col; v.beginPath(); v.arc(x, y, 8, 0, 7); v.fill();
    v.fillStyle = G.bloodMoon ? '#c2281f' : '#b9c0dd'; R(x - 3, y - 2, 2, 2, v.fillStyle); R(x + 2, y + 2, 2, 1, v.fillStyle);
  }
}

function drawBackground(d) {
  const blood = G.bloodMoon && isNight();
  drawLayer(0.08, 120, 30, 0.004, 1.3, mix('#8fa6c4', blood ? '#2a0c18' : '#1a2036', d));
  drawLayer(0.2, 150, 22, 0.008, 4.1, mix('#6c8aa0', blood ? '#200912' : '#141a2c', d));
  drawLayer(0.4, 172, 10, 0.015, 7.7, mix('#4b6e58', blood ? '#18070d' : '#0e1522', d), true);
  drawLayer(0.65, 186, 6, 0.03, 2.2, mix('#36573f', blood ? '#12050a' : '#0b111b', d), true);
}

function drawTree(t, d) {
  const x = sx(t.x) + (t.shake > 0 ? Math.round(Math.sin(G.t * 60) * 1) : 0);
  if (x < -30 || x > VW + 30) return;
  const trunk = mix('#4a3320', '#1a140f', d), dark = mix('#24452c', '#0c1712', d), mid = mix('#2f5d38', '#102018', d), hi = mix('#3f7a46', '#14281d', d);
  R(x - 1, GY - t.h * 0.35, 3, t.h * 0.35, trunk);
  const layers = 4, h = t.h;
  for (let i = 0; i < layers; i++) {
    const y = GY - h * 0.25 - i * h * 0.19, w = (layers - i) * (h * 0.14) + 4;
    v.fillStyle = i % 2 ? mid : dark;
    v.beginPath(); v.moveTo(x - w / 2, y); v.lineTo(x + 0.5, y - h * 0.32); v.lineTo(x + w / 2 + 1, y); v.closePath(); v.fill();
    R(x - 1, y - h * 0.22, 1, 2, hi);
  }
  if (t.marked) { R(x - 2, GY - 10, 5, 2, '#d8423a'); R(x - 1, GY - 9, 1, 1, '#ffd34d'); }
}

function drawTC(d) {
  const tc = G.tc, x = sx(0);
  if (x < -80 || x > VW + 80) return;
  const wood = mix('#7a5230', '#2a1c12', d), wood2 = mix('#5c3b22', '#1d130c', d), stone = mix('#8d8a84', '#2c2c33', d), stone2 = mix('#6c6a66', '#22222a', d), roof = mix('#8c2f2a', '#2e1012', d);
  if (tc.level >= 3) {
    R(x - 26, GY - 44, 52, 44, stone);
    for (let i = 0; i < 7; i++) R(x - 26 + i * 8, GY - 48, 5, 4, stone);
    for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) if ((r + c) % 2) R(x - 24 + c * 8 + (r % 2) * 2, GY - 42 + r * 7, 5, 1, stone2);
    R(x - 5, GY - 16, 10, 16, wood2); R(x - 4, GY - 15, 8, 1, '#1a1208');
    R(x - 18, GY - 34, 4, 6, '#ffcf6a'); R(x + 14, GY - 34, 4, 6, '#ffcf6a');
    R(x - 1, GY - 66, 1, 18, wood2); drawFlag(x, GY - 66, d);
  } else if (tc.level === 2) {
    R(x - 22, GY - 26, 44, 26, wood);
    for (let i = 0; i < 11; i++) R(x - 22 + i * 4, GY - 26, 1, 26, wood2);
    v.fillStyle = roof; v.beginPath(); v.moveTo(x - 27, GY - 25); v.lineTo(x, GY - 42); v.lineTo(x + 27, GY - 25); v.fill();
    R(x - 4, GY - 12, 8, 12, '#2a1a0e'); R(x - 14, GY - 20, 4, 4, '#ffcf6a'); R(x + 10, GY - 20, 4, 4, '#ffcf6a');
    R(x - 1, GY - 56, 1, 15, wood2); drawFlag(x, GY - 56, d);
  } else if (tc.level === 1) {
    v.fillStyle = mix('#c9b48a', '#3a3428', d); v.beginPath(); v.moveTo(x - 30, GY); v.lineTo(x - 18, GY - 18); v.lineTo(x - 6, GY); v.fill();
    R(x - 19, GY - 8, 2, 8, '#2a1a0e');
    R(x + 20, GY - 30, 1, 30, wood2); drawFlag(x + 20, GY - 30, d);
  }
  if (tc.level < 3) drawFire(x + (tc.level >= 2 ? 32 : 0), GY);
  else { drawFire(x - 34, GY, 0.6); drawFire(x + 34, GY, 0.6); }
  // sunspire
  const sp = tc.spire;
  if (sp.started) {
    const k = sp.done ? 1 : sp.progress / SPIRE_WORK, h = Math.round(90 * k), base = GY - 48;
    R(x - 7, base - h, 14, h, mix('#d8d2c0', '#5a5864', d));
    R(x - 7, base - h, 2, h, mix('#f1ecdd', '#77768a', d));
    if (!sp.done) {
      for (let y = base; y > base - h - 10; y -= 8) { R(x - 11, y, 22, 1, wood); }
      R(x - 11, base - h - 10, 1, h + 10, wood); R(x + 10, base - h - 10, 1, h + 10, wood);
    } else {
      v.fillStyle = '#fff2a8'; v.beginPath(); v.moveTo(x - 9, base - h); v.lineTo(x, base - h - 18); v.lineTo(x + 9, base - h); v.fill();
      const glow = 0.5 + 0.5 * Math.sin(G.t * 3);
      v.fillStyle = `rgba(255,240,160,${0.3 + glow * 0.3})`; v.beginPath(); v.arc(x, base - h - 22, 8 + glow * 3, 0, 7); v.fill();
    }
  }
}
function drawFlag(x, y, d) {
  const wave = Math.sin(G.t * 4);
  R(x + 1, y, 10, 3, mix('#b8282a', '#401012', d)); R(x + 1, y + 3, 8 + Math.round(wave), 3, mix('#b8282a', '#401012', d));
  R(x + 4, y + 2, 2, 2, '#ffd34d');
}
function drawFire(x, y, s = 1) {
  R(x - 5 * s, y - 2, 10 * s, 2, '#3a2412');
  for (let i = 0; i < 4; i++) {
    const h = (4 + Math.sin(G.t * 12 + i * 2) * 2 + hash(Math.floor(G.t * 10) + i) * 3) * s;
    R(x - 3 * s + i * 2 * s, y - 2 - h, 2, h, i % 2 ? '#ff9a2a' : '#ffd34d');
  }
}

function drawShop(s, d) {
  const x = sx(s.x); if (x < -20 || x > VW + 20) return;
  if (G.tc.level < s.req) return;
  const wood = mix('#7a5230', '#2a1c12', d), cloth = mix(s.kind === 'bow' ? '#3d7a3a' : s.kind === 'hammer' ? '#7a5a3a' : '#b0902a', '#1a1a1a', d * 0.8);
  R(x - 8, GY - 16, 1, 16, wood); R(x + 7, GY - 16, 1, 16, wood);
  R(x - 10, GY - 19, 20, 3, cloth); for (let i = 0; i < 5; i++) R(x - 10 + i * 4, GY - 16, 2, 2, cloth);
  R(x - 8, GY - 7, 16, 2, wood);
  for (let i = 0; i < s.stock; i++) drawTool(s.kind, x - 6 + i * 4, GY - 14);
}
function drawTool(kind, x, y) {
  if (kind === 'bow') { R(x, y, 1, 6, '#a06a30'); R(x + 1, y + 1, 1, 4, '#ddd'); }
  else if (kind === 'hammer') { R(x + 1, y + 1, 1, 5, '#8a5a2a'); R(x, y, 3, 2, '#aaa'); }
  else { R(x + 1, y, 1, 6, '#8a5a2a'); R(x - 1, y, 3, 1, '#ccc'); }
}

function drawWall(w, d) {
  const x = sx(w.x); if (x < -20 || x > VW + 20) return;
  const shake = w.shake > 0 ? Math.round(Math.sin(G.t * 80)) : 0;
  const X = x + shake;
  const wood = mix('#86592f', '#2a1c12', d), wood2 = mix('#5e3d20', '#1b120b', d), stone = mix('#9a968e', '#30303a', d), stone2 = mix('#6e6b66', '#22222a', d);
  const dmg = w.lvl > 0 ? 1 - w.hp / maxHp(w.lvl) : 0;
  if (w.lvl === 0) {
    if (G.tc.level >= SLOT_REQ[w.idx]) { R(x - 3, GY - 3, 6, 3, stone2); R(x, GY - 9, 1, 6, wood2); R(x + 1, GY - 9, 3, 2, '#c8a040'); }
  } else if (w.lvl === 1) {
    for (let i = -1; i <= 1; i++) { R(X + i * 3 - 1, GY - 14 + Math.abs(i) * 2, 2, 14 - Math.abs(i) * 2, wood); R(X + i * 3 - 1, GY - 15 + Math.abs(i) * 2, 1, 1, wood2); }
    R(X - 5, GY - 8, 10, 2, wood2);
  } else if (w.lvl === 2) {
    for (let i = 0; i < 4; i++) { R(X - 4 + i * 2, GY - 24, 2, 24, i % 2 ? wood : wood2); R(X - 4 + i * 2, GY - 26, 1, 2, wood); }
    R(X - 5, GY - 18, 10, 2, wood2); R(X - 5, GY - 8, 10, 2, wood2);
  } else {
    R(X - 6, GY - 30, 12, 30, stone);
    for (let i = 0; i < 3; i++) R(X - 6 + i * 5, GY - 34, 3, 4, stone);
    for (let r = 0; r < 5; r++) R(X - 6 + (r % 2) * 3, GY - 26 + r * 6, 7, 1, stone2);
  }
  if (w.lvl > 0) {
    if (dmg > 0.35) { R(X - 2, GY - 6 - w.lvl * 4, 2, 3, '#1a1010'); }
    if (dmg > 0.65) { R(X + 1, GY - 12 - w.lvl * 3, 2, 4, '#1a1010'); }
    // torch
    const ty = GY - [0, 16, 28, 36][w.lvl];
    R(X - w.side * 3, ty, 1, 4, wood2);
    R(X - w.side * 3, ty - 2 - Math.round(Math.sin(G.t * 15 + w.x) * 0.8), 1, 2, '#ffb43a');
  }
  if (w.pending) {
    const k = w.progress / WALL_BUILD_TIME[w.pending], h = 10 + w.pending * 8;
    v.globalAlpha = 0.85;
    R(X - 7, GY - h, 1, h, wood2); R(X + 6, GY - h, 1, h, wood2);
    for (let y = GY - 2; y > GY - h; y -= 5) R(X - 7, y, 14, 1, wood2);
    R(X - 7, GY - h - 3, 14, 2, '#222'); R(X - 7, GY - h - 3, Math.round(14 * k), 2, '#ffd34d');
    v.globalAlpha = 1;
  }
}

function drawFarm(f, d) {
  const x = sx(f.x); if (x < -40 || x > VW + 40) return;
  if (!f.built) { if (G.tc.level >= 2) { R(x - 18, GY - 1, 36, 1, mix('#6a4a2a', '#221810', d)); R(x - 18, GY - 6, 1, 6, '#5e3d20'); R(x + 17, GY - 6, 1, 6, '#5e3d20'); } return; }
  R(x - 20, GY - 2, 40, 2, mix('#5a3a1c', '#1a120a', d));
  const crop = mix(f.growth > 0.7 ? '#d8b84a' : '#5d9a3a', '#1a2a14', d);
  for (let i = 0; i < 10; i++) { const h = 1 + Math.round(f.growth * 6 + Math.sin(i) * 0.5); R(x - 19 + i * 4, GY - 2 - h, 2, h, crop); }
  R(x - 21, GY - 7, 1, 7, '#5e3d20'); R(x + 20, GY - 7, 1, 7, '#5e3d20'); R(x - 21, GY - 6, 42, 1, mix('#7a5230', '#2a1c12', d));
}

function drawCamp(c, d) {
  const x = sx(c.x); if (x < -30 || x > VW + 30) return;
  v.fillStyle = mix('#8a8270', '#2a2824', d); v.beginPath(); v.moveTo(x - 14, GY); v.lineTo(x - 4, GY - 14); v.lineTo(x + 6, GY); v.fill();
  R(x - 5, GY - 6, 2, 6, '#1a1410'); R(x - 4, GY - 16, 1, 3, '#5e3d20');
  drawFire(x + 12, GY, 0.6);
}
function drawChest(d) {
  const c = G.chest, x = sx(c.x); if (x < -20 || x > VW + 20) return;
  R(x - 5, GY - 6, 10, 6, mix('#7a4a1e', '#241608', d)); R(x - 5, GY - 6, 10, 1, '#c8a040');
  if (!c.open) { R(x - 5, GY - 9, 10, 3, mix('#8a5a2a', '#2a1a0a', d)); R(x - 1, GY - 7, 2, 2, '#ffd34d'); }
  else R(x - 5, GY - 12, 10, 2, mix('#8a5a2a', '#2a1a0a', d));
}
function drawPortal(pt) {
  const x = sx(pt.x); if (x < -40 || x > VW + 40) return;
  const pulse = 0.5 + 0.5 * Math.sin(G.t * 2);
  v.fillStyle = `rgba(150,80,220,${0.15 + pulse * 0.1})`; v.beginPath(); v.ellipse(x, GY - 24, 22, 32, 0, 0, 7); v.fill();
  v.fillStyle = '#2a0f3a'; v.beginPath(); v.ellipse(x, GY - 22, 13, 22, 0, 0, 7); v.fill();
  v.fillStyle = '#07020c'; v.beginPath(); v.ellipse(x, GY - 22, 9, 18, 0, 0, 7); v.fill();
  for (let i = 0; i < 6; i++) { const a = G.t * 2 + i; R(x + Math.cos(a) * 8, GY - 22 + Math.sin(a * 1.3) * 16, 1, 1, '#b48cff'); }
  R(x - 16, GY - 6, 6, 6, '#3a3640'); R(x + 10, GY - 8, 5, 8, '#3a3640'); R(x - 14, GY - 46, 4, 40, '#2a2630'); R(x + 11, GY - 44, 4, 38, '#2a2630');
}

function drawHuman(u, d) {
  const x = sx(u.x); if (x < -10 || x > VW + 10) return;
  const dir = u.dir, step = Math.sin(u.anim) > 0 ? 1 : 0;
  const pal = {
    vagrant: ['#6b6458', '#4a443a', '#3a342c'], peasant: ['#b09a6a', '#6a5a3a', '#3a2e20'],
    archer: ['#3d6e38', '#2a4a26', '#3a2e20'], builder: ['#8a5a30', '#5a3a20', '#3a2e20'], farmer: ['#c8b04a', '#6a5a2a', '#3a2e20'],
  }[u.kind];
  const body = mix(pal[0], '#1a1a22', d * 0.7), legs = mix(pal[1], '#121218', d * 0.7), skin = mix('#e0b088', '#4a3a34', d * 0.7);
  F(x, dir, -2, GY - 3, 1, 3 - step, legs); F(x, dir, 1, GY - 3, 1, 2 + step, legs);
  F(x, dir, -2, GY - 8, 4, 5, body); F(x, dir, -1, GY - 11, 3, 3, skin);
  if (u.kind === 'vagrant') { F(x, dir, -2, GY - 6, 1, 3, pal[2]); F(x, dir, -2, GY - 12, 3, 1, pal[2]); }
  if (u.kind === 'archer') { F(x, dir, -2, GY - 12, 4, 1, '#2a4a26'); F(x, dir, 2, GY - 10, 1, 6, '#a06a30'); F(x, dir, 3, GY - 9, 1, 4, '#ccc'); F(x, dir, -3, GY - 9, 1, 4, '#5e3d20'); }
  if (u.kind === 'builder') {
    const sw = u.working ? (Math.sin(u.anim * 3) > 0 ? -2 : 0) : 0;
    F(x, dir, 2, GY - 9 + sw, 1, 4, '#8a5a2a'); F(x, dir, 2, GY - 10 + sw, 3, 2, '#aaa');
  }
  if (u.kind === 'farmer') { F(x, dir, -3, GY - 12, 6, 1, '#d8c060'); F(x, dir, -1, GY - 13, 3, 1, '#d8c060'); F(x, dir, 2, GY - 11, 1, 8, '#8a5a2a'); F(x, dir, 0, GY - 11, 3, 1, '#ccc'); }
  if (u.carry > 0) for (let i = 0; i < u.carry; i++) { R(x - 2, GY - 15 - i * 2, 4, 2, '#b8901e'); R(x - 1, GY - 15 - i * 2, 2, 1, '#ffd34d'); }
}

function drawPlayer(d) {
  const p = G.player, x = sx(p.x), dir = p.dir;
  if (p.inv > 0 && Math.floor(G.t * 20) % 2) return;
  const moving = Math.abs(p.vx) > 4;
  const a = p.anim, horse = mix('#e6dfd0', '#5a5866', d * 0.6), horse2 = mix('#b8ae9a', '#3e3c48', d * 0.6), mane = mix('#4a3a2a', '#141418', d * 0.6);
  const bob = moving ? Math.round(Math.sin(a * 2)) : 0;
  // legs
  for (let i = 0; i < 4; i++) {
    const lx = [-7, -5, 4, 6][i], ph = moving ? Math.sin(a + i * 1.6) : 0;
    F(x, dir, lx + Math.round(ph), GY - 6, 1, 6 - (ph > 0.5 ? 1 : 0), horse2);
  }
  F(x, dir, -8, GY - 12 + bob, 16, 6, horse);
  F(x, dir, -8, GY - 7 + bob, 16, 1, horse2);
  F(x, dir, 6, GY - 17 + bob, 3, 7, horse); F(x, dir, 8, GY - 18 + bob, 4, 3, horse); F(x, dir, 11, GY - 17 + bob, 1, 2, horse2);
  F(x, dir, 5, GY - 18 + bob, 2, 6, mane); F(x, dir, -10, GY - 12 + bob, 2, 6, mane);
  F(x, dir, -3, GY - 13 + bob, 6, 2, '#8c2f2a'); // saddle
  // rider
  F(x, dir, -3, GY - 21 + bob, 5, 8, mix('#2e3f7a', '#121630', d * 0.6));
  F(x, dir, -5, GY - 20 + bob, 3, 9, mix('#a3242a', '#3a0c10', d * 0.6)); // cape
  F(x, dir, -1, GY - 24 + bob, 3, 3, mix('#e0b088', '#4a3a34', d * 0.6));
  F(x, dir, -1, GY - 25 + bob, 3, 1, '#ffd34d');
  if (!p.crownless) { F(x, dir, -1, GY - 26 + bob, 1, 1, '#ffd34d'); F(x, dir, 1, GY - 26 + bob, 1, 1, '#ffd34d'); }
}

function drawEnemy(e) {
  const x = sx(e.x); if (x < -20 || x > VW + 20) return;
  const dir = sign(e.vx || -e.x), bob = Math.round(Math.sin(e.anim) * 1);
  const col = e.flash > 0 ? '#ffffff' : '#120a18', col2 = e.flash > 0 ? '#fff' : '#24162e';
  if (e.kind === 'imp') {
    F(x, dir, -3, GY - 7 + bob, 6, 7 - bob, col); F(x, dir, -3, GY - 8 + bob, 1, 1, col); F(x, dir, 2, GY - 8 + bob, 1, 1, col);
    F(x, dir, 0, GY - 6 + bob, 3, 2, '#e8e4ea'); F(x, dir, 1, GY - 6 + bob, 1, 1, '#120a18');
    F(x, dir, -4, GY - 1, 1, 1, col2); F(x, dir, 3, GY - 1, 1, 1, col2);
  } else {
    F(x, dir, -6, GY - 15 + bob, 12, 15 - bob, col); F(x, dir, -6, GY - 17 + bob, 2, 2, col); F(x, dir, 4, GY - 17 + bob, 2, 2, col);
    F(x, dir, 0, GY - 13 + bob, 5, 4, '#e8e4ea'); F(x, dir, 1, GY - 12 + bob, 1, 1, '#120a18'); F(x, dir, 3, GY - 12 + bob, 1, 1, '#120a18');
    F(x, dir, 5, GY - 7 + bob, 3, 2, col2);
  }
  const top = GY - e.h - 4 + bob;
  if (e.carry === 'coin') drawCoin(x, top + 2);
  else if (e.carry === 'crown') { R(x - 2, top, 5, 2, '#ffd34d'); R(x - 2, top - 1, 1, 1, '#ffd34d'); R(x + 2, top - 1, 1, 1, '#ffd34d'); }
  else if (e.carry && e.carry !== 'peasant') drawTool(e.carry, x - 1, top - 4);
}

function drawRabbit(r, d) {
  const x = sx(r.x); if (x < -10 || x > VW + 10) return;
  const c = mix('#e8e2d8', '#6a6878', d), y = Math.round(r.y);
  F(x, r.dir, -2, y - 3, 4, 3, c); F(x, r.dir, 1, y - 5, 2, 2, c); F(x, r.dir, 1, y - 7, 1, 2, c); F(x, r.dir, -3, y - 3, 1, 1, '#fff');
}

// 5x5 pixel coin centred on (cx, bottom-aligned at by); spin in [0,1) narrows it edge-on
function drawCoin(cx, by, spin = 0) {
  const w = [5, 3, 1, 3][Math.floor(spin * 4) % 4], x = Math.round(cx - w / 2), y = Math.round(by - 5);
  if (w === 1) { R(x, y, 1, 5, '#b8901e'); return; }
  R(x, y + 1, w, 3, '#b8901e'); R(x + 1, y, w - 2, 5, '#b8901e');            // rim
  R(x + 1, y + 1, w - 2, 3, '#ffd34d');                                       // face
  if (w === 5) { R(x + 1, y + 1, 1, 1, '#fff6c0'); R(x + 2, y + 2, 1, 1, '#e8b830'); }
}
function drawPayIndicator(q) {
  const x = sx(q.x), cost = q.cost, paid = q.obj._paid || 0;
  const rows = Math.ceil(cost / 10);
  const top = GY - q.h - 8 - rows * 7;
  for (let i = 0; i < cost; i++) {
    const r = Math.floor(i / 10), c = i % 10, n = Math.min(10, cost - r * 10);
    const cx = x - n * 3.5 + c * 7 + 3.5, cy = top + r * 7;
    if (i < paid) drawCoin(cx, cy + 5);
    else { const X = Math.round(cx - 2.5); R(X + 1, cy, 3, 1, '#d8c89a'); R(X + 1, cy + 4, 3, 1, '#d8c89a'); R(X, cy + 1, 1, 3, '#d8c89a'); R(X + 4, cy + 1, 1, 3, '#d8c89a'); }
  }
}

function drawLighting(d) {
  if (d <= 0.01) return;
  lc.globalCompositeOperation = 'source-over';
  lc.clearRect(0, 0, VW, GY);
  lc.fillStyle = G.bloodMoon && isNight() ? `rgba(30,0,8,${d * 0.62})` : `rgba(6,8,26,${d * 0.66})`;
  lc.fillRect(0, 0, VW, GY);
  lc.globalCompositeOperation = 'destination-out';
  const L = (x, y, r, k = 1) => {
    const X = x - camX; if (X < -r || X > VW + r) return;
    const g = lc.createRadialGradient(X, y, 0, X, y, r);
    g.addColorStop(0, `rgba(0,0,0,${k})`); g.addColorStop(1, 'rgba(0,0,0,0)');
    lc.fillStyle = g; lc.beginPath(); lc.arc(X, y, r, 0, 7); lc.fill();
  };
  const fl = 1 + Math.sin(G.t * 9) * 0.04;
  L(G.tc.level >= 2 ? 32 : 0, GY - 8, (70 + G.tc.level * 12) * fl, 0.9);
  if (G.tc.level >= 3) L(0, GY - 20, 70, 0.6);
  if (G.tc.spire.done) L(0, GY - 160, 120, 0.9);
  for (const w of G.walls) if (w.lvl > 0) L(w.x - w.side * 3, GY - [0, 16, 28, 36][w.lvl], 46 * fl, 0.85);
  for (const c of G.camps) L(c.x + 12, GY - 4, 32 * fl, 0.75);
  for (const pt of G.portals) L(pt.x, GY - 22, 50, 0.4);
  L(G.player.x, GY - 16, 34, 0.55);
  lc.globalCompositeOperation = 'source-over';
  v.drawImage(light, 0, 0);
}

function drawWater(d) {
  const h = VH - GY;
  for (let y = 0; y < h; y++) {
    const off = Math.round(Math.sin(G.t * 1.6 + y * 0.45) * (1 + y * 0.04));
    v.drawImage(view, 0, GY - 1 - y, VW, 1, off, GY + y, VW, 1);
  }
  const blood = G.bloodMoon && isNight();
  const wg = v.createLinearGradient(0, GY, 0, VH);
  wg.addColorStop(0, blood ? 'rgba(40,6,12,0.45)' : `rgba(${Math.round(lerp(30, 4, d))},${Math.round(lerp(60, 8, d))},${Math.round(lerp(90, 24, d))},0.45)`);
  wg.addColorStop(1, blood ? 'rgba(20,2,6,0.9)' : `rgba(${Math.round(lerp(18, 2, d))},${Math.round(lerp(36, 4, d))},${Math.round(lerp(60, 14, d))},0.85)`);
  v.fillStyle = wg; v.fillRect(0, GY, VW, h);
  // shimmer
  v.fillStyle = 'rgba(255,255,255,0.12)';
  for (let i = 0; i < 25; i++) {
    const x = ((hash(i * 3.1) * VW * 2 - camX * 0.9 + G.t * 6 * (hash(i) - 0.5)) % VW + VW) % VW;
    v.fillRect(Math.round(x), GY + 3 + Math.round(hash(i * 7.7) * (h - 6)), 3 + Math.round(hash(i) * 6), 1);
  }
  // bank
  R(0, GY, VW, 2, mix('#3a5a2a', '#0c140c', d)); R(0, GY + 2, VW, 1, mix('#2a3a1a', '#080c08', d));
}

function drawGround(d) {
  const grass = mix('#5d8f3a', '#16241a', d), grass2 = mix('#4a7a2e', '#101c14', d);
  for (let x = 0; x < VW; x += 2) {
    const wx = Math.floor((x + camX) / 2);
    const h = 1 + Math.floor(hash(wx) * 3);
    R(x, GY - h, 1, h, hash(wx + 7) > 0.5 ? grass : grass2);
  }
}

function render(hud = true, zoom = G.zoom || userZoom) {
  camX = Math.round(G.camX);
  const d = darkness();
  drawSky(d); drawBackground(d);
  for (const pt of G.portals) drawPortal(pt);
  for (const t of G.trees) drawTree(t, d);
  for (const c of G.camps) drawCamp(c, d);
  drawChest(d);
  for (const f of G.farms) drawFarm(f, d);
  drawTC(d);
  for (const s of G.shops) drawShop(s, d);
  for (const w of G.walls) drawWall(w, d);
  for (const r of G.rabbits) drawRabbit(r, d);
  for (const u of G.units) drawHuman(u, d);
  for (const e of G.enemies) drawEnemy(e);
  drawPlayer(d);
  for (const a of G.arrows) {
    const x = sx(a.x), ang = Math.atan2(a.vy, a.vx);
    const dx = a.stuck ? 0 : Math.round(Math.cos(ang) * 3), dy = a.stuck ? -3 : Math.round(Math.sin(ang) * 3);
    v.strokeStyle = '#d8c8a8'; v.lineWidth = 1; v.beginPath(); v.moveTo(x - dx + 0.5, a.y - dy + 0.5); v.lineTo(x + 0.5, a.y + 0.5); v.stroke();
  }
  for (const c of G.coins) drawCoin(sx(c.x), c.y + 1, c.grounded ? 0 : (G.t * 2 + c.x * 0.1) % 1);
  for (const q of G.particles) { v.globalAlpha = clamp(q.life / q.max, 0, 1); R(sx(q.x), q.y, q.size, q.size, q.color); }
  v.globalAlpha = 1;
  drawGround(d);
  drawLighting(d);
  if (scene === 'play' && G.payTarget && !G.payTarget.blocked) drawPayIndicator(G.payTarget);
  drawWater(d);

  // zoom: show a window of the view centred on the camera, with the ground ~72% down
  const Z = zoom, cw = VW / Z, ch = VH / Z;
  crop.x = Math.round(VW / 2 - cw / 2); crop.y = Math.round(clamp(GY - ch * 0.72, 0, VH - ch)); crop.z = Z;
  sc.imageSmoothingEnabled = false;
  sc.drawImage(view, crop.x, crop.y, cw, ch, 0, 0, screen.width, screen.height);
  if (hud) drawHUD();
}
// view-space point -> HUD (unzoomed VW x VH) space
const crop = { x: 0, y: 0, z: 1 };
const toHud = (x, y) => [(x - crop.x) * crop.z, (y - crop.y) * crop.z];

// ---------------------------------------------------------------- HUD (full resolution)
function text(str, x, y, size, color = '#f4ead0', align = 'left', shadow = true) {
  sc.font = `bold ${Math.round(size * S)}px "Georgia", serif`;
  sc.textAlign = align; sc.textBaseline = 'middle';
  if (shadow) { sc.fillStyle = 'rgba(0,0,0,0.75)'; sc.fillText(str, x * S + Math.max(1, S * 0.5), y * S + Math.max(1, S * 0.5)); }
  sc.fillStyle = color; sc.fillText(str, x * S, y * S);
}
function coinIcon(x, y, r) {
  sc.fillStyle = '#b8901e'; sc.beginPath(); sc.arc(x * S, y * S, r * S, 0, 7); sc.fill();
  sc.fillStyle = '#ffd34d'; sc.beginPath(); sc.arc(x * S - 0.5 * S, y * S - 0.5 * S, r * S * 0.8, 0, 7); sc.fill();
}
function drawHUD() {
  const p = G.player;
  for (const f of G.floaters) { const [hx, hy] = toHud(f.x - camX, f.y); text(f.text, hx, hy, 7, f.color, 'center'); }
  // coin pouch
  coinIcon(14, 14, 6);
  text(`${p.coins}`, 23, 14.5, 10, p.coins >= MAX_COINS ? '#ffb070' : '#ffe9a0');
  // small coin row
  const n = Math.min(p.coins, 40);
  for (let i = 0; i < n; i++) coinIcon(12 + (i % 20) * 6, 27 + Math.floor(i / 20) * 6, 2.5);
  // stamina
  sc.fillStyle = 'rgba(0,0,0,0.5)'; sc.fillRect(10 * S, 39 * S, 60 * S, 3 * S);
  sc.fillStyle = p.tired ? '#c0504a' : '#8fd0ff'; sc.fillRect(10 * S, 39 * S, 60 * S * p.stamina / 100, 3 * S);
  // day / time
  const night = isNight();
  text(`Day ${G.day}`, VW - 10, 12, 10, '#f4ead0', 'right');
  const rem = night ? CYCLE - G.time : DAY_LEN - G.time;
  text(night ? (G.bloodMoon ? `Blood moon · dawn in ${Math.ceil(rem)}s` : `Night · dawn in ${Math.ceil(rem)}s`) : `Day · dusk in ${Math.ceil(rem)}s`, VW - 10, 24, 6.5, night ? (G.bloodMoon ? '#ff8a7a' : '#a8b8ff') : '#ffe9a0', 'right');
  const counts = { archer: 0, builder: 0, farmer: 0, peasant: 0 };
  for (const u of G.units) if (u.kind in counts) counts[u.kind]++;
  text(`Archers ${counts.archer} · Builders ${counts.builder} · Farmers ${counts.farmer} · Idle ${counts.peasant}`, VW - 10, 34, 6, '#d8d0b8', 'right');
  // minimap
  const mmW = 160, mmX = VW / 2 - mmW / 2, mmY = 6;
  sc.fillStyle = 'rgba(0,0,0,0.35)'; sc.fillRect(mmX * S, mmY * S, mmW * S, 6 * S);
  const mm = x => (mmX + (x + HALF) / (2 * HALF) * mmW) * S;
  sc.fillStyle = '#7a5a8a'; for (const pt of G.portals) sc.fillRect(mm(pt.x) - S, mmY * S, 2 * S, 6 * S);
  sc.fillStyle = '#ffb43a'; sc.fillRect(mm(0) - S, mmY * S, 2 * S, 6 * S);
  sc.fillStyle = '#c8a070'; for (const w of G.walls) if (w.lvl > 0) sc.fillRect(mm(w.x), (mmY + 1) * S, Math.max(1, S * 0.6), 4 * S);
  sc.fillStyle = '#ff4a5a'; for (const e of G.enemies) sc.fillRect(mm(e.x), (mmY + 4) * S, Math.max(1, S * 0.6), 2 * S);
  sc.fillStyle = '#ffffff'; sc.fillRect(mm(p.x) - S * 0.5, (mmY - 1) * S, S, 8 * S);
  // context label
  if (scene === 'play' && G.payTarget && G.payTarget.blocked) text(G.payTarget.label, VW / 2, VH - 12, 7, '#e8c8a0', 'center');
  else if (scene === 'play' && G.payTarget) text(`${G.payTarget.label} — ${G.payTarget.cost} coin${G.payTarget.cost > 1 ? 's' : ''}  [hold ↓]`, VW / 2, VH - 12, 7, '#fff3c8', 'center');
  // message
  if (G.msgT > 0 && scene === 'play') { sc.globalAlpha = clamp(G.msgT, 0, 1); text(G.msg, VW / 2, 52, 8, '#fff3c8', 'center'); sc.globalAlpha = 1; }
  if (Sound.muted) text('muted', VW - 10, VH - 10, 6, '#aaa', 'right');
  else if (!Sound.musicOn) text('music off', VW - 10, VH - 10, 6, '#aaa', 'right');

  if (scene === 'paused') overlay('Paused', ['Press P to resume']);
  if (scene === 'lost' && G.lostT > 1) overlay('Your crown is lost', [`You reigned for ${G.day} day${G.day > 1 ? 's' : ''}.`, `${G.stats.recruited} recruited · ${G.stats.killed} Hollows slain`, 'Press Enter to begin a new reign']);
  if (scene === 'won' && G.lostT > 1) overlay('The Sunspire shines!', [`Its light banishes the Hollows forever — on day ${G.day}.`, `${G.stats.recruited} recruited · ${G.stats.killed} Hollows slain`, 'Press Enter to play again']);
}
function overlay(title, lines) {
  sc.fillStyle = 'rgba(4,4,12,0.6)'; sc.fillRect(0, 0, screen.width, screen.height);
  text(title, VW / 2, VH / 2 - 28, 18, '#ffd34d', 'center');
  lines.forEach((l, i) => text(l, VW / 2, VH / 2 + 2 + i * 13, 8, '#f4ead0', 'center'));
}

// ---------------------------------------------------------------- title screen
function renderTitle(dt) {
  titleT += dt;
  if (!G) { newGame(); G.time = DAY_LEN - 10; }
  G.t += dt; G.time = DAY_LEN - 12 + Math.sin(titleT * 0.1) * 3;
  G.camX = -VW / 2 + Math.sin(titleT * 0.05) * 200;
  updateParticles(dt);
  render(false, 1);
  sc.fillStyle = 'rgba(4,4,12,0.45)'; sc.fillRect(0, 0, screen.width, screen.height);
  text('EMBERCROWN', VW / 2, 70, 26, '#ffd34d', 'center');
  text('a lone ruler, a pouch of coins, and the long nights', VW / 2, 92, 8, '#f4ead0', 'center');
  const lines = [
    '←/→ or A/D  ride        Shift  gallop        ↓ or S  (hold) pay / drop coins',
    'Recruit wanderers · buy bows, hammers & scythes · raise walls · clear forest',
    'Hollows pour from the portals at night. If they take your last coin, they take your crown.',
    'Upgrade your town to a Stone Keep and raise the Sunspire to win.',
  ];
  lines.forEach((l, i) => text(l, VW / 2, 130 + i * 13, 6.5, '#e8dcc0', 'center'));
  if (Math.floor(titleT * 2) % 2 === 0) text('Press Enter to begin', VW / 2, 195, 10, '#fff3c8', 'center');
  text('+ / − or wheel: zoom   0: reset zoom   M: mute   N: music   P: pause', VW / 2, 252, 6, '#9a9488', 'center');
}

// ---------------------------------------------------------------- audio per frame
function updateAudio(dt) {
  const night = isNight(), d = darkness();
  Sound.setListener(G.camX + VW / 2);
  Sound.setPaused(scene === 'paused');
  Sound.setMood(scene === 'title' ? 'title' : scene === 'won' ? 'won' : scene === 'lost' ? 'silent'
    : night ? (G.bloodMoon ? 'blood' : 'night') : 'day');
  const lx = G.camX + VW / 2;
  const portalDx = (lx < 0 ? -PORTAL_X : PORTAL_X) - lx;
  const fires = [G.tc.level >= 2 ? 32 : 0, ...G.camps.map(c => c.x + 12)];
  Sound.ambience(dt, { active: scene !== 'paused', dark: d, blood: G.bloodMoon && night, forest: treeNear(lx, 120) ? 1 : 0, portalDx, fires });
}

// ---------------------------------------------------------------- main loop
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (G) updateAudio(dt);
  if (scene === 'title') renderTitle(dt);
  else {
    if (scene !== 'paused') update(dt);
    render();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// debug/test hook
window.__embercrown = { get G() { return G; }, get scene() { return scene; }, set scene(s) { scene = s; }, update, newGame, payables };
})();
