"""Register one interactive Windows task and launch the console runtime invisibly."""
from __future__ import annotations

from contextlib import suppress
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET

from mco.agentd.tokens import current_user_sid

from .paths import BOOTSTRAP_STATUS_FILE, HEARTBEAT_FILE, RuntimePaths, atomic_write, interpreter_flags, read_json_object
from .supervision import CHILD_PYTHON_ENV, resolve_child_python, resolve_scheduler_module, split_scheduler_module


NAMESPACE = "http://schemas.microsoft.com/windows/2004/02/mit/task"
DESCRIPTION = "BitCadence managed runtime bootstrap for"
RESTART_COUNT = 3
RESTART_INTERVAL = 60
STABILITY_WINDOW_SECONDS = 10 * 60
TASK_SCRIPT = Path(__file__).with_name("bootstrap-task.ps1")


def task_name(sid: str) -> str:
    return f"BitCadence Runtime {sid}"


def task_xml(name: str, sid: str, pythonw: Path, argv: list[str], cwd: Path) -> str:
    task = ET.Element("Task", xmlns=NAMESPACE, version="1.2")
    registration = ET.SubElement(task, "RegistrationInfo")
    ET.SubElement(registration, "Description").text = f"{DESCRIPTION} {sid}"
    ET.SubElement(registration, "URI").text = "\\" + name
    logon = ET.SubElement(ET.SubElement(task, "Triggers"), "LogonTrigger")
    ET.SubElement(logon, "UserId").text = sid
    principal = ET.SubElement(ET.SubElement(task, "Principals"), "Principal", id="CurrentUser")
    ET.SubElement(principal, "UserId").text = sid
    ET.SubElement(principal, "LogonType").text = "InteractiveToken"
    ET.SubElement(principal, "RunLevel").text = "LeastPrivilege"
    settings = ET.SubElement(task, "Settings")
    ET.SubElement(settings, "MultipleInstancesPolicy").text = "IgnoreNew"
    ET.SubElement(settings, "DisallowStartIfOnBatteries").text = "false"
    ET.SubElement(settings, "StopIfGoingOnBatteries").text = "false"
    ET.SubElement(settings, "ExecutionTimeLimit").text = "PT0S"
    restart = ET.SubElement(settings, "RestartOnFailure")
    ET.SubElement(restart, "Interval").text = f"PT{RESTART_INTERVAL // 60}M"
    ET.SubElement(restart, "Count").text = str(RESTART_COUNT)
    action = ET.SubElement(ET.SubElement(task, "Actions", Context="CurrentUser"), "Exec")
    ET.SubElement(action, "Command").text = str(pythonw)
    ET.SubElement(action, "Arguments").text = subprocess.list2cmdline(argv)
    ET.SubElement(action, "WorkingDirectory").text = str(cwd)
    return ET.tostring(task, encoding="unicode", xml_declaration=False)


def _scheduler(
    name: str, sid: str, xml: Path | None = None, *, operation: str = "remove", command: Path | None = None,
) -> str:
    if os.name != "nt":
        raise RuntimeError("Runtime bootstrap registration is available only on Windows.")
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", str(TASK_SCRIPT)],
        env=dict(os.environ, BITCADENCE_BOOTSTRAP_TASK=name, BITCADENCE_BOOTSTRAP_SID=sid,
                 BITCADENCE_BOOTSTRAP_XML=str(xml) if xml is not None else "",
                 BITCADENCE_BOOTSTRAP_OPERATION=operation,
                 BITCADENCE_BOOTSTRAP_COMMAND=str(command) if command is not None else "",
                 BITCADENCE_BOOTSTRAP_DESCRIPTION=f"{DESCRIPTION} {sid}"),
        stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8", errors="replace",
        creationflags=subprocess.CREATE_NO_WINDOW, timeout=30,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Task Scheduler operation failed.")
    return result.stdout


def register_task(name: str, sid: str, xml: str) -> str:
    with tempfile.TemporaryDirectory(prefix="bitcadence-bootstrap-") as directory:
        path = Path(directory) / "task.xml"
        path.write_text(xml, encoding="utf-8")
        return _scheduler(name, sid, path)


def unregister_task(name: str, sid: str) -> None:
    _scheduler(name, sid)


def install_bootstrap(
    paths: RuntimePaths, export: Path | None = None, *, python: Path | None = None, source: Path | None = None,
    child_python: Path | None = None, scheduler_module: str | None = None,
    no_gateway: bool = False, no_scheduler: bool = False,
    gateway_port: int | None = None,
) -> Path:
    if os.name != "nt":
        raise RuntimeError("Runtime bootstrap registration is available only on Windows.")
    selected_python = resolve_child_python(child_python)
    runtime_args: list[str] = []
    if selected_python is not None:
        runtime_args.extend(["--child-python", selected_python])
    selected_scheduler = resolve_scheduler_module(scheduler_module)
    if selected_scheduler is not None:
        split_scheduler_module(selected_scheduler)
        runtime_args.extend(["--scheduler-module", selected_scheduler])
    if no_gateway:
        runtime_args.append("--no-gateway")
    if no_scheduler:
        runtime_args.append("--no-scheduler")
    if gateway_port is not None:
        runtime_args.extend(["--gateway-port", str(gateway_port)])
    sid = current_user_sid()
    name = task_name(sid)
    if python is None:
        python = Path(sys.executable).with_name("python.exe")
    pythonw = python.with_name("pythonw.exe")
    if not python.is_file() or not pythonw.is_file():
        raise RuntimeError("Install using a Python environment with python.exe and pythonw.exe.")
    # Pin this package and interpreter so a source checkout works at the next sign-in too.
    if source is None:
        source = Path(__file__).resolve().parents[2]
    code = (
        f"import sys; sys.path.insert(0, {str(source)!r}); "
        "from mco.runtime.bootstrap import run_scheduled; "
        f"raise SystemExit(run_scheduled({str(python)!r}, {str(source)!r}, *sys.argv[1:]))"
    )
    paths.home.mkdir(parents=True, exist_ok=True)
    export = export if export is not None else paths.runtime / "bootstrap.xml"
    export.parent.mkdir(parents=True, exist_ok=True)
    definition = register_task(name, sid, task_xml(
        name, sid, pythonw, [*interpreter_flags(pythonw), "-c", code, *runtime_args], paths.home,
    ))
    try:
        # The scheduler's XML declares UTF-16. Preserve it in the exported file.
        atomic_write(export, definition.encode("utf-16"))
    except OSError:
        _scheduler(name, sid, command=pythonw)
        raise
    return export


