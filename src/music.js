// EscapeMe — banda sonora orquestal generada con Web Audio (sin archivos).
//
// Tempo fijo de 96 BPM: una vida de 45 s = 18 compases de 4/4.
//   Compases 0-15: cuatro frases de Dm | B♭ | Gm | A7 (10 s cada una).
//   Compases 16-17: clímax sobre la dominante (A7) justo antes de morir; al
//   empezar la vida siguiente resuelve en Dm.
//
// Intensidad ("capa" = vidas previas + 3 × progreso de la vida), evaluada al
// comienzo de cada frase para que los instrumentos entren en lugares musicales:
//   ≥0.6 violín con el tema · ≥1 timbales · ≥2 cornos, contrabajos, pizzicato en
//   corcheas · ≥3 chelos en semicorcheas y violas al unísono · ≥4 metales y
//   platillos · ≥5 timbal en cada tiempo.
// Además, dentro de cada vida se abre el filtro de las cuerdas, crece un trémolo
// de violas, el tic-tac del reloj se subdivide y aparece un latido grave.
// El tempo nunca se acelera.

const BPM = 96;
const S16 = 60 / BPM / 4;          // duración de una semicorchea (s)
const BARS = 18;
const STEPS = BARS * 16;            // semicorcheas por vida (= 45 s)
const CLIMAX = 16 * 16;             // primer paso del clímax
const OVERFLOW = 32;                // si el juego se atrasa, la tensión sigue un poco más
const LOOKAHEAD = 0.15;

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const clamp01 = (x) => Math.max(0, Math.min(1, x));

// Armonía: voces de cuerdas, raíz del bajo, notas de cornos.
const PROG = [
  { pad: [50, 53, 57, 62], root: 38, horn: [62, 65, 69] }, // Dm
  { pad: [46, 50, 53, 58], root: 34, horn: [58, 62, 65] }, // B♭
  { pad: [43, 50, 55, 58], root: 31, horn: [62, 67, 70] }, // Gm
  { pad: [45, 49, 52, 55], root: 33, horn: [61, 64, 67] }, // A7
];
// Tema del violín, en corcheas (0 = ligadura, null = silencio).
const THEME = [
  [74, 0, 77, 81, 0, 0, 79, 77],
  [76, 0, 74, 77, 0, 0, 74, 70],
  [79, 0, 77, 74, 0, 70, 74, 0],
  [73, 0, 76, 79, 0, 76, 73, 69],
];

