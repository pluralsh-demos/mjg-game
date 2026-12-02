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

Click the game canvas to give it keyboard focus. Controls: W/S move, A/D strafe, O/P turn, mouse aim,
Space fire, E use/open doors, Shift run, 1-7 weapons, Tab automap, Esc menu.

## Deploy to Kubernetes

1. Edit `k8s/ingress.yaml`: set `host` and `ingressClassName` for your cluster (and optionally enable TLS).
2. Optionally pin the image tag in `k8s/kustomization.yaml` (e.g. `sha-abc1234`).
3. Apply:

```sh
kubectl apply -k k8s/
```

The ghcr.io package must be public, or add an `imagePullSecret` to the Deployment.

## CI

`.github/workflows/docker.yaml` runs on pushes to `main`, `v*` tags, and PRs (build only, no push).
It publishes `ghcr.io/<owner>/<repo>` with tags `latest` (default branch), `sha-<short>`, and semver for tags,
using the built-in `GITHUB_TOKEN`.
