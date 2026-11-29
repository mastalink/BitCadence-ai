"""Schedule import, calendar projection and the shared wall clock."""
from datetime import datetime, timezone

import pytest
from typer.testing import CliRunner

from mco import launcher, scheduler
from mco.cli import app
from tests.test_depends_on_validation import board

SOURCE = """launchers:
  example-review:
    role: legacy-reviewer
    title: Review the example
    escalate_to_role: legacy-lead
schedules:
  example-daily:
    launcher: example-review
    cron: '30 2 * * *'
    timezone: America/New_York
loops:
  example-drain:
    launcher: example-review
    every: 1h
    until_empty: legacy-reviewer
    max_iterations: 3
"""


def test_import_is_dry_run_until_apply_and_repeatable(tmp_path, monkeypatch):
    source, target = tmp_path / "source.yaml", tmp_path / "schedules.yaml"
    source.write_text(SOURCE, encoding="utf-8")
    monkeypatch.setattr(scheduler, "SCHEDULES_CONFIG_PATH", target)
    args = ["schedule", "import", str(source), "--role-map", "legacy-reviewer=reviewer",
            "--role-map", "legacy-lead=lead"]
    runner = CliRunner()
    dry = runner.invoke(app, args)
    assert dry.exit_code == 0, dry.output
    assert "example-daily" in dry.output and not target.exists()
    applied = runner.invoke(app, [*args, "--apply"])
    assert applied.exit_code == 0, applied.output
    jobs, schedules = scheduler.load_config(target)
    assert jobs["example-review"].role == "reviewer"
    assert jobs["example-review"].escalate_to_role == "lead"
    assert schedules["example-drain"].until_empty == "reviewer"
    snapshot = target.read_bytes()
    assert runner.invoke(app, [*args, "--apply"]).exit_code == 0
    assert target.read_bytes() == snapshot


def test_import_collision_preserves_destination(tmp_path, monkeypatch):
    source, target = tmp_path / "source.yaml", tmp_path / "target.yaml"
    source.write_text(SOURCE, encoding="utf-8")
    target.write_text("# owner note\n" + SOURCE, encoding="utf-8")
    snapshot = target.read_bytes()
    monkeypatch.setattr(scheduler, "SCHEDULES_CONFIG_PATH", target)
    result = CliRunner().invoke(app, ["schedule", "import", str(source),
                                    "--role-map", "legacy-reviewer=reviewer", "--apply"])
    assert result.exit_code != 0
    assert target.read_bytes() == snapshot


def utc(month, day, hour, minute=0):
    return datetime(2026, month, day, hour, minute, tzinfo=timezone.utc)


@pytest.mark.parametrize(("cron", "before", "expected", "following"), [
    ("30 2 * * *", utc(3, 8, 6), utc(3, 8, 7, 30), utc(3, 9, 6, 30)),
    ("30 1 * * *", utc(11, 1, 4), utc(11, 1, 5, 30), utc(11, 2, 6, 30)),
])
def test_dst_golden_dates_follow_one_occurrence_per_wall_time(cron, before, expected, following):
    zone = "America/New_York"
    cron = scheduler.parse_cron(cron)
    first = scheduler.next_cron_time(cron, before, zone)
    assert first.astimezone(timezone.utc) == expected
    assert first.isoformat() == expected.astimezone(first.tzinfo).isoformat()
    assert scheduler.next_cron_time(cron, first, zone).astimezone(timezone.utc) == following


@pytest.mark.parametrize(("cron", "times"), [
    ("30 2 * * *", [utc(3, 8, 7, 29), utc(3, 8, 7, 30), utc(3, 8, 7, 31)]),
    ("30 1 * * *", [utc(11, 1, 5, 29), utc(11, 1, 5, 30), utc(11, 1, 6, 30)]),
])
def test_real_scheduler_tick_fires_once_on_transition(tmp_path, monkeypatch, cron, times):
    source, state = tmp_path / "schedules.yaml", tmp_path / "state.json"
    source.write_text(SOURCE.replace("30 2 * * *", cron).split("loops:")[0], encoding="utf-8")
    monkeypatch.setattr(launcher, "launch", lambda *args, **kwargs: [])
    observed = [[row["action"] for row in launcher.tick(None, source, state, now=now)] for now in times]
    assert observed == [[], ["fired"], []]


