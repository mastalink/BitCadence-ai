"""Run the Windows NSIS acceptance drill on a disposable GitHub-hosted runner."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time


def wait_for(description, probe, timeout=75):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = probe()
        if value:
            return value
        time.sleep(0.25)
    raise AssertionError(f"Timed out waiting for {description}")


def read_runtime(runtime):
    try:
        data = json.loads((runtime / "heartbeat.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if data["state"] == "running" else None


def task_path():
    script = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$service = New-Object -ComObject Schedule.Service
$service.Connect()
$root = $service.GetFolder('\')
try { $task = $root.GetTask("BitCadence Runtime $sid") }
catch [System.IO.FileNotFoundException] { exit 0 }
[Console]::Write($task.Definition.Actions.Item(1).Path)
"""
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
        capture_output=True, encoding="utf-8", errors="replace", timeout=15,
    )
    if result.returncode:
        print(f"Task Scheduler probe stdout:\n{result.stdout}", file=sys.stderr, flush=True)
        print(f"Task Scheduler probe stderr:\n{result.stderr}", file=sys.stderr, flush=True)
        result.check_returncode()
    return result.stdout.strip()


def run(*args, **kwargs):
    return subprocess.run(list(map(str, args)), check=True, timeout=160, **kwargs)


def main():
    if (os.name != "nt" or os.environ.get("GITHUB_ACTIONS") != "true"
            or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"):
        raise SystemExit("Run this drill only on a disposable GitHub-hosted Windows runner.")
    installer = Path(sys.argv[1]).resolve(strict=True)
    home = Path.home() / ".mco"
    registry_task = task_path()
    assert not home.exists() and not registry_task, "The runner already has BitCadence runtime state."

    # Install to the default per-user path so NSIS also exercises the registry entry.
    install_dir = Path(os.environ["LOCALAPPDATA"]) / "BitCadence Desktop"
    assert not install_dir.exists()
    desktop = install_dir / "bitcadence-desktop.exe"
    uninstaller = install_dir / "uninstall.exe"
    pythonw = install_dir / "bitcadence-runtime" / "pythonw.exe"

    config = home / "fleet.toml"
    config.parent.mkdir()
    original = b"# Installer acceptance fixture. No workers are configured.\n"
    config.write_bytes(original)
    runtime = home / "runtime"

    with tempfile.TemporaryDirectory(prefix="bcd-setup-") as directory:
        profile = Path(directory) / "profile"
        profile.mkdir()
        env = os.environ | {
            "USERPROFILE": str(profile), "HOME": str(profile),
            "WEBVIEW2_USER_DATA_FOLDER": str(Path(directory) / "webview"),
        }
        try:
            run(installer, "/S")
            assert desktop.is_file() and uninstaller.is_file() and pythonw.is_file()
            assert Path(task_path()) == pythonw, "The per-user bootstrap action did not use bundled Python."
            first = wait_for("installed runtime", lambda: read_runtime(runtime))
            result = run(desktop, "--self-test", env=env, capture_output=True, text=True)
            report = json.loads(result.stdout)
            assert report["ok"] is True and report["offline_visible"] is True
            assert config.read_bytes() == original
            print("Silent install, scheduled task, self-test and configuration preservation passed.", flush=True)

            run(installer, "/S")

            def restarted():
                current = read_runtime(runtime)
                return current if current and current["process_created"] != first["process_created"] else None

            wait_for("runtime restarted by installer", restarted)
            assert "Runtime exited 0 for upgrade." in (runtime / "bootstrap.log").read_text(encoding="utf-8")
            assert Path(task_path()) == pythonw
            assert config.read_bytes() == original
            print("In-place install drained the running runtime to exit 0 and restarted it.", flush=True)
        finally:
            if uninstaller.is_file():
                # Running a copied uninstaller with _?= keeps the actual exit code and
                # lets NSIS delete the installed file. NSIS reads _?= as the
                # unquoted remainder of the raw Windows command line.
                copy = Path(directory) / "uninstall.exe"
                shutil.copyfile(uninstaller, copy)
                subprocess.run(
                    f'"{copy}" /S _?={install_dir}', executable=copy,
                    check=True, timeout=160,
                )

    assert not task_path(), "Silent uninstall left the per-user scheduled task registered."
    assert not desktop.exists() and not pythonw.exists() and not uninstaller.exists()
    assert config.read_bytes() == original
    print("Silent uninstall removed app files and bootstrap and preserved the config bytes.", flush=True)


if __name__ == "__main__":
    main()
