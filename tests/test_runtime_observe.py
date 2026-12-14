from types import SimpleNamespace

from fastapi.testclient import TestClient

from mco.agentd.logs import LogAggregator
from mco.agentd.tokens import sign_control_request
from mco.runtime.observe import Observer, observer_app, snapshot
from mco.runtime.paths import RuntimePaths


def test_matches_interpreter_not_launcher_and_does_not_guess_duplicates():
    config = {"g": SimpleNamespace(role="grok", instance="g", mode="waker")}
    argv = ["python", "-m", "mco.cli", "wake", "--role", "grok", "--instance", "g"]
    procs = [(21, 7, 30, argv), (22, 21, 31, argv), (29, 3, 40, argv[:-1] + ["other"])]
    row = snapshot(config, procs, 50)[0]
    assert (row["pid"], row["uptime_s"], row["state"]) == (22, 19, "running")
    assert snapshot(config, procs + [(32, 4, 45, argv)], 50)[0]["state"] == "unknown"
    assert snapshot(config, [], 50)[0]["state"] == "stopped"


def test_observer_has_no_worker_controls_and_requires_proof(tmp_path):
    observer = Observer(RuntimePaths(tmp_path), 12345)
    tokens = SimpleNamespace(control_token=lambda: "control", logs_token=lambda: "logs")
    app = observer_app(observer, tokens, LogAggregator(tmp_path / "logs"))
    assert all(route.methods == {"GET"} for route in app.routes)
    client = TestClient(app)
    for path in ["/v1/workers", "/v1/runtime", "/v1/logs?tail=40"]:
        assert client.get(path).status_code == 401
        challenge = client.get("/v1/auth-challenge").json()["challenge"]
        key = "logs" if "logs" in path else "control"
        proof = sign_control_request(key, challenge, "GET", path.encode())
        headers = {"Authorization": f"agentd-hmac {challenge}:{proof}"}
        response = client.get(path, headers=headers)
        assert response.status_code == 200
        if path == "/v1/runtime":
            assert response.json()["state"] == "observing"
            assert response.json()["children"] == {}
        assert client.get(path, headers=headers).status_code == 401
    assert client.post("/v1/runtime/stop").status_code == 404
    assert client.post("/v1/workers/g/stop").status_code == 404
