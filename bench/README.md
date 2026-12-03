# Benchmarks

## Core performance budgets (`core_budgets.py`)

Load tests for `lease_next`, hash-chained event append and approval-view reads at 1, 10 and 100 concurrent
workers, on LocalStore and PostgreSQL. Budgets live in `budgets.toml` and are set by the owner. See
`docs/adr/0006-rust-at-the-edges.md`: a failed budget opens a new ADR for that path.

```bash
python bench/core_budgets.py --backend local --out bench/reports/reference-profile-a
```

PostgreSQL needs a disposable database (rows are written and never removed): prepare it with
`scripts/check_postgres.py`, set `BC_TEST_POSTGREST_URL`, then add `--backend postgres`. The
`Performance budgets` workflow does this, reports misses as warnings and uploads the report.

Handlers are called in process: HTTP parsing and authentication are not in the numbers. During `lease_next`
the harness completes each claimed job and adds a new one (untimed), so the backlog stays the same size.
`Empty` counts calls that told a worker there was no work while jobs were waiting.

Show that a slow append is caught: add `--operation event_append --inject-append-delay-ms 100`; it exits 1.
