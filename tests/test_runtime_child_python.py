from __future__ import annotations

from functools import partial
import json
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import xml.etree.ElementTree as ET

import pytest
from typer.testing import CliRunner

from mco.fleet import WorkerConfig
from mco.runtime import bootstrap, cli, core
from mco.runtime.paths import RuntimePaths, read_heartbeat
from tests.runtime_fakes import FakeAdapter


@pytest.fixture
def child_interpreters(tmp_path, monkeypatch):
    programs = {}
    for name in ("runtime", "environment", "flag"):
        python = tmp_path / f"{name} environment" / "python.exe"
        python.parent.mkdir()
        python.touch()
        programs[name] = python
    (programs["runtime"].with_name("pythonw.exe")).touch()
    monkeypatch.setattr(sys, "executable", str(programs["runtime"]))
    monkeypatch.delenv("BITCADENCE_CHILD_PYTHON", raising=False)
    return programs


@pytest.mark.parametrize("setting", ["default", "environment", "flag", "windowless-flag"])
def test_runtime_uses_selected_interpreter_for_python_children(
    setting, child_interpreters, tmp_path, monkeypatch,
):
    programs = child_interpreters
    paths = RuntimePaths(tmp_path / "state")
    paths.home.mkdir()
    monkeypatch.setenv("MCO_STOP_FILE", str(tmp_path / "STOP"))
    monkeypatch.setattr(cli, "_paths", lambda: paths)
    args = ["run", "--gateway-port", "18889"]
    expected = programs["runtime"]
    if setting != "default":
        monkeypatch.setenv("BITCADENCE_CHILD_PYTHON", str(programs["environment"]))
        expected = programs["environment"]
    if setting in {"flag", "windowless-flag"}:
        expected = programs["flag"]
        configured = expected
        if setting == "windowless-flag":
            configured = expected.with_name("pythonw.exe")
            configured.touch()
        args.extend(["--child-python", str(configured)])

    runtimes = []

    def record_without_running(runtime):
        runtimes.append(runtime)
        runtime.write_heartbeat("stopped")
        return 0

    monkeypatch.setattr(core.Runtime, "run", record_without_running)
    monkeypatch.setattr(core, "Runtime", partial(core.Runtime, paths, adapter=FakeAdapter()))
    runner = CliRunner()
    result = runner.invoke(cli.runtime_app, args)
    assert result.exit_code == 0, result.output
    [runtime] = runtimes
    supervisor = runtime.supervisor
    assert supervisor.services["runtime:gateway"].argv == (
        str(expected), "-m", "mco.cli", "serve", "--host", "127.0.0.1", "--port", "18889",
    )
    assert supervisor.services["runtime:scheduler"].argv == (
        str(expected), "-m", "mco.runtime.scheduler_child", "--gateway-url", "http://127.0.0.1:18889",
    )
    worker = WorkerConfig(
        worker="worker", role="example", instance="example-worker", mode="waker",
        exec_command="worker-program --once", min_interval=2.5, poll_interval=30,
    )
    assert supervisor._argv(worker) == [
        str(expected), "-m", "mco.cli", "wake", "--role", "example",
        "--exec", "worker-program --once", "--min-interval", "2.5", "--instance", "example-worker",
    ]
    poll = WorkerConfig(
        worker="poll", role="example", instance=None, mode="poll",
        exec_command='"python.exe" worker.py --once', min_interval=10, poll_interval=30,
    )
    poll_python = "python.exe" if setting == "default" else str(expected)
    assert supervisor._argv(poll) == [poll_python, "worker.py", "--once"]
    wrapper = WorkerConfig(
        worker="wrapper", role="example", instance=None, mode="poll",
        exec_command="worker.cmd --once", min_interval=10, poll_interval=30,
    )
    assert supervisor._argv(wrapper) == ["worker.cmd", "--once"]
    assert read_heartbeat(paths)["child_python"] == str(expected)
    status = runner.invoke(cli.runtime_app, ["status", "--json"])
    assert status.exit_code == 0, status.output
    assert json.loads(status.output)["child_python"] == str(expected)
    assert sys.executable == str(programs["runtime"])