def uninstall_bootstrap(*, command: Path | None = None) -> None:
    if os.name != "nt":
        raise RuntimeError("Runtime bootstrap registration is available only on Windows.")
    sid = current_user_sid()
    if command is None:
        unregister_task(task_name(sid), sid)
    else:
        _scheduler(task_name(sid), sid, command=command)


def installed_task(operation: str, pythonw: Path) -> str:
    """Operate on the task only if its action points to this bundled interpreter."""
    sid = current_user_sid()
    return _scheduler(task_name(sid), sid, operation=operation, command=pythonw)


def write_bootstrap_status(runtime_dir: Path, state: str, timestamp: float, restarts: int) -> None:
    # Monitoring evidence is best effort. A write error must not prevent launch or retry.
    status = {"state": state, "timestamp": timestamp, "restarts": restarts}
    with suppress(OSError):
        atomic_write(runtime_dir / BOOTSTRAP_STATUS_FILE, (json.dumps(status) + "\n").encode("utf-8"))


def launch_runtime(argv: list[str], cwd: Path, runtime_dir: Path, *, source: Path | None = None) -> int:
    from mco.agentd.platform.windows import WindowsAdapter

    from .core import EXIT_ALREADY_RUNNING, EXIT_CRASH, EXIT_STOPPED

    runtime_dir.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    if source is not None:
        env["PYTHONPATH"] = str(source)
    adapter = WindowsAdapter(pidfile=runtime_dir / "bootstrap.pids")
    with (
        (runtime_dir / "bootstrap.log").open("a", encoding="utf-8") as log,
        (runtime_dir / "bootstrap-child.log").open("ab") as child_log,
    ):
        # Task Scheduler counts launch failures. A successfully started action
        # returning a nonzero process result does not reliably trigger a retry.
        restarts = 0
        while True:
            write_bootstrap_status(runtime_dir, "starting", datetime.now(timezone.utc).timestamp(), restarts)
            child = adapter.spawn(argv, cwd, env, child_log.fileno(), child_log.fileno())
            started = time.monotonic()
            try:
                code = child.wait(timeout=None)
                elapsed = time.monotonic() - started
            finally:
                child.close()
                adapter.forget_pid(child.pid)
            finished = datetime.now(timezone.utc)
            if code in {EXIT_STOPPED, EXIT_ALREADY_RUNNING}:
                state = "stopped" if code == EXIT_STOPPED else "observing"
                heartbeat = read_json_object(runtime_dir / HEARTBEAT_FILE) or {}
                if code == EXIT_STOPPED and heartbeat.get("pid") == child.pid and heartbeat.get("state") == "upgrading":
                    state = "upgrading"
                    log.write(f"{finished.isoformat(timespec='seconds')} Runtime exited 0 for upgrade.\n")
                write_bootstrap_status(runtime_dir, state, finished.timestamp(), restarts)
                return EXIT_STOPPED
            if elapsed > STABILITY_WINDOW_SECONDS:
                restarts = 0
            timestamp = finished.isoformat(timespec="seconds")
            if restarts == RESTART_COUNT:
                log.write(f"{timestamp} Runtime exited {code}; restart budget exhausted.\n")
                write_bootstrap_status(runtime_dir, "exhausted", finished.timestamp(), restarts)
                return EXIT_CRASH
            restarts += 1
            log.write(f"{timestamp} Runtime exited {code}; "
                      f"restart {restarts}/{RESTART_COUNT} in {RESTART_INTERVAL}s.\n")
            log.flush()
            write_bootstrap_status(runtime_dir, "retrying", finished.timestamp(), restarts)
            time.sleep(RESTART_INTERVAL)


def run_scheduled(python: str, source: str, *runtime_args: str) -> int:
    paths = RuntimePaths()
    argv = [python, *interpreter_flags(python)]
    command = ["runtime", "run", *runtime_args]
    if "--child-python" in runtime_args or os.environ.get(CHILD_PYTHON_ENV):
        # Pin the runtime's package without injecting it into the Python environment of its children.
        code = (
            f"import runpy, sys; sys.path.insert(0, {source!r}); "
            "runpy.run_module('mco.cli', run_name='__main__', alter_sys=True)"
        )
        return launch_runtime([*argv, "-c", code, *command], paths.home, paths.runtime)
    return launch_runtime([*argv, "-m", "mco.cli", *command], paths.home, paths.runtime, source=Path(source))
