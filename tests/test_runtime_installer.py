"""Installer hook behavior using a fake heartbeat and Task Scheduler."""

import json
from pathlib import Path
import shutil
from subprocess import TimeoutExpired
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
        operations=[], requests=[], starts=[], clock=100.0, fail_drain=False,
    )

    def task(operation, command):
        assert command == state.python.with_name("pythonw.exe")
        state.operations.append(operation)
        if operation == "status":
            return json.dumps(state.task) if state.task is not None else ""
        if operation == "stop":
            ready()
            return ""
        assert operation == "start"
        outcome = state.starts.pop(0) if state.starts else "accepted"
        if isinstance(outcome, BaseException):
            raise outcome
        if outcome == "running":
            state.task["state"] = 4
            state.created = state.clock
            state.beat = {**beat, "timestamp": state.clock, "process_created": state.created}
        return "started"

    def process(pid):
        assert pid == 123

        def exe():
            if state.exe is None:
                raise psutil.AccessDenied(pid)
            return str(state.exe)

        return SimpleNamespace(create_time=lambda: state.created, exe=exe, is_running=lambda: True)

    def ready():
        state.beat = None
        state.created += 10
        if state.task is not None:
            state.task["state"] = 3

    def call(method, path, heartbeat):
        state.requests.append((method, path))
        if not state.fail_drain:
            ready()

    def register(paths, **kwargs):
        state.operations.append("register")
        state.task = {"state": 3, "last_result": 0}

    def unregister(*, command):
        state.operations.append("remove")
        state.task = None

    def sleep(seconds):
        state.clock += seconds

    def clock():
        return state.clock

    def run(operation, *args):
        monkeypatch.setattr(installer.sys, "argv", ["installer", operation, *args])
        return installer.main()

    monkeypatch.setattr(installer.sys, "executable", str(python))
    monkeypatch.setattr(installer, "read_heartbeat", lambda paths: state.beat)
    monkeypatch.setattr(psutil, "Process", process)
    monkeypatch.setattr(installer, "time", SimpleNamespace(monotonic=clock, time=clock, sleep=sleep))
    monkeypatch.setattr(installer.cli, "_call", call)
    monkeypatch.setattr(bootstrap, "installed_task", task)
    monkeypatch.setattr(bootstrap, "install_bootstrap", register)
    monkeypatch.setattr(bootstrap, "uninstall_bootstrap", unregister)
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


def test_start_acceptance_without_runtime_is_a_failure(hook, capsys):
    hook.beat = hook.task = None
    assert hook.run("install") == 1
    assert hook.task is None
    assert "did not become ready" in capsys.readouterr().err


def test_start_scheduler_timeout_removes_new_task(hook, capsys):
    hook.beat = hook.task = None
    hook.starts.append(TimeoutExpired("powershell.exe", 30))
    assert hook.run("install") == 1
    assert hook.operations[-1] == "remove"
    assert hook.task is None
    assert "timed out" in capsys.readouterr().err


def test_drain_timeout_keeps_task_registered(hook, capsys):
    hook.task["state"] = 4
    hook.fail_drain = True
    assert hook.run("uninstall") == 1
    assert hook.task["state"] == 4
    assert "did not exit" in capsys.readouterr().err


@pytest.fixture
def upgrade(hook, monkeypatch, tmp_path):
    target = hook.python.parent
    target.mkdir()
    hook.python.touch()
    (target / "old-package.txt").write_text("old", encoding="utf-8")
    staging = tmp_path / "staging"
    staging.mkdir()
    (staging / "python.exe").touch()
    (staging / "pythonw.exe").touch()
    (staging / "new-package.txt").write_text("new", encoding="utf-8")
    monkeypatch.setattr(installer.sys, "executable", str(staging / "python.exe"))
    hook.task["state"] = 4
    return target


@pytest.mark.parametrize("failure", [TimeoutExpired("powershell.exe", 30), KeyboardInterrupt()])
def test_upgrade_restores_previous_runtime_and_task(hook, upgrade, failure, capsys):
    hook.starts.extend([failure, "running"])
    assert hook.run("install", "--bundle", str(upgrade)) == 1
    assert (upgrade / "old-package.txt").is_file()
    assert not (upgrade / "new-package.txt").exists()
    assert hook.task["state"] == 4 and hook.beat["state"] == "running"
    assert hook.operations.count("start") == 2
    assert "register" not in hook.operations and "remove" not in hook.operations
    assert "restored" in capsys.readouterr().err


def test_upgrade_replaces_entire_bundle(hook, upgrade):
    hook.starts.append("running")
    assert hook.run("install", "--bundle", str(upgrade)) == 0
    assert (upgrade / "new-package.txt").is_file()
    assert not (upgrade / "old-package.txt").exists()
    assert not upgrade.with_name(f"{upgrade.name}.previous").exists()


def test_upgrade_copy_failure_leaves_live_runtime_alone(hook, upgrade, monkeypatch):
    def fail_copy(*args):
        raise OSError("disk full")

    monkeypatch.setattr(shutil, "copytree", fail_copy)
    assert hook.run("install", "--bundle", str(upgrade)) == 1
    assert (upgrade / "old-package.txt").is_file()
    assert hook.requests == []
    assert hook.task["state"] == 4


def test_upgrade_swap_failure_restores_runtime(hook, upgrade, monkeypatch):
    rename = Path.rename

    def fail_swap(source, target):
        if source.name == "runtime" and target == upgrade:
            raise OSError("file is locked")
        return rename(source, target)

    monkeypatch.setattr(Path, "rename", fail_swap)
    hook.starts.append("running")
    assert hook.run("install", "--bundle", str(upgrade)) == 1
    assert (upgrade / "old-package.txt").is_file()
    assert hook.task["state"] == 4 and hook.beat["state"] == "running"


def test_active_task_with_unreadable_runtime_is_left_running(hook):
    hook.task["state"] = 4
    hook.exe = None
    assert hook.run("uninstall") == 1
    assert hook.operations == ["status"] and hook.requests == []
