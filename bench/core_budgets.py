"""Load benchmarks and budgets for the three core operations (ADR 0006, package RS-05).

Operations:

* ``lease_next``    - the ``POST /api/jobs/lease_next`` handler: stale-lease sweep, candidate pick,
  fenced claim, hash-chained ``leased`` event.
* ``event_append``  - ``audit.record_event``: read the chain tail, hash, append.
* ``approval_view`` - the ``GET /api/jobs/approval-view`` handler.

Handlers are called in process, so HTTP parsing and authentication are not measured. LocalStore runs
share one store, as one gateway process does. PostgreSQL runs use one PostgREST client per worker and
need ``BC_TEST_POSTGREST_URL`` pointing at a DISPOSABLE database (see ``scripts/check_postgres.py``):
rows are written and never removed.

    python bench/core_budgets.py --backend local --out bench/reports/reference-profile-a

An "empty" call is a lease_next that told the worker there was no work while claimable jobs were
waiting; its latency is still counted.

A budget miss exits 1; ``--report-only`` prints it and exits 0. A miss is never fixed here: per
ADR 0006 it opens a new ADR for that one path.
"""
from __future__ import annotations

import argparse
import asyncio
import contextvars
import json
import math
import os
import platform
import sys
import tempfile
import threading
import time
import tomllib
import uuid
from contextlib import contextmanager
from pathlib import Path

if __name__ == "__main__":
    # Before any mco import: settings, vault and database paths are taken from the home directory.
    _home = tempfile.mkdtemp(prefix="bench-home-")
    os.environ.update(HOME=_home, USERPROFILE=_home)
    for _name in [n for n in os.environ if n.startswith(("MCO_", "SUPABASE_", "NTFY_"))]:
        del os.environ[_name]

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from mco.localstore import LocalStore  # noqa: E402
from mco.orchestrator import audit, routes  # noqa: E402

OPERATIONS = ("lease_next", "event_append", "approval_view")
CONCURRENCY = (1, 10, 100)
PERCENTILES = (50, 95, 99)
BUDGETS_FILE = Path(__file__).with_name("budgets.toml")

# Fixed data shape, so two runs measure the same thing.
PENDING_BACKLOG = 200   # claimable jobs for the benched role, held constant during lease_next
APPROVAL_QUEUE = 100    # jobs waiting for a decision
HISTORY_JOBS = 1000     # finished jobs sitting in the same table
CHAINS, CHAIN_SEED = 50, 20  # audit chains appended to, and their starting length
PAYLOAD = {"prompt": "x" * 2000}
EMPTY = object()  # a lease_next that claimed nothing although the backlog was not empty


class _Config(dict):
    """Empty settings: the benchmark never reads the machine's own BitCadence configuration."""


@contextmanager
def isolated(client_var: contextvars.ContextVar):
    """Point the route handlers at the benchmark store and cut every link to a real deployment."""
    patches = [
        (routes, "get_db_client", lambda *a, **k: client_var.get()),
        (routes, "get_config", lambda: _Config()),
        (routes, "kill_switch_active", lambda: False),
        (routes, "notify_job_leased", lambda *a, **k: None),
        (routes, "_broadcast_callback", None),
        (audit, "_hmac_key_cache", None),  # unsigned chains; never unlock a real vault
    ]
    saved = [(module, name, getattr(module, name)) for module, name, _ in patches]
    ack = os.environ.pop("MCO_EVIDENCE_ACK_REQUIRED", None)
    try:
        for module, name, value in patches:
            setattr(module, name, value)
        yield
    finally:
        for module, name, value in saved:
            setattr(module, name, value)
        if ack is not None:
            os.environ["MCO_EVIDENCE_ACK_REQUIRED"] = ack


def percentile(values: list[float], pct: int) -> float:
    """Nearest-rank percentile."""
    ordered = sorted(values)
    return ordered[max(0, math.ceil(pct / 100 * len(ordered)) - 1)]


def _job(org: str, role: str, status: str) -> dict:
    return {"id": str(uuid.uuid4()), "title": "bench job", "status": status, "org_id": org,
            "target_agent_role": role, "input_payload": PAYLOAD}


def _insert(db, rows: list[dict]) -> None:
    if isinstance(db, LocalStore):
        with db.transaction():
            for row in rows:
                db.table("agent_jobs").insert(row).execute()
    else:
        for start in range(0, len(rows), 200):
            db.table("agent_jobs").insert(rows[start:start + 200]).execute()


