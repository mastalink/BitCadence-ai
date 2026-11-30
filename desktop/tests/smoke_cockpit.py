"""Drive the release executable's cockpit in an interactive Windows session, with a stand-in for herdr.

Checks that opening the screen starts the terminal client and its console grandchild without any console window,
that the windowless desktop starts nothing unexpected, and that leaving the screen (or quitting) ends the client
within two seconds. Navigation uses the app's own deep links.
"""

import argparse
import ctypes
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

from smoke_windows import (
    ProcessEntry, close_handle, post_message, process_first, process_next, require, snapshot, visible_windows,
    windows_api, win,
)

CONSOLE_CLASSES = {"ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS"}
ALLOWED = {"msedgewebview2.exe", "herdr.exe", "conhost.exe"}
LEAVE_LIMIT = 2.0

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
open_process = windows_api(kernel32, "OpenProcess", win.HANDLE, win.DWORD, win.BOOL, win.DWORD)
wait_for = windows_api(kernel32, "WaitForSingleObject", win.DWORD, win.HANDLE, win.DWORD)
terminate = windows_api(kernel32, "TerminateProcess", win.BOOL, win.HANDLE, win.UINT)
query_image = windows_api(
    kernel32, "QueryFullProcessImageNameW", win.BOOL, win.HANDLE, win.DWORD, win.LPWSTR, ctypes.POINTER(win.DWORD)
)


def image_of(handle):
    name = ctypes.create_unicode_buffer(32768)
    size = win.DWORD(len(name))
    return name.value.lower() if query_image(handle, 0, name, ctypes.byref(size)) else None


class Process:
    """A held handle, so a reused process id can never be mistaken for the one we saw."""

    def __init__(self, pid):
        self.handle = open_process(0x00100000 | 0x0001, False, pid)  # SYNCHRONIZE | PROCESS_TERMINATE
        require(self.handle, f"Process {pid} was gone before it could be watched")

    def alive(self):
        return wait_for(self.handle, 0) != 0

    def end(self):
        if self.alive():
            terminate(self.handle, 1)
        close_handle(self.handle)


def descendants(root):
    handle = snapshot(0x00000002, 0)  # TH32CS_SNAPPROCESS
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    entry = ProcessEntry()
    entry.size = ctypes.sizeof(entry)
    children = {}
    try:
        more = process_first(handle, ctypes.byref(entry))
        while more:
            children.setdefault(entry.parent, []).append((entry.pid, entry.name.lower()))
            more = process_next(handle, ctypes.byref(entry))
    finally:
        close_handle(handle)
    found, pending = {}, [root]
    while pending:
        for pid, name in children.get(pending.pop(), ()):
            if pid not in found and pid != root:
                found[pid] = name
                pending.append(pid)
    return found


def new_console_windows(baseline):
    return {
        hwnd: owner for hwnd, owner in visible_windows().items()
        if owner[1] in CONSOLE_CLASSES and baseline.get(hwnd) != owner
    }


def watch(app, baseline, done, limit, what):
    """Poll until ``done()``, checking for windows and processes the whole time."""
    started = time.monotonic()
    while True:
        require(app.poll() is None, f"Desktop exited while waiting for {what}")
        require(not new_console_windows(baseline), "A console window appeared")
        unexpected = set(descendants(app.pid).values()) - ALLOWED
        require(not unexpected, f"Desktop started unexpected processes: {sorted(unexpected)}")
        result = done()
        if result:
            return time.monotonic() - started
        require(time.monotonic() - started < limit, f"Timed out waiting for {what}")
        time.sleep(0.02)


