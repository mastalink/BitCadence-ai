"""Job and workflow admission reject dependencies they cannot resolve."""
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from mco.localstore import LocalStore
from mco.orchestrator import routes
from mco.orchestrator.admin_routes import workflows_router
from mco.orchestrator.auth import require_agent
from mco.orchestrator.handlers import handle_job_create

AGENT = {"role": "operator", "instance_id": "example-operator", "org_id": "default"}
JOB = {"title": "Example job", "target_agent_role": "operator"}


@pytest.fixture
def board(tmp_path, monkeypatch):
    store = LocalStore(tmp_path / "board.db")
    monkeypatch.setattr(routes, "get_db_client", lambda: store)
    monkeypatch.setattr(routes, "kill_switch_active", lambda: False)
    monkeypatch.setattr(routes, "get_gated_roles", lambda: [])
    monkeypatch.setattr(routes, "notify_job_created", lambda **_: None)
    app = FastAPI()
    app.include_router(routes.router)
    app.include_router(workflows_router)
    app.dependency_overrides[require_agent] = lambda: AGENT
    with TestClient(app) as http:
        yield http, store
    store.close()


@pytest.mark.parametrize("existing_status", [None, "pending", "completed"])
def test_unknown_dependency_rejects_even_with_other_dependencies(board, existing_status):
    http, store = board
    dependencies = [str(uuid4())]
    if existing_status:
        known = str(uuid4())
        store.table("agent_jobs").insert({"id": known, "status": existing_status}).execute()
        dependencies.insert(0, known)
    response = http.post("/api/jobs", json={**JOB, "depends_on": dependencies})
    assert response.status_code == 400
    assert "Unknown dependency" in response.json()["detail"]
    assert len(store.table("agent_jobs").select("*").execute().data) == int(bool(existing_status))


def test_dependencies_are_resolved_in_the_callers_org(board):
    http, store = board
    dependency = str(uuid4())
    store.table("agent_jobs").insert({"id": dependency, "status": "completed", "org_id": "example-other"}).execute()
    response = http.post("/api/jobs", json={**JOB, "depends_on": [dependency]})
    assert response.status_code == 400


def test_workflow_batch_rejects_unknown_step_before_creating_any_jobs(board):
    http, store = board
    steps = [
        {"id": "first", "role": "operator", "title": "First"},
        {"id": "second", "role": "operator", "title": "Second", "depends_on": ["missing"]},
    ]
    response = http.post("/api/workflows", json={"name": "Example workflow", "steps": steps})
    assert response.status_code == 400
    assert store.table("agent_jobs").select("*").execute().data == []

    steps[1]["depends_on"] = ["first"]
    response = http.post("/api/workflows", json={"name": "Example workflow", "steps": steps})
    assert response.status_code == 200
    first, second = sorted(store.table("agent_jobs").select("*").execute().data, key=lambda row: row["title"])
    assert second["depends_on"] == [first["id"]]
    assert second["status"] == "waiting"


@pytest.mark.asyncio
async def test_websocket_creation_reports_unknown_dependency_without_inserting(board):
    _, store = board
    error, ack, broadcast = AsyncMock(), AsyncMock(), AsyncMock()
    await handle_job_create(store, {**JOB, "depends_on": [str(uuid4())]}, "example-operator", "operator",
                            "example-correlation", error, ack, broadcast)
    error.assert_awaited_once()
    assert "Unknown dependency" in error.await_args.args[0]
    ack.assert_not_awaited()
    broadcast.assert_not_awaited()
    assert store.table("agent_jobs").select("*").execute().data == []


@pytest.mark.asyncio
@pytest.mark.parametrize("dependency_org", ["example-org", "default"])
async def test_handler_validates_and_persists_caller_org(board, dependency_org):
    _, store = board
    dependency = str(uuid4())
    store.table("agent_jobs").insert({"id": dependency, "status": "completed", "org_id": dependency_org}).execute()
    error, ack, broadcast = AsyncMock(), AsyncMock(), AsyncMock()
    await handle_job_create(store, {**JOB, "depends_on": [dependency], "org_id": dependency_org},
                            "example-operator", "operator", "example-correlation", error, ack, broadcast,
                            org_id="example-org")
    if dependency_org == "example-org":
        error.assert_not_awaited()
        row = ack.await_args.args[0]["job"]
        assert row["org_id"] == "example-org"
        assert row["status"] == "pending"
        assert row["depends_on"] == [dependency]
    else:
        assert "Unknown dependency" in error.await_args.args[0]
        ack.assert_not_awaited()
        assert len(store.table("agent_jobs").select("*").execute().data) == 1
