"""Router + manager + pod-mode lobby servers, with an in-memory fake Kubernetes API."""

import asyncio
import copy
import itertools

import aiohttp
import pytest
from aiohttp.test_utils import TestClient, TestServer

from speeddraw import manager as M
from speeddraw import router as R
from speeddraw import server as S
from speeddraw.identity import Identity
from speeddraw.kube import Conflict, NotFound

SECRET = b"cluster-secret"
RS_NAME = "speeddraw-standby"


def ready_status(ip="10.0.0.1", restarts=0):
    return {"phase": "Running", "podIP": ip,
            "conditions": [{"type": "Ready", "status": "True"}],
            "containerStatuses": [{"name": "lobby", "restartCount": restarts}]}


class FakeKube:
    def __init__(self):
        self.pods: dict[str, dict] = {}
        self.replicas = None
        self.deleted: list[str] = []
        self._n = itertools.count()
        self.rs = {"spec": {"template": {
            "metadata": {"labels": {"app": "speeddraw-lobby", "state": "standby"}},
            "spec": {"restartPolicy": "Always",
                     "containers": [{"name": "lobby", "image": "x", "env": [{"name": "MODE", "value": "pod"}]}]}}}}

    def add(self, name, labels, status):
        self.pods[name] = {"metadata": {"name": name, "labels": dict(labels),
                                        "creationTimestamp": "2026-01-01T00:00:00Z"},
                           "status": status}

    async def list_pods(self, selector):
        want = dict(kv.split("=") for kv in selector.split(","))
        return [copy.deepcopy(p) for p in self.pods.values()
                if all(p["metadata"]["labels"].get(k) == v for k, v in want.items())]

    async def patch_pod(self, name, ops):
        if name not in self.pods:
            raise NotFound(name)
        labels = dict(self.pods[name]["metadata"]["labels"])
        for op in ops:
            key = op["path"].rsplit("/", 1)[1]
            if op["op"] == "test" and labels.get(key) != op["value"]:
                raise Conflict("test failed")
            if op["op"] in ("add", "replace"):
                labels[key] = op["value"]
        self.pods[name]["metadata"]["labels"] = labels
        return self.pods[name]

    async def create_pod(self, body):
        name = body["metadata"]["generateName"] + str(next(self._n))
        self.pods[name] = {"metadata": {**body["metadata"], "name": name},
                           "spec": body["spec"], "status": {"phase": "Pending"}}
        return self.pods[name]

    async def delete_pod(self, name):
        self.deleted.append(name)
        self.pods.pop(name, None)

    async def get_replicaset(self, name):
        assert name == RS_NAME
        return copy.deepcopy(self.rs)

    async def scale_replicaset(self, name, replicas):
        self.replicas = replicas


@pytest.fixture
async def pods():
    """Two real pod-mode lobby servers standing in for the standby pool."""
    servers = {}
    for name in ("pod-a", "pod-b"):
        srv = TestServer(S.make_app("pod", Identity(SECRET)))
        await srv.start_server()
        servers[name] = srv
    yield servers
    for srv in servers.values():
        await srv.close()


def url_for(servers):
    return lambda pod: str(servers[pod["metadata"]["name"]].make_url("")).rstrip("/")


async def test_claim_relabels_and_tells_pod(pods):
    kube = FakeKube()
    for n in pods:
        kube.add(n, {"app": "speeddraw-lobby", "state": "standby"}, ready_status())
    mgr = M.Manager(kube, Identity(SECRET), RS_NAME,
                    claim_url=lambda pod: url_for(pods)(pod) + "/_claim")
    try:
        out = await mgr.create_lobby()
        assert out["status"] == "ready"
        labels = kube.pods[out["pod"]]["metadata"]["labels"]
        assert labels["state"] == "active" and labels["lobby"] == out["code"]
        host = pods[out["pod"]].app[S.HOST_KEY]
        assert not host.standby and out["code"] in host.lobbies

        out2 = await mgr.create_lobby()
        assert out2["pod"] != out["pod"] and out2["code"] != out["code"]

        # Pool exhausted: a pod is created on demand from the ReplicaSet template.
        out3 = await mgr.create_lobby()
        assert out3["status"] == "preparing"
        pod = kube.pods[out3["pod"]]
        assert pod["spec"]["restartPolicy"] == "Never"
        assert pod["metadata"]["labels"] == {"app": "speeddraw-lobby", "state": "active",
                                             "lobby": out3["code"]}
        env = {e["name"]: e["value"] for e in pod["spec"]["containers"][0]["env"]}
        assert env["LOBBY_CODE"] == out3["code"] and env["MODE"] == "pod"
    finally:
        await mgr.http.close()


async def test_lost_claim_race_moves_on(pods):
    kube = FakeKube()
    kube.add("pod-a", {"app": "speeddraw-lobby", "state": "standby"}, ready_status())
    kube.add("pod-b", {"app": "speeddraw-lobby", "state": "standby"}, ready_status())
    real_patch = kube.patch_pod

    async def racing_patch(name, ops):
        if name == "pod-a":  # another manager replica got there first
            kube.pods[name]["metadata"]["labels"]["state"] = "active"
        return await real_patch(name, ops)

    kube.patch_pod = racing_patch
    mgr = M.Manager(kube, Identity(SECRET), RS_NAME,
                    claim_url=lambda pod: url_for(pods)(pod) + "/_claim")
    try:
        out = await mgr.create_lobby()
        assert out["pod"] == "pod-b"
    finally:
        await mgr.http.close()