def recorded(log, role):
    if not log.exists():
        return []
    return [int(pid) for name, pid in (line.split() for line in log.read_text().splitlines()) if name == role]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    parser.add_argument("fake_herdr", type=Path)
    parser.add_argument("--seconds", type=float, default=15, help="How long to watch the open terminal")
    args = parser.parse_args()
    require(math.isfinite(args.seconds) and args.seconds > 0, "Watch duration must be positive")
    require(args.seconds <= 120, "The stand-in herdr ends itself after three minutes")
    executable = args.executable.resolve(strict=True)
    fake = args.fake_herdr.resolve(strict=True)

    with tempfile.TemporaryDirectory(prefix="cockpit-smoke-", ignore_cleanup_errors=True) as temporary:
        root = Path(temporary).resolve()
        (root / "profile").mkdir()
        (root / "herdr").mkdir()
        herdr = root / "herdr" / "herdr.exe"
        shutil.copyfile(fake, herdr)
        log = herdr.with_name("pids.log")
        env = os.environ | {
            "USERPROFILE": str(root / "profile"),
            "HOME": str(root / "profile"),
            "WEBVIEW2_USER_DATA_FOLDER": str(root / "webview"),
            "BITCADENCE_HERDR": str(herdr),
        }

        def follow(link):
            """A second launch hands its link to the running window and exits."""
            subprocess.run([str(executable), link], env=env, check=True, timeout=15)

        watched = []

        def client(number):
            def both():
                clients, grandchildren = recorded(log, "client"), recorded(log, "grandchild")
                return len(clients) >= number and len(grandchildren) >= number

            watch(app, baseline, both, 30, "the terminal client and its grandchild")
            pair = [Process(recorded(log, "client")[number - 1]), Process(recorded(log, "grandchild")[number - 1])]
            watched.extend(pair)
            return pair

        baseline = visible_windows()
        with subprocess.Popen([str(executable), "bitcadence://open/cockpit"], env=env) as app:
            try:
                pair = client(1)
                for pid in recorded(log, "server"):
                    watched.append(Process(pid))
                require(recorded(log, "server"), "The herdr server was not started by the desktop")
                until = time.monotonic() + args.seconds
                watch(app, baseline, lambda: time.monotonic() >= until, args.seconds + 5, "the window watch")
                require(all(process.alive() for process in pair), "The terminal client did not stay running")
                require("conhost.exe" in descendants(app.pid).values(), "Expected a console host for the terminal")
                print(f"{args.seconds:g}s watch with the terminal open: no console window.", flush=True)

                left = time.monotonic()
                follow("bitcadence://open/now")
                watch(app, baseline, lambda: not any(p.alive() for p in pair), 5, "the client to end")
                took = time.monotonic() - left
                require(took <= LEAVE_LIMIT, f"The client took {took:.2f}s to end after leaving the view")
                print(f"Leaving the view ended the client and grandchild in {took:.2f}s.", flush=True)

                follow("bitcadence://open/cockpit")
                pair = client(2)
                # The stand-in server of the first visit has ended by now, so this visit started another.
                require(len(recorded(log, "server")) >= 2, "The desktop did not restart the herdr server")
                server = Process(recorded(log, "server")[-1])
                watched.append(server)
                # Only the main window: the others belong to the event loop and the single-instance hand-over.
                windows = [hwnd for hwnd, owner in visible_windows().items() if owner == (app.pid, "Tauri Window")]
                require(windows, "No desktop window to close")
                quit_at = time.monotonic()
                for hwnd in windows:
                    post_message(hwnd, 0x0010, 0, 0)  # WM_CLOSE
                while app.poll() is None or any(p.alive() for p in pair):
                    require(not new_console_windows(baseline), "A console window appeared")
                    require(time.monotonic() - quit_at < 10, "Desktop or terminal client survived closing the window")
                    time.sleep(0.02)
                require(app.returncode == 0, f"Desktop exited {app.returncode}")
                require(server.alive(), "Closing the desktop ended the herdr server")
                print(f"Closing the window ended the app and client in {time.monotonic() - quit_at:.2f}s.")
            finally:
                if app.poll() is None:
                    app.kill()
                    app.wait(timeout=10)
                for process in watched:
                    process.end()
                for pid in recorded(log, "client") + recorded(log, "grandchild") + recorded(log, "server"):
                    stray = open_process(0x00100000 | 0x1000 | 0x0001, False, pid)
                    if stray:
                        # Still our stand-in only while its executable is in the temporary directory.
                        if image_of(stray) == str(herdr).lower():
                            terminate(stray, 1)
                        close_handle(stray)

    print("Cockpit smoke passed.")


if __name__ == "__main__":
    main()
