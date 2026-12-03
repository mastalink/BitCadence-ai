"""BitCadence NSIS lifecycle hooks. Run with the install's private Python."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import time

import psutil

from mco.runtime import bootstrap, cli
from mco.runtime.control import ControlError
from mco.runtime.paths import heartbeat_process_alive, read_heartbeat

# Task Scheduler's TASK_STATE_QUEUED and TASK_STATE_RUNNING.
ACTIVE_TASK_STATES = {2, 4}
FOREIGN_TASK = "The sign-in task belongs to a different BitCadence installation."


def task_status(pythonw: Path) -> dict | None:
    status = bootstrap.installed_task("status", pythonw)
    return json.loads(status) if status else None


def owns_heartbeat(beat: dict | None, pythonw: Path) -> bool:
    if not beat:
        return False
    try:
        process = psutil.Process(int(beat["pid"]))
        if process.create_time() != float(beat["process_created"]):
            return False
        return Path(process.exe()) == pythonw.with_name("python.exe")
    except (KeyError, TypeError, ValueError, OSError, psutil.Error):
        return False


def remove(pythonw: Path, *, upgrading: bool) -> None:
    task = task_status(pythonw)
    if task is None:
        return
    if task.get("foreign"):
        if upgrading:
            raise RuntimeError(FOREIGN_TASK)
        return
    paths = cli._paths()
    beat = read_heartbeat(paths)
    if owns_heartbeat(beat, pythonw):
        operation = "upgrade" if upgrading else "stop"
        cli._call("POST", f"/v1/runtime/{operation}", beat)
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            task = task_status(pythonw)
            if task is None or task.get("foreign"):
                raise RuntimeError("The runtime task changed while stopping.")
            if task["state"] not in ACTIVE_TASK_STATES and not heartbeat_process_alive(beat):
                if task["last_result"] != 0:
                    raise RuntimeError(f"The runtime task exited with code {task['last_result']}.")
                break
            time.sleep(0.25)
        else:
            raise RuntimeError("The runtime did not exit within 60 seconds.")
    elif task["state"] in ACTIVE_TASK_STATES:
        raise RuntimeError("The runtime task is starting or recovering. Wait for it to settle and retry.")

    # Recheck the target when deleting, including the interpreter path.
    bootstrap.uninstall_bootstrap(command=pythonw)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("install", "upgrade", "uninstall"))
    args = parser.parse_args()
    pythonw = Path(sys.executable).with_name("pythonw.exe")
    try:
        if args.operation == "install":
            task = task_status(pythonw)
            if task and task.get("foreign"):
                raise RuntimeError(FOREIGN_TASK)
            paths = cli._paths()
            if heartbeat_process_alive(read_heartbeat(paths)):
                raise RuntimeError("Stop the existing runtime before installing the Windows bootstrap.")
            bootstrap.install_bootstrap(paths)
            try:
                if bootstrap.installed_task("start", pythonw) != "started":
                    raise RuntimeError("Windows did not start the runtime task.")
            except (OSError, RuntimeError):
                bootstrap.uninstall_bootstrap(command=pythonw)
                raise
        else:
            remove(pythonw, upgrading=args.operation == "upgrade")
    except (ControlError, OSError, RuntimeError, TimeoutError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
