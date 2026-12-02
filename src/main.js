import { Game, Input, LIFE_TICKS, LIFE_SECONDS, FPS, MAX_ECHOES, echoHue } from './engine.js';
import { rooms } from './rooms/index.js';
import { t, getLang, setLang, onLang, applyDom, globals } from './i18n.js';
import { music } from './music.js';

const $ = (s) => document.querySelector(s);
const screens = ['#menu', '#intro', '#play', '#win'];
const show = (id) => screens.forEach((s) => $(s).classList.toggle('hidden', s !== id));

globals.s = LIFE_SECONDS;
const input = new Input();
let current = null;
let lastWin = null;

// El HUD sólo toca el DOM cuando algo cambia (escribir el DOM en cada cuadro es caro).
const hudCache = {};
function setHud(key, value, apply) {
  if (hudCache[key] === value) return;
  hudCache[key] = value;
  apply(value);
}

const game = new Game($('#canvas'), input, {
  onHud(g) {
    const left = Math.max(0, (LIFE_TICKS - g.tick) / FPS);
    setHud('life', t('hud.life', { n: g.life }), (v) => { $('#hud-life').textContent = v; });
    setHud('time', left.toFixed(1), (v) => {
      $('#hud-time').textContent = v + 's';
      $('#hud-bar').style.transform = `scaleX(${left / (LIFE_TICKS / FPS)})`;
      $('#hud-bar').classList.toggle('low', left < 5);
    });
    const echoes = g.echoes.map((e) => `${e.rec.life}:${e.alive ? 1 : 0}`).join(',') + getLang();
    setHud('echoes', echoes, () => {
      // Con el cupo lleno, el más viejo se borra al terminar esta vida: lo marcamos.
      const full = g.echoes.length >= MAX_ECHOES;
      $('#hud-echoes').innerHTML = (g.echoes.map((e, i) =>
        `<span class="chip${full && i === 0 ? ' fading' : ''}" style="--h:${echoHue(e.rec.life)}${e.alive ? '' : ';opacity:.35'}"`
        + `${full && i === 0 ? ` title="${t('nb.nextFade')}"` : ''}>${full && i === 0 ? '⌛ ' : ''}${t('hud.life', { n: e.rec.life })}</span>`).join('')
        || `<span class="muted">${t('nb.none')}</span>`)
        + `<span class="cap">${g.echoes.length}/${MAX_ECHOES}</span>`;
    });
    if (g.phase === 'won' && g.phaseT >= 70) onWin(g);
    if (debug) updateDebug();
  },
  onNote: () => renderNotebook(),
  onLifeStart: (life) => music.startLife(life),
  onDeath: () => music.death(),
  onWin: () => music.win(),
});

function renderNotebook() {
  const ul = $('#notebook ul');
  ul.innerHTML = '';
  const notes = game.room ? game.notes.map((id) => game.room.notes?.[id]).filter(Boolean) : [];
  if (!notes.length) {
    ul.innerHTML = `<li class="empty">${t('nb.empty')}</li>`;
    return;
  }
  for (const note of notes) {
    const li = document.createElement('li');
    li.innerHTML = `<strong>${t(note.title)}</strong><p>${t(note.text)}</p>`;
    if (note.draw) {
      const c = document.createElement('canvas');
      note.draw(c);
      li.appendChild(c);
    }
    ul.appendChild(li);
  }
}

const best = (r) => +localStorage.getItem('escapeme.best.' + r.id) || 0;

function renderMenu() {
  $('#rooms').innerHTML = rooms.map((r, i) => `
    <button class="room ${r.available ? '' : 'locked'}" data-i="${i}" ${r.available ? '' : 'disabled'}>
      <span class="era">${t(r.era)}</span>
      <span class="name">${t(r.name)}</span>
      ${r.available
        ? `<span class="badge ok">${t('menu.available')}</span>${best(r) ? `<span class="best">${t('menu.best', { n: best(r) })}</span>` : ''}`
        : `<span class="teaser">${t(r.teaser)}</span>
           <span class="badge wip">${t('menu.wip', { p: r.progress })}</span>
           <span class="progress"><i style="width:${r.progress}%"></i></span>`}
    </button>`).join('');
  $('#rooms').querySelectorAll('button.room:not(.locked)').forEach((b) =>
    b.addEventListener('click', () => openIntro(rooms[+b.dataset.i])));
}

function renderIntro() {
  if (!current) return;
  $('#intro-title').textContent = t(current.name);
  $('#intro-era').textContent = t(current.era);
  $('#intro-text').innerHTML = current.intro.map((p) => `<p>${t(p)}</p>`).join('');
  $('#play-title').textContent = t(current.name);
}

