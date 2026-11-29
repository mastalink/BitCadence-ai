"""Creation route against disposable PostgreSQL/PostgREST, with separate clients."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
import os
from threading import Barrier
from unittest.mock import AsyncMock
import uuid

import pytest
from fastapi import HTTPException

from mco.orchestrator import routes


def test_postgres_atomic_creation_replay_and_owner_collision(monkeypatch):
    url = os.environ.get('BC_TEST_POSTGREST_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL/PostgREST acceptance service')
    from postgrest import SyncPostgrestClient

    client_context = ContextVar('postgres_client')
    barrier = Barrier(2)
    operation = str(uuid.uuid4())
    agent = {'instance_id': 'example-dispatch-test', 'role': 'operator', 'org_id': 'default'}
    payload = {'id': operation, 'title': 'Pilot concurrency acceptance',
               'target_agent_role': 'example-retrieval', 'target_agent_id': 'example-worker-test',
               'input_payload': {'kind': 'pilot.retrieve.v1', 'sourceId': operation}, 'max_retries': 0}
    broadcast = AsyncMock()
    monkeypatch.setattr(routes, 'get_db_client', client_context.get)
    monkeypatch.setattr(routes, '_broadcast_callback', broadcast)
    monkeypatch.setattr(routes, 'notify_job_created', lambda **kwargs: None)
    monkeypatch.setattr(routes, 'get_gated_roles', lambda: [])
    monkeypatch.setattr(routes, 'kill_switch_active', lambda: False)

    def create():
        with SyncPostgrestClient(url) as client:
            client_context.set(client)
            barrier.wait(timeout=10)
            return asyncio.run(routes.create_job(dict(payload), dict(agent)))

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(create) for _ in range(2)]
        responses = [future.result(timeout=30) for future in futures]
    assert [response['job']['id'] for response in responses] == [operation, operation]
    assert broadcast.await_count == 1

    with SyncPostgrestClient(url) as client:
        client_context.set(client)
        rows = client.table('agent_jobs').select('*').eq('id', operation).execute().data
        assert len(rows) == 1
        assert len(rows[0]['create_intent_hash']) == 64
        events = client.table('agent_job_events').select('*').eq('job_id', operation).eq('event', 'created').execute().data
        assert len(events) == 1
        for changed_payload, changed_agent in [
            ({**payload, 'title': 'Changed intent'}, agent),
            (payload, {**agent, 'instance_id': 'other-sender'}),
            (payload, {**agent, 'org_id': 'other-tenant'}),
        ]:
            with pytest.raises(HTTPException) as error:
                asyncio.run(routes.create_job(changed_payload, changed_agent))
            assert error.value.status_code == 409
        recovered = asyncio.run(routes.create_job(payload, agent))
        assert recovered['job']['id'] == operation
        assert broadcast.await_count == 1
    # Retain append-only evidence in the disposable CI database; never delete it.


def test_postgres_deferred_admission_and_stale_expiry_are_atomic(monkeypatch):
    from datetime import datetime, timedelta, timezone

    from mco.orchestrator.leases import acquire_lease, expire_lease

    url = os.environ.get("BC_TEST_POSTGREST_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL/PostgREST acceptance service")
    from postgrest import SyncPostgrestClient

    worker = "example-scheduler-worker"
    agent = {"instance_id": worker, "role": "operator", "org_id": "default"}
    payload = {"title": "Example deferred work", "target_agent_role": "operator"}
    now = datetime.now(timezone.utc)
    future = now + timedelta(hours=2)
    with SyncPostgrestClient(url) as client:
        monkeypatch.setattr(routes, "get_db_client", lambda: client)
        monkeypatch.setattr(routes, "notify_job_created", lambda **_: None)
        monkeypatch.setattr(routes, "get_gated_roles", lambda: [])
        monkeypatch.setattr(routes, "kill_switch_active", lambda: False)
        with pytest.raises(HTTPException) as error:
            asyncio.run(routes.create_job({**payload, "depends_on": [str(uuid.uuid4())]}, agent))
        assert error.value.status_code == 400

        job = asyncio.run(routes.create_job({**payload, "not_before": future.isoformat()}, agent))["job"]
        job_id = job["id"]
        assert acquire_lease(client, job_id, worker) is None

        # Inject a stale lease to validate the reaper guard inside the RPC.
        query = client.table("agent_jobs")
        stale = query.update({
            "status": "leased", "leased_by_instance_id": worker,
            "lease_expires_at": (now - timedelta(hours=1)).isoformat(),
        }).eq("id", job_id).execute().data[0]
        assert expire_lease(client, stale) is False
        due = query.update({"not_before": (now - timedelta(hours=1)).isoformat()}).eq("id", job_id).execute().data[0]
        assert expire_lease(client, due) is True
        assert acquire_lease(client, job_id, worker) is not None
