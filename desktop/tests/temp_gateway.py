"""A throwaway gateway for the browser tests: real routes, real embedded store, an empty temporary profile.

Usage: python desktop/tests/temp_gateway.py PORT

Nothing from the caller's own BitCadence profile or environment is read: the process re-executes itself with a
temporary home directory and without any gateway, database or notification variables.
"""

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SRC = Path(__file__).resolve().parents[2] / "src"
# A fixed test credential for a store that exists only while the tests run.
TOKEN = "e2e-operator-credential"
STRIPPED = ("MCO_", "SUPABASE", "NTFY", "AGENT_", "PYTHONPATH")


def launch(port: str) -> int:
    home = Path(tempfile.mkdtemp(prefix="bitcadence-e2e-"))
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith(STRIPPED)}
    (home / ".env").write_text("", encoding="utf-8")
    env.update(
        HOME=str(home),
        USERPROFILE=str(home),
        PYTHONPATH=str(SRC),
        PYTHONUSERBASE=os.environ.get("PYTHONUSERBASE") or user_base(),
        MCO_ENV_FILE=str(home / ".env"),
        MCO_LOCAL_TOKEN=TOKEN,
        MCO_RATE_LIMIT="0",
    )
    child = subprocess.Popen([sys.executable, __file__, "--serve", port], env=env, cwd=home)
    try:
        return child.wait()
    finally:
        child.kill()
        child.wait()
        shutil.rmtree(home, ignore_errors=True)


def user_base() -> str:
    # Keeps per-user installed packages importable after HOME moves.
    import site

    return site.getuserbase()


def serve(port: int) -> None:
    import threading

    import uvicorn

    from mco import helpers
    from mco.cli import create_app
    from mco.localstore import DEFAULT_DB_PATH
    from mco.orchestrator.routes import get_db_client

    if Path(os.environ["MCO_ENV_FILE"]).parent not in DEFAULT_DB_PATH.parents:
        raise SystemExit("Refusing to start outside the temporary profile.")
    # A temporary profile has no helper processes. Keep host process enumeration
    # outside browser tests while exercising the actual helper endpoint and store.
    helpers.list_processes = lambda: []
    get_db_client()
    server = uvicorn.Server(uvicorn.Config(create_app(), host="127.0.0.1", port=port, log_level="warning"))

    def stop_with_parent() -> None:
        # The test runner may end the launcher without a signal; never outlive it.
        import psutil

        parent = psutil.Process().parent()
        if parent is not None:
            parent.wait()
        os._exit(0)

    threading.Thread(target=stop_with_parent, daemon=True).start()
    server.run()


if __name__ == "__main__":
    if sys.argv[1] == "--serve":
        serve(int(sys.argv[2]))
    else:
        raise SystemExit(launch(sys.argv[1]))