async def test_pod_refusing_claim_is_deleted():
    kube = FakeKube()
    kube.add("pod-x", {"app": "speeddraw-lobby", "state": "standby"}, ready_status())
    mgr = M.Manager(kube, Identity(SECRET), RS_NAME,
                    claim_url=lambda pod: "http://127.0.0.1:9/_claim")  # nothing listens
    try:
        out = await mgr.create_lobby()
        assert "pod-x" in kube.deleted and out["status"] == "preparing"
    finally:
        await mgr.http.close()


async def test_reaper():
    kube = FakeKube()
    base = {"app": "speeddraw-lobby", "state": "active"}
    kube.add("live", {**base, "lobby": "AAAA"}, ready_status())
    kube.add("exited-rs", {**base, "lobby": "BBBB"}, ready_status(restarts=1))
    kube.add("exited-bare", {**base, "lobby": "CCCC"}, {"phase": "Succeeded"})
    kube.add("stuck", {**base, "lobby": "DDDD"}, {"phase": "Pending"})  # created long ago
    kube.add("standby", {"app": "speeddraw-lobby", "state": "standby"}, {"phase": "Succeeded"})
    mgr = M.Manager(kube, Identity(SECRET), RS_NAME)
    reaped = await mgr.reap_once()
    assert sorted(reaped) == ["exited-bare", "exited-rs", "stuck"]
    assert "live" in kube.pods and "standby" in kube.pods


async def test_pool_sizing():
    kube = FakeKube()
    mgr = M.Manager(kube, Identity(SECRET), RS_NAME, pool_min=2, pool_max=10, pool_lead_minutes=2)
    assert await mgr.size_pool_once() == 2 and kube.replicas == 2
    mgr.claims = [0.0] * 15  # 15 claims in 5 minutes = 3/min -> keep 6 warm
    assert mgr.desired_pool(now=1.0) == 6
    mgr.claims = [0.0] * 500
    assert mgr.desired_pool(now=1.0) == 10
    assert mgr.desired_pool(now=1000.0) == 2  # old claims age out


async def test_router_end_to_end(pods):
    """Browser -> router -> manager (claim) -> router -> lobby pod over WebSocket."""
    kube = FakeKube()
    for n in pods:
        kube.add(n, {"app": "speeddraw-lobby", "state": "standby"}, ready_status())
    mgr = M.Manager(kube, Identity(SECRET), RS_NAME,
                    claim_url=lambda pod: url_for(pods)(pod) + "/_claim")
    mgr_srv = TestServer(M.make_app(mgr, background=False))
    await mgr_srv.start_server()
    router = R.Router(R.Resolver(kube, url_for=url_for(pods)), str(mgr_srv.make_url("")))
    rsrv = TestServer(R.make_app(router))
    await rsrv.start_server()
    ana = TestClient(rsrv, cookie_jar=aiohttp.CookieJar(unsafe=True))
    ben = TestClient(rsrv, cookie_jar=aiohttp.CookieJar(unsafe=True))
    await ana.start_server()
    await ben.start_server()
    try:
        home = await ana.get("/")
        assert home.status == 200
        code = (await (await ana.post("/api/lobbies")).json())["code"]
        assert (await ana.get(f"/{code}/info")).status == 200
        assert (await ana.get(f"/{code.lower()}", allow_redirects=False)).status == 302
        assert (await ana.get("/ZZZZ/info")).status == 404
        page = await ana.get(f"/{code}")
        assert page.status == 200 and "<html" in (await page.text()).lower()

        # The per-tab token passes through the router's query string, so
        # reconnecting with it keeps Ben as the same player.
        wa = await ana.ws_connect(f"/{code}/ws")
        assert (await wa.receive_json())["type"] == "need_name"
        await wa.send_json({"type": "join", "name": "Ana"})
        wb = await ben.ws_connect(f"/{code}/ws")
        assert (await wb.receive_json())["type"] == "need_name"
        await wb.send_json({"type": "join", "name": "Ben"})
        st = await asyncio.wait_for(wb.receive_json(), 2)
        assert st["type"] == "state" and len(st["players"]) == 2
        welcome = await asyncio.wait_for(wb.receive_json(), 2)
        assert welcome["type"] == "welcome" and welcome["you"] == st["you"]
        ben_id, tok = st["you"], welcome["token"]
        await wb.close()
        wb = await ben.ws_connect(f"/{code}/ws?token={tok}")
        st = await asyncio.wait_for(wb.receive_json(), 2)
        assert st["type"] == "state" and st["you"] == ben_id

        # A duplicated tab (same token) replaces the first; the close reason
        # survives the proxy.
        wb2 = await ben.ws_connect(f"/{code}/ws?token={tok}")
        await asyncio.wait_for(wb2.receive_json(), 2)
        while True:
            m = await asyncio.wait_for(wb.receive(), 2)
            if m.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSED):
                break
        assert m.extra == "replaced"

        # Pod not ready yet -> "preparing" (503); unknown code -> 404.
        kube.add("booting", {"app": "speeddraw-lobby", "state": "active", "lobby": "WAIT"},
                 {"phase": "Pending"})
        assert (await ana.get("/WAIT/info")).status == 503
        for ws in (wa, wb, wb2):
            await ws.close()
    finally:
        await ana.close()
        await ben.close()
        await mgr_srv.close()
        await mgr.http.close()
