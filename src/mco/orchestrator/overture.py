"""Opt-in local gateway guard. A reservation is a ceiling supplied by the operator,
not an invoice. No new permissions, provider calls or Windows processes.
"""
import json
import re
import time
from pathlib import Path
from datetime import datetime, timezone

from mco.localstore import LocalStore


def integer(v):
    if type(v) is not int or not 0 <= v <= 100000000:
        raise ValueError("Invalid Overture limit")
    return v


def policy(db):
    if not isinstance(db, LocalStore):
        return None
    home = Path(db._path).parent
    try:
        raw = (home / "overture-policy.json").read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        return None
    cfg = json.loads(raw)
    integer(cfg["daily_jobs"])
    integer(cfg["daily_cents"])
    for worker, rate in cfg["workers"].items():
        integer(rate)
    if not isinstance(cfg.get("pools"),dict) or not isinstance(cfg.get("meters",{}),dict):
        raise ValueError("Invalid worker pools")
    return cfg


def worker_cooldown(home, meter, now, latest=0):
    """Read only the last local Studio exit. No prompt, CLI or account access."""
    if not re.fullmatch(r"agy-studio-[5-8]", meter):
        return False
    try:
        with (home / "agy-workers" / "logs" / (meter + ".log")).open("rb") as log:
            log.seek(max(0, log.seek(0, 2) - 65536))
            tail = log.read(65536).replace(b"\x00", b"").decode("utf8", "replace")
        run = tail.rsplit("wake: run start", 1)[-1]
        end = re.search(r"(?m)^([0-9T:-]{19}) run end rc=3\s*\Z", run)
        if not end or "quota reached" not in run.lower():
            return False
        stamp = datetime.strptime(end[1], "%Y-%m-%dT%H:%M:%S").timestamp()
        if not latest <= stamp <= now:
            return False
        duration = re.search(r"Resets in (?:(\d{1,3})h)?(?:(\d{1,3})m)?(?:(\d{1,3})s)?\b", run, re.I)
        if not duration:
            return False
        seconds = sum(int(n or 0)*unit for n,unit in zip(duration.groups(), (3600,60,1)))
        return 0 < seconds <= 604800 and now < stamp + seconds + 15
    except (OSError, OverflowError, ValueError):
        return False


def exhausted(home, meter, now):
    rows = []
    for name in ("overture-quota", "gemini-quota"):
        try:
            q = json.loads((home / name / (meter + ".json")).read_text(encoding="utf-8-sig"))
            if isinstance(q, dict) and type(q.get("checked")) is int and 0 < q["checked"] <= now:
                rows.append(q)
        except (OSError, ValueError):
            pass
    if worker_cooldown(home, meter, now, max((row["checked"] for row in rows), default=0)):
        return True
    if not rows:
        return False
    q = max(rows, key=lambda x: x["checked"])
    if q.get("unavailable"):
        return False
    for name in ("five_hour", "weekly"):
        limit = q.get(name)
        if not isinstance(limit, dict) or limit.get("remaining") != 0:
            continue
        reset = limit.get("reset")
        if reset is None and now - q["checked"] <= 900:
            return True
        if type(reset) is int and now < reset <= q["checked"] + 8 * 86400:
            return True
    return False


def ledger(db):
    db._conn.execute("""CREATE TABLE IF NOT EXISTS overture_reservations
        (day TEXT NOT NULL, job TEXT NOT NULL, epoch INTEGER NOT NULL,
         worker TEXT NOT NULL, cents INTEGER NOT NULL, PRIMARY KEY(job, epoch))""")