def test_calendar_endpoint_lists_occurrences_in_range_without_writing(tmp_path, monkeypatch, board):
    from mco.orchestrator import schedules_routes

    class CalendarClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return utc(3, 8, 0)

    monkeypatch.setattr(schedules_routes, "datetime", CalendarClock)
    http, _ = board
    http.app.include_router(schedules_routes.schedules_router)
    source = tmp_path / "schedules.yaml"
    source.write_text(SOURCE.split("loops:")[0], encoding="utf-8")
    monkeypatch.setattr(scheduler, "SCHEDULES_CONFIG_PATH", source)
    state = tmp_path / "state.json"
    monkeypatch.setattr(launcher, "SCHEDULE_STATE_PATH", state)
    response = http.get("/api/schedules/calendar", params={"start": "2026-03-08", "days": 2})
    assert response.status_code == 200
    assert [row["at"] for row in response.json()["occurrences"]] == [
        "2026-03-08T03:30:00-04:00", "2026-03-09T02:30:00-04:00",
    ]
    assert not state.exists()


def test_import_merges_existing_sections_and_preserves_comments(tmp_path, monkeypatch):
    source, target = tmp_path / "source.yaml", tmp_path / "schedules.yaml"
    source.write_text(SOURCE, encoding="utf-8")
    before = """# Example configuration
launchers:
  existing: # keep this
    role: reviewer
    title: Existing work
schedules: {} # keep this too
"""
    target.write_text(before, encoding="utf-8")
    monkeypatch.setattr(scheduler, "SCHEDULES_CONFIG_PATH", target)
    result = CliRunner().invoke(app, ["schedule", "import", str(source), "--apply"])
    assert result.exit_code == 0, result.output
    launchers, schedules = scheduler.load_config(target)
    assert set(launchers) == {"existing", "example-review"}
    assert set(schedules) == {"example-daily", "example-drain"}
    contents = target.read_text(encoding="utf-8")
    assert "# Example configuration" in contents
    assert "existing: # keep this" in contents
    assert "# keep this too" in contents

    # Imported schedules remain editable through the existing schedule CLI.
    disabled = CliRunner().invoke(app, ["schedule", "disable", "example-daily"])
    assert disabled.exit_code == 0, disabled.output
    assert not scheduler.load_config(target)[1]["example-daily"].enabled


def test_unfired_cron_catches_up_once_after_hold(tmp_path, monkeypatch):
    source, state = tmp_path / "schedules.yaml", tmp_path / "state.json"
    source.write_text(SOURCE.split("loops:")[0], encoding="utf-8")
    monkeypatch.setattr(launcher, "launch", lambda *args, **kwargs: [])
    for day in [7, 8, 9]:
        assert launcher.tick(None, source, state, now=utc(3, day, 9), hold=lambda: True) == []
    assert [row["action"] for row in launcher.tick(None, source, state, now=utc(3, 10, 9))] == ["fired"]
    assert launcher.tick(None, source, state, now=utc(3, 10, 9, 1)) == []


@pytest.mark.parametrize("via_cli", [False, True], ids=["plain", "cli"])
def test_reenabled_cron_resumes_at_next_occurrence(tmp_path, monkeypatch, via_cli):
    from mco import schedules_plain

    source, state = tmp_path / "schedules.yaml", tmp_path / "state.json"
    source.write_text(SOURCE.split("loops:")[0], encoding="utf-8")
    monkeypatch.setattr(scheduler, "SCHEDULES_CONFIG_PATH", source)
    monkeypatch.setattr(launcher, "launch", lambda *args, **kwargs: [])
    enabled_at = utc(4, 3, 9)

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return enabled_at.astimezone(tz)

    monkeypatch.setattr(schedules_plain, "datetime", Clock)

    def set_enabled(on):
        if via_cli:
            command = "enable" if on else "disable"
            result = CliRunner().invoke(app, ["schedule", command, "example-daily"])
            assert result.exit_code == 0, result.output
        else:
            schedules_plain.set_enabled("example-daily", on)

    assert [row["action"] for row in launcher.tick(None, source, state, now=utc(4, 1, 6, 30))] == ["fired"]
    set_enabled(False)
    assert launcher.tick(None, source, state, now=utc(4, 2, 9)) == []
    set_enabled(True)
    assert launcher.tick(None, source, state, now=enabled_at) == []
    assert launcher.load_state(state)["example-daily"].iterations == 1
    assert [row["action"] for row in launcher.tick(None, source, state, now=utc(4, 4, 6, 30))] == ["fired"]
