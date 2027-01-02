import { useEffect, useRef, useState } from "react";
import { healthOf, needsPerson } from "../health";
import {
  applyWorkerTask, controlRuntime, readInventory, readOverview, readWorkerTask, valueOf,
  type Control, type Inventory, type Overview, type Quota, type Worker, type WorkerTaskAction, type WorkerTaskPlan,
} from "../machine";
import { mergeTerminalReadings } from "../core/promptUsage";
import { desktop } from "../native";
import { COPY } from "../copy";
import type { Tone } from "../prefs";

const reasons = {
  held: "On hold. Automatic dispatch is disabled for this job.",
  receipt: "Launch already recorded. Check the session before retrying.",
  external: "No enabled local worker matches. Check the remote worker or assignment.",
  quota: "All matching workers are out of quota. Dispatch rechecks automatically.",
  busy: "Matching workers have active work or a protected hold.",
  pending: "Awaiting the gateway and local launch checks.",
};

function LocalDispatch({ view }: { view: NonNullable<Overview["dispatch"]> }) {
  return <section className="card machine" aria-labelledby="dispatch-title">
    <h2 id="dispatch-title">Local dispatch <span className="count">{view.total} pending</span></h2>
    <p>{view.paused ? "Local dispatch is paused." : "Configured for up to " + view.slots + (view.slots === 1 ? " worker." : " workers.")} The local queue includes remote assignments.</p>
    <p>Automatic recovery {view.recovery ? "on. One retry after a confirmed exit before pickup." : "off."}</p>
    {view.budget ? <p>Today (UTC) &middot; {view.budget[0]} of {view.budget[1]} managed claims &middot; ${(view.budget[2]/100).toFixed(2)} reserved of ${(view.budget[3]/100).toFixed(2)}. {view.budget[0] >= view.budget[1] ? "Daily limit reached. Pending jobs wait until midnight UTC." : "Reservations are estimates."}</p> : <p>Budget counters unavailable.</p>}
    {view.pending.length > 0 && <ul className="list">{view.pending.map(([id, target, reason]) =>
      <li className="item" key={id}><a href={"#/jobs/" + id}>
        <strong>{target || "Any eligible worker"}</strong> <code>{id.slice(0, 8)}</code>
        <span className="line">{reasons[reason]}</span>
      </a></li>)}</ul>}
    {view.total > view.pending.length && <p>{view.total - view.pending.length} more pending jobs.</p>}
  </section>;
}

const POLL_MS = 5_000;
const availability = {
  online: "Online",
  offline: "Offline",
  disabled: "Disabled",
  unregistered: "No presence reported",
  unknown: "Unknown",
  not_applicable: "Not applicable",
};

const localTime = (seconds: number) => new Date(seconds * 1000).toLocaleString(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});

function quotaFresh(q: Quota | undefined, now: number) {
  return Boolean(q && !q.unavailable && q.checked && q.checked <= now + 120
    && now - q.checked <= (q.remote ? 4500 : 1800));
}

export function quotaState(q: Quota | undefined, now: number) {
  if (!q || !quotaFresh(q, now)) return "Awaiting fresh data";
  const limits = [q.weekly, q.five_hour];
  if (limits.some(l => l?.reported)) return "Provider reading";
  if (limits.some(l => l?.remaining === 0 && l.reset && l.reset > now)) return "Waiting for reset";
  if (limits.some(l => l?.remaining === 0)) return "Awaiting quota confirmation";
  return limits.some(Boolean) ? "Quota available" : "No limits reported";
}

const groups = [
  ["Studio 5", "agy-studio-5", ["agy-studio-5"]],
  ["Antigravity Beast", "antigravity-beast", ["antigravity-beast"]],
  ["Studio 6", "agy-studio-6", ["agy-studio-6"]],
  ["Studio 7", "agy-studio-7", ["agy-studio-7"]],
  ["Studio 8", "agy-studio-8", ["agy-studio-8"]],
  ["Codex shared", "codex", ["codex-beast", "chief-beast", "reviewer-beast"]],
  ["Claude Code shared", "claude", ["claude-beast", "claude-code", "claude-light", "claude-cio"]],
  ["Codex Mac", "codex-mac", ["codex-mac"]],
  ["Antigravity Mac", "antigravity-mac", ["antigravity-mac"]],
  ["Via retrieval", "via-retrieval-beast", ["via-retrieval-beast"]],
  ["Grok", "grok", ["grok-beast"]],
] as const;

