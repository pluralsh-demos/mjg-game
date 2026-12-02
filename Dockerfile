# ---------------------------------------------------------------------------
# Stage 1: compile Chocolate Doom to WebAssembly (cloudflare/doom-wasm)
# ---------------------------------------------------------------------------
FROM emscripten/emsdk:3.1.74 AS build

ARG DOOM_WASM_REPO=https://github.com/cloudflare/doom-wasm.git
ARG DOOM_WASM_REF=65e0d3ae2ffa604155eebd96ed40da6567bd08f4

RUN apt-get update \
 && apt-get install -y --no-install-recommends autoconf automake libtool pkg-config git \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
RUN git init -q . \
 && git remote add origin "${DOOM_WASM_REPO}" \
 && git fetch -q --depth 1 origin "${DOOM_WASM_REF}" \
 && git checkout -q FETCH_HEAD

# Modernise the emscripten flags for current emsdk:
#  - EXTRA_EXPORTED_RUNTIME_METHODS was removed upstream
#  - drop debug-only SAFE_HEAP / stack checks / source maps for a faster, smaller build
RUN sed -i \
      -e "s/EXTRA_EXPORTED_RUNTIME_METHODS=\[\['FS','ccall'\]\]/EXPORTED_RUNTIME_METHODS=['FS','ccall','callMain']/" \
      -e "s/-s SAFE_HEAP=1 //" \
      -e "s/-s STACK_OVERFLOW_CHECK=1 //" \
      -e "s/-gsource-map //" \
      -e "s| --source-map-base /||" \
      configure.ac \
 && grep -n '^EMFLAGS' configure.ac

RUN emconfigure autoreconf -fiv \
 && ac_cv_exeext=".html" emconfigure ./configure --host=none-none-none \
 && emmake make -j"$(nproc)"

# ---------------------------------------------------------------------------
# Stage 2: fetch the freely-distributable shareware IWAD (Doom 1.9 shareware)
# ---------------------------------------------------------------------------
FROM alpine:3.20 AS wad
ARG WAD_URL=https://raw.githubusercontent.com/Akbar30Bill/DOOM_wads/master/doom1.wad
ARG WAD_SHA1=5b2e249b9c5133ec987b3ea77596381dc0d6bc1d
RUN apk add --no-cache curl \
 && curl -fsSL -o /doom1.wad "${WAD_URL}" \
 && echo "${WAD_SHA1}  /doom1.wad" | sha1sum -c -

# ---------------------------------------------------------------------------
# Stage 3: serve the static bundle with unprivileged nginx
# ---------------------------------------------------------------------------
FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/src/websockets-doom.js /src/src/websockets-doom.wasm /usr/share/nginx/html/
COPY --from=build /src/src/default.cfg /usr/share/nginx/html/default.cfg
COPY --from=wad /doom1.wad /usr/share/nginx/html/doom1.wad
COPY web/ /usr/share/nginx/html/
EXPOSE 8080
