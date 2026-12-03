'use strict';
// Embercrown audio — everything is synthesized with WebAudio, no asset files.
//   Sound.init()              call from a user gesture (keydown) to unlock audio
//   Sound.sfx.<name>(x?)      one-shot effects; pass a world x to pan/fade with distance
//   Sound.setListener(x)      world x of the camera centre
//   Sound.setMood(m)          music: 'title' | 'day' | 'night' | 'blood' | 'won' | 'silent'
//   Sound.ambience(dt, p)     per-frame ambient bed (water, wind, birds, crickets, fire, portal hum)
window.Sound = (() => {
  let ctx = null, master, sfxBus, musicBus, ambBus, verbSend, noiseBuf, amb = null;
  let muted = false, musicOn = true, paused = false, listenerX = 0;
  const MASTER = 0.85, MUSIC = 0.3, AMB = 0.6;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rnd = (a, b) => a + Math.random() * (b - a);
  const irnd = (a, b) => Math.floor(rnd(a, b + 1));
  const pick = arr => arr[Math.floor(Math.random() * arr.length)];
  const NOTE = n => 440 * Math.pow(2, (n - 69) / 12);

  // ------------------------------------------------------------ graph
  function gain(v, dest) { const g = ctx.createGain(); g.gain.value = v; if (dest) g.connect(dest); return g; }
  function biq(type, freq, q = 0.7) { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; return f; }
  function panner(pan = 0) {
    if (!ctx.createStereoPanner) return gain(1);
    const p = ctx.createStereoPanner(); p.pan.value = pan; return p;
  }
  function impulse(sec, decay) {
    const len = Math.floor(ctx.sampleRate * sec), b = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay); }
    return b;
  }

  function init() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { ctx = new AC(); } catch (e) { ctx = null; return; }
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 4;
    comp.connect(ctx.destination);
    master = gain(muted ? 0 : MASTER, comp);
    sfxBus = gain(1, master); musicBus = gain(musicOn ? MUSIC : 0, master); ambBus = gain(AMB, master);
    const verb = ctx.createConvolver(); verb.buffer = impulse(2.6, 2.6); verb.connect(master);
    verbSend = gain(0.6, verb);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    startAmbience();
    setInterval(tickMusic, 60);
  }

  // distance attenuation + stereo pan relative to the listener
  function spatial(x) {
    if (x === undefined || x === null) return { g: 1, pan: 0 };
    const dx = x - listenerX, ad = Math.abs(dx);
    return { g: clamp(1 - (ad - 70) / 280, 0, 1), pan: clamp(dx / 220, -0.85, 0.85) };
  }
  function out(x, bus, wet) {
    const sp = spatial(x); if (sp.g <= 0.01) return null;
    const g = gain(sp.g), p = panner(sp.pan);
    g.connect(p); p.connect(bus);
    if (wet) p.connect(gain(wet, verbSend));
    return g;
  }
  function startTime(o) { return (o.t !== undefined ? o.t : ctx.currentTime) + (o.delay || 0); }
  function envelope(node, o, t, dest) {
    const env = ctx.createGain(), a = o.attack || 0.004;
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(o.vol, t + a);
    env.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(a + 0.01, o.dur));
    node.connect(env); env.connect(dest);
  }
  // o: { f, f2, type, dur, vol, t|delay, x, bus, attack, wet, lp, q, detune, vib:[rate, depthHz] }
  function osc(o) {
    if (!ctx || muted) return;
    const dest = out(o.x, o.bus || sfxBus, o.wet); if (!dest) return;
    const t = startTime(o), s = ctx.createOscillator();
    s.type = o.type || 'sine'; s.frequency.setValueAtTime(o.f, t);
    if (o.f2) s.frequency.exponentialRampToValueAtTime(Math.max(20, o.f2), t + o.dur);
    if (o.detune) s.detune.value = o.detune;
    let node = s;
    if (o.lp) { const f = biq('lowpass', o.lp, o.q || 0.7); s.connect(f); node = f; }
    if (o.vib) { const l = ctx.createOscillator(), lg = gain(o.vib[1]); l.frequency.value = o.vib[0]; l.connect(lg); lg.connect(s.frequency); l.start(t); l.stop(t + o.dur + 0.05); }
    envelope(node, o, t, dest);
    s.start(t); s.stop(t + o.dur + 0.05);
  }
  // o: { dur, vol, type: filter type, freq, f2, q, t|delay, x, bus, attack, wet }
  function noise(o) {
    if (!ctx || muted) return;
    const dest = out(o.x, o.bus || sfxBus, o.wet); if (!dest) return;
    const t = startTime(o), s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    const f = biq(o.type || 'lowpass', o.freq || 1000, o.q || 0.7);
    if (o.f2) f.frequency.exponentialRampToValueAtTime(o.f2, t + o.dur);
    s.connect(f); envelope(f, o, t, dest);
    s.start(t, Math.random() * 1.5); s.stop(t + o.dur + 0.05);
  }

  // ------------------------------------------------------------ sound effects
  const sfx = {
    coin(x) { osc({ f: 1320, dur: 0.06, type: 'square', vol: 0.022, lp: 5000, x }); osc({ f: 1760, dur: 0.14, type: 'square', vol: 0.02, lp: 5000, delay: 0.05, x }); },
    pay(x) { osc({ f: 1046, f2: 1120, dur: 0.12, type: 'triangle', vol: 0.05, x }); noise({ dur: 0.04, vol: 0.03, type: 'highpass', freq: 5000, x }); },
    drop() { osc({ f: 700, dur: 0.06, type: 'triangle', vol: 0.035 }); osc({ f: 880, dur: 0.05, type: 'triangle', vol: 0.02, delay: 0.13 }); },
    thunk(x) { noise({ dur: 0.05, vol: 0.1, type: 'bandpass', freq: 520, q: 3, x }); osc({ f: 190, f2: 120, dur: 0.07, vol: 0.07, x }); },
    build(x) { sfx.thunk(x); [523, 659, 784].forEach((f, i) => osc({ f, dur: 0.32, type: 'triangle', vol: 0.04, delay: 0.06 + i * 0.09, x, wet: 0.25 })); },
    treeFall(x) {
      noise({ dur: 1.0, vol: 0.06, type: 'bandpass', freq: 1800, f2: 300, q: 1.5, attack: 0.3, x });
      osc({ f: 90, f2: 40, dur: 0.5, vol: 0.13, delay: 0.95, x }); noise({ dur: 0.4, vol: 0.1, type: 'lowpass', freq: 400, delay: 0.95, x });
    },
    wallHit(x) { noise({ dur: 0.12, vol: 0.12, type: 'lowpass', freq: 900, x }); osc({ f: 110, f2: 60, dur: 0.12, vol: 0.1, x }); },
    wallBreak(x) {
      noise({ dur: 1.0, vol: 0.18, type: 'lowpass', freq: 1500, f2: 150, x, wet: 0.3 });
      for (let i = 0; i < 4; i++) osc({ f: rnd(70, 110), f2: 40, dur: 0.2, vol: 0.12, delay: i * 0.13 + rnd(0, 0.05), x });
    },
    shoot(x) { osc({ f: 260, f2: 170, dur: 0.12, type: 'triangle', vol: 0.035, x }); noise({ dur: 0.15, vol: 0.025, type: 'highpass', freq: 3000, f2: 1200, x }); },
    arrowHit(x) { noise({ dur: 0.05, vol: 0.08, type: 'bandpass', freq: 1400, q: 2, x }); },
    enemyDie(x) { noise({ dur: 0.35, vol: 0.09, type: 'bandpass', freq: 1200, f2: 150, q: 2, x, wet: 0.3 }); osc({ f: 300, f2: 60, dur: 0.3, type: 'sawtooth', vol: 0.03, lp: 800, x }); },
    growl(x, big) { osc({ f: big ? 55 : 85, f2: big ? 40 : 62, dur: big ? 0.9 : 0.5, type: 'sawtooth', vol: big ? 0.08 : 0.045, lp: big ? 320 : 520, vib: [big ? 7 : 11, 6], attack: 0.08, wet: 0.25, x }); },
    steal(x) { [622, 523, 415].forEach((f, i) => osc({ f, dur: 0.12, type: 'square', vol: 0.03, lp: 2000, delay: i * 0.08, x })); },
    hurt() { osc({ f: 220, f2: 70, dur: 0.35, type: 'sawtooth', vol: 0.07, lp: 1500 }); noise({ dur: 0.15, vol: 0.08, type: 'lowpass', freq: 1200 }); },
    squeak(x) { osc({ f: 2200, f2: 1200, dur: 0.06, vol: 0.03, x }); },
    recruit(x) { osc({ f: 660, dur: 0.1, type: 'square', vol: 0.03, lp: 3000, x }); osc({ f: 990, dur: 0.18, type: 'square', vol: 0.03, lp: 3000, delay: 0.08, x }); },
    tool(x) { noise({ dur: 0.25, vol: 0.05, type: 'highpass', freq: 4000, f2: 7000, x }); osc({ f: 1568, dur: 0.45, vol: 0.03, x, wet: 0.3 }); },
    horn() { [98, 147, 196].forEach((f, i) => osc({ f, f2: f * 0.97, dur: 2.2, type: 'sawtooth', vol: [0.06, 0.035, 0.018][i], lp: 700, attack: 0.35, wet: 0.5 })); },
    dawn() { [523, 659, 784, 1046].forEach((f, i) => osc({ f, dur: 1.3, vol: 0.04, delay: i * 0.14, wet: 0.5 })); },
    crown() {
      osc({ f: 220, f2: 55, dur: 2, type: 'sawtooth', vol: 0.06, lp: 1200, wet: 0.5 });
      osc({ f: 110, f2: 40, dur: 2.4, type: 'square', vol: 0.03, lp: 600 }); osc({ f: 60, f2: 30, dur: 1.5, vol: 0.15 });
    },
    chest() { [784, 988, 1175, 1568, 1976].forEach((f, i) => osc({ f, dur: 0.45, type: 'triangle', vol: 0.04, delay: i * 0.07, wet: 0.4 })); },
    win() {
      [[523, 659, 784], [587, 740, 880], [659, 831, 988], [784, 988, 1175, 1568]].forEach((ch, i) =>
        ch.forEach(f => osc({ f, dur: i === 3 ? 2.2 : 0.6, type: 'triangle', vol: 0.035, delay: i * 0.4, wet: 0.5 })));
    },
    neigh() { osc({ f: 560, f2: 360, dur: 0.9, type: 'sawtooth', vol: 0.035, lp: 1800, q: 4, vib: [14, 60], attack: 0.05 }); },
    snort() { noise({ dur: 0.4, vol: 0.09, type: 'bandpass', freq: 500, q: 1.5, attack: 0.05 }); },
    hoof(gallop, accent) {
      const k = (gallop ? 1 : 0.65) * (accent ? 1 : 0.7);
      noise({ dur: 0.035, vol: 0.09 * k, type: 'bandpass', freq: accent ? 1500 : 1100, q: 4 });
      osc({ f: accent ? 240 : 200, f2: 120, dur: 0.05, vol: 0.07 * k });
    },
    crackle(x) { noise({ dur: 0.015, vol: rnd(0.02, 0.06), type: 'highpass', freq: 2500, x, bus: ambBus }); },
  };

  // ------------------------------------------------------------ generative music
  const MOODS = {
    title: { bpm: 68, scale: [0, 2, 4, 7, 9], prog: [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]], density: 0.35, pad: 0.022, bass: 0.07 },
    day: { bpm: 80, scale: [0, 2, 4, 7, 9], prog: [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]], density: 0.5, pad: 0.022, bass: 0.07 },
    night: { bpm: 62, scale: [0, 3, 5, 7, 10], prog: [[0, 3, 7], [10, 14, 17], [5, 8, 12], [7, 11, 14]], density: 0.22, pad: 0.02, bass: 0.06, pings: true, heart: true },
    blood: { bpm: 104, scale: [0, 1, 3, 5, 7, 8], prog: [[0, 3, 7], [0, 3, 7], [1, 5, 8], [0, 3, 7]], density: 0.3, pad: 0.016, bass: 0.05, pulse: true, drums: true },
    won: { bpm: 96, scale: [0, 2, 4, 7, 9], prog: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [0, 4, 7]], density: 0.7, pad: 0.025, bass: 0.07 },
    silent: null,
  };
  const ROOT = 62; // D4
  let mood = 'silent', nextMood = 'silent', step = 0, bar = 0, nextT = 0, melIdx = 3, phraseOn = true;

  function tickMusic() {
    if (!ctx) return;
    if (nextT < ctx.currentTime) nextT = ctx.currentTime + 0.05;
    while (nextT < ctx.currentTime + 0.25) {
      if (step % 8 === 0 && nextMood !== mood) { mood = nextMood; bar = 0; }
      const m = MOODS[mood], sd = m ? 60 / m.bpm / 2 : 0.25;
      if (m && musicOn && !muted) scheduleStep(m, step % 8, nextT, sd);
      nextT += sd; step++;
      if (step % 8 === 0) bar++;
    }
  }
  function scheduleStep(m, s, t, sd) {
    const chord = m.prog[bar % m.prog.length], barLen = sd * 8, mus = { bus: musicBus, t };
    if (s === 0) {
      for (const n of chord) for (const det of [-7, 7])
        osc({ ...mus, f: NOTE(ROOT - 12 + n), dur: barLen * 1.05, type: 'triangle', vol: m.pad, attack: barLen * 0.3, lp: 900, detune: det, wet: 0.4 });
      osc({ ...mus, f: NOTE(ROOT - 24 + chord[0]), dur: barLen * 0.9, vol: m.bass, attack: 0.02 });
      phraseOn = Math.random() < 0.75;
      if (m.pings && Math.random() < 0.6) osc({ ...mus, delay: sd * irnd(0, 6), f: NOTE(ROOT + 24 + pick(m.scale)), dur: 2.5, vol: 0.02, wet: 0.9 });
    }
    if (m.heart && (s === 0 || s === 1)) osc({ ...mus, f: 62, f2: 40, dur: 0.18, vol: s === 0 ? 0.07 : 0.045 });
    if (m.pulse) osc({ ...mus, f: NOTE(ROOT - 24 + chord[0]), dur: sd * 0.8, type: 'sawtooth', vol: 0.035, lp: s % 2 ? 350 : 550 });
    if (m.drums && [0, 3, 4, 6].includes(s)) {
      osc({ ...mus, f: 90, f2: 40, dur: 0.25, vol: s === 0 ? 0.14 : 0.09 });
      noise({ ...mus, dur: 0.1, vol: 0.04, type: 'lowpass', freq: 300 });
    }
    if (phraseOn && Math.random() < m.density) {
      const L = m.scale.length;
      melIdx = clamp(melIdx + pick([-2, -1, -1, 0, 1, 1, 2]), 0, L * 2 - 1);
      let n = ROOT + 12 * Math.floor(melIdx / L) + m.scale[melIdx % L];
      if (s % 4 === 0 && Math.random() < 0.5) n = ROOT + pick(chord); // lean on chord tones on strong beats
      osc({ ...mus, f: NOTE(n), dur: sd * 2.5, type: 'triangle', vol: 0.05, lp: 2400, wet: 0.35 });
      osc({ ...mus, f: NOTE(n + 12), dur: sd * 1.2, vol: 0.012 });
    }
  }

  // ------------------------------------------------------------ ambience
  function loopNoise() { const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.start(0, Math.random()); return s; }
  function startAmbience() {
    amb = {};
    // lapping water: low-passed noise with a slow swell
    const wf = biq('lowpass', 450); loopNoise().connect(wf);
    amb.water = gain(0, ambBus); wf.connect(amb.water);
    const wl = ctx.createOscillator(), wlg = gain(0.012); wl.frequency.value = 0.13; wl.connect(wlg); wlg.connect(amb.water.gain); wl.start();
    // wind: band-passed noise with a wandering centre frequency
    const nf = biq('bandpass', 450, 0.8); loopNoise().connect(nf);
    amb.wind = gain(0, ambBus); nf.connect(amb.wind);
    const nl = ctx.createOscillator(), nlg = gain(220); nl.frequency.value = 0.06; nl.connect(nlg); nlg.connect(nf.frequency); nl.start();
    // portal hum: detuned low saws, panned toward the nearest portal
    const pf = biq('lowpass', 220);
    for (const f of [55, 58.3, 82.4]) { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.connect(pf); o.start(); }
    amb.portal = gain(0); amb.portalPan = panner(); pf.connect(amb.portal); amb.portal.connect(amb.portalPan); amb.portalPan.connect(ambBus);
  }
  function bird() {
    const x = listenerX + rnd(-220, 220), base = rnd(2200, 3600), n = irnd(2, 5);
    for (let i = 0; i < n; i++) osc({ f: base * rnd(0.9, 1.15), f2: base * rnd(1.15, 1.5), dur: 0.07, vol: 0.018, delay: i * rnd(0.09, 0.14), x, bus: ambBus, wet: 0.2 });
  }
  function cricket() {
    const x = listenerX + rnd(-200, 200), n = irnd(4, 7);
    for (let i = 0; i < n; i++) osc({ f: 4400, dur: 0.025, vol: 0.007, delay: i * 0.045, x, bus: ambBus });
  }
  function owl() {
    const x = listenerX + rnd(-200, 200);
    for (let i = 0; i < 2; i++) osc({ f: 420, f2: 385, dur: 0.38, vol: 0.025, vib: [5, 8], attack: 0.05, delay: i * 0.55, x, bus: ambBus, wet: 0.5 });
  }
  // p: { active, dark, blood, forest (0..1), portalDx (signed, nearest portal), fires: [x,...] }
  function ambience(dt, p) {
    if (!ctx || !amb) return;
    const T = ctx.currentTime;
    amb.water.gain.setTargetAtTime(0.04, T, 0.5);
    amb.wind.gain.setTargetAtTime(0.01 + p.dark * 0.03 + (p.blood ? 0.035 : 0), T, 1);
    const pd = Math.abs(p.portalDx);
    amb.portal.gain.setTargetAtTime(clamp(1 - (pd - 40) / 420, 0, 1) * 0.07, T, 0.3);
    if (amb.portalPan.pan) amb.portalPan.pan.setTargetAtTime(clamp(p.portalDx / 250, -0.85, 0.85), T, 0.2);
    if (muted || paused || !p.active) return;
    if (p.dark < 0.4 && Math.random() < dt * 0.5 * (0.3 + p.forest)) bird();
    if (p.dark > 0.6 && Math.random() < dt * 1.2) cricket();
    if (p.dark > 0.8 && Math.random() < dt * 0.04) owl();
    for (const fx of p.fires) if (Math.abs(fx - listenerX) < 200 && Math.random() < dt * 7) sfx.crackle(fx);
  }

  // ------------------------------------------------------------ controls
  function busTo(bus, v) { if (ctx) bus.gain.setTargetAtTime(v, ctx.currentTime, 0.15); }
  return {
    init, sfx, ambience,
    setListener(x) { listenerX = x; },
    setMood(m) { nextMood = m in MOODS ? m : 'silent'; },
    setPaused(p) {
      if (p === paused) return; paused = p;
      if (ctx) { busTo(musicBus, musicOn ? (p ? MUSIC * 0.3 : MUSIC) : 0); busTo(ambBus, p ? AMB * 0.3 : AMB); }
    },
    toggleMute() { muted = !muted; if (ctx) busTo(master, muted ? 0 : MASTER); return muted; },
    toggleMusic() { musicOn = !musicOn; if (ctx) busTo(musicBus, musicOn ? MUSIC : 0); return musicOn; },
    get muted() { return muted; },
    get musicOn() { return musicOn; },
  };
})();
