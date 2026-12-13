import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { chunks } from "../core/terminal";
import { createTerminal } from "./xterm";
import "./studio.css";

type Session = { id: string; profile: string; folder: string; ended: boolean };
type Frame = { bytes: number[]; cursor: number; lost: boolean; ended: boolean };
type Profile = [string, boolean];
type Layout = { recent: string[]; tabs: string[]; names: Record<string, string>; split: string; active: string };
const key = "bitcadence.studio.v1";
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
function restore(): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    const strings = (items: unknown) => Array.isArray(items) && items.every(item => typeof item === "string");
    if (saved && strings(saved.recent) && strings(saved.tabs) && saved.names &&
        Object.values(saved.names).every(item => typeof item === "string") &&
        typeof saved.active === "string" && typeof saved.split === "string") return saved;
  } catch { /* A private window can refuse storage. */ }
  return { recent: [], tabs: [], names: {}, split: "", active: "" };
}

function Pane({ session, name, detach, stop }: {
  session: Session; name: string; detach: () => void; stop: () => void;
}) {
  const { id } = session;
  const host = useRef<HTMLDivElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  const send = useRef<(data: string) => void>(() => {});
  const [attempt, retry] = useState(0);
  const [state, setState] = useState("Connecting");
  const [trimmed, setTrimmed] = useState(false);
  useEffect(() => {
    const el = host.current!;
    const view = createTerminal(el, () => exit.current?.focus());
    const term = view.terminal;
    let alive = true, cursor = 0, stopped = false;
    let queue = Promise.resolve();
    // Replaying old cursor queries must not inject terminal responses into the current prompt.
    const cursorKey = "bitcadence.replay." + id;
    let replayUntil = 0;
    try { replayUntil = Number(localStorage.getItem(cursorKey)) || 0; } catch { /* private storage */ }
    let replaying = replayUntil > 0;
    term.options.disableStdin = replaying || session.ended;
    const fail = () => {
      stopped = true;
      if (alive) setState("Disconnected");
    };
    const resize = () => {
      if (!alive || stopped || session.ended) return;
      void invoke("agent_resize", { id, columns: Math.min(500, term.cols), rows: Math.min(300, term.rows) }).catch(fail);
    };
    const observer = new ResizeObserver(() => view.fit());
    observer.observe(el);
    const resized = term.onResize(resize);
    const input = term.onData((text) => {
      if (replaying) return;
      if (!alive || stopped || session.ended) return;
      for (const data of chunks(text)) {
        queue = queue.then(async () => {
          if (alive && !stopped) await invoke("agent_write", { id, data });
        }).catch(fail);
      }
    });
    send.current = text => term.input(text);
    setState(replaying ? "Restoring" : "Connecting");
    resize();
    void (async () => {
      while (alive && !stopped) {
        const frame = await invoke<Frame>("agent_read", { id, cursor });
        if (!alive || stopped) return;
        if (frame.lost) { term.reset(); setTrimmed(true); }
        if (frame.bytes.length) await new Promise<void>(done => term.write(new Uint8Array(frame.bytes), done));
        cursor = frame.cursor;
        replaying = cursor < replayUntil;
        term.options.disableStdin = replaying || frame.ended || session.ended;
        if (!replaying && frame.bytes.length) {
          try { localStorage.setItem(cursorKey, String(cursor)); } catch { /* private storage */ }
        }
        if (!alive || stopped) return;
        setState(frame.ended ? "Ended" : replaying ? "Restoring" : "Connected");
        if (frame.ended) { stopped = true; return; }
      }
    })().catch(fail);
    return () => {
      alive = false;
      observer.disconnect();
      resized.dispose();
      input.dispose();
      view.dispose();
    };
  }, [id, attempt, session.ended]);
  return <section className="desk-pane" aria-label={name}>
    <div className="desk-tools">
      <strong>{name}</strong>
      <span role="status">{state}</span>
      {state === "Disconnected" && <button onClick={() => retry(n => n + 1)}>Reconnect</button>}
      {!session.ended && <>
        <button disabled={state !== "Connected"} title="Send Ctrl+C" onClick={() => send.current("\x03")}>Interrupt</button>
        <button onClick={stop}>Stop</button>
      </>}
      <button ref={exit} onClick={detach} title="Close this view and leave the process alone">Detach</button>
    </div>
    <div ref={host} className="terminal-host" role="group" aria-label={name + " terminal"} />
    {trimmed && <p className="note">Earlier output fell outside the replay buffer.</p>}
  </section>;
}

