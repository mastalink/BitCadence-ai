import { useEffect, useState } from "react";
import { healthOf, needsPerson } from "../health";
import {
  controlRuntime, readInventory, readOverview, valueOf,
  type Control, type Inventory, type Overview, type Worker,
} from "../machine";
import { desktop } from "../native";
import { COPY } from "../copy";
import type { Tone } from "../prefs";

const POLL_MS = 5_000;
const availability = {
  online: "Online",
  offline: "Offline",
  disabled: "Disabled",
  unregistered: "No presence reported",
  unknown: "Unknown",
  not_applicable: "Not applicable",
};

function Workers({ overview }: { overview: Overview | null }) {
  const workers = valueOf(overview?.workers);
  function detail(worker: Worker) {
    if (worker.divergence === "process_only") return "Process is running without online board presence.";
    if (worker.divergence === "board_only") return "The board shows this worker online but the runtime sees no process.";
    return undefined;
  }
  return (
    <section className="card machine" aria-labelledby="machine-workers">
      <h2 id="machine-workers">Workers and services</h2>
      {overview?.board_error && <p>Board presence is unavailable.</p>}
      {!workers ? <p>Worker status is unavailable.</p> : workers.length === 0 ? (
        <p>No workers or services are configured.</p>
      ) : (
        <ul className="machine-list">
          {workers.map((worker) => (
            <li key={worker.name}>
              <h3>{worker.name}</h3>
              <dl className="machine-facts">
                <div><dt>Role</dt><dd>{worker.role}</dd></div>
                {worker.instance && <div><dt>Instance</dt><dd>{worker.instance}</dd></div>}
                <div><dt>Process</dt><dd>{worker.mode === "pane" ? "Managed by cockpit" : worker.state}</dd></div>
                <div><dt>Board</dt><dd>{availability[worker.board]}</dd></div>
                {worker.pid !== null && <div><dt>PID</dt><dd>{worker.pid}</dd></div>}
                {worker.uptime_s !== null && <div><dt>Uptime</dt><dd>{Math.floor(worker.uptime_s)} s</dd></div>}
                <div><dt>Restarts</dt><dd>{worker.restarts}</dd></div>
                {worker.last_exit !== null && <div><dt>Last exit code</dt><dd>{worker.last_exit}</dd></div>}
              </dl>
              {worker.divergence && <p><strong>{detail(worker)}</strong></p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function MachineInventory({ inventory }: { inventory: Inventory | null }) {
  const nodes = valueOf(inventory?.nodes);
  const tasks = valueOf(inventory?.tasks);
  return (
    <>
      <section className="card machine" aria-labelledby="machine-nodes">
        <h2 id="machine-nodes">Nodes</h2>
        {!nodes ? <p>Node configuration is unavailable.</p> : nodes.length === 0 ? (
          <p>No nodes are configured.</p>
        ) : (
          <ul className="machine-list">
            {nodes.map((node) => (
              <li key={node.id}>
                <h3>{node.id}</h3>
                <dl className="machine-facts">
                  <div><dt>Schema</dt><dd><code>{node.schema}</code></dd></div>
                  <div><dt>Endpoint</dt><dd>{node.endpoint}</dd></div>
                  <div><dt>Reported health</dt><dd>{node.health}</dd></div>
                </dl>
                {Object.keys(node.capabilities).length > 0 && (
                  <dl className="machine-facts" aria-label="Capabilities">
                    {Object.entries(node.capabilities).map(([key, value]) => (
                      <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>
                    ))}
                  </dl>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card machine" aria-labelledby="machine-tasks">
        <h2 id="machine-tasks">Scheduled tasks</h2>
        {!tasks ? <p>Task Scheduler inventory is unavailable.</p> : tasks.length === 0 ? (
          <p>No tasks are visible to this account.</p>
        ) : (
          <details className="machine-tasks">
            <summary>{tasks.length} visible tasks, {tasks.filter((task) => !task.managed).length} outside BitCadence</summary>
            <ul className="machine-list">
              {tasks.map((task) => (
                <li key={task.path}>
                  <strong>{task.path}</strong>
                  <p>{task.state} · {task.managed ? "BitCadence bootstrap" : "Unmanaged"}</p>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </>
  );
}

export function Machine({ tone }: { tone: Tone }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [revision, refresh] = useState(0);
  const [inventoryBusy, setInventoryBusy] = useState(desktop);
  const [pending, setPending] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (!desktop()) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const next = await readOverview().catch(() => null);
      if (!active) return;
      setOverview(next);
      const status = valueOf(next?.runtime);
      if (status?.state !== "running" && status?.state !== "maintenance") setStopRequested(false);
      timer = setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [revision]);

  useEffect(() => {
    if (!desktop()) return;
    let active = true;
    // The OS inventory is a snapshot taken when this tab opens.
    void readInventory().then(
      (value) => { if (active) setInventory(value); },
      () => { if (active) setInventory(null); },
    ).finally(() => { if (active) setInventoryBusy(false); });
    return () => { active = false; };
  }, []);

  const status = valueOf(overview?.runtime);
  const health = status
    ? healthOf({ status, error: null })
    : overview?.last_terminal_state ?? "offline";
  const maintenance = Boolean(status?.maintenance);
  const allowed = Boolean(status && !status.stop_active
    && (status.state === "running" || status.state === "maintenance"));
  const disabled = pending || stopRequested || !allowed;
  const copy = COPY[tone].status[health];
  const logs = valueOf(overview?.logs);

  async function control(action: Control) {
    setPending(true);
    setFeedback("");
    try {
      const outcome = await controlRuntime(action);
      if (outcome === "cancelled") {
        setFeedback("Action cancelled.");
      } else {
        if (action === "stop") setStopRequested(true);
        setFeedback(action === "stop" ? "Stop requested." : "Maintenance changed.");
        setOverview(null);
      }
    } catch {
      setFeedback("The runtime did not accept the request.");
      setOverview(null);
    } finally {
      setPending(false);
      refresh((old) => old + 1);
    }
  }

  return (
    <>
      <section className="card status machine" aria-labelledby="machine-runtime" data-attention={needsPerson(health) ? "" : undefined}>
        <div role="status">
          <h2 id="machine-runtime">
            <span className="indicator" data-health={health} data-attention={needsPerson(health) ? "" : undefined} aria-hidden="true" />
            {copy.title}
          </h2>
          <p>{copy.detail}</p>
          {!status && overview?.last_terminal_state && <p>Last recorded state.</p>}
        </div>
        <div className="machine-controls">
          <button className="button" type="button" disabled={disabled} onClick={() => void control("stop")}>
            Stop runtime
          </button>
          <button className="button" type="button" disabled={disabled}
            onClick={() => void control(maintenance ? "leave_maintenance" : "enter_maintenance")}>
            {maintenance ? "Leave maintenance" : "Enter maintenance"}
          </button>
        </div>
        {feedback && <p role="status">{feedback}</p>}
      </section>
      <Workers overview={overview} />
      <section className="card machine" aria-labelledby="machine-logs">
        <h2 id="machine-logs">Recent logs</h2>
        {!logs ? <p>The log tail is unavailable.</p> : logs.length === 0 ? (
          <p>No recent log entries.</p>
        ) : (
          <div className="machine-logs" role="region" aria-label="Log entries" tabIndex={0}>
            <ul className="machine-list">
              {logs.map(({ timestamp, event }, index) => (
                <li key={index}><time dateTime={timestamp}>{timestamp}</time><span>{event}</span></li>
              ))}
            </ul>
          </div>
        )}
      </section>
      {inventoryBusy ? <p role="status">Reading machine inventory…</p> : <MachineInventory inventory={inventory} />}
    </>
  );
}
