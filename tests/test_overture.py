import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import pytest
from mco.localstore import LocalStore
from mco.orchestrator import overture as o
from mco.orchestrator.leases import acquire_lease
from mco.orchestrator.delivery import sweep
from mco.orchestrator.audit import get_events


@pytest.fixture
def setup(tmp_path):
    home = tmp_path
    for folder in ("tokens","runs","overture-quota"):
        (home / folder).mkdir()
    db = LocalStore(home / "test.db")
    cfg = dict(daily_cents=10, daily_jobs=2, desktop=str(home),
               workers={"a": 0,"b": 4}, pools={"writer":["a","b"]})
    (home/"overture-policy.json").write_text(json.dumps(cfg))
    (home/"dispatch.json").write_text(json.dumps({"enabled":["a","b"],"hold":[]}))
    for worker in ("a","b"):
        (home/"tokens"/(worker+".token")).touch()
        db.table("agent_registry").insert(dict(instance_id=worker,role="writer",status="online")).execute()
    (home/"overture-quota/a.json").write_text(json.dumps(dict(checked=int(time.time()),weekly=dict(remaining=0,reset=int(time.time())+60))))
    yield db,cfg,home
    db.close()


def add(db,id="one",target="a",**kw):
    return db.table("agent_jobs").insert(dict(id=id,title="review",status="pending",target_agent_role="writer",target_agent_id=target,**kw)).execute().data[0]


def test_reroute(setup):
    db,cfg,home=setup
    j=add(db)
    assert not o.inbox(db,[j],"a")
    assert not acquire_lease(db,"one","a")
    assert sweep(db,config={"MCO_DELIVERY_STALL_SECONDS":"90"}).rerouted==["one"]
    assert not acquire_lease(db,"one","a")
    assert acquire_lease(db,"one","b")
    assert any(x["event"]=="delivery_rerouted" for x in get_events(db,"one"))
    assert not o.redirect(db,j,cfg,time.time())


@pytest.mark.parametrize("changes",[dict(lease_epoch=1),dict(archived=True),dict(input_payload={"no_reroute":True}),dict(requires_approval=True),dict(depends_on=["x"]),dict(org_id="external"),dict(overture_rerouted=True)])
def test_protected(setup,changes):
    db,cfg,_=setup
    assert not o.redirect(db,add(db,**changes),cfg,time.time())


def test_holds_and_receipts(setup):
    db,cfg,home=setup
    j=add(db)
    (home/"runs/one").touch()
    assert not o.redirect(db,j,cfg,time.time())
    (home/"runs/one").unlink()
    (home/"dispatch.json").write_text(json.dumps({"enabled":["a","b"],"hold":["one"]}))
    assert not o.redirect(db,j,cfg,time.time())


def test_durable_atomic_limits(setup):
    db,cfg,home=setup
    for i in range(6):add(db,str(i),"b",input_payload={"max_cost_cents":6})
    with ThreadPoolExecutor(4) as pool:
        won=list(pool.map(lambda i: acquire_lease(db,str(i),"b"),range(5)))
    assert sum(map(bool,won))==1
    second=LocalStore(home/"test.db")
    try:
        assert not acquire_lease(second,"5","b")
        assert second._conn.execute("select sum(cents) from overture_reservations").fetchone()[0]==6
    finally:
        second.close()


def test_daily_count(setup):
    db,cfg,home=setup
    for i in range(3):add(db,str(i),"b")
    assert acquire_lease(db,"0","b")
    assert acquire_lease(db,"1","b")
    assert not acquire_lease(db,"2","b")
    db._conn.execute("update overture_reservations set day='2000-01-01'")
    db._conn.commit()
    assert acquire_lease(db,"2","b")


def test_studio_cooldown_without_an_interactive_quota_prompt(tmp_path):
    from datetime import datetime
    folder = tmp_path / "agy-workers/logs"
    folder.mkdir(parents=True)
    log = folder / "agy-studio-7.log"
    now = int(time.time())
    stamp = datetime.fromtimestamp(now).strftime("%Y-%m-%dT%H:%M:%S")
    sample = "wake: run start\nQuota reached. Resets in 1h3m12s\n" + stamp + " run end rc=3\n"
    log.write_bytes(sample.encode("utf-16-le"))
    assert o.exhausted(tmp_path,"agy-studio-7",now+1)
    assert not o.exhausted(tmp_path,"agy-studio-7",now+4000)
    assert not o.worker_cooldown(tmp_path,"agy-studio-7",now+5,now+4)
    log.write_text(sample+"wake: run start\n"+stamp+" run end rc=0\n")
    assert not o.exhausted(tmp_path,"agy-studio-7",now+5)