export class Music {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem('escapeme.muted') === '1';
    this.bus = null;
    this.timer = null;
  }

  // Debe llamarse desde un gesto del usuario (click/tecla).
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = (this.ctx = new AC());
      this.master = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.8;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16; comp.ratio.value = 4; comp.attack.value = 0.01; comp.release.value = 0.25;
      this.master.connect(comp).connect(ctx.destination);
      // Reverb de sala de concierto: respuesta al impulso sintética.
      this.reverb = ctx.createConvolver();
      this.reverb.buffer = this.impulse(1.8);
      const wet = ctx.createGain(); wet.gain.value = 0.32;
      this.reverb.connect(wet).connect(this.master);
      this.noise = this.noiseBuffer();
      // Si el audio estaba bloqueado y se activa a mitad de una vida, sincronizar con el juego.
      ctx.onstatechange = () => {
        if (ctx.state !== 'running' || !this.bus) return;
        const elapsed = (performance.now() - this.lifeStartWall) / 1000;
        this.t0 = ctx.currentTime - elapsed;
        this.step = Math.max(this.step, Math.ceil(elapsed / S16));
        this.onState?.();
      };
    }
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  get blocked() { return !this.ctx || this.ctx.state !== 'running'; }

  setMuted(m) {
    this.muted = m;
    localStorage.setItem('escapeme.muted', m ? '1' : '0');
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }
  toggleMute() { this.setMuted(!this.muted); return this.muted; }

  // ------------------------------------------------------------ Control
  startLife(life) {
    if (!this.ctx) return;
    this.dropBus(0.03);
    this.life = life;
    this.bus = this.newBus();
    this.t0 = this.ctx.currentTime + 0.05;
    this.lifeStartWall = performance.now();
    this.step = 0;
    if (!this.timer) this.timer = setInterval(() => this.pump(), 25);
    this.pump();
  }

  death() {
    if (!this.ctx) return;
    this.dropBus(0.06);
    const t = this.ctx.currentTime + 0.02;
    const out = this.newBus(4);
    this.bell(t, 146.83, 0.13, out);                 // campanada del reloj (D3)
    this.boom(t, out, 0.28);
    this.timp(t, 26, 0.25, out);
    // acorde disonante que se derrumba (el tiempo colapsa)
    for (const m of [62, 63, 68, 74]) {
      this.voice(t, mtof(m), 0.05, { gain: 0.035, attack: 0.01, release: 1.1, cutoff: 2600, cutoffEnd: 300, bend: -700, out, pan: (m % 3 - 1) * 0.4 });
    }
    this.swell(t, 0.9, 0.06, out, true);
  }

  win() {
    if (!this.ctx) return;
    this.dropBus(0.1);
    const t = this.ctx.currentTime + 0.05;
    const out = this.newBus(7);
    for (let i = 0; i < 12; i++) this.timp(t + i * S16 * 0.5, 38, 0.06 + i * 0.02, out);
    const hit = t + 12 * S16 * 0.5;
    this.timp(hit, 38, 0.28, out);
    this.swell(t, hit - t, 0.07, out);
    for (const m of [50, 54, 57, 62, 66, 69, 74]) this.strings(hit, mtof(m), 3.5, 0.045, 3200, out, 0.6);
    for (const m of [62, 66, 69]) this.horn(hit, mtof(m), 3, 0.05, out);
    this.voice(hit, mtof(38), 3.5, { types: ['sawtooth'], gain: 0.07, attack: 0.05, release: 1.5, cutoff: 500, out });
    this.bell(hit, 293.66, 0.12, out);
  }

  stop() {
    this.dropBus(0.3);
    clearInterval(this.timer); this.timer = null;
  }

  // ------------------------------------------------------------ Secuenciador
  pump() {
    if (!this.bus) return;
    const now = this.ctx.currentTime;
    while (this.step < STEPS + OVERFLOW && this.t0 + this.step * S16 < now + LOOKAHEAD) {
      const at = this.t0 + this.step * S16;
      if (at >= now - 0.05) this.playStep(this.step, at); // si la pestaña se trabó, saltar lo atrasado en vez de amontonarlo
      this.step++;
    }
  }

  playStep(step, t) {
    const out = this.bus;
    if (step >= STEPS) { // el juego se atrasó: mantener la tensión
      this.tick(t, 0.11, step % 2);
      if (step % 2 === 0) this.timp(t, 33, 0.3, out);
      return;
    }
    const bar = step >> 4, s = step & 15, p = step / STEPS;
    const climax = step >= CLIMAX;
    const ch = climax ? PROG[3] : PROG[bar % 4];
    // Capa de intensidad, fijada al inicio de cada frase (o del clímax).
    const phraseStart = climax ? CLIMAX : (bar - (bar % 4)) * 16;
    const L = (this.life - 1) + 3 * (phraseStart / STEPS);
    const I = clamp01(L / 6);
    const barP = 16 / STEPS;

    if (s === 0) {
      // Cuerdas: el filtro se abre y suben a medida que se acerca la muerte.
      const cut0 = 600 + 2200 * p + 1600 * I, cut1 = 600 + 2200 * (p + barP) + 1600 * I;
      const padGain = (0.024 + 0.015 * I) * (0.7 + 0.9 * p);
      for (const m of ch.pad) this.strings(t, mtof(m), 16 * S16, padGain, cut0, out, 0.35, cut1);
      if (L >= 2) this.voice(t, mtof(ch.root), 16 * S16, { types: ['sawtooth'], gain: 0.05 + 0.03 * I, attack: 0.2, release: 0.4, cutoff: 380 + 200 * I, out, pan: 0.2 });
      // Trémolo de violas: crece con los segundos.
      const g0 = this.tremGain(p, I), g1 = this.tremGain(p + barP, I);
      if (g1 > 0) for (const m of ch.pad.slice(1)) this.tremolo(t, mtof(m + 12), 16 * S16, g0, g1, out);
      if (L >= 1) this.timp(t, ch.root + 12, 0.16 + 0.15 * I, out);
      if (L >= 2) for (const m of ch.horn) this.horn(t, mtof(m - 12), 16 * S16, 0.02 + 0.02 * I, out);
      if (L >= 4 && !climax) this.swell(t, 16 * S16, 0.015 + 0.03 * I + 0.03 * p, out);
    }
    if (step === CLIMAX) this.swell(t, 32 * S16, 0.05 + 0.04 * I, out);

    // Pizzicato del bajo: negras → corcheas.
    const pizzEvery = L >= 2 ? 2 : 4;
    if (s % pizzEvery === 0) {
      const pat = [0, 12, 7, 12];
      this.pizz(t, mtof(ch.root + 12 + pat[(s / pizzEvery) % 4]), 0.08 + 0.03 * I, out);
    }
    // Chelos en semicorcheas: el "motor" de persecución.
    if (L >= 3) {
      const pat = [0, 12, 7, 12];
      this.spicc(t, mtof(ch.root + 12 + pat[s % 4]), 0.03 + 0.02 * I + 0.02 * p, out);
    }

    // Violín: el tema; en el clímax, escala cromática ascendente en corcheas.
    if (L >= 0.6 || climax) {
      if (climax) {
        if (s % 2 === 0) {
          const k = (step - CLIMAX) / 32;
          const m = 69 + Math.floor((step - CLIMAX) / 2);
          this.violin(t, mtof(m), 2 * S16 * 0.95, 0.035 + 0.04 * k + 0.02 * I, out);
          if (L >= 3) this.violin(t, mtof(m - 12), 2 * S16 * 0.95, 0.025 + 0.03 * k, out, 0.25);
        }
      } else if (s % 2 === 0) {
        const row = THEME[bar % 4], i = s / 2, m = row[i];
        if (m) {
          let len = 1;
          while (i + len < 8 && row[i + len] === 0) len++;
          this.violin(t, mtof(m), len * 2 * S16, 0.04 + 0.025 * I, out);
          if (L >= 3) this.violin(t, mtof(m - 12), len * 2 * S16, 0.028 + 0.015 * I, out, 0.25); // violas a la octava
        }
      }
    }

    // Metales: golpes a contratiempo.
    if (L >= 4 && (s === 6 || s === 10 || (climax && s === 14))) {
      for (const m of ch.horn) this.stab(t, mtof(m - 12), 0.045 + 0.03 * I, out);
    }
    if (L >= 5 && s % 4 === 0 && s !== 0 && !climax) this.timp(t, ch.root + 12, 0.12, out);

    // Reloj: el tic-tac se subdivide a medida que se acaba el tiempo.
    const every = p < 0.55 ? 4 : p < 0.85 ? 2 : 1;
    if (s % every === 0) this.tick(t, 0.025 + 0.09 * p, (step / every) % 2);

    // Latido grave en la segunda mitad de la vida.
    if (p >= 0.55 && !climax && (s === 0 || s === 3)) this.timp(t, 26, 0.04 + 0.15 * p, out);

    // Clímax: redoble de timbal en crescendo sobre la dominante.
    if (climax) this.timp(t, 33, 0.04 + 0.3 * ((step - CLIMAX) / 31) * (0.6 + 0.4 * I), out);
  }

  tremGain(p, I) { return Math.pow(clamp01((p - 0.15) / 0.85), 1.3) * (0.03 + 0.03 * I); }

  // ------------------------------------------------------------ Infraestructura
  newBus(ttl) {
    const g = this.ctx.createGain();
    g.connect(this.master);
    g.connect(this.reverb);
    if (ttl) setTimeout(() => g.disconnect(), ttl * 1000);
    return g;
  }

  dropBus(fade) {
    const b = this.bus;
    if (!b || !this.ctx) return;
    this.bus = null;
    b.gain.setTargetAtTime(0, this.ctx.currentTime, fade);
    setTimeout(() => b.disconnect(), 3000);
  }

  impulse(sec) {
    const rate = this.ctx.sampleRate, len = Math.floor(rate * sec);
    const buf = this.ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    return buf;
  }

  noiseBuffer() {
    const len = this.ctx.sampleRate * 2;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  // Voz genérica: osciladores → filtro pasabajos → envolvente → paneo → salida.
  voice(t, freq, dur, o) {
    const ctx = this.ctx;
    const { types = ['sawtooth', 'sawtooth'], detunes = [-6, 6], gain = 0.05, attack = 0.02, release = 0.2,
      cutoff = 2000, cutoffEnd, q = 0.7, vib = 0, bend = 0, pan = 0, out = this.bus } = o;
    if (!out) return;
    const end = t + dur + release * 4;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.Q.value = q;
    f.frequency.setValueAtTime(cutoff, t);
    if (cutoffEnd) f.frequency.exponentialRampToValueAtTime(cutoffEnd, t + dur + release);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.setValueAtTime(gain, Math.max(t + attack, t + dur));
    g.gain.setTargetAtTime(0, Math.max(t + attack, t + dur), release / 3);
    let node = f.connect(g);
    if (pan) { const pn = ctx.createStereoPanner(); pn.pan.value = pan; node = g.connect(pn); }
    node.connect(out);
    let lfo = null;
    if (vib) {
      lfo = ctx.createOscillator(); lfo.frequency.value = 5.3;
      const lg = ctx.createGain(); lg.gain.setValueAtTime(0, t); lg.gain.linearRampToValueAtTime(vib, t + 0.25);
      lfo.connect(lg);
      lfo.start(t); lfo.stop(end);
      o._lfo = lg;
    }
    types.forEach((type, i) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = freq;
      osc.detune.setValueAtTime(detunes[i % detunes.length], t);
      if (bend) osc.detune.linearRampToValueAtTime(detunes[i % detunes.length] + bend, t + dur + release * 2);
      if (o._lfo) o._lfo.connect(osc.detune);
      osc.connect(f);
      osc.start(t); osc.stop(end);
    });
    return g;
  }

  strings(t, freq, dur, gain, cutoff, out, attack = 0.35, cutoffEnd) {
    this.voice(t, freq, dur, { gain, attack, release: 0.5, cutoff, cutoffEnd, vib: 7, out, pan: freq > 200 ? -0.2 : 0.15 });
  }

  violin(t, freq, dur, gain, out, pan = -0.3) {
    this.voice(t, freq, dur, { gain, attack: 0.05, release: 0.18, cutoff: 4200, q: 1.2, vib: 14, out, pan });
  }

  tremolo(t, freq, dur, g0, g1, out) {
    const ctx = this.ctx;
    const env = ctx.createGain();
    env.gain.setValueAtTime(g0, t);
    env.gain.linearRampToValueAtTime(g1, t + dur);
    env.gain.setTargetAtTime(0, t + dur, 0.05);
    const trem = ctx.createGain(); trem.gain.value = 0.5;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 12.5;
    const depth = ctx.createGain(); depth.gain.value = 0.5;
    lfo.connect(depth).connect(trem.gain);
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 3000;
    const pn = ctx.createStereoPanner(); pn.pan.value = 0.35;
    f.connect(trem).connect(env).connect(pn).connect(out);
    const end = t + dur + 0.3;
    for (const d of [-5, 5]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq; o.detune.value = d;
      o.connect(f); o.start(t); o.stop(end);
    }
    lfo.start(t); lfo.stop(end);
  }

  horn(t, freq, dur, gain, out) {
    this.voice(t, freq, dur, { types: ['sawtooth', 'triangle'], detunes: [-3, 3], gain, attack: 0.25, release: 0.5, cutoff: 1100, q: 1.5, vib: 4, out });
  }

  stab(t, freq, gain, out) {
    this.voice(t, freq, 0.12, { types: ['sawtooth', 'sawtooth'], gain, attack: 0.01, release: 0.12, cutoff: 3200, cutoffEnd: 500, q: 2, out });
  }

  pizz(t, freq, gain, out) {
    this.voice(t, freq, 0.02, { types: ['triangle', 'sawtooth'], detunes: [0, 4], gain, attack: 0.004, release: 0.35, cutoff: 2400, cutoffEnd: 300, out, pan: 0.25 });
  }

  spicc(t, freq, gain, out) {
    this.voice(t, freq, S16 * 0.45, { gain, attack: 0.008, release: 0.06, cutoff: 1500, out, pan: 0.3 });
  }

  timp(t, midi, gain, out = this.bus) {
    if (!out) return;
    const ctx = this.ctx, f = mtof(midi);
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(f * 1.15, t);
    o.frequency.exponentialRampToValueAtTime(f, t + 0.08);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + 1.3);
    // golpe de la maza
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const nf = ctx.createBiquadFilter(); nf.type = 'lowpass'; nf.frequency.value = 400;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(gain * 0.5, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    n.connect(nf).connect(ng).connect(out);
    n.start(t, Math.random()); n.stop(t + 0.15);
  }

  tick(t, gain, tock) {
    const out = this.bus;
    if (!out) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.value = tock ? 1250 : 1650;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    const pn = ctx.createStereoPanner(); pn.pan.value = 0.5;
    o.connect(g).connect(pn).connect(out);
    o.start(t); o.stop(t + 0.06);
  }

  swell(t, dur, gain, out, falling) {
    const ctx = this.ctx;
    const n = ctx.createBufferSource(); n.buffer = this.noise; n.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 5000;
    const g = ctx.createGain();
    if (falling) {
      g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    } else {
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + dur);
      g.gain.setTargetAtTime(0, t + dur, 0.08);
    }
    n.connect(f).connect(g).connect(out);
    n.start(t); n.stop(t + dur + 0.5);
  }

  boom(t, out, gain) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(30, t + 0.9);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
    o.connect(g).connect(out); o.start(t); o.stop(t + 1.5);
  }

  // Campana: parciales inarmónicos.
  bell(t, f, gain, out) {
    const ctx = this.ctx;
    for (const [r, a, d] of [[0.5, 0.6, 3.5], [1, 1, 3], [2, 0.5, 2.2], [2.4, 0.4, 1.8], [3, 0.3, 1.4], [4.2, 0.2, 1]]) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f * r;
      const g = ctx.createGain();
      g.gain.setValueAtTime(gain * a, t); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g).connect(out); o.start(t); o.stop(t + d + 0.05);
    }
  }
}

export const music = new Music();
