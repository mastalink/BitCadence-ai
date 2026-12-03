"""Installer hook behavior using a fake heartbeat and Task Scheduler."""

import json
from types import SimpleNamespace

import psutil
import pytest

from mco.runtime import bootstrap, installer


@pytest.fixture
def hook(monkeypatch, tmp_path):
    python = tmp_path / "bundle" / "python.exe"
    beat = {"pid": 123, "process_created": 100.0, "state": "running", "timestamp": 100.0}
    state = SimpleNamespace(
        python=python, beat=beat, exe=python, created=100.0, task={"state": 3, "last_result": 0},
        operations=[], requests=[],
    )

    def task(operation, command):
        assert command == python.with_name("pythonw.exe")
        state.operations.append(operation)
        if operation == "status":
            return json.dumps(state.task) if state.task is not None else ""
        assert operation == "start"
        return "started"

    def process(pid):
        assert pid == 123

        def exe():
            if state.exe is None:
                raise psutil.AccessDenied(pid)
            return str(state.exe)

        return SimpleNamespace(create_time=lambda: state.created, exe=exe)

    def call(method, path, heartbeat):
        state.requests.append((method, path))
        state.beat = None
        state.created = 200.0

    def run(operation):
        monkeypatch.setattr(installer.sys, "argv", ["installer", operation])
        return installer.main()

    monkeypatch.setattr(installer.sys, "executable", str(python))
    monkeypatch.setattr(installer, "read_heartbeat", lambda paths: state.beat)
    monkeypatch.setattr(psutil, "Process", process)
    monkeypatch.setattr(installer.cli, "_call", call)
    monkeypatch.setattr(bootstrap, "installed_task", task)
    monkeypatch.setattr(bootstrap, "install_bootstrap", lambda paths: state.operations.append("register"))
    monkeypatch.setattr(bootstrap, "uninstall_bootstrap", lambda *, command: state.operations.append("remove"))
    state.run = run
    return state


@pytest.mark.parametrize("operation", ["uninstall", "upgrade"])
@pytest.mark.parametrize("identity", ["foreign", "unreadable", "reused-pid"])
def test_installer_leaves_unowned_runtime_alone(hook, operation, identity):
    if identity == "foreign":
        hook.exe = hook.python.parent.parent / "other" / "python.exe"
    elif identity == "unreadable":
        hook.exe = None
    else:
        hook.created += 100
    assert hook.run(operation) == 0
    assert hook.requests == []
    if operation == "uninstall":
        assert "remove" in hook.operations


def test_uninstall_drains_owned_runtime(hook):
    assert hook.run("uninstall") == 0
    assert hook.requests == [("POST", "/v1/runtime/stop")]
    assert "remove" in hook.operations


def test_uninstall_leaves_foreign_task_untouched(hook):
    hook.task = {"foreign": True}
    assert hook.run("uninstall") == 0
    assert hook.operations == ["status"]
    assert hook.requests == []


def test_install_refuses_foreign_task_before_registration(hook, capsys):
    hook.task = {"foreign": True}
    hook.beat = None
    assert hook.run("install") == 1
    assert hook.operations == ["status"]
    assert "different" in capsys.readouterr().err
