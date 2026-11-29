import hashlib
import json
from types import SimpleNamespace

import pytest
from typer.testing import CliRunner

from mco import cli
from mco.desktop import enrollment


class Registry:
    def __init__(self, reject_scopes=False):
        self.reject_scopes = reject_scopes
        self.rows = {}
        self.deletes = []

    def table(self, name):
        assert name == "agent_registry"
        return self

    def insert(self, row):
        assert row["instance_id"] not in self.rows

        def execute():
            if self.reject_scopes:
                raise RuntimeError("scopes column unavailable")
            self.rows[row["instance_id"]] = row
            return SimpleNamespace(data=[row])

        return SimpleNamespace(execute=execute)

    def delete(self):
        return Delete(self)


class Delete:
    def __init__(self, registry):
        self.registry = registry
        self.filters = {}

    def eq(self, key, value):
        self.filters[key] = value
        return self

    def execute(self):
        self.registry.deletes.append(self.filters)
        name = self.filters["instance_id"]
        if self.registry.rows.get(name, {}).get("auth_token_hash") == self.filters["auth_token_hash"]:
            del self.registry.rows[name]


@pytest.fixture
def setup_enrollment(monkeypatch):
    registry = Registry()
    written = []
    monkeypatch.setattr(enrollment, "is_windows", lambda: True)
    monkeypatch.setattr(enrollment, "stdout_is_terminal", lambda: False)
    monkeypatch.setattr(enrollment, "get_db_client", lambda: registry)
    monkeypatch.setattr(enrollment, "allowed_orgs", lambda: ["default"])
    monkeypatch.setattr(enrollment, "get_approver_roles", lambda: {"admin"})
    monkeypatch.setattr(enrollment, "write_credential", lambda blob: written.append(json.loads(blob)))
    return registry, written


def enroll(*options):
    return CliRunner().invoke(cli.app, ["desktop", "enroll", "--json", "--gateway",
                                       "https://gateway.example", *options])


def test_enroll_writes_only_scoped_hash_and_safe_receipt(setup_enrollment):
    registry, written = setup_enrollment
    result = enroll()
    assert result.exit_code == 0, result.output
    receipt = json.loads(result.stdout)
    assert receipt == {"instance_id": receipt["instance_id"], "role": "desktop",
                       "org_id": "default", "scopes": ["jobs:read", "agents:read"], "stored": True}
    [credential] = written
    assert credential["origin"] == "https://gateway.example"
    token = credential["token"]
    assert token.startswith("mco_tok_")
    assert token not in result.output
    assert registry.rows[receipt["instance_id"]] == {
        "instance_id": receipt["instance_id"], "role": "desktop", "org_id": "default",
        "status": "offline", "scopes": ["jobs:read", "agents:read"],
        "auth_token_hash": hashlib.sha256(token.encode()).hexdigest(),
    }


def test_tty_has_no_side_effects(setup_enrollment, monkeypatch):
    registry, written = setup_enrollment
    monkeypatch.setattr(enrollment, "stdout_is_terminal", lambda: True)
    result = enroll()
    assert result.exit_code != 0
    assert "terminal" in result.output
    assert not registry.rows and not written


def test_missing_scopes_support_fails_closed(setup_enrollment):
    registry, written = setup_enrollment
    registry.reject_scopes = True
    result = enroll()
    assert result.exit_code != 0
    assert not registry.rows and not written


def test_credential_failure_removes_only_the_new_identity(setup_enrollment, monkeypatch):
    registry, _ = setup_enrollment
    secret_text = "synthetic detail that must stay private"

    def fail(_blob):
        raise RuntimeError(secret_text)

    monkeypatch.setattr(enrollment, "write_credential", fail)
    result = enroll()
    assert result.exit_code != 0
    assert not registry.rows
    [filters] = registry.deletes
    assert set(filters) == {"instance_id", "auth_token_hash"}
    assert secret_text not in result.output


@pytest.mark.parametrize("origin", ["http://gateway.example", "https://name@gateway.example",
                                    "https://gateway.example/api", "https://gateway.example/?q=bad"])
def test_rejects_untrusted_origins(setup_enrollment, origin):
    registry, written = setup_enrollment
    result = CliRunner().invoke(cli.app, ["desktop", "enroll", "--json", "--gateway", origin])
    assert result.exit_code != 0
    assert not registry.rows and not written
