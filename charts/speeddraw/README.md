# speeddraw Helm chart

Deploys SpeedDraw as described in the GDD's Architecture section. It runs on
ekslab-prod through a Plural ServiceDeployment in plrl-eksdemo-mgmt
(`bootstrap/apps/speeddraw.yaml`), served at https://speed-draw.lab.pocs.plural.sh.

| Component | Kind | Notes |
|---|---|---|
| Lobby pods | `ReplicaSet` `<release>-standby-<hash>` | Warm pool labelled `app=speeddraw-lobby,state=standby`. Claiming relabels a pod `state=active,lobby=<code>`, which removes it from the pool. The pod gets no SA token. |
| Router | `Deployment` + `Service` (+ PDB, optional HPA) | Public entry point. Can list pods. |
| Lobby manager | `Deployment` (Recreate) + `Service` | Creates/patches/deletes pods, gets/patches ReplicaSets. Its init container creates the `speeddraw` Secret once. |
| Ingress | class `nginx` (Traefik) | `speed-draw.lab.pocs.plural.sh`. TLS from ClusterIssuer `dns01`. DNS from external-dns. |

```sh
helm lint charts/speeddraw
helm template sd charts/speeddraw -n speeddraw
```

## Image

`.github/workflows/speeddraw.yaml` tests and builds `docker/speeddraw.Dockerfile`
on pushes to main. It pushes `ghcr.io/pluralsh-demos/mjg-game:speeddraw-latest`
and `:speeddraw-sha-<short>`. The image shares the repo's public GHCR package with DOOM,
so the cluster needs no pull secret. The chart tracks `speeddraw-latest` with
`pullPolicy: Always`. Because the tag doesn't change, a new image only reaches running pods after a restart:
`kubectl -n speeddraw rollout restart deploy` and delete the standby pods. Pin
`image.tag` to a sha tag to roll out through GitOps instead.

## Env contract with the backend

| Var | Who | Value |
|---|---|---|
| `PORT` | all | Listen port (8080) |
| `POD_NAMESPACE`, `POD_NAME` | all | Downward API |
| `LOBBY_POD_PORT` | all | Lobby pods' port |
| `MODE=pod` | lobby | |
| `SPEEDDRAW_SECRET` | lobby, manager | From Secret `speeddraw`. Signs session tokens and claims. |
| `MANAGER_URL` | router | Manager Service URL |
| `STANDBY_REPLICASET`, `POOL_MIN`, `POOL_MAX`, `POOL_LEAD_MINUTES` | manager | Pool to claim from and its sizing |

Add new settings with `commonEnv` or `<component>.env`; no template change is needed.

## Behaviour notes

- **Secret:** Helm never renders it, so GitOps re-syncs can't rotate it. Rotating it
  logs out every player and breaks in-flight claims. To rotate on purpose, delete
  the Secret and restart the manager, then the lobby pods.
- **Pool size:** with the manager enabled, the chart leaves the ReplicaSet's
  `spec.replicas` unset, so the manager owns it (`manager.pool.*`).
- **Upgrades:** the ReplicaSet name carries a hash of the lobby pod spec. A spec
  change creates a new pool and prunes the old one's idle pods. Claimed lobbies were
  already orphaned, so games in progress finish on the old version.
- **restartPolicy:** a ReplicaSet requires `Always`. The manager deletes claimed
  pods whose container restarted, meaning their game ended.
- `app=speeddraw-lobby` is hard-coded in `speeddraw/kube.py`, so use one release per namespace.
- NetworkPolicy is off by default and not enforced on ekslab (vpc-cni without `enableNetworkPolicy`).
- Resource requests and pool sizes are placeholders until a 20-player load test.
