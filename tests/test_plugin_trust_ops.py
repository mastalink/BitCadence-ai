"""Approve, pause and enable through the runtime control API."""
import json
from pathlib import Path
import shutil
import sys

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient
from pydantic import ValidationError
import pytest

from mco.agentd.tokens import sign_control_request
from mco.runtime.control import create_runtime_app
from mco.runtime.plugins.contract import Component
from mco.runtime.plugins.grants import Grant, TrustGrant, grant_message, trust_message
from mco.runtime.plugins.trust import inspect_plugin, read_lock, trust_changes
from tests.runtime_fakes import make_runtime


ROOT = Path(__file__).resolve().parents[1]
ID = "example-hello"


@pytest.fixture
def deployment(tmp_path, monkeypatch):
    monkeypatch.setenv("MCO_STOP_FILE", str(tmp_path / "STOP"))
    home = tmp_path / "home"
    folder = home / "plugins" / ID
    shutil.copytree(ROOT / "plugins" / ID, folder)
    manifest = folder / "bitcadence-plugin.toml"
    executable = json.dumps(Path(sys.executable).as_posix())
    manifest.write_text(manifest.read_text(encoding="utf-8").replace('"python"', executable), encoding="utf-8")
    owner = Ed25519PrivateKey.generate()
    key = owner.public_key().public_bytes_raw().hex()
    (home / "plugin-owner.toml").write_text(f'instance = "example-owner"\npublic_key = "{key}"\n', encoding="utf-8")
    runtime = make_runtime(home, services=[])
    runtime.start()
    runtime.step()
    try:
        with TestClient(create_runtime_app(runtime)) as client:
            def request(method, path, **kwargs):
                challenge = client.get("/v1/auth-challenge").json()["challenge"]
                proof = sign_control_request(
                    runtime.token_store.control_token(), challenge, method, path.encode("ascii"))
                headers = {"Authorization": f"Agentd-HMAC {challenge}:{proof}"}
                return client.request(method, path, headers=headers, **kwargs)

            nonces = iter(range(1, 100))

            def grant(kind, **overrides):
                now = runtime.plugins.wall()
                fields = dict(
                    nonce=f"{next(nonces):032x}", owner="example-owner", plugin=ID, operation=kind,
                    trust=inspect_plugin(manifest).fingerprint, audience=runtime.plugins.audience,
                    issued_at=now, expires_at=now + 30, verification="confirmed",
                )
                claims = TrustGrant(**(fields | overrides))
                return {"claims": claims.model_dump(), "signature": owner.sign(trust_message(claims)).hex()}

            def plugin():
                runtime.step()  # The runtime refreshes its inventory on each tick.
                return request("GET", "/v1/plugins").json()["plugins"][ID]

            def post(operation, signed=None):
                body = {} if signed is None else {"json": {"grant": signed}}
                return request("POST", f"/v1/plugins/{ID}/{operation}", **body)

            yield type("Deployment", (), dict(
                home=home, manifest=manifest, runtime=runtime, owner=owner, client=client,
                grant=staticmethod(grant), plugin=staticmethod(plugin), post=staticmethod(post),
            ))
    finally:
        runtime.shutdown()


def spawned(deployment):
    return [call[0][-1] for call in deployment.runtime.adapter.spawns]


def test_first_review_lists_commands_and_hashes_without_running_anything(deployment):
    report = deployment.plugin()
    assert report["state"] == "review"
    candidate = report["candidate"]
    assert candidate["approved_manifest_sha256"] is None
    assert candidate["trust"] == inspect_plugin(deployment.manifest).fingerprint
    assert {item["change"] for item in candidate["files"]} == {"added"}
    assert "action:greet" in candidate["commands"]
    assert candidate["identity"] == {"instance": "example-hello-agent", "role": "plugin"}
    assert spawned(deployment) == []


def test_approve_pins_exactly_the_reviewed_candidate_and_keeps_other_entries(deployment):
    lock = deployment.home / "plugins.lock.toml"
    digest = "a" * 64
    lock.write_text(
        f'version = 1\n[plugins."other"]\nmanifest_sha256 = "{digest}"\n[plugins."other".files]\n', encoding="utf-8")
    assert deployment.post("approve", deployment.grant("approve")).status_code == 200
    entries = read_lock(lock)
    assert entries["other"] == {"manifest_sha256": digest, "files": {}}
    assert trust_changes(inspect_plugin(deployment.manifest), entries[ID]) == {}
    assert deployment.plugin()["state"] == "ready"
    assert deployment.runtime.plugins.state.audit_valid()
    assert not list(deployment.home.glob(".plugins.lock.*"))


def test_changed_executable_shows_a_diff_and_stale_review_cannot_approve(deployment):
    assert deployment.post("approve", deployment.grant("approve")).status_code == 200
    script = deployment.manifest.with_name("hello.py")
    script.write_text(script.read_text(encoding="utf-8") + "# first change\n", encoding="utf-8")
    report = deployment.plugin()
    changed = [item for item in report["candidate"]["files"] if item["change"] == "changed"]
    assert changed and all(item["sha256"] != item["approved_sha256"] for item in changed)
    stale = deployment.grant("approve")
    script.write_text(script.read_text(encoding="utf-8") + "# second change\n", encoding="utf-8")
    refused = deployment.post("approve", stale)
    assert refused.status_code == 409
    assert "changed since" in refused.json()["detail"]
    assert deployment.plugin()["state"] == "review"


