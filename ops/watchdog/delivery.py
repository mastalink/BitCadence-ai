"""Remember, on the watchdog host, which notifications were already delivered."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3

from .monitor import Observation


@contextmanager
def _record(state_path: Path, key: str) -> Iterator[tuple[str | None, Callable[[str], None]]]:
    """Yield the saved value and its setter. An exception, such as a failed delivery, saves nothing."""
    with closing(sqlite3.connect(state_path, timeout=15)) as db, db:
        # Serialize overlapping checks so they cannot both deliver.
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS delivered (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        row = db.execute("SELECT value FROM delivered WHERE key = ?", (key,)).fetchone()

        def save(value: str) -> None:
            db.execute("INSERT OR REPLACE INTO delivered VALUES (?, ?)", (key, value))

        yield (None if row is None else row[0]), save


def deliver_needs_you(
    observation: Observation, *, state_path: Path, deliver: Callable[[], None] | None,
) -> None:
    """Deliver when an item is new. Pass no ``deliver`` when an alert has just carried the items."""
    if observation.plugin_monitoring is None:
        return  # no evidence either way, so keep what was delivered before
    items = sorted([plugin, message] for plugin, messages in observation.needs_you.items() for message in messages)
    with _record(state_path, "needs-you") as (saved, save):
        previous = [] if saved is None else json.loads(saved)
        if deliver is not None and any(item not in previous for item in items):
            deliver()
        save(json.dumps(items))


def deliver_daily_digest(
    observation: Observation, *, now: float, state_path: Path, deliver: Callable[[dict], None],
) -> None:
    """Deliver one verified plugin snapshot per UTC day."""
    monitoring = observation.plugin_monitoring
    observed_at = observation.observed_at
    if monitoring is None or observed_at is None:
        return
    if any(probe.health == "pending" for probes in monitoring.plugins.values() for probe in probes.values()):
        return  # wait until every enabled probe has a result
    today = datetime.fromtimestamp(now, tz=timezone.utc).date()
    if datetime.fromtimestamp(observed_at, tz=timezone.utc).date() != today:
        return
    date = today.isoformat()
    payload = {
        "kind": "daily-digest",
        "date": date,
        "observed_at": observed_at,
        "state": observation.state,
        "plugins": monitoring.model_dump()["plugins"],
    }
    with _record(state_path, "daily-digest") as (previous, save):
        if previous is not None and previous >= date:
            return
        deliver(payload)
        save(date)
