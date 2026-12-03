"""RS-05: the budget harness measures the three operations and fails when one is too slow."""
import pytest

from bench import core_budgets as bench


def _run(**kwargs):
    return bench.run("local", concurrency=(1,), samples=5, **kwargs)


@pytest.fixture(autouse=True)
def small_dataset(monkeypatch):
    for name, value in (("PENDING_BACKLOG", 10), ("APPROVAL_QUEUE", 5), ("HISTORY_JOBS", 10),
                        ("CHAINS", 2), ("CHAIN_SEED", 2)):
        monkeypatch.setattr(bench, name, value)


def test_every_operation_reports_percentiles():
    results = bench.run("local", concurrency=(1, 4), samples=8)
    assert {(c["operation"], c["concurrency"]) for c in results} == {
        (op, n) for op in bench.OPERATIONS for n in (1, 4)}
    for cell in results:
        assert cell["errors"] == 0, cell["first_error"]
        assert cell["samples"] >= 8 and cell["empty"] == 0
        assert 0 < cell["p50_ms"] <= cell["p95_ms"] <= cell["p99_ms"]


def test_committed_budgets_cover_every_required_cell():
    budgets = bench.load_budgets()
    assert budgets["status"] in {"proposed", "owner"}
    for backend in ("local", "postgres"):
        for operation in bench.OPERATIONS:
            for workers in bench.CONCURRENCY:
                cell = budgets[backend][operation][f"c{workers}"]
                assert cell["p95_ms"] > 0 and cell["p99_ms"] >= cell["p95_ms"]


def test_slowed_append_is_a_budget_failure():
    """Fault injection: the same budget passes normally and fails with a slow append."""
    budgets = {"local": {"event_append": {"c1": {"p95_ms": 250}}}}
    assert bench.evaluate(_run(operations=("event_append",)), budgets) == []
    misses = bench.evaluate(_run(operations=("event_append",), append_delay_ms=300), budgets)
    assert len(misses) == 1 and "p95_ms" in misses[0] and "over budget" in misses[0]


def test_failures_empty_claims_and_missing_budgets_are_misses():
    cell = {"backend": "local", "operation": "lease_next", "concurrency": 1,
            "errors": 2, "first_error": "boom", "empty": 1, "p95_ms": None}
    budgets = {"local": {"lease_next": {"c1": {"p95_ms": 10, "empty": 0}}}}
    assert len(bench.evaluate([cell], budgets)) == 3
    assert any("no budget set" in miss for miss in bench.evaluate([cell], {}))


def test_percentile_is_nearest_rank():
    values = [float(n) for n in range(1, 101)]
    assert [bench.percentile(values, p) for p in bench.PERCENTILES] == [50.0, 95.0, 99.0]


def test_exit_code_and_report_only(tmp_path, monkeypatch):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    budgets = tmp_path / "budgets.toml"
    budgets.write_text('status = "proposed"\n[local.event_append]\nc1 = { p95_ms = 0.0001 }\n', encoding="utf-8")
    args = ["--operation", "event_append", "--concurrency", "1", "--samples", "3",
            "--budgets", str(budgets), "--out", str(tmp_path / "report")]
    assert bench.main(args) == 1
    assert bench.main(args + ["--report-only"]) == 0
    assert "over budget" in (tmp_path / "report.md").read_text(encoding="utf-8")