export function quotaRows(overview: Overview) {
  const ids = new Set<string>(overview.board_workers);
  for (const worker of valueOf(overview.workers) ?? []) {
    if (worker.role !== "runtime" && worker.instance) ids.add(worker.instance);
  }
  ids.delete("stealth-beast"); // Ignore residual presence until its last heartbeat expires.
  const meters = groups.flatMap(([title, key, names]) => {
    const members = names.filter(name => ids.has(name) || (name === key && overview.quotas?.[key]));
    members.forEach(name => ids.delete(name));
    return members.length ? [{ title, key, members, q: overview.quotas?.[key] }] : [];
  });
  return { meters, others: [...ids].sort() };
}

function WorkerQuotas({ overview }: { overview: Overview | null }) {
  if (!overview) return null;
  const { meters, others } = quotaRows(overview);
  if (!meters.length && !others.length) return null;
  return <section className="card machine" aria-labelledby="quota-title">
    <h2 id="quota-title">Worker quotas</h2>
    <p>Local reset times &middot; Codex, Claude and Grok refresh every 15 minutes while Overture is running. Gemini updates from its terminal tabs. Shared workers use one allowance.</p>
    <ul className="machine-list">
      {meters.map(({ title, key, members, q }) => {
        if (key === "via-retrieval-beast") {
          return <li key={key} className="meter-row">
            <div><h3>{title}</h3><small>{key}</small>{q?.checked ? <small>Checked {localTime(q.checked)}</small> : null}</div>
              <div><small>Publisher permits</small>{q?.total != null ? (q.available + " of " + q.total + " ready") : "Unavailable"}</div>
              <div><small>Next release</small>{q?.next_permit ? localTime(q.next_permit) : q?.total != null ? "No cooldown" : "Unknown"}</div>
          </li>;
        }
        const now = Date.now() / 1000;
        const fresh = quotaFresh(q, now);
        const state = quotaState(q, now);
        return <li key={key} className="meter-row">
          <div><h3>{title}</h3><small>{members.join(", ")}</small>
            <div>{state}</div>
            {q?.checked ? <small>Checked {localTime(q.checked)}</small> : null}
          </div>
          {(["weekly", "five_hour"] as const).map(window => {
            const limit = q?.[window];
            const current = fresh && (!limit?.reset || limit.reset > now);
            return <div key={window}><small>{window === "weekly" ? "Weekly" : "Five hours"}</small>
              {limit ? <>
                <div><strong>{limit.remaining}% {current && !limit.reported ? "left" : "last reported"}</strong></div>
                {limit.reported || !current ? null : <meter aria-label={title + " " + window + " remaining"} min={0} max={100} value={limit.remaining} />}
                <small>{limit.reset ? (fresh && limit.reset > now ? "Resets " : "Reported reset ") + localTime(limit.reset) : "No reset reported"}</small>
              </> : <div>{q?.checked ? "No limit reported" : "Unavailable"}</div>}
            </div>;
          })}
        </li>;
      })}
      {others.map(id => <li key={id}><strong>{id}</strong> &middot; {overview.board_states?.[id] === "broken" ? "Worker needs attention. " :
        overview.board_states?.[id] === "out_of_quota" ? "Worker reported a quota limit. " : ""}
        {id === "opencode-beast" ? "Local model, no provider reset" : "No quota or reset supplied by this worker"}</li>)}
    </ul>
  </section>;
}

const taskLabels = { setup: "Set up sign-in task", repair: "Repair task settings", recover: "Start worker" };

function WorkerSetup({ id }: { id: string }) {
  const [plan, setPlan] = useState<WorkerTaskPlan | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function inspect(action?: WorkerTaskAction) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      setPlan(action ? await applyWorkerTask(id, action) : await readWorkerTask(id));
    } catch (error) {
      setPlan(null);
      setMessage(typeof error === "string" ? error : "Worker setup is unavailable.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return <div className="row">
    <button className="button" type="button" disabled={busy} onClick={() => void inspect()}>Check setup and recovery</button>
    {busy && <span role="status">Checking {id}…</span>}
    {message && <p role="status">{message}</p>}
    {plan && <>
      <p role="status">{plan.message}</p>
      {plan.actions.map(action => <button key={action} type="button" className="button" disabled={busy}
        onClick={() => void inspect(action)}>{taskLabels[action]}</button>)}
    </>}
  </div>;
}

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
              {worker.instance && overview?.board_states?.[worker.instance] === "out_of_quota" && <p>Worker reported a quota limit.</p>}
              {worker.instance && overview?.board_states?.[worker.instance] === "broken" && <p>Worker needs attention.</p>}
              {worker.instance && worker.role !== "runtime" && <WorkerSetup id={worker.instance} />}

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
      setOverview(next && mergeTerminalReadings(next));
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
      {overview?.dispatch && <LocalDispatch view={overview.dispatch} />}
      <WorkerQuotas overview={overview} />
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