def _prepare(db, operation: str):
    """Seed one cell and return ``call(worker_index, loop) -> untimed cleanup or None``.

    A unique org and role per cell keeps earlier cells out of a shared PostgreSQL database.
    """
    tag = uuid.uuid4().hex[:12]
    org, role = f"bench-org-{tag}", f"bench-role-{tag}"
    _insert(db, [_job(org, "bench-history", "completed") for _ in range(HISTORY_JOBS)])

    if operation == "lease_next":
        _insert(db, [_job(org, role, "pending") for _ in range(PENDING_BACKLOG)])

        def call(client, index, loop):
            agent = {"instance_id": f"bench-worker-{index}", "role": role, "org_id": org}
            result = loop.run_until_complete(routes.lease_next_job({}, agent))
            if not result.get("success"):
                return EMPTY

            def replenish():  # keep the backlog and the in-flight set the same size
                client.table("agent_jobs").update({"status": "completed"}).eq("id", result["job"]["id"]).execute()
                client.table("agent_jobs").insert(_job(org, role, "pending")).execute()
            return replenish

    elif operation == "event_append":
        chains = [_job(org, "bench-history", "completed") for _ in range(CHAINS)]
        _insert(db, chains)
        for chain in chains:
            for _ in range(CHAIN_SEED):
                audit.record_event(db, chain["id"], "bench_seed", "bench", "bench", {"n": 1})
        counter, guard = [0], threading.Lock()

        def call(client, index, loop):
            with guard:
                counter[0] += 1
                job_id = chains[counter[0] % CHAINS]["id"]
            audit.record_event(client, job_id, "bench_append", f"bench-worker-{index}", role, {"note": "x" * 200})

    elif operation == "approval_view":
        _insert(db, [_job(org, role, "needs_approval") for _ in range(APPROVAL_QUEUE)])
        agent = {"instance_id": "bench-approver", "role": "admin", "org_id": org}

        def call(client, index, loop):
            count = routes.get_approval_view_jobs(agent)["count"]
            if count != APPROVAL_QUEUE:
                raise RuntimeError(f"approval view returned {count} jobs, expected {APPROVAL_QUEUE}")
    else:
        raise ValueError(f"unknown operation {operation}")
    return call


def run_cell(operation: str, concurrency: int, samples: int, open_client, client_var, append_delay_ms: float = 0.0) -> dict:
    """Time ``samples`` calls spread over ``concurrency`` workers.

    ``open_client()`` returns ``(client, close)``. ``append_delay_ms`` is the fault injection: it slows
    every audit append (also the one inside lease_next) after seeding.
    """
    per_worker = max(1, math.ceil(samples / concurrency))
    seed_client, close_seed = open_client()
    client_var.set(seed_client)
    latencies: list[float] = []
    errors: list[str] = []
    empty: list[int] = []
    barrier = threading.Barrier(concurrency)
    original_append = audit._record_event
    try:
        call = _prepare(seed_client, operation)

        if append_delay_ms:
            def slowed(*args, **kwargs):
                time.sleep(append_delay_ms / 1000)
                return original_append(*args, **kwargs)
            audit._record_event = slowed

        def worker(index: int):
            client, close = open_client()
            client_var.set(client)
            loop = asyncio.new_event_loop()
            try:
                barrier.wait(timeout=60)
                for _ in range(per_worker):
                    started = time.perf_counter()
                    try:
                        cleanup = call(client, index, loop)
                    except Exception as exc:  # counted, and any error fails the budget
                        errors.append(f"{type(exc).__name__}: {exc}"[:200])
                        continue
                    latencies.append((time.perf_counter() - started) * 1000)
                    if cleanup is EMPTY:
                        empty.append(index)
                    elif cleanup:
                        cleanup()
            except Exception as exc:
                errors.append(f"{type(exc).__name__}: {exc}"[:200])
            finally:
                loop.run_until_complete(loop.shutdown_default_executor())
                loop.close()
                close()

        # copy_context: each thread gets its own client slot.
        threads = [threading.Thread(target=contextvars.copy_context().run, args=(worker, i)) for i in range(concurrency)]
        wall = time.perf_counter()
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        wall = time.perf_counter() - wall
    finally:
        audit._record_event = original_append
        close_seed()

    cell = {"operation": operation, "concurrency": concurrency, "samples": len(latencies),
            "errors": len(errors), "first_error": errors[0] if errors else None,
            "empty": len(empty),
            "ops_per_second": round(len(latencies) / wall, 1) if wall else 0.0}
    for pct in PERCENTILES:
        cell[f"p{pct}_ms"] = round(percentile(latencies, pct), 2) if latencies else None
    return cell


