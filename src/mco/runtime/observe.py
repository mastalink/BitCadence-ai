"""Read-only runtime for Windows fleets owned by Task Scheduler.

No supervisor, child launch, orphan cleanup, plugin execution or control routes.
Run with pythonw -m mco.runtime.observe under the desktop user's account.
"""
from __future__ import annotations

import json
import os
import socket
import time
from threading import Lock, Thread

import psutil
import uvicorn
from fastapi import FastAPI, Query

from mco import __version__
from mco.agentd.config import FleetConfigManager
from mco.agentd.control import CONTROL_HOST, control_port, install_auth
from mco.agentd.logs import LogAggregator
from mco.agentd.ownership import is_waker_command
from mco.agentd.tokens import AgentdTokenStore
from mco.killswitch import stop_active

from .paths import HEARTBEAT_SECONDS, RuntimePaths, atomic_write, heartbeat_process_alive, read_heartbeat


def processes():
    owner = psutil.Process().username().casefold()
    for proc in psutil.process_iter(["name"]):
        if (proc.info["name"] or "").lower() not in {"python.exe", "pythonw.exe", "python", "python3"}:
            continue
        try:
            if proc.username().casefold() != owner:
                continue
            argv = proc.cmdline()
            if argv[1:4] == ["-m", "mco.cli", "wake"]:
                yield proc.pid, proc.ppid(), proc.create_time(), argv
        except (psutil.Error, OSError):
            continue


def snapshot(configs, candidates, now):
    rows = []
    for name, config in sorted(configs.items()):
        instance = config.instance or name
        matches = {pid: (parent, started) for pid, parent, started, argv in candidates
                   if is_waker_command(argv, config.role, instance)}
        # Windows venv launchers and their interpreter have the same command.
        # Report the interpreter, never count the launcher as an extra worker.
        parents = {parent for parent, _ in matches.values()}
        leaves = sorted(matches.keys() - parents)
        pid = leaves[0] if len(leaves) == 1 else None
        rows.append(dict(name=name, role=config.role, instance=instance, mode=config.mode,
                         state="running" if pid else "unknown" if matches else "stopped",
                         pid=pid, uptime_s=max(0, now - matches[pid][1]) if pid else None,
                         restarts=0, last_exit=None))
    return rows


class Observer:
    def __init__(self, paths: RuntimePaths, port: int):
        self.paths = paths
        self.port = port
        self.started = psutil.Process().create_time()
        self.manager = FleetConfigManager(paths.fleet)
        self.lock = Lock()
        self.rows: list[dict] = []
        self.identities: dict[str, tuple[int, float]] = {}
        self.restarts: dict[str, int] = {}

    def refresh(self):
        candidates = list(processes())
        starts = {pid: created for pid, _, created, _ in candidates}
        rows = snapshot(self.manager.load(), candidates, time.time())
        for row in rows:
            name, pid = row["name"], row["pid"]
            if pid:
                identity = (pid, starts[pid])
                if self.identities.get(name, identity) != identity:
                    self.restarts[name] = self.restarts.get(name, 0) + 1
                self.identities[name] = identity
            row["restarts"] = self.restarts.get(name, 0)
        with self.lock:
            self.rows = rows

    def document(self):
        return dict(schema="bitcadence.runtime/1", version=__version__, state="observing",
                    pid=os.getpid(), process_created=self.started, started_at=self.started,
                    timestamp=time.time(), control_port=self.port, stop_active=stop_active(),
                    maintenance=self.paths.maintenance.exists(), children={})


def observer_app(observer: Observer, tokens: AgentdTokenStore, logs: LogAggregator):
    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    protected, log_protected = install_auth(app, tokens.control_token, tokens.logs_token)
    app.get("/v1/runtime", dependencies=protected)(observer.document)

    @app.get("/v1/workers", dependencies=protected)
    def workers():
        with observer.lock:
            return observer.rows

    @app.get("/v1/logs", dependencies=log_protected)
    def log_tail(tail: int = Query(default=40, ge=0, le=10000)):
        return {"worker": None, "lines": logs.tail(None, tail)}

    return app


def main():
    paths = RuntimePaths()
    if heartbeat_process_alive(read_heartbeat(paths)):
        return
    port = control_port()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        if os.name == "nt":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind((CONTROL_HOST, port))
        observer = Observer(paths, port)
        observer.refresh()
        tokens = AgentdTokenStore()
        tokens.control_token()
        tokens.logs_token()
        logs = LogAggregator(paths.home / "logs")
        server = uvicorn.Server(uvicorn.Config(observer_app(observer, tokens, logs),
                                log_config=None, access_log=False, lifespan="off"))
        thread = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            next_beat = 0.0
            while thread.is_alive():
                previous = read_heartbeat(paths)
                if previous and previous.get("pid") != os.getpid() and heartbeat_process_alive(previous):
                    return
                if server.started and time.monotonic() >= next_beat:
                    atomic_write(paths.heartbeat, json.dumps(observer.document()).encode("utf-8"))
                    next_beat = time.monotonic() + HEARTBEAT_SECONDS
                thread.join(4 if server.started else 0.1)
                if server.started:
                    observer.refresh()
            raise RuntimeError("Observer control server stopped")
        finally:
            server.should_exit = True
            thread.join(5)
            logs.close()


if __name__ == "__main__":
    main()
