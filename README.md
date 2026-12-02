# mjg-game

DOOM running in the browser via WebAssembly.

- **Engine:** [cloudflare/doom-wasm](https://github.com/cloudflare/doom-wasm), a Chocolate Doom port compiled with Emscripten (GPLv2). The source is fetched at a pinned commit during the Docker build (`DOOM_WASM_REF` in the `Dockerfile`).
- **Game data:** the freely distributable DOOM 1.9 shareware `doom1.wad`, downloaded during the build and checked against its SHA1.
- **Serving:** static files on `nginxinc/nginx-unprivileged` (port 8080, `/healthz`).

## Layout

| Path | Purpose |
|---|---|
| `Dockerfile` | Multi-stage build: emsdk → wasm, fetch WAD, nginx runtime |
| `web/index.html` | Browser page that loads the wasm and starts the game |
| `docker/nginx.conf` | nginx site config |
| `k8s/` | Kustomize manifests: Namespace, Deployment, Service, Ingress |
| `.github/workflows/docker.yaml` | Builds the image and pushes it to `ghcr.io/<owner>/<repo>` |

## Run locally

```sh
docker build -t mjg-game .
docker run --rm -p 8080:8080 mjg-game
# open http://localhost:8080
```

### Without Docker

Requires git, autoconf/automake/libtool, pkg-config, python3 and curl.

```sh
# 1. Install the Emscripten SDK (same version the Dockerfile uses)
git clone https://github.com/emscripten-core/emsdk.git ../emsdk
../emsdk/emsdk install 3.1.74 && ../emsdk/emsdk activate 3.1.74
source ../emsdk/emsdk_env.sh

# 2. Fetch and build doom-wasm at the pinned commit (applies the same flag fixes as the Dockerfile)
git clone https://github.com/cloudflare/doom-wasm.git ../doom-wasm
cd ../doom-wasm && git checkout 65e0d3ae2ffa604155eebd96ed40da6567bd08f4
sed -i \
  -e "s/EXTRA_EXPORTED_RUNTIME_METHODS=\[\['FS','ccall'\]\]/EXPORTED_RUNTIME_METHODS=['FS','ccall','callMain']/" \
  -e "s/-s SAFE_HEAP=1 //" -e "s/-s STACK_OVERFLOW_CHECK=1 //" \
  -e "s/-gsource-map //" -e "s| --source-map-base /||" configure.ac
emconfigure autoreconf -fiv
ac_cv_exeext=".html" emconfigure ./configure --host=none-none-none
emmake make -j"$(nproc)"
cd -

# 3. Assemble the site and serve it
mkdir -p dist
cp ../doom-wasm/src/websockets-doom.{js,wasm} ../doom-wasm/src/default.cfg web/index.html dist/
curl -fsSL -o dist/doom1.wad https://raw.githubusercontent.com/Akbar30Bill/DOOM_wads/master/doom1.wad
python3 -m http.server 8080 --directory dist
# open http://localhost:8080
```

(On macOS use `sed -i ''` and `sysctl -n hw.ncpu` instead of `nproc`.) Any static file server works; the page
must be served over HTTP, not opened as a `file://` URL.

### Playing

Click the game canvas to give it keyboard focus. Controls: W/S move, A/D strafe, O/P turn, mouse aim,
Space fire, E use/open doors, Shift run, 1-7 weapons, Tab automap, Esc menu.

## Deploy to Kubernetes

The Ingress serves `https://doom.lab.pocs.plural.sh` with ingress class `nginx`. On the ekslab clusters that class
is served by Traefik through its ingress-nginx compatibility provider. TLS comes from cert-manager using the `dns01`
ClusterIssuer (Let's Encrypt, Route53 DNS-01), and the certificate is stored in the `doom-tls` secret. DNS for the host
must point at the Traefik load balancer.

1. Optionally pin the image tag in `k8s/kustomization.yaml` (e.g. `sha-abc1234`).
2. Apply:

```sh
kubectl apply -k k8s/
```

The ghcr.io package must be public, or add an `imagePullSecret` to the Deployment.

## CI

`.github/workflows/docker.yaml` runs on pushes to `main`, `v*` tags, and PRs (build only, no push).
It publishes `ghcr.io/<owner>/<repo>` with tags `latest` (default branch), `sha-<short>`, and semver for tags,
using the built-in `GITHUB_TOKEN`.
