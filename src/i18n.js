// Traducciones ES/EN. Las salas registran sus propios textos con `register`.
const dict = {
  es: {
    'tagline': 'Tenés {s} segundos por vida. Cuando morís, tu pasado se queda para ayudarte.',
    'menu.pick': 'Elegí una sala',
    'menu.foot': 'Más salas en camino — cada una con su propio tipo de acertijo temporal.',
    'menu.available': 'Disponible',
    'menu.wip': 'En construcción · {p}%',
    'menu.best': 'Récord: {n} vidas',
    'how.title': 'Cómo se juega',
    'how.1': '<kbd>←</kbd><kbd>→</kbd> / <kbd>A</kbd><kbd>D</kbd> moverse · <kbd>↑</kbd> / <kbd>W</kbd> / <kbd>Espacio</kbd> saltar · <kbd>E</kbd> interactuar',
    'how.2': 'Cada vida dura <b>{s} segundos</b>. Al terminar, esa vida se convierte en un <b>eco</b> que repite exactamente lo que hiciste.',
    'how.3': 'Los ecos pisan mecanismos, tiran de palancas y podés <b>pararte sobre sus cabezas</b>. Lo que leés queda en tu <b>libreta</b> para siempre.',
    'how.4': '<kbd>K</kbd> terminar la vida antes · <kbd>R</kbd> reiniciar la sala (borra los ecos) · <kbd>M</kbd> música · <kbd>Esc</kbd> menú',
    'btn.back': 'Volver', 'btn.start': 'Comenzar', 'btn.giveup': 'Terminar vida', 'btn.restart': 'Reiniciar sala',
    'btn.menu': 'Elegir otra sala', 'btn.exit': '← Salas', 'btn.mute': '♪ Música', 'btn.unmute': '♪ Sin música', 'btn.audioBlocked': '♪ Click para activar sonido', 'btn.again': 'Jugar de nuevo',
    'nb.title': 'Libreta', 'nb.echoes': 'Ecos activos:', 'nb.none': 'ninguno todavía', 'nb.nextFade': 'Cupo lleno: este eco se borra cuando termine esta vida',
    'nb.empty': 'Interactuá con notas y objetos para anotar pistas.',
    'hud.life': 'Vida {n}',
    'win.title': '¡Elemental!',
    'win.one': '¿En una sola vida? Imposible… a menos que sea un error del universo.',
    'win.text': 'Escapaste de {room} usando {n} vidas.',
    'win.perfect': ' ¡La solución perfecta!',
    'win.best': 'Récord personal: {n} vidas',
    'game.repeat': 'El tiempo se repite…',
    'game.becomes': 'Tu vida {a} será ahora un eco. Comienza la vida {b}.',
    'game.faded': 'Tu eco más antiguo se desvaneció en el tiempo…',
    'game.noted': '{t} — anotada en tu libreta.',
    'game.read': '[E] Leer: {t}',
  },
  en: {
    'tagline': 'You have {s} seconds per life. When you die, your past stays behind to help you.',
    'menu.pick': 'Choose a room',
    'menu.foot': 'More rooms on the way — each with its own kind of time puzzle.',
    'menu.available': 'Available',
    'menu.wip': 'Under construction · {p}%',
    'menu.best': 'Best: {n} lives',
    'how.title': 'How to play',
    'how.1': '<kbd>←</kbd><kbd>→</kbd> / <kbd>A</kbd><kbd>D</kbd> move · <kbd>↑</kbd> / <kbd>W</kbd> / <kbd>Space</kbd> jump · <kbd>E</kbd> interact',
    'how.2': 'Each life lasts <b>{s} seconds</b>. When it ends, that life becomes an <b>echo</b> that repeats exactly what you did.',
    'how.3': 'Echoes press mechanisms, pull cords and you can <b>stand on their heads</b>. Whatever you read stays in your <b>notebook</b> forever.',
    'how.4': '<kbd>K</kbd> end life early · <kbd>R</kbd> restart room (erases echoes) · <kbd>M</kbd> music · <kbd>Esc</kbd> menu',
    'btn.back': 'Back', 'btn.start': 'Start', 'btn.giveup': 'End life', 'btn.restart': 'Restart room',
    'btn.menu': 'Choose another room', 'btn.exit': '← Rooms', 'btn.mute': '♪ Music', 'btn.unmute': '♪ Muted', 'btn.audioBlocked': '♪ Click to enable sound', 'btn.again': 'Play again',
    'nb.title': 'Notebook', 'nb.echoes': 'Active echoes:', 'nb.none': 'none yet', 'nb.nextFade': 'Limit reached: this echo is erased when this life ends',
    'nb.empty': 'Interact with notes and objects to write down clues.',
    'hud.life': 'Life {n}',
    'win.title': 'Elementary!',
    'win.one': 'In a single life? Impossible… unless the universe glitched.',
    'win.text': 'You escaped {room} using {n} lives.',
    'win.perfect': ' The perfect solution!',
    'win.best': 'Personal best: {n} lives',
    'game.repeat': 'Time repeats itself…',
    'game.becomes': 'Life {a} is now an echo. Life {b} begins.',
    'game.faded': 'Your oldest echo faded into time…',
    'game.noted': '{t} — written in your notebook.',
    'game.read': '[E] Read: {t}',
  },
};

let lang = localStorage.getItem('escapeme.lang') || (navigator.language?.startsWith('es') ? 'es' : 'en');
const listeners = new Set();
// Variables disponibles en todos los textos (p. ej. {s} = segundos por vida).
export const globals = {};

export const getLang = () => lang;
export function setLang(l) {
  lang = l;
  localStorage.setItem('escapeme.lang', l);
  document.documentElement.lang = l;
  listeners.forEach((fn) => fn(l));
}
export const onLang = (fn) => listeners.add(fn);

export function register(texts) {
  for (const l of Object.keys(texts)) Object.assign(dict[l], texts[l]);
}

export function t(key, vars = {}) {
  const s = dict[lang][key] ?? dict.es[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? globals[k] ?? '');
}

// Aplica traducciones a los elementos con data-i18n / data-i18n-html.
export function applyDom(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
}
