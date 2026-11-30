import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { connect } from "../core/terminal";
import * as native from "../native";
import { createTerminal } from "./xterm";

const POLL_MS = 5_000;

function TerminalCard({ leave }: { leave: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"open" | "ended" | "failed">("open");

  // Leaving this screen unmounts the card, which ends the herdr client. The herdr session keeps running.
  useEffect(() => {
    if (!host.current) return;
    setState("open");
    const view = createTerminal(host.current, leave);
    const { terminal } = view;
    const link = connect(
      native.terminal,
      {
        columns: () => Math.min(Math.max(terminal.cols, 1), 500),
        rows: () => Math.min(Math.max(terminal.rows, 1), 300),
        write: (data) => new Promise((done) => terminal.write(data, done)),
      },
      (failed) => setState(failed ? "failed" : "ended"),
    );
    const input = terminal.onData(link.send);
    const resized = terminal.onResize(link.resize);
    const observer = new ResizeObserver(() => view.fit());
    observer.observe(host.current);
    return () => {
      link.stop();
      observer.disconnect();
      input.dispose();
      resized.dispose();
      view.dispose();
    };
  }, [attempt, leave]);

  return (
    <section className="card cockpit" aria-labelledby="cockpit-terminal">
      <h2 id="cockpit-terminal">Terminal</h2>
      <p id="cockpit-keys">Keys go to herdr. Press Ctrl+Shift+M to move to the pane list.</p>
      <div ref={host} className="terminal-host" role="group" aria-labelledby="cockpit-terminal" aria-describedby="cockpit-keys" />
      {state !== "open" && (
        <div className="row">
          <p role="status">{state === "ended" ? "The terminal ended." : "The terminal could not start."}</p>
          <button type="button" className="button" onClick={() => setAttempt((old) => old + 1)}>Reconnect</button>
        </div>
      )}
    </section>
  );
}

function PanesCard({ revision, heading }: { revision: number; heading: React.RefObject<HTMLHeadingElement | null> }) {
  const [panes, setPanes] = useState<native.Panes | null | undefined>(undefined);
  const [selected, setSelected] = useState<native.Pane | null>(null);
  const [output, setOutput] = useState("");
  const wanted = useRef("");

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const next = await native.cockpitPanes().catch(() => null);
      if (!alive) return;
      setPanes(next);
      timer = setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [revision]);

  const read = async (pane: native.Pane) => {
    wanted.current = pane.id;
    setSelected(pane);
    setOutput("Reading…");
    const text = await native.readPane(pane.id).catch(() => null);
    // A slower answer for an earlier choice must not replace this one.
    if (wanted.current === pane.id) setOutput(text === null ? "This pane could not be read." : text || "No recent output.");
  };

  return (
    <section className="card machine" aria-labelledby="cockpit-panes">
      <h2 id="cockpit-panes" ref={heading} tabIndex={-1}>Panes</h2>
      {panes === undefined ? <p>Reading panes…</p> : !panes ? <p>The pane list is unavailable.</p>
        : !panes.server_running ? <p>The herdr session is not running yet.</p>
        : panes.panes.length === 0 ? <p>No panes are open.</p> : (
          <ul className="machine-list">
            {panes.panes.map((pane) => (
              <li key={pane.id} className="pane-row">
                <div>
                  <h3>{pane.label || pane.id}</h3>
                  <p>{[pane.workspace, pane.agent_status].filter(Boolean).join(" · ")}</p>
                </div>
                <button type="button" className="button" aria-label={`Read ${pane.label || pane.id}`}
                  onClick={() => void read(pane)}>
                  Read
                </button>
              </li>
            ))}
          </ul>
        )}
      {selected && (
        <>
          <h3>Recent output: {selected.label || selected.id}</h3>
          <pre className="pane-output" role="region" aria-label="Pane output" tabIndex={0}>{output}</pre>
        </>
      )}
    </section>
  );
}

function RunJobCard({ started }: { started: () => void }) {
  const [label, setLabel] = useState("");
  const [command, setCommand] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setFeedback("");
    try {
      const result = await native.runJob(label.trim(), command);
      if (result.outcome === "cancelled") setFeedback("Not started.");
      else {
        setFeedback("Job started in a new pane.");
        setLabel("");
        setCommand("");
        started();
      }
    } catch (error) {
      setFeedback(
        error === "label_taken" ? "A pane already has that name."
          : error === "invalid" ? "Use a short plain name and a one-line command."
            : "herdr did not start the job.",
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="card" aria-labelledby="cockpit-job">
      <h2 id="cockpit-job">Run a job</h2>
      <p>The command runs in its own pane. Windows asks you to confirm it first.</p>
      <form onSubmit={(event) => void submit(event)}>
        <div className="toolbar job-fields">
          <label className="field">Pane name
            <input required maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9 _.:\-]*" value={label}
              onChange={(event) => setLabel(event.target.value)} />
          </label>
          <label className="field">Command
            <input required maxLength={1024} spellCheck={false} autoComplete="off" value={command}
              onChange={(event) => setCommand(event.target.value)} />
          </label>
        </div>
        <div className="row">
          <button type="submit" className="button primary" disabled={pending}>Run job</button>
        </div>
      </form>
      {feedback && <p role="status">{feedback}</p>}
    </section>
  );
}

export default function Cockpit() {
  const panes = useRef<HTMLHeadingElement>(null);
  const [revision, setRevision] = useState(0);
  const leave = useCallback(() => panes.current?.focus(), []);
  return (
    <>
      <TerminalCard leave={leave} />
      <PanesCard revision={revision} heading={panes} />
      <RunJobCard started={() => setRevision((old) => old + 1)} />
    </>
  );
}
