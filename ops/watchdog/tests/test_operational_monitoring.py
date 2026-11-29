import json
import os
from pathlib import Path
import sys

import httpx
import pytest

from mco.runtime.plugins.trust import inspect_plugin, trust_text
from ops.watchdog.__main__ import run_check
from ops.watchdog.monitor import check
from tests.runtime_fakes import FakeAdapter, FakeClock, make_runtime


NOW = 1_800_000_000


class ProbeAdapter(FakeAdapter):
    def __init__(self):
        super().__init__()
        self.results = []

    def spawn(self, argv, cwd, env, stdout, stderr):
        process = super().spawn(argv, cwd, env, stdout, stderr)
        if Path(argv[-1]).name == "probe.py":
            code, output = self.results.pop(0)
            os.write(stdout, output)
            process.returncode = code
        return process


@pytest.mark.parametrize("command", ["status", "health"])
def test_three_consecutive_probe_failures_alert_through_runtime_heartbeat(tmp_path, monkeypatch, command):
    monkeypatch.setenv("MCO_STOP_FILE", str(tmp_path / "STOP"))
    folder = tmp_path / "plugins" / "example"
    folder.mkdir(parents=True)
    (folder / "probe.py").touch()
    manifest = folder / "bitcadence-plugin.toml"
    manifest.write_text(f"""
schema = "bitcadence.plugin/1"
id = "example"
[identity]
instance = "example-agent"
role = "plugin"
[{command}]
argv = [{json.dumps(Path(sys.executable).as_posix())}, "probe.py"]
interval_seconds = 1
""", encoding="utf-8")
    (tmp_path / "plugins.lock.toml").write_text(trust_text(inspect_plugin(manifest)), encoding="utf-8")
    clock = FakeClock()
    adapter = ProbeAdapter()
    ok = b'{"schema":"bitcadence.status/1","health":"ok"}'
    adapter.results = [
        (1, b""), (0, ok), (1, b""), (0, b"malformed"),
        (0, b'{"schema":"bitcadence.status/1","health":"error"}'), (0, ok),
    ]
    runtime = make_runtime(tmp_path, clock, adapter=adapter, heartbeat_interval=0)
    runtime.start()
    try:
        for expected_alert in (None, None, None, None, "plugin-probe-failed", None):
            clock.advance(1)
            runtime.step()  # start the probe
            runtime.step()  # consume this completed attempt and write the heartbeat
            for _ in range(4):  # repeat reads cannot advance the streak
                result = check(runtime.paths.runtime)
                assert result.alert == expected_alert
            if expected_alert:
                assert result.plugin_failures == {"example": [command]}
    finally:
        runtime.shutdown()


def test_credential_in_attention_text_is_withheld_without_hiding_the_probe(tmp_path, monkeypatch):
    monkeypatch.setenv("MCO_STOP_FILE", str(tmp_path / "STOP"))
    folder = tmp_path / "plugins" / "example"
    folder.mkdir(parents=True)
    (folder / "probe.py").touch()
    manifest = folder / "bitcadence-plugin.toml"
    manifest.write_text(f"""
schema = "bitcadence.plugin/1"
id = "example"
[identity]
instance = "example-agent"
role = "plugin"
[status]
argv = [{json.dumps(Path(sys.executable).as_posix())}, "probe.py"]
interval_seconds = 60
""", encoding="utf-8")
    (tmp_path / "plugins.lock.toml").write_text(trust_text(inspect_plugin(manifest)), encoding="utf-8")
    adapter = ProbeAdapter()
    adapter.results = [
        (0, b'{"schema":"bitcadence.status/1","health":"ok","needs_you":["rotate synthetic-value"]}'),
    ]
    runtime = make_runtime(tmp_path, FakeClock(), adapter=adapter, heartbeat_interval=0)
    runtime.start()
    try:
        runtime.step()
        runtime.step()
        assert check(runtime.paths.runtime).needs_you == {"example": ["rotate synthetic-value"]}
        monkeypatch.setenv("EXAMPLE_TOKEN", "synthetic-value")
        runtime.write_heartbeat()
        result = check(runtime.paths.runtime)
        assert result.needs_you == {}
        assert result.plugin_monitoring.plugins["example"]["status"].health == "ok"
        assert "synthetic-value" not in runtime.paths.heartbeat.read_text(encoding="utf-8")
    finally:
        runtime.shutdown()


def write_heartbeat(tmp_path, *, timestamp=NOW, monitoring=True, health="ok", needs_you=None):
    document = {"state": "running", "timestamp": timestamp}
    if monitoring:
        document["plugin_monitoring"] = {
            "schema": "bitcadence.plugin-monitoring/1",
            "plugins": {"example": {"status": {
                "health": health, "consecutive_failures": 0, "needs_you": needs_you or [],
            }}},
        }
    (tmp_path / "heartbeat.json").write_text(json.dumps(document), encoding="utf-8")