@pytest.mark.parametrize("name", ["missing/python.exe", "orphan/pythonw.exe", "tool.exe", "directory/python.exe"])
@pytest.mark.parametrize("source", ["flag", "environment"])
def test_invalid_child_interpreter_fails_before_runtime_initialization(
    name, source, child_interpreters, tmp_path, monkeypatch,
):
    invalid = tmp_path / name
    invalid.parent.mkdir(exist_ok=True)
    if name == "directory/python.exe":
        invalid.mkdir()
    elif name != "missing/python.exe":
        invalid.touch()

    def unexpected_runtime(*args, **kwargs):
        pytest.fail("An invalid interpreter reached runtime initialization")

    monkeypatch.setattr(core, "Runtime", unexpected_runtime)
    args = ["run"]
    if source == "flag":
        monkeypatch.setenv("BITCADENCE_CHILD_PYTHON", str(child_interpreters["environment"]))
        args.extend(["--child-python", str(invalid)])
    else:
        monkeypatch.setenv("BITCADENCE_CHILD_PYTHON", str(invalid))

    result = CliRunner().invoke(cli.runtime_app, args)
    assert result.exit_code == 1, result.output
    assert str(invalid) in result.output
    assert "python.exe" in result.output


@pytest.mark.parametrize("explicit", [True, False])
def test_bootstrap_persists_runtime_options_in_utf16_xml(
    explicit, child_interpreters, tmp_path, monkeypatch,
):
    monkeypatch.setattr(bootstrap, "os", SimpleNamespace(name="nt"))
    monkeypatch.setattr(bootstrap, "current_user_sid", lambda: "S-1-5-21-1000")
    monkeypatch.setattr(bootstrap, "register_task", lambda name, sid, xml: xml)
    monkeypatch.setattr(cli, "_paths", lambda: RuntimePaths(tmp_path / "state"))
    export = tmp_path / "task.xml"
    args = ["install-bootstrap", "--xml", str(export), "--no-gateway", "--no-scheduler", "--gateway-port", "18789"]
    monkeypatch.setenv("BITCADENCE_CHILD_PYTHON", str(child_interpreters["environment"]))
    expected = child_interpreters["environment"]
    if explicit:
        expected = child_interpreters["flag"]
        windowless = expected.with_name("pythonw.exe")
        windowless.touch()
        args.extend(["--child-python", str(windowless)])

    result = CliRunner().invoke(cli.runtime_app, args)
    assert result.exit_code == 0, result.output
    task = ET.fromstring(export.read_text(encoding="utf-16"))
    action = task.find("{*}Actions/{*}Exec")
    assert Path(action.findtext("{*}Command")) == child_interpreters["runtime"].with_name("pythonw.exe")
    assert action.findtext("{*}Arguments").endswith(" " + subprocess.list2cmdline([
        "--child-python", str(expected), "--no-gateway", "--no-scheduler", "--gateway-port", "18789",
    ]))


@pytest.mark.parametrize("setting", ["default", "flag", "environment"])
def test_scheduled_launcher_keeps_runtime_interpreter_and_forwards_options(
    setting, child_interpreters, tmp_path, monkeypatch,
):
    paths = RuntimePaths(tmp_path / "state")
    monkeypatch.setattr(bootstrap, "RuntimePaths", lambda: paths)
    source = tmp_path / "source checkout"
    python = str(child_interpreters["runtime"])
    runtime_args = ["--no-gateway", "--no-scheduler", "--gateway-port", "18889"]
    if setting == "flag":
        runtime_args += ["--child-python", str(child_interpreters["flag"])]
    if setting == "environment":
        monkeypatch.setenv("BITCADENCE_CHILD_PYTHON", str(child_interpreters["environment"]))

    def capture(argv, cwd, runtime_dir, *, source=None):
        assert cwd == paths.home
        assert runtime_dir == paths.runtime
        assert argv[0] == python
        assert argv[3:] == ["runtime", "run", *runtime_args]
        if setting == "default":
            assert argv[1:3] == ["-m", "mco.cli"]
            assert source == tmp_path / "source checkout"
        else:
            assert argv[1] == "-c"
            assert repr(str(tmp_path / "source checkout")) in argv[2]
            assert source is None
        return 3

    monkeypatch.setattr(bootstrap, "launch_runtime", capture)
    assert bootstrap.run_scheduled(python, str(source), *runtime_args) == 3
