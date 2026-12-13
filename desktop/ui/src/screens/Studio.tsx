import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { chunks } from "../core/terminal";
import { createTerminal } from "./xterm";
import { Changes } from "./Changes";
import "./studio.css";

type Session = { id: string; profile: string; folder: string; ended: boolean };
type Frame = { bytes: number[]; cursor: number; lost: boolean; ended: boolean };
type Profile = [string, boolean];
type Layout = { recent: string[]; tabs: string[]; names: Record<string, string>; split: string; active: string };
const profileCopy: Record<string, string> = {
  Codex: "Plan, edit and test code",
  Claude: "Explore a codebase and review changes",
  PowerShell: "Run local tools and scripts",
};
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
  const reconnect = useRef<HTMLButtonElement>(null);
  const exit = useRef<HTMLButtonElement>(null);
  const send = useRef<(data: string) => void>(() => {});
  const restoreFocus = useRef(false);
  const [attempt, retry] = useState(0);
  const [state, setState] = useState("Connecting");
  const [trimmed, setTrimmed] = useState(false);
  useEffect(() => {
    const el = host.current!;
    const view = createTerminal(el, () => (reconnect.current ?? exit.current)?.focus());
    const term = view.terminal;
    let alive = true, cursor = 0, stopped = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let queue = Promise.resolve();
    // Replaying old cursor queries must not inject terminal responses into the current prompt.
    const cursorKey = "bitcadence.replay." + id;
    let replayUntil = 0;
    try { replayUntil = Number(localStorage.getItem(cursorKey)) || 0; } catch { /* private storage */ }
    let replaying = replayUntil > 0;
    term.options.disableStdin = replaying || session.ended;
    const fail = () => {
      if (!alive || stopped) return;
      stopped = true;
      term.options.disableStdin = true;
      setState("Disconnected");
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
    if (restoreFocus.current) { restoreFocus.current = false; term.focus(); }
    resize();
    void (async () => {
      while (alive && !stopped) {
        // Native reads normally return within 900 ms. A late reply belongs
        // only to this attempt and must never resume input after a timeout.
        watchdog = setTimeout(fail, 10000);
        const frame = await invoke<Frame>("agent_read", { id, cursor });
        clearTimeout(watchdog);
        if (!alive || stopped) return;
        if (frame.lost) { term.reset(); setTrimmed(true); }
        if (frame.bytes.length) await new Promise<void>(done => term.write(new Uint8Array(frame.bytes), done));
        if (!alive || stopped) return;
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
      clearTimeout(watchdog);
      observer.disconnect();
      resized.dispose();
      input.dispose();
      view.dispose();
    };
  }, [id, attempt, session.ended]);
  return <section className="desk-pane" aria-label={name}>
    <div className="desk-tools">
      <strong>{name}</strong>
      <span className="pane-state" data-state={state} role="status">{state}</span>
      {state === "Disconnected" && <button ref={reconnect} onClick={() => { restoreFocus.current = true; retry(n => n + 1); }}>Reconnect</button>}
      {!session.ended && <>
        <button disabled={state !== "Connected"} title="Send Ctrl+C" onClick={() => send.current("\x03")}>Interrupt</button>
        <button onClick={stop}>Stop</button>
      </>}
      <button ref={exit} onClick={detach} title="Close this view and leave the process alone">Detach</button>
    </div>
    <div ref={host} className="terminal-host" role="group" aria-label={name + " terminal"} />
    {state === "Disconnected" && <p role="alert">Input paused. Reconnect to check the last output before repeating a command.</p>}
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
  const [loaded, setLoaded] = useState(false);
  const [inspect, setInspect] = useState(false);
  const [expanded, expand] = useState(false);
  const [forgotten, setForgotten] = useState(false);
  const starting = useRef(false);
  const revision = useRef(0);
  const target = useRef("");
  const [saveFailed, setSaveFailed] = useState(false);
  const { tabs, names, recent, active, split } = layout;
  const folder = recent[0] || "";
  const update = (patch: Partial<Layout>) => setLayout(old => ({ ...old, ...patch }));
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(layout)); } catch { setSaveFailed(true); }
  }, [layout]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function sync() {
      const before = revision.current;
      try {
        const list = await invoke<Session[]>("agent_sessions");
        if (!alive) return;
        // A query that began before a launch must never replace the launch response.
        if (!starting.current && before === revision.current) {
          setUnavailable("");
          setSessions(list);
          setLoaded(true);
        }
      } catch (e) { if (alive && before === revision.current) setUnavailable(String(e)); }
      if (alive) timer = setTimeout(sync, 4000);
    }
    void sync();
    invoke<Profile[]>("agent_profiles").then(result => { if (alive) setProfiles(result); })
      .catch(e => { if (alive) setError(String(e)); });
    return () => { alive = false; clearTimeout(timer); };
  }, [refresh]);
  useEffect(() => {
    if (!loaded || unavailable || busy) return;
    const live = new Set(sessions.map(s => s.id));
    const stale = tabs.filter(id => !live.has(id));
    if (stale.length) setForgotten(true);
    if (!stale.length && Object.keys(names).every(id => live.has(id))) return;
    try {
      for (const id of [...stale, ...Object.keys(names).filter(id => !live.has(id))]) localStorage.removeItem("bitcadence.replay." + id);
    } catch { /* Storage can be disabled. */ }
    setLayout(old => ({ ...old, tabs: old.tabs.filter(id => live.has(id)),
      names: Object.fromEntries(Object.entries(old.names).filter(([id]) => live.has(id))),
      active: live.has(old.active) ? old.active : "", split: live.has(old.split) ? old.split : "" }));
  }, [sessions, loaded, unavailable, busy, tabs, names]);
  const name = (s: Session) => names[s.id] || s.profile + " · " + s.id.slice(0, 4);
  const find = (id: string) => sessions.find(s => s.id === id);
  const open = tabs.map(find).filter((s): s is Session => !!s && s.folder === folder);
  const current = open.find(s => s.id === active) || open[0];
  const other = open.filter(s => s !== current);
  const second = other.find(s => s.id === split);
  const recentWith = (path: string) => [path, ...recent.filter(p => p !== path)].slice(0, 6);
  const desk = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!current || catalog) { expand(false); setInspect(false); return; }
    if (target.current !== current.id) return;
    target.current = "";
    desk.current?.querySelector<HTMLTextAreaElement>(".terminal-host textarea")?.focus();
  }, [current?.id, catalog, layout]);
  const focus = (s: Session) => {
    target.current = s.id;
    update({ recent: recentWith(s.folder), active: s.id,
      tabs: [...new Set([...tabs.filter(id => find(id)), s.id])],
      split: s.id === split ? current?.id || "" : second?.id || "" });
    setLaunch(false);
    setRename("");
    if (catalog) location.hash = "#/workspaces";
  };
  const perform = async (work: () => Promise<void>) => {
    if (starting.current) return;
    starting.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    try { await work(); } catch (e) { setError(String(e)); }
    finally { starting.current = false; setBusy(false); reload(n => n + 1); }
  };
  const choose = () => perform(async () => {
    const path = await invoke<string | null>("agent_folder");
    if (path) { update({ recent: recentWith(path), split: "", active: "" }); setLaunch(true); }
  });
  const start = (profile: string) => perform(async () => {
    const path = folder || await invoke<string | null>("agent_folder");
    if (!path) return;
    const request = { id: crypto.randomUUID(), profile, folder: path };
    // A lost acknowledgement can mean the process already exists. Never retry the launch blindly.
    const session = await invoke<Session | null>("agent_start", request).catch(async failure => {
      const list = await invoke<Session[]>("agent_sessions").catch(() => []);
      const recovered = list.find(s => s.id === request.id && s.folder === path && s.profile === profile);
      if (!recovered) throw failure;
      return recovered;
    });
    if (session) { setSessions(list => [...list.filter(s => s.id !== session.id), session]); focus(session); }
  });
  const swap = (direction: number) => {
    const ordered = tabs.slice();
    const i = ordered.indexOf(current.id), j = ordered.indexOf(open[open.indexOf(current) + direction].id);
    [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    update({ tabs: ordered });
  };
  const help = useRef<HTMLDialogElement>(null);
  const focusLauncher = () => {
    const button = desk.current?.querySelector<HTMLButtonElement>(".profile-grid button:enabled") ??
      desk.current?.querySelector<HTMLButtonElement>(".launcher button");
    button?.focus();
  };
  const pendingLauncher = useRef(false);
  useEffect(() => {
    if (launch && !expanded && pendingLauncher.current && (loaded || unavailable)) {
      pendingLauncher.current = false;
      focusLauncher();
    }
  }, [launch, expanded, loaded, unavailable]);
  useEffect(() => {
    // Capture before xterm and WebView accelerators. Never override text
    // selection in form controls, AltGr, IME composition or another dialog.
    function navigate(e: KeyboardEvent) {
      const root = desk.current;
      if (!root || !e.ctrlKey || !e.shiftKey || e.metaKey || e.altKey || e.isComposing ||
          e.defaultPrevented || document.querySelector("dialog[open], [aria-modal=true]")) return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest("input, select, textarea, [contenteditable]") && !el.closest(".terminal-host")) return;
      const code = e.code;
      let run: (() => void) | undefined;
      if (code === "KeyK") run = () => help.current?.showModal();
      if (code === "Space") run = () => {
        if (!expanded && root.querySelector(".launcher")) return focusLauncher();
        pendingLauncher.current = true;
        expand(false);
        setLaunch(true);
      };
      if (current && !catalog) {
        const panes = root.querySelectorAll<HTMLElement>(".desk-pane");
        const pane = el?.closest(".desk-pane") ?? panes[0];
        const enter = (item: Element) => {
          item.querySelector<HTMLElement>(".terminal-host textarea")?.focus();
          if (panes.length > 1 && panes[0].offsetTop !== panes[1].offsetTop) {
            item.scrollIntoView({ block: "center" });
          }
        };
        if (code === "KeyF") run = () => { expand(!expanded); enter(pane); };
        if (code === "KeyM" && !el?.closest(".terminal-host")) run = () => enter(pane);
        if (second && /^Arrow(Left|Right|Up|Down)$/.test(code)) {
          run = () => enter(panes[Number(code === "ArrowRight" || code === "ArrowDown")]);
        }
        if (/^Digit[1-9]$/.test(code)) {
          const session = open[Number(code.slice(-1)) - 1];
          if (session) run = () => focus(session);
        }
      }
      if (!run) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) run();
    }
    window.addEventListener("keydown", navigate, true);
    return () => window.removeEventListener("keydown", navigate, true);
  });
  const available = profiles.filter(([, ready]) => ready).length;
  const hidden = sessions.filter(s => catalog || !open.includes(s));
  return <div ref={desk} className="desk" data-expanded={expanded && !!current && !catalog}>
    <dialog className="shortcut-guide" ref={help} aria-labelledby="shortcut-title">
      <div className="desk-tools"><h2 id="shortcut-title">Workspace shortcuts</h2>
        <button onClick={() => help.current?.close()}>Close</button></div>
      <p>Hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> and press</p>
      <dl>{[
        ["Space", "Open agent launcher"], ["1–9", "Select session by tab order"],
        ["← / →", "Focus left or right pane"], ["↑ / ↓", "Focus upper or lower pane"],
        ["F", "Toggle focus mode"], ["M", "Switch between terminal and controls"],
        ["K", "Show this guide"],
      ].map(([keys, description]) => <div key={keys}><dt><kbd>{keys}</kbd></dt><dd>{description}</dd></div>)}</dl>
      <p className="note">Esc closes this guide. In a terminal, Ctrl+C interrupts the running command.</p>
    </dialog>
    {saveFailed && <p role="alert">Windows couldn’t save this layout. You can find running sessions under Agents.</p>}
    {forgotten && <p role="status">A previous session is no longer available. Launching an agent starts a new process. <button onClick={() => setForgotten(false)}>Dismiss</button></p>}
    <section className="desk-project">
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18"/></svg>
      <div><h2>{folder ? basename(folder) : "Choose a project"}</h2>
        <p>{folder || "Start with a local folder. You can change projects at any time."}</p></div>
      <button className={folder ? "" : "start"} disabled={busy} onClick={choose}>Open folder</button>
      {(!current || catalog) && <button onClick={() => help.current?.showModal()}>Shortcuts</button>}
      {current && !catalog && <button className="start" onClick={() => setLaunch(!launch)}>{launch ? "Hide launcher" : "+ New agent"}</button>}
    </section>
    {recent.length > 1 && <details className="recent-projects">
      <summary>Recent projects ({recent.length - 1})</summary>
      {recent.slice(1).map(path => <div className="desk-tools" key={path}>
        <button onClick={() => { update({ recent: recentWith(path), active: "", split: "" }); setLaunch(false); }}>{basename(path)}</button>
        <code>{path}</code>
        <button aria-label={"Forget " + path} onClick={() => update({ recent: recent.filter(item => item !== path) })}>Forget</button>
      </div>)}
    </details>}
    {(error || unavailable) && <p role="alert">{error || unavailable} <button onClick={() => { setError(""); reload(n => n + 1); }}>Retry</button></p>}
    {busy && <p role="status">Waiting for Windows…</p>}
    {!loaded && !unavailable && <p role="status">Checking for running sessions…</p>}
    {(loaded || unavailable) && (!current || catalog || launch) && <section className="launcher">
      <div className="desk-tools"><h2>Start an agent</h2><span>{available} available</span>
        <button onClick={() => reload(n => n + 1)}>Check again</button></div>
      <div className="profile-grid">{profiles.map(([profile, ready]) =>
        <button key={profile} aria-describedby={"description-" + profile} disabled={!ready || busy || !!unavailable} onClick={() => start(profile)}>
          <span data-profile={profile} className="profile-icon" aria-hidden="true">{profile === "PowerShell" ? ">_" : profile === "Claude" ? "✳" : "◇"}</span>
          <strong>{profile}</strong>
          <small id={"description-" + profile} aria-hidden="true">{profileCopy[profile]}</small>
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
        <button title="Ctrl+Shift+K" onClick={() => help.current?.showModal()}>Shortcuts</button>
        <button aria-expanded={inspect} onClick={() => setInspect(!inspect)}>Changes</button>
        <button aria-pressed={expanded} onClick={() => expand(!expanded)}>{expanded ? "Exit focus" : "Focus mode"}</button>
        <button onClick={() => setRename(current.id)}>Rename</button>
        {other.length > 0 && <>
          <button aria-label="Move tab left" disabled={current === open[0]} onClick={() => swap(-1)}>←</button>
          <button aria-label="Move tab right" disabled={current === open.at(-1)} onClick={() => swap(1)}>→</button>
        </>}
      </div>
      {inspect && <Changes key={current.id} id={current.id} />}
      {rename === current.id && <form className="desk-tools" onSubmit={e => {
        e.preventDefault();
        const label = String(new FormData(e.currentTarget).get("label")).trim();
        if (label) update({ names: { ...names, [current.id]: label } });
        setRename("");
      }}><input aria-label="Session name" name="label" defaultValue={name(current)} maxLength={35} required autoFocus onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); focus(current); } }} />
        <button>Save</button><button type="button" onClick={() => setRename("")}>Cancel</button></form>}
      <div className="desk-panes">{[current, second].map(s => s && <Pane key={s.id} session={s} name={name(s)}
        detach={() => update({ tabs: tabs.filter(id => id !== s.id), active: s === current ? second?.id || other[0]?.id || "" : current.id, split: "" })}
        stop={() => perform(() => invoke("agent_stop", { id: s.id }))} />)}</div>
      <p className="note"><kbd>Ctrl Shift M</kbd> switches between the terminal and controls. Ctrl+Shift+K shows shortcuts. Interrupt sends Ctrl+C. Detach keeps the agent running.</p>
    </>}
    {loaded && !unavailable && (catalog || !current || hidden.length > 0) && <section className="desk-list">
      <div className="desk-tools"><h2>{catalog ? "All sessions" : "Other sessions"}</h2>
        <span>{sessions.filter(s => !s.ended).length} running</span></div>
      {!hidden.length && <p className="note">{current ? "All sessions are open in this project." : "Sessions appear here after launch. Closing BitCadence leaves them running until you stop them or sign out."}</p>}
      {hidden.map(s => <div className="desk-tools session-row" key={s.id}>
        <strong>{name(s)}</strong><span>{s.ended ? "Ended" : "Running"}</span><code>{s.folder}</code>
        <button onClick={() => focus(s)}>{s.ended ? "Read output" : "Open session"}</button>
      </div>)}
    </section>}
  </div>;
}
