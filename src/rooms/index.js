import { bakerStreet } from './bakerStreet.js';
import { register } from '../i18n.js';

register({
  es: {
    'tesla.name': 'Laboratorio de Tesla', 'tesla.era': 'Nueva York, 1899',
    'tesla.teaser': 'Bobinas, relámpagos y circuitos que necesitan cerrarse en dos puntos a la vez.',
    'anubis.name': 'La Tumba de Anubis', 'anubis.era': 'Valle de los Reyes, 1922',
    'anubis.teaser': 'Contrapesos, arena que corre y una balanza que juzga a quien entra solo.',
    'kepler.name': 'Estación Orbital Kepler', 'kepler.era': 'Órbita lunar, 2187',
    'kepler.teaser': 'Gravedad cero y esclusas que sólo abren con dos tripulantes… aunque sean el mismo.',
  },
  en: {
    'tesla.name': "Tesla's Laboratory", 'tesla.era': 'New York, 1899',
    'tesla.teaser': 'Coils, lightning and circuits that must be closed at two points at once.',
    'anubis.name': 'The Tomb of Anubis', 'anubis.era': 'Valley of the Kings, 1922',
    'anubis.teaser': 'Counterweights, running sand and a scale that judges whoever enters alone.',
    'kepler.name': 'Kepler Orbital Station', 'kepler.era': 'Lunar orbit, 2187',
    'kepler.teaser': 'Zero gravity and airlocks that only open for two crew members… even if they are the same one.',
  },
});

// Catálogo de salas. Las que tienen `available: false` se muestran como
// "en construcción" en el menú: para sumar una sala nueva basta con crear su
// módulo (misma interfaz que bakerStreet) y reemplazar la entrada acá.
// name/era/teaser son claves de traducción (ver src/i18n.js).
export const rooms = [
  bakerStreet,
  { id: 'tesla-lab', name: 'tesla.name', era: 'tesla.era', teaser: 'tesla.teaser', available: false, progress: 35 },
  { id: 'anubis', name: 'anubis.name', era: 'anubis.era', teaser: 'anubis.teaser', available: false, progress: 15 },
  { id: 'kepler', name: 'kepler.name', era: 'kepler.era', teaser: 'kepler.teaser', available: false, progress: 5 },
];
