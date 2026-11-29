"""A throwaway runtime for the native round-trip test: real control API, real plugin processes, empty home.

Usage: python desktop/tests/temp_runtime.py HOME PUBLIC_KEY

Installs the example-hello plugin unapproved, names PUBLIC_KEY as the owner key, prints "ready" and runs until
standard input closes. It takes no supervisor mutex and starts no services, so a real runtime is not disturbed.
"""

import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))


def main() -> int:
    home, public_key = Path(sys.argv[1]).resolve(), sys.argv[2]
    for key in [key for key in os.environ if key.upper().startswith(("MCO_", "AGENT_", "SUPABASE", "NTFY"))]:
        del os.environ[key]
    os.environ["MCO_STOP_FILE"] = str(home / "STOP")
    os.environ["MCO_ENV_FILE"] = str(home / ".env")

    from mco.runtime.core import Runtime, build_adapter
    from mco.runtime.paths import RuntimePaths

    folder = home / "plugins" / "example-hello"
    shutil.copytree(ROOT / "plugins" / "example-hello", folder)
    manifest = folder / "bitcadence-plugin.toml"
    # The base interpreter: a virtual environment's launcher would start a second process.
    executable = json.dumps(Path(getattr(sys, "_base_executable", sys.executable)).as_posix())
    manifest.write_text(manifest.read_text(encoding="utf-8").replace('"python"', executable), encoding="utf-8")
    (home / "plugin-owner.toml").write_text(
        f'instance = "example-owner"\npublic_key = "{public_key}"\n', encoding="utf-8")

    adapter = build_adapter()
    adapter.acquire_supervisor_lock = lambda: None
    adapter.release_supervisor_lock = lambda: None
    adapter.reap_orphans = lambda pidfile: []
    runtime = Runtime(RuntimePaths(home), adapter=adapter, services=[], control_port=0, say=lambda _: None)
    closed = threading.Event()
    threading.Thread(target=lambda: (sys.stdin.read(), closed.set()), daemon=True).start()
    runtime.start()
    try:
        if os.name == "nt":
            # An elevated account (as on CI) creates files owned by the Administrators group. The desktop
            # accepts only a token its own user owns, as a runtime started normally would create it.
            from mco.agentd.tokens import current_user_sid

            subprocess.run(["icacls", str(home / "agentd.token"), "/setowner", f"*{current_user_sid()}"],
                           check=True, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
        runtime.step()
        print("ready", flush=True)
        deadline = time.monotonic() + 120
        while not closed.is_set() and time.monotonic() < deadline:
            runtime.step()
            time.sleep(0.1)
    finally:
        runtime.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