def run(backend: str, operations=OPERATIONS, concurrency=CONCURRENCY, samples: int = 500,
        append_delay_ms: float = 0.0) -> list[dict]:
    client_var: contextvars.ContextVar = contextvars.ContextVar("bench_client")
    results = []
    with isolated(client_var):
        for operation in operations:
            for workers in concurrency:
                with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
                    if backend == "local":
                        store = LocalStore(Path(tmp) / "bench.db")

                        def open_client(store=store):
                            return store, lambda: None
                    elif backend == "postgres":
                        url = os.environ.get("BC_TEST_POSTGREST_URL")
                        if not url:
                            raise SystemExit("Set BC_TEST_POSTGREST_URL to a disposable PostgREST service")
                        from postgrest import SyncPostgrestClient

                        def open_client(url=url):
                            client = SyncPostgrestClient(url)
                            return client, client.session.close
                        store = None
                    else:
                        raise ValueError(f"unknown backend {backend}")
                    try:
                        # At least ten calls per worker, so high concurrency is sustained load.
                        cell = run_cell(operation, workers, max(samples, workers * 10), open_client,
                                        client_var, append_delay_ms)
                    finally:
                        if store:
                            store.close()
                results.append({"backend": backend, **cell})
                print(json.dumps(results[-1]), flush=True)
    return results


def load_budgets(path: Path = BUDGETS_FILE) -> dict:
    with open(path, "rb") as handle:
        return tomllib.load(handle)


def evaluate(results: list[dict], budgets: dict) -> list[str]:
    """Every way the results miss the budgets. A missing budget or a failed call is a miss."""
    misses = []
    for cell in results:
        name = f"{cell['backend']} {cell['operation']} @{cell['concurrency']}"
        if cell["errors"]:
            misses.append(f"{name}: {cell['errors']} failed calls ({cell['first_error']})")
        budget = budgets.get(cell["backend"], {}).get(cell["operation"], {}).get(f"c{cell['concurrency']}")
        if not budget:
            misses.append(f"{name}: no budget set")
            continue
        for key, limit in budget.items():
            actual = cell.get(key)
            if actual is None or actual > limit:
                misses.append(f"{name}: {key} {actual} over budget {limit}")
    return misses


def markdown(report: dict) -> str:
    lines = [f"# Core performance budgets: {report['profile']}", "",
             f"Machine class: {report['machine']}. Budgets status: {report['budgets_status']}.", "",
             "| Backend | Operation | Workers | Samples | Errors | Empty | p50 ms | p95 ms | p99 ms | ops/s |",
             "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for c in report["results"]:
        lines.append(f"| {c['backend']} | {c['operation']} | {c['concurrency']} | {c['samples']} | {c['errors']} | {c['empty']} | "
                     f"{c['p50_ms']} | {c['p95_ms']} | {c['p99_ms']} | {c['ops_per_second']} |")
    lines += ["", "## Budget misses", ""]
    lines += [f"- {miss}" for miss in report["misses"]] or ["None."]
    return "\n".join(lines) + "\n"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--backend", choices=("local", "postgres"), action="append")
    parser.add_argument("--operation", choices=OPERATIONS, action="append")
    parser.add_argument("--concurrency", type=int, action="append")
    parser.add_argument("--samples", type=int, default=500)
    parser.add_argument("--budgets", type=Path, default=BUDGETS_FILE)
    parser.add_argument("--profile", default="reference-profile-a", help="synthetic name; never a host name")
    parser.add_argument("--out", type=Path, help="write <out>.json and <out>.md")
    parser.add_argument("--inject-append-delay-ms", type=float, default=0.0)
    parser.add_argument("--report-only", action="store_true", help="report budget misses but exit 0")
    args = parser.parse_args(argv)

    budgets = load_budgets(args.budgets)
    results = []
    for backend in args.backend or ["local"]:
        results += run(backend, tuple(args.operation or OPERATIONS), tuple(args.concurrency or CONCURRENCY),
                       args.samples, args.inject_append_delay_ms)
    report = {"profile": args.profile,
              "machine": f"{platform.system()} {platform.machine()}, {os.cpu_count()} logical CPUs, "
                         f"Python {platform.python_version()}",
              "budgets_status": budgets.get("status", "unknown"),
              "injected_append_delay_ms": args.inject_append_delay_ms,
              "results": results, "misses": evaluate(results, budgets)}
    text = markdown(report)
    print(text)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.with_suffix(".json").write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
        args.out.with_suffix(".md").write_text(text, encoding="utf-8")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as handle:
            handle.write(text)
    if os.environ.get("GITHUB_ACTIONS"):
        for miss in report["misses"]:
            print(f"::warning title=Performance budget::{miss}")
    return 0 if args.report_only or not report["misses"] else 1


if __name__ == "__main__":
    sys.exit(main())