def allowed(db, job, worker, cfg, reserve=False):
    # Caller holds the same BEGIN IMMEDIATE transaction as the lease update.
    if not cfg or worker not in cfg["workers"] or (job.get("org_id") or "default") != "default":
        return True
    home = Path(db._path).parent
    if exhausted(home, cfg.get("meters", {}).get(worker, worker), time.time()):
        return False
    payload = job.get("input_payload") or {}
    if not isinstance(payload, dict):
        return False
    try:
        price = max(cfg["workers"][worker], integer(payload.get("max_cost_cents", 0)))
    except ValueError:
        return False
    ledger(db)
    day = datetime.now(timezone.utc).date().isoformat()
    count, spent = db._conn.execute("SELECT count(*),coalesce(sum(cents),0) FROM overture_reservations WHERE day=?", (day,)).fetchone()
    if count >= cfg["daily_jobs"] or spent + price > cfg["daily_cents"]:
        return False
    if reserve:
        db._conn.execute("INSERT INTO overture_reservations VALUES (?,?,?,?,?)",
                         (day, job["id"], int(job.get("lease_epoch") or 0) + 1, worker, price))
    return True


def inbox(db, jobs, worker):
    if not jobs:
        return jobs
    cfg = policy(db)
    if cfg is None:
        return jobs
    with db.transaction():
        return [j for j in jobs if allowed(db, j, worker, cfg)]


def redirect(db, job, cfg, now):
    """Move only never-claimed, interchangeable assignments, once per job."""
    from .delivery import _identity_bound
    from .audit import record_event
    from .leases import _get, _paused
    source = job.get("target_agent_id")
    role = job.get("target_agent_role")
    pool = cfg["pools"].get(role, [])
    if source not in pool or source not in cfg["workers"]:
        return None
    home = Path(db._path).parent
    root = Path(cfg["desktop"])
    meters = cfg.get("meters", {})
    if not exhausted(home, meters.get(source, source), now):
        return None
    with db.transaction():
        j = _get(db, job["id"])
        if not j or j.get("status") != "pending" or j.get("target_agent_id") != source or j.get("target_agent_role") != role:
            return None
        if not isinstance(j.get("input_payload") or {},dict) or j.get("approved_by") or j.get("score_run") or j.get("no_reroute"):
            return None
        if (j.get("org_id") or "default") != "default" or _identity_bound(j) or _paused(db):
            return None
        if any(j.get(k) for k in ("lease_id", "started_at", "lease_epoch", "leased_by_instance_id", "archived", "archived_at", "overture_rerouted", "requires_approval", "depends_on", "score_run_id")):
            return None
        config = json.loads((root / "dispatch.json").read_text(encoding="utf-8-sig"))
        if (root / "pause").exists() or source not in config["enabled"] or j["id"] in config["hold"] or (root / "runs" / j["id"]).exists():
            return None
        workers = {w["instance_id"]:w for w in db.table("agent_registry").select("*").execute().data
                   if w.get("role") == role and (w.get("org_id") or "default") == "default" and w.get("status") != "disabled"}
        if source not in workers or not config.get("max_workers",1):
            return None
        occupied = {x.get("leased_by_instance_id") or x.get("target_agent_id") for x in db.table("agent_jobs").select("*").in_("status", ["leased", "running", "in_progress"]).execute().data}
        if source in occupied:
            return None
        for target in sorted(pool, key=lambda k: cfg["workers"].get(k, 10**10)):
            if target not in config["enabled"] or target not in workers or target in occupied or target not in cfg["workers"]:
                continue
            if meters.get(target, target) == meters.get(source, source) or not allowed(db, j, target, cfg):
                continue
            if not (home / "tokens" / (target + ".token")).is_file():
                continue
            rows = db.table("agent_jobs").update({"target_agent_id": target, "overture_rerouted": True}).eq("id", j["id"]).eq("status","pending").eq("target_agent_id",source).execute().data
            if rows:
                if not record_event(db, j["id"], "delivery_rerouted", "overture", "system",
                                    {"from_instance":source, "to_instance":target, "reason":"quota_exhausted"}):
                    raise RuntimeError("reroute audit failed")
                return rows[0]
    return None