function openIntro(room) {
  current = room;
  renderIntro();
  show('#intro');
}

function start() {
  music.unlock(); // el audio sólo puede arrancar tras un gesto del usuario
  show('#play');
  game.load(current);
  renderNotebook();
  $('#canvas').focus();
}

function renderWin() {
  if (!lastWin) return;
  const { lives, record } = lastWin;
  $('#win-text').textContent = lives === 1
    ? t('win.one')
    : t('win.text', { room: t(current.name), n: lives }) + (lives <= (current.par ?? 0) ? t('win.perfect') : '');
  $('#win-best').textContent = t('win.best', { n: record });
}

function onWin(g) {
  const lives = g.life;
  const prev = best(current);
  if (!prev || lives < prev) localStorage.setItem('escapeme.best.' + current.id, lives);
  lastWin = { lives, record: Math.min(lives, prev || lives) };
  renderWin();
  game.running = false;
  show('#win');
}

function toMenu() { game.running = false; music.stop(); renderMenu(); show('#menu'); }

// ---------------------------------------------------------------- Idioma
function applyLang() {
  applyDom();
  document.querySelectorAll('#lang button').forEach((b) => b.classList.toggle('on', b.dataset.lang === getLang()));
  renderMenu(); renderIntro(); renderWin();
  if (game.room) renderNotebook();
  for (const k in hudCache) delete hudCache[k];
  renderMute();
}
document.querySelectorAll('#lang button').forEach((b) =>
  b.addEventListener('click', () => { setLang(b.dataset.lang); if (game.running) $('#canvas').focus(); }));
onLang(applyLang);

// ---------------------------------------------------------------- Música
function renderMute() {
  const blocked = music.ctx && music.blocked && !music.muted;
  $('#btn-mute').textContent = blocked ? t('btn.audioBlocked') : music.muted ? t('btn.unmute') : t('btn.mute');
  $('#btn-mute').classList.toggle('off', music.muted);
  $('#btn-mute').classList.toggle('blocked', !!blocked);
}
function toggleMute() {
  if (music.ctx && music.blocked && !music.muted) music.unlock(); // primer click: sólo activar el audio
  else music.toggleMute();
  renderMute();
}
music.onState = renderMute;
$('#btn-mute').addEventListener('click', () => { toggleMute(); if (game.running) $('#canvas').focus(); });
// Los navegadores sólo dejan sonar audio después de un gesto del usuario: lo activamos con el primero.
for (const ev of ['pointerdown', 'keydown']) {
  addEventListener(ev, () => { music.unlock(); setTimeout(renderMute, 100); }, { capture: true });
}

// ---------------------------------------------------------------- Diagnóstico (?debug)
const debug = new URLSearchParams(location.search).has('debug');
let dbgFrames = 0, dbgLast = performance.now(), dbgFps = 0, dbgWorst = 0, dbgPrev = performance.now();
function updateDebug() {
  const now = performance.now();
  dbgWorst = Math.max(dbgWorst, now - dbgPrev); dbgPrev = now;
  dbgFrames++;
  if (now - dbgLast >= 1000) {
    dbgFps = dbgFrames; dbgFrames = 0; dbgLast = now;
    $('#debug').textContent = `FPS ${dbgFps} · peor cuadro ${dbgWorst.toFixed(0)} ms · audio: ${music.ctx ? music.ctx.state : 'sin iniciar'}${music.muted ? ' (silenciado)' : ''} · ecos ${game.echoes.length}`;
    dbgWorst = 0;
  }
}
if (debug) { const d = document.createElement('div'); d.id = 'debug'; document.body.appendChild(d); }
input.on('m', () => game.running && !game.room.capturesInput?.(game.state) && toggleMute());

// ---------------------------------------------------------------- Botones y teclas
$('#btn-start').addEventListener('click', start);
$('#btn-back').addEventListener('click', toMenu);
$('#btn-again').addEventListener('click', start);
$('#btn-menu').addEventListener('click', toMenu);
$('#btn-exit').addEventListener('click', toMenu);
$('#btn-restart').addEventListener('click', start);
$('#btn-giveup').addEventListener('click', () => { game.endLife(); $('#canvas').focus(); });
// Que Espacio (saltar) no "clickee" el último botón usado.
document.querySelectorAll('button').forEach((b) => b.addEventListener('mouseup', () => b.blur()));
input.on('k', () => game.running && !game.room.capturesInput?.(game.state) && game.endLife());
input.on('r', () => game.running && !game.room.capturesInput?.(game.state) && start());
input.on('escape', () => game.running && toMenu());

applyLang();
show('#menu');
