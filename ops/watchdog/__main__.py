"""One-shot external watchdog, suitable for scheduling on a separate host."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import time
from urllib.parse import urlsplit

import httpx

from mco.runtime.bootstrap import RESTART_COUNT, write_bootstrap_status
from mco.runtime.paths import HEARTBEAT_FILE, STALE_AFTER_SECONDS

from .delivery import deliver_daily_digest, deliver_needs_you
from .monitor import Observation, check


def run_check(config_path: Path, *, now: float | None = None) -> int:
    webhook_url = None
    try:
        config = json.loads(config_path.read_text(encoding="utf-8"))
        runtime_dir = config["runtime_dir"]
        transport = config["transport"]
        daily_digest = config.get("daily_digest", False)
        if not isinstance(runtime_dir, str) or not runtime_dir or type(daily_digest) is not bool:
            raise ValueError
        if transport == "webhook":
            webhook_url = config["webhook_url"]
            if not isinstance(webhook_url, str):
                raise ValueError
            url = urlsplit(webhook_url)
            if url.scheme != "https" or not url.hostname:
                raise ValueError
        elif transport != "stdout":
            raise ValueError
    except (OSError, KeyError, TypeError, ValueError):
        print("Invalid watchdog config. Set runtime_dir, select stdout or an HTTPS webhook, "
              "and use a boolean for daily_digest.", file=sys.stderr)
        return 2

    now = time.time() if now is None else now
    result = check(config_path.parent / runtime_dir, now=now)
    payload = result.payload()
    print(json.dumps(payload), flush=True)

    def deliver(document: dict) -> None:
        if webhook_url is None:
            print(json.dumps(document), flush=True)
        else:
            httpx.post(webhook_url, json=document, timeout=10).raise_for_status()

    delivery_errors = (OSError, ValueError, sqlite3.Error, httpx.HTTPError, httpx.InvalidURL)
    state_path = config_path.with_name(config_path.name + ".state.sqlite3")
    delivery_failed = False
    if webhook_url is not None:
        try:
            # Alerts repeat on every check and are sent before the local state file is touched.
            if result.alert:
                deliver(payload)
            deliver_needs_you(
                result, state_path=state_path, deliver=None if result.alert else lambda: deliver(payload),
            )
        except delivery_errors:
            print("Watchdog alert delivery failed.", file=sys.stderr)
            delivery_failed = True
    if daily_digest:
        try:
            deliver_daily_digest(result, now=now, state_path=state_path, deliver=deliver)
        except delivery_errors:
            print("Watchdog daily digest delivery failed.", file=sys.stderr)
            delivery_failed = True
    if delivery_failed:
        return 2
    return int(result.alert is not None)


def report(label: str, result: Observation) -> None:
    line = f"{label}: state={result.state} alert={result.alert or 'none'}"
    if result.restarts is not None:
        line += f" restarts={result.restarts}"
    if result.alert == "heartbeat-stale" and result.age is not None:
        line += f" age={result.age:g}s"
    print(line)


def drill() -> int:
    now = 1000.0
    with TemporaryDirectory(prefix="watchdog-drill-") as directory:
        runtime_dir = Path(directory)
        heartbeat = runtime_dir / HEARTBEAT_FILE
        heartbeat.write_text(json.dumps({"state": "stopped", "timestamp": now - 600}), encoding="utf-8")
        stopped = check(runtime_dir, now=now)

        for attempt in range(RESTART_COUNT + 1):
            timestamp = now - (RESTART_COUNT - attempt) * 60
            heartbeat.write_text(json.dumps({"state": "crashed", "timestamp": timestamp}), encoding="utf-8")
            if attempt < RESTART_COUNT:
                write_bootstrap_status(runtime_dir, "retrying", timestamp, attempt + 1)
                if check(runtime_dir, now=timestamp).alert:
                    return 1
            else:
                write_bootstrap_status(runtime_dir, "exhausted", timestamp, attempt)
        failed = check(runtime_dir, now=now)

        now += 600
        heartbeat.write_text(json.dumps({
            "state": "running", "timestamp": now - STALE_AFTER_SECONDS - 1,
        }), encoding="utf-8")
        stale = check(runtime_dir, now=now)

    report("deliberate stop", stopped)
    report(f"{RESTART_COUNT + 1} crashes", failed)
    report("stale heartbeat", stale)
    return int((stopped.alert, failed.alert, stale.alert) != (None, "recovery-failed", "heartbeat-stale"))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    check_parser = commands.add_parser("check", help="Evaluate the runtime and deliver an alert if warranted.")
    check_parser.add_argument("--config", type=Path, required=True, help="Private JSON deployment config.")
    drill_parser = commands.add_parser("drill", help="Run three synthetic fault scenarios.")
    drill_parser.add_argument("--dry-run", required=True, action="store_true", help="Use temporary fixtures only.")
    args = parser.parse_args()
    if args.command == "drill":
        return drill()
    return run_check(args.config)


if __name__ == "__main__":
    raise SystemExit(main())