def config(tmp_path, **settings):
    path = tmp_path / "watchdog.json"
    path.write_text(json.dumps({"runtime_dir": ".", "transport": "stdout", **settings}), encoding="utf-8")
    return path


def test_daily_digest_requires_fresh_valid_evidence_and_sends_once_per_utc_day(tmp_path, capsys):
    config_path = config(tmp_path, daily_digest=True)
    write_heartbeat(tmp_path, timestamp=NOW - 100)
    assert run_check(config_path, now=NOW) == 1
    assert len(capsys.readouterr().out.splitlines()) == 1

    write_heartbeat(tmp_path, monitoring=False)
    assert run_check(config_path, now=NOW) == 0
    assert len(capsys.readouterr().out.splitlines()) == 1

    write_heartbeat(tmp_path, health="invalid")
    assert run_check(config_path, now=NOW) == 1
    assert len(capsys.readouterr().out.splitlines()) == 1

    write_heartbeat(tmp_path, health="pending")
    assert run_check(config_path, now=NOW) == 0
    assert len(capsys.readouterr().out.splitlines()) == 1

    write_heartbeat(tmp_path, health="degraded")
    assert run_check(config_path, now=NOW) == 0
    _, digest = map(json.loads, capsys.readouterr().out.splitlines())
    assert digest["kind"] == "daily-digest"
    assert digest["observed_at"] == NOW
    assert digest["plugins"]["example"]["status"]["health"] == "degraded"

    assert run_check(config_path, now=NOW + 1) == 0
    assert len(capsys.readouterr().out.splitlines()) == 1

    tomorrow = NOW + 86400
    write_heartbeat(tmp_path, timestamp=tomorrow)
    assert run_check(config_path, now=tomorrow) == 0
    _, next_digest = map(json.loads, capsys.readouterr().out.splitlines())
    assert next_digest["date"] != digest["date"]


def test_needs_you_and_digest_use_configured_transport_and_failed_digest_retries(tmp_path, monkeypatch):
    config_path = config(tmp_path, transport="webhook", webhook_url="https://example.invalid/monitor",
                         daily_digest=True)
    write_heartbeat(tmp_path, needs_you=["Review the example connection"])
    delivered = []

    def handle(request):
        payload = json.loads(request.content)
        if payload.get("kind") == "daily-digest" and not any(
            item.get("kind") == "daily-digest" for item in delivered
        ):
            delivered.append(payload)
            return httpx.Response(503)
        delivered.append(payload)
        return httpx.Response(204)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        monkeypatch.setattr(httpx, "post", client.post)
        assert run_check(config_path, now=NOW) == 2
        assert run_check(config_path, now=NOW + 1) == 0
        assert run_check(config_path, now=NOW + 2) == 0

    assert delivered[0]["needs_you"] == {"example": ["Review the example connection"]}
    assert delivered[1]["kind"] == "daily-digest"
    assert delivered[1] == delivered[2]
    assert len(delivered) == 3


def test_needs_you_reaches_webhook_when_new_and_retries_a_failed_delivery(tmp_path, monkeypatch):
    config_path = config(tmp_path, transport="webhook", webhook_url="https://example.invalid/monitor")
    responses = [503, 204, 204, 204]
    delivered = []

    def handle(request):
        delivered.append(json.loads(request.content)["needs_you"]["example"])
        return httpx.Response(responses.pop(0))

    def run(messages, *, monitoring=True):
        write_heartbeat(tmp_path, needs_you=messages, monitoring=monitoring)
        return run_check(config_path, now=NOW)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        monkeypatch.setattr(httpx, "post", client.post)
        assert run(["first"]) == 2
        assert run(["first"]) == 0  # retried
        assert run(["first"]) == 0  # already delivered
        assert run([], monitoring=False) == 0  # no evidence does not clear it
        assert run(["first"]) == 0
        assert run(["first", "second"]) == 0
        assert run([]) == 0
        assert run(["first"]) == 0  # returned after clearing

    assert delivered == [["first"], ["first"], ["first", "second"], ["first"]]


def test_plugin_alert_is_delivered_even_when_local_state_is_unusable(tmp_path, monkeypatch):
    config_path = config(tmp_path, transport="webhook", webhook_url="https://example.invalid/monitor")
    (tmp_path / "watchdog.json.state.sqlite3").mkdir()
    write_heartbeat(tmp_path)
    heartbeat = tmp_path / "heartbeat.json"
    document = json.loads(heartbeat.read_text(encoding="utf-8"))
    document["plugin_monitoring"]["plugins"]["example"]["status"].update(health="error", consecutive_failures=3)
    heartbeat.write_text(json.dumps(document), encoding="utf-8")
    delivered = []

    def handle(request):
        delivered.append(json.loads(request.content))
        return httpx.Response(204)

    with httpx.Client(transport=httpx.MockTransport(handle)) as client:
        monkeypatch.setattr(httpx, "post", client.post)
        assert run_check(config_path, now=NOW) == 2

    assert [item["alert"] for item in delivered] == ["plugin-probe-failed"]