@pytest.mark.parametrize("fault", [
    {"owner": "someone-else"}, {"audience": "a" * 32}, {"plugin": "other"}, {"operation": "enable"},
    {"trust": "a" * 64}, {"issued_at": 1.0, "expires_at": 2.0},
])
def test_unverified_trust_grants_change_nothing(deployment, fault):
    signed = deployment.grant("approve", **fault)
    assert deployment.post("approve", signed).status_code == 409
    assert not (deployment.home / "plugins.lock.toml").exists()


def test_forged_signature_and_action_signatures_are_refused(deployment):
    signed = deployment.grant("approve")
    assert deployment.post("approve", signed | {"signature": "00" * 64}).status_code == 409
    # The same key signing under the action prefix does not authorize a trust change.
    claims = TrustGrant(**signed["claims"])
    crossed = deployment.owner.sign(trust_message(claims).replace(b"owner-trust/1", b"owner-grant/1")).hex()
    assert deployment.post("approve", signed | {"signature": crossed}).status_code == 409
    assert not (deployment.home / "plugins.lock.toml").exists()


def test_unreadable_lock_is_never_overwritten(deployment):
    lock = deployment.home / "plugins.lock.toml"
    lock.write_text("not = [valid", encoding="utf-8")
    assert deployment.post("approve", deployment.grant("approve")).status_code == 409
    assert lock.read_text(encoding="utf-8") == "not = [valid"


def test_pause_needs_no_grant_and_enable_needs_a_single_use_grant(deployment):
    assert deployment.post("approve", deployment.grant("approve")).status_code == 200
    assert deployment.post("pause").status_code == 200
    report = deployment.plugin()
    assert report["state"] == "paused" and report["paused_by_owner"] is True
    assert deployment.post("enable", {}).status_code == 409
    signed = deployment.grant("enable")
    assert deployment.post("enable", signed).status_code == 200
    assert deployment.plugin()["state"] == "ready"
    assert deployment.post("pause").status_code == 200
    replay = deployment.post("enable", signed)
    assert replay.status_code == 409 and "already used" in replay.json()["detail"]
    assert deployment.plugin()["state"] == "paused"


def test_pause_stops_running_children(deployment):
    assert deployment.post("approve", deployment.grant("approve")).status_code == 200
    deployment.runtime.step()
    process = deployment.runtime.adapter.spawns[-1][2]
    process.returncode = None
    assert deployment.post("pause").status_code == 200
    assert process.poll() is not None
    assert not deployment.runtime.plugins.children


def test_trust_routes_require_the_control_credential(deployment):
    for operation in ("approve", "pause", "enable"):
        assert deployment.client.post(f"/v1/plugins/{ID}/{operation}", json={"grant": {}}).status_code == 401
    assert not (deployment.home / "plugin-pauses").exists()


def test_unknown_plugin_cannot_be_paused(deployment):
    path = deployment.home / "plugin-pauses" / "plugins" / "missing"
    with pytest.raises(Exception, match="not found"):
        deployment.runtime.plugins.pause("missing")
    assert not path.exists()


def test_example_hello_round_trip_from_review_to_action_result(deployment):
    listed = deployment.runtime.plugins
    assert deployment.post("approve", deployment.grant("approve")).status_code == 200
    now = listed.wall()
    parameters = {"name": "Example"}
    claims = Grant(
        nonce="f" * 32, owner="example-owner", plugin=ID, action="greet", parameters=parameters,
        trust=inspect_plugin(deployment.manifest).fingerprint, audience=listed.audience,
        issued_at=now, expires_at=now + 30, verification="confirmed",
    )
    signed = {"claims": claims.model_dump(), "signature": deployment.owner.sign(grant_message(claims)).hex()}
    challenge = deployment.client.get("/v1/auth-challenge").json()["challenge"]
    path = f"/v1/plugins/{ID}/actions/greet"
    proof = sign_control_request(deployment.runtime.token_store.control_token(), challenge, "POST", path.encode())
    response = deployment.client.post(path, headers={"Authorization": f"Agentd-HMAC {challenge}:{proof}"},
                                      json={"parameters": parameters, "grant": signed})
    assert response.status_code == 202
    deployment.runtime.adapter.spawns[-1][2].returncode = 0
    deployment.runtime.step()
    assert listed.action_result(response.json()["run"])["outcome"] == "ok"


@pytest.mark.parametrize("field", ["count", "/metrics/count", "/needs_you/0", "/a~0b/c~1d"])
def test_view_fields_accept_names_and_json_pointers(field):
    assert Component(type="metric", label="Example", field=field).field == field


@pytest.mark.parametrize("field", ["", "metrics.count", "count + 1", "/a~2", "/a~", "${count}", "A"])
def test_view_fields_reject_expressions(field):
    with pytest.raises(ValidationError):
        Component(type="metric", label="Example", field=field)
