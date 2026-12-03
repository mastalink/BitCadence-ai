import json

import pytest
from typer.testing import CliRunner

from mco import cli
from mco.orchestrator import audit, routes


@pytest.fixture
def chain(monkeypatch):
    job = "example-job"
    row = {
        "job_id": job, "created_at": "2026-01-02T03:04:00.000001+00:00",
        "event": "created", "detail": {"float": 1e16, "int": 2**100, "text": "é"},
        "prev_hash": "",
    }
    row["hash"] = audit.compute_hash("", audit._content_of(row))
    monkeypatch.setattr(routes, "get_db_client", lambda: object())
    monkeypatch.setattr(audit, "get_events", lambda db, job_id: [row] if job_id == job else [])
    return job, row


def test_stdout_is_rs01_json(chain):
    job, row = chain
    result = CliRunner().invoke(cli.app, ["audit", "export", job])
    assert result.exit_code == 0, result.output
    assert "1e+16" in result.stdout
    assert json.loads(result.stdout) == {
        "format": "bitcadence.audit-chain", "version": 1, "job_id": job, "events": [row],
    }


def test_output_preserves_checkpoint_and_refuses_overwrite(chain, tmp_path):
    job, row = chain
    checkpoint = {"job_id": job, "count": 1, "head_hash": row["hash"], "signature": "test"}
    saved = tmp_path / "checkpoint.json"
    saved.write_text(json.dumps(checkpoint), encoding="utf-8")
    dest = tmp_path / "audit.json"
    args = ["audit", "export", job, "--checkpoint", str(saved), "--output", str(dest)]
    assert CliRunner().invoke(cli.app, args).exit_code == 0
    original = dest.read_bytes()
    assert json.loads(original)["checkpoint"] == checkpoint
    assert CliRunner().invoke(cli.app, args).exit_code == 1
    assert dest.read_bytes() == original


def test_legacy_audit_command_still_fetches_events(chain, monkeypatch):
    job, row = chain

    class Gateway:
        def events(self, job_id):
            assert job_id == job
            return [row]

    monkeypatch.setattr(cli, "_gateway_client", Gateway)
    result = CliRunner().invoke(cli.app, ["audit", job])
    assert result.exit_code == 0
    assert "created" in result.stdout