export default function Studio({ catalog }: { catalog: boolean }) {
  const [layout, setLayout] = useState(restore);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState("");
  const [refresh, reload] = useState(0);
  const [rename, setRename] = useState("");
  const [launch, setLaunch] = useState(false);
  const { tabs, names, recent, active, split } = layout;
  const folder = recent[0] || "";
  const update = (patch: Partial<Layout>) => setLayout(old => ({ ...old, ...patch }));
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(layout)); } catch { /* Session-only layout. */ }
  }, [layout]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function sync() {
      try {
        const list = await invoke<Session[]>("agent_sessions");
        if (!alive) return;
        setUnavailable("");
        setSessions(list);
      } catch (e) { if (alive) setUnavailable(String(e)); }
      if (alive) timer = setTimeout(sync, 4000);
    }
    void sync();
    invoke<Profile[]>("agent_profiles").then(result => { if (alive) setProfiles(result); })
      .catch(e => { if (alive) setError(String(e)); });
    return () => { alive = false; clearTimeout(timer); };
  }, [refresh]);
  const name = (s: Session) => names[s.id] || s.profile + " · " + s.id.slice(0, 4);
  const find = (id: string) => sessions.find(s => s.id === id);
  const open = tabs.map(find).filter((s): s is Session => !!s && s.folder === folder);
  const current = open.find(s => s.id === active) || open[0];
  const other = open.filter(s => s !== current);
  const second = other.find(s => s.id === split);
  const recentWith = (path: string) => [path, ...recent.filter(p => p !== path)].slice(0, 6);
  const focus = (s: Session) => {
    update({ recent: recentWith(s.folder), active: s.id,
      tabs: [...new Set([...tabs.filter(id => find(id)), s.id])],
      split: s.id === split ? current?.id || "" : second?.id || "" });
    setLaunch(false);
    setRename("");
    if (catalog) location.hash = "#/workspaces";
  };
  const perform = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await work(); } catch (e) { setError(String(e)); }
    finally { setBusy(false); reload(n => n + 1); }
  };
  const choose = () => perform(async () => {
    const path = await invoke<string | null>("agent_folder");
    if (path) { update({ recent: recentWith(path), split: "", active: "" }); setLaunch(true); }
  });
  const start = (profile: string) => perform(async () => {
    const path = folder || await invoke<string | null>("agent_folder");
    if (!path) return;
    const request = { id: crypto.randomUUID(), profile, folder: path };
    const session = await invoke<Session | null>("agent_start", request);
    if (session) { setSessions(list => [...list.filter(s => s.id !== session.id), session]); focus(session); }
  });
  const swap = (direction: number) => {
    const ordered = tabs.slice();
    const i = ordered.indexOf(current.id), j = ordered.indexOf(open[open.indexOf(current) + direction].id);
    [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    update({ tabs: ordered });
  };
  const available = profiles.filter(([, ready]) => ready).length;
  const hidden = sessions.filter(s => catalog || !open.includes(s));
  const missing = tabs.filter(id => !find(id));
  return <div className="desk">
    <section className="desk-project">
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18"/></svg>
      <div><h2>{folder ? basename(folder) : "Choose a project"}</h2>
        <p>{folder || "Start with a local folder. You can change projects at any time."}</p></div>
      <button className={folder ? "" : "start"} disabled={busy} onClick={choose}>Open folder</button>
      {current && !catalog && <button className="start" onClick={() => setLaunch(!launch)}>{launch ? "Hide launcher" : "+ New agent"}</button>}
    </section>
    {recent.length > 1 && <div className="desk-tools">Recent
      {recent.slice(1).map(path => <button key={path} title={path} onClick={() => update({ recent: recentWith(path), active: "", split: "" })}>{basename(path)}</button>)}
    </div>}
    {(error || unavailable) && <p role="alert">{error || unavailable} <button onClick={() => { setError(""); reload(n => n + 1); }}>Retry</button></p>}
    {busy && <p role="status">Waiting for Windows…</p>}
    {(!current || catalog || launch) && <section className="launcher">
      <div className="desk-tools"><h2>Start an agent</h2><span>{available} available</span>
        <button onClick={() => reload(n => n + 1)}>Check again</button></div>
      <div className="profile-grid">{profiles.map(([profile, ready]) =>
        <button key={profile} disabled={!ready || busy || !!unavailable} onClick={() => start(profile)}>
          <span className="profile-icon" aria-hidden="true">{profile === "PowerShell" ? ">_" : profile === "Claude" ? "✳" : "◇"}</span>
          <strong>{profile}</strong>
          <span>{ready ? (folder ? "Launch →" : "Select folder →") : "Not detected"}</span>
        </button>)}</div>
      {available < profiles.length && <p className="note">Missing an agent? Install its Windows CLI and restart BitCadence so it can find the executable on PATH.</p>}
    </section>}
    {!catalog && current && <>
      <div className="desk-tools tabstrip" role="group" aria-label="Session tabs">
        {open.map(s => <button key={s.id} aria-pressed={s === current} onClick={() => focus(s)}>{name(s)}{s.ended ? " · Ended" : ""}</button>)}
        {other.length > 0 && <select aria-label="Split with" value={second?.id || ""} onChange={e => update({ split: e.target.value })}>
          <option value="">Single pane</option>{other.map(s => <option key={s.id} value={s.id}>Split with {name(s)}</option>)}
        </select>}
        <button onClick={() => setRename(current.id)}>Rename</button>
        {other.length > 0 && <>
          <button aria-label="Move tab left" disabled={current === open[0]} onClick={() => swap(-1)}>←</button>
          <button aria-label="Move tab right" disabled={current === open.at(-1)} onClick={() => swap(1)}>→</button>
        </>}
      </div>
      {rename === current.id && <form className="desk-tools" onSubmit={e => {
        e.preventDefault();
        const label = String(new FormData(e.currentTarget).get("label")).trim();
        if (label) update({ names: { ...names, [current.id]: label } });
        setRename("");
      }}><input aria-label="Session name" name="label" defaultValue={name(current)} maxLength={35} required autoFocus />
        <button>Save</button><button type="button" onClick={() => setRename("")}>Cancel</button></form>}
      <div className="desk-panes">{[current, second].map(s => s && <Pane key={s.id} session={s} name={name(s)}
        detach={() => update({ tabs: tabs.filter(id => id !== s.id), active: s === current ? second?.id || other[0]?.id || "" : current.id, split: "" })}
        stop={() => perform(() => invoke("agent_stop", { id: s.id }))} />)}</div>
      <p className="note"><kbd>Ctrl Shift M</kbd> moves focus out of the terminal. Interrupt sends Ctrl+C. Detach keeps the agent running.</p>
    </>}
    <section className="desk-list">
      <div className="desk-tools"><h2>{catalog ? "All sessions" : "Other sessions"}</h2>
        <span>{sessions.filter(s => !s.ended).length} running</span></div>
      {!hidden.length && <p className="note">{current ? "All sessions are open in this project." : "Sessions appear here after launch. Closing BitCadence leaves them running until you stop them or sign out."}</p>}
      {hidden.map(s => <div className="desk-tools session-row" key={s.id}>
        <strong>{name(s)}</strong><span>{s.ended ? "Ended" : "Running"}</span><code>{s.folder}</code>
        <button onClick={() => focus(s)}>{s.ended ? "Read output" : "Open session"}</button>
      </div>)}
      {!!missing.length && !unavailable && sessions.length === 0 && <p className="note">Previous sessions are no longer on this host. Starting an agent creates a new process.</p>}
    </section>
  </div>;
}
