# EscapeMe

Escape room de vista lateral para el navegador. Cada vida dura **45 segundos**; cuando se termina,
esa vida queda como un **eco** que repite exactamente lo que hiciste. Para escapar tenés que
coordinarte con tus versiones anteriores, como en una sala de escape para varias personas.

## Jugar

No hace falta compilar nada: es HTML + JavaScript (módulos ES) + canvas.

```sh
python3 serve.py        # o: python3 serve.py 8000
# abrir http://localhost:8000
```

`serve.py` es un servidor estático sin caché, para que el navegador no mezcle versiones viejas de
los módulos (hace falta un servidor porque los módulos ES no cargan desde `file://`).
Agregando `?debug` a la URL se muestran FPS, peor cuadro y estado del audio.
La duración de cada vida es `LIFE_SECONDS` en `src/engine.js`.

Controles: `←/→` o `A/D` moverse · `↑`, `W` o `Espacio` saltar · `E` interactuar ·
`K` terminar la vida antes · `R` reiniciar la sala · `M` música on/off · `Esc` volver al menú.

## Deploy (Kubernetes)

- **Imagen**: `Dockerfile` (nginx-unprivileged, puerto 8080, sin root). `.github/workflows/image.yaml`
  la publica en `ghcr.io/pluralsh-demos/mjg-game` con tags `main`, `sha-<corto>` y `vX.Y.Z`.
- **Manifiestos**: `deploy/` (kustomize) → namespace `escapeme`, Deployment, Service e Ingress en
  `https://escapeme.lab.pocs.plural.sh` con `ingressClassName: traefik` y TLS de cert-manager
  (ClusterIssuer `letsencrypt-prod`, secret `escapeme-tls`). El challenge HTTP-01 se enruta por la
  clase `traefik` con la anotación `acme.cert-manager.io/http01-ingress-class`.

```sh
kustomize build deploy | kubectl apply -f -
```

Requisitos en el cluster: IngressClass `traefik`, cert-manager con el ClusterIssuer `letsencrypt-prod`
y un registro DNS de `escapeme.lab.pocs.plural.sh` apuntando al load balancer de Traefik. Si el paquete
de GHCR es privado, ver el `imagePullSecrets` comentado en `deploy/deployment.yaml`.

## Estructura

- `src/engine.js` — motor genérico: bucle de paso fijo (60 ticks/s), física, grabación de
  entradas y reproducción de los ecos, dibujo del personaje y HUD dentro del canvas.
- `src/rooms/index.js` — catálogo de salas (las que tienen `available: false` aparecen
  "en construcción" en el menú).
- `src/rooms/bakerStreet.js` — sala 1, *221B Baker Street* (Sherlock Holmes): cordones sincronizados →
  caja fuerte con la clave de los Hombres Danzantes → combinación en la pared; tabla suelta → reja;
  subirse a un eco → llave. La puerta pide llave + combinación. La solución está comentada arriba del archivo.
- `src/i18n.js` — textos en español e inglés (selector ES/EN arriba a la derecha, se guarda en localStorage).
  Cada sala registra sus propios textos con `register()`.
- `src/music.js` — banda sonora orquestal generada con Web Audio (sin archivos de audio). 96 BPM fijos:
  cada vida de 45 s = 18 compases (4 frases Dm–B♭–Gm–A7 + 2 de clímax). La tensión sube con los
  segundos y con las vidas (se suman instrumentos al inicio de cada frase) sin acelerar el tempo.
  Si cambiás `LIFE_SECONDS`, ajustá `BARS` en music.js para que sigan coincidiendo.
- `src/main.js` — pantallas (menú, intro, juego, victoria), libreta de pistas y récords (localStorage).

### Cómo agregar una sala

Crear un módulo en `src/rooms/` que exporte un objeto con la misma interfaz que `bakerStreet`
(`spawn`, `intro`, `notes`, `createSession`, `createState`, `solids`, `update`, `interact`, `prompt`,
`drawStatic`, `drawBackground`, `drawForeground`, opcionalmente `drawOverlay`/`capturesInput`/`onKey`)
y reemplazar su entrada en `src/rooms/index.js`.

Rendimiento: lo que no se mueve va en `drawStatic` (se dibuja una vez por partida en un canvas
aparte). Evitar `shadowBlur` y crear gradientes por cuadro; usar sprites cacheados.

Los ecos se reproducen volviendo a simular sus entradas sobre un mundo reiniciado, así que
toda la lógica de la sala debe ser determinista (nada de `Math.random()` que afecte la jugabilidad;
lo aleatorio por partida, como un código, va en `createSession`).
