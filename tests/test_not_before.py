"""Deferred work stays off the lease path until the admission instant."""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from mco.orchestrator import leases, routes
from tests.test_depends_on_validation import AGENT, JOB, board

NOW = datetime(2026, 5, 1, 12, tzinfo=timezone.utc)
LATER = NOW + timedelta(hours=1)


@pytest.mark.parametrize("endpoint", ["lease_next", "lease"])
def test_deferred_job_cannot_be_claimed_early(board, monkeypatch, endpoint):
    http, _ = board
    clock = [NOW]
    monkeypatch.setattr(leases, "_now", lambda: clock[0])
    monkeypatch.setattr(routes, "notify_job_leased", lambda *args: None)
    deferred = http.post("/api/jobs", json={**JOB, "not_before": "2026-05-01T09:00:00-04:00", "priority": 100})
    assert deferred.status_code == 200
    job = deferred.json()["job"]
    assert job["not_before"] == LATER.isoformat()
    payload = {"agent_instance_id": AGENT["instance_id"], "task_id": job["id"]}
    if endpoint == "lease_next":
        ready = http.post("/api/jobs", json=JOB).json()["job"]
        response = http.post("/api/jobs/lease_next", json=payload)
        assert response.json()["job"]["id"] == ready["id"]
    else:
        assert http.post("/api/jobs/lease", json=payload).json()["success"] is False
    assert http.get("/api/jobs/pending", params={"role": AGENT["role"]}).json() == []

    clock[0] = LATER
    response = http.post("/api/jobs/" + endpoint, json=payload)
    assert response.status_code == 200
    assert response.json()["success"] is True
    if endpoint == "lease_next":
        assert response.json()["job"]["id"] == job["id"]
    else:
        assert response.json()["lease"]["lease_id"]


def test_stale_reaper_preserves_deferred_job_and_its_admission_time(board, monkeypatch):
    _, store = board
    monkeypatch.setattr(leases, "_now", lambda: NOW)
    job_id = str(uuid4())
    store.table("agent_jobs").insert({
        **JOB, "id": job_id, "status": "leased", "leased_by_instance_id": "example-worker",
        "lease_expires_at": (NOW - timedelta(minutes=1)).isoformat(), "not_before": LATER.isoformat(),
    }).execute()
    assert routes.reclaim_stale_leases(store) == 0
    assert leases.acquire_lease(store, job_id, AGENT["instance_id"]) is None
    monkeypatch.setattr(leases, "_now", lambda: LATER)
    assert routes.reclaim_stale_leases(store) == 1
    assert leases.acquire_lease(store, job_id, AGENT["instance_id"]) is not None
    assert store.table("agent_jobs").select("*").eq("id", job_id).execute().data[0]["not_before"] == LATER.isoformat()


@pytest.mark.parametrize("value", ["later", "2026-05-01", "2026-05-01T13:00:00", False])
def test_invalid_not_before_is_a_bad_request(board, value):
    http, _ = board
    assert http.post("/api/jobs", json={**JOB, "not_before": value}).status_code == 400


def test_explicit_id_replay_binds_the_deferred_instant(board):
    http, _ = board
    payload = {**JOB, "id": str(uuid4()), "not_before": LATER.isoformat()}
    assert http.post("/api/jobs", json=payload).status_code == 200
    assert http.post("/api/jobs", json={**payload, "not_before": "2026-05-01T09:00:00-04:00"}).status_code == 200
    assert http.post("/api/jobs", json={**payload, "not_before": NOW.isoformat()}).status_code == 409
