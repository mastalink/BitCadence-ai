"""BitCadence NSIS lifecycle hooks. Run with the installer's private Python."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil
from subprocess import TimeoutExpired
import sys
import tempfile
import time

import psutil

from . import bootstrap, cli
from .control import ControlError
from .paths import RuntimePaths, heartbeat_process_alive, observed_state, read_heartbeat

# Task Scheduler's TASK_STATE_QUEUED and TASK_STATE_RUNNING.
RUNNING_TASK = 4
ACTIVE_TASK_STATES = {2, RUNNING_TASK}
READY_RUNTIME_STATES = {"running", "quiesced", "maintenance"}
FOREIGN_TASK = "The sign-in task belongs to a different BitCadence installation."
START_SECONDS = 60
DRAIN_SECONDS = 60
INSTALL_ERRORS = (ControlError, OSError, RuntimeError, TimeoutExpired, KeyboardInterrupt)


def task_status(pythonw: Path) -> dict | None:
    status = bootstrap.installed_task("status", pythonw)
    return json.loads(status) if status else None


def require_owned_task(pythonw: Path) -> dict:
    task = task_status(pythonw)
    if task is None or task.get("foreign"):
        raise RuntimeError("The runtime task was removed or replaced during setup.")
    return task


def owns_heartbeat(beat: dict | None, pythonw: Path) -> bool:
    if not beat:
        return False
    try:
        process = psutil.Process(int(beat["pid"]))
        if process.create_time() != float(beat["process_created"]):
            return False
        return Path(process.exe()) == pythonw.with_name("python.exe") and process.is_running()
    except (KeyError, TypeError, ValueError, OSError, psutil.Error):
        return False


def runtime_ready(paths: RuntimePaths, pythonw: Path) -> bool:
    beat = read_heartbeat(paths)
    return owns_heartbeat(beat, pythonw) and observed_state(beat, now=time.time()) in READY_RUNTIME_STATES


def wait_for_idle(pythonw: Path, *, beat: dict | None = None) -> dict:
    deadline = time.monotonic() + DRAIN_SECONDS
    while time.monotonic() < deadline:
        task = require_owned_task(pythonw)
        if task["state"] not in ACTIVE_TASK_STATES and not heartbeat_process_alive(beat):
            return task
        time.sleep(0.25)
    raise RuntimeError(f"The runtime did not exit within {DRAIN_SECONDS} seconds.")


def drain(pythonw: Path, *, upgrading: bool) -> bool:
    """Stop the verified runtime. Return whether this installer owns the sign-in task."""
    task = task_status(pythonw)
    if task and task.get("foreign"):
        if upgrading:
            raise RuntimeError(FOREIGN_TASK)
        return False
    beat = read_heartbeat(cli._paths())
    if task is None:
        if owns_heartbeat(beat, pythonw):
            raise RuntimeError("Stop the bundled runtime before changing its files.")
        return False
    if owns_heartbeat(beat, pythonw):
        operation = "upgrade" if upgrading else "stop"
        cli._call("POST", f"/v1/runtime/{operation}", beat)
        stopped = wait_for_idle(pythonw, beat=beat)
        if stopped["last_result"] != 0:
            raise RuntimeError(f"The runtime task exited with code {stopped['last_result']}.")
    elif task["state"] in ACTIVE_TASK_STATES:
        raise RuntimeError("The runtime task is active but its runtime could not be verified. Wait and retry.")

    return True


def start_runtime(paths: RuntimePaths, pythonw: Path) -> None:
    if bootstrap.installed_task("start", pythonw) != "started":
        raise RuntimeError("Windows did not start the runtime task.")
    deadline = time.monotonic() + START_SECONDS
    while time.monotonic() < deadline:
        task = require_owned_task(pythonw)
        if task["state"] == RUNNING_TASK and runtime_ready(paths, pythonw):
            return
        time.sleep(0.25)
    raise RuntimeError(f"The runtime did not become ready within {START_SECONDS} seconds.")


def start_or_register(paths: RuntimePaths, pythonw: Path, *, had_task: bool) -> None:
    if not had_task:
        bootstrap.install_bootstrap(paths, python=pythonw.with_name("python.exe"), source=pythonw.parent / "site-packages")
    try:
        start_runtime(paths, pythonw)
    except INSTALL_ERRORS as error:
        try:
            beat = read_heartbeat(paths)
            bootstrap.installed_task("stop", pythonw)
            wait_for_idle(pythonw, beat=beat if owns_heartbeat(beat, pythonw) else None)
            if not had_task:
                bootstrap.uninstall_bootstrap(command=pythonw)
        except INSTALL_ERRORS as cleanup_error:
            error.add_note(f"Could not clean up the failed start: {cleanup_error}")
        raise


def check_install(paths: RuntimePaths, pythonw: Path) -> dict | None:
    task = task_status(pythonw)
    if task and task.get("foreign"):
        raise RuntimeError(FOREIGN_TASK)
    beat = read_heartbeat(paths)
    if heartbeat_process_alive(beat) and (task is None or not owns_heartbeat(beat, pythonw)):
        raise RuntimeError("Stop the existing runtime before installing the Windows bootstrap.")
    return task


def deploy(paths: RuntimePaths, staged: Path, bundle: Path) -> None:
    """Copy first, then replace the runtime tree while its sign-in task is idle."""
    pythonw = bundle / "pythonw.exe"
    previous = bundle.with_name(f"{bundle.name}.previous")
    if previous.exists():
        raise RuntimeError(f"A previous runtime backup still exists at {previous}. Resolve it before retrying.")
    check_install(paths, pythonw)

    with tempfile.TemporaryDirectory(prefix=".bitcadence-setup-", dir=bundle.parent) as scratch:
        candidate = Path(scratch) / "runtime"
        shutil.copytree(staged, candidate)
        task = check_install(paths, pythonw)
        was_active = task is not None and (
            task["state"] in ACTIVE_TASK_STATES or owns_heartbeat(read_heartbeat(paths), pythonw)
        )
        try:
            # Keep the task registered. Its action already points at the final bundle path.
            drain(pythonw, upgrading=True)
            if bundle.exists():
                bundle.rename(previous)
            candidate.rename(bundle)
            start_or_register(paths, pythonw, had_task=task is not None)
        except INSTALL_ERRORS as error:
            try:
                if not candidate.exists():
                    bundle.rename(candidate)
                if previous.exists():
                    previous.rename(bundle)
                    error.add_note("The previous runtime bundle was restored.")
                if was_active and not runtime_ready(paths, pythonw):
                    wait_for_idle(pythonw)
                    start_runtime(paths, pythonw)
                    error.add_note("The previous scheduled runtime was restarted.")
            except INSTALL_ERRORS as restore_error:
                error.add_note(f"Could not restore the previous runtime: {restore_error}")
            raise

    if previous.exists():
        try:
            shutil.rmtree(previous)
        except OSError as error:
            print(f"Runtime started. Could not remove the previous bundle: {error}", file=sys.stderr)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("install", "upgrade", "uninstall"))
    parser.add_argument("--bundle", type=Path, help="Install into this directory from the staged private Python.")
    args = parser.parse_args()
    pythonw = Path(sys.executable).with_name("pythonw.exe")
    try:
        if args.operation == "install":
            paths = cli._paths()
            if args.bundle is not None:
                deploy(paths, pythonw.parent, args.bundle)
            else:
                task = check_install(paths, pythonw)
                start_or_register(paths, pythonw, had_task=task is not None)
        elif drain(pythonw, upgrading=args.operation == "upgrade"):
            bootstrap.uninstall_bootstrap(command=pythonw)
    except INSTALL_ERRORS as error:
        print(str(error) or "Runtime setup was cancelled.", file=sys.stderr)
        for note in getattr(error, "__notes__", ()):
            print(note, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
