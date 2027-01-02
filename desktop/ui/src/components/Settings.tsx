import { useEffect, useState, type ReactNode } from "react";
import * as native from "../native";
import { hasOpenShellChoice, type Prefs, type Theme, type Tone } from "../prefs";

type Props = {
  prefs: Prefs;
  onChange: (change: Partial<Prefs>) => void;
  /** Replaces the per-computer options, which only the desktop has. */
  connection?: ReactNode;
};

const THEMES: [Theme, string][] = [["system", "Match the system"], ["light", "Light"], ["dark", "Dark"]];
const TONES: [Tone, string, string][] = [
  ["plain", "Plain", "Everyday words."],
  ["expert", "Expert", "Technical terms and identifiers."],
];

export function Settings({ prefs, onChange, connection }: Props) {
  const available = !connection && native.desktop();
  const [system, setSystem] = useState<native.Integrations | null>(null);
  const [message, setMessage] = useState("");
  const [releaseMessage, setReleaseMessage] = useState("");

  useEffect(() => {
    if (!available) return;
    native.integrationStatus().then(setSystem, () => setMessage("Windows settings could not be read."));
  }, [available]);

  useEffect(() => {
    if (!available || prefs.openShellPanel || hasOpenShellChoice()) return;
    native.readOpenShellSnapshot().then(() => onChange({ openShellPanel: true }), () => undefined);
  }, [available, onChange, prefs.openShellPanel]);

  /** Windows is the source of truth: read it again after every change. */
  const apply = async (action: Promise<void>, failure: string) => {
    setMessage("");
    try {
      await action;
    } catch {
      setMessage(failure);
    }
    try {
      setSystem(await native.integrationStatus());
    } catch {
      setSystem(null);
    }
  };

  return (
    <>
      <fieldset>
        <legend>Theme</legend>
        {THEMES.map(([value, label]) => (
          <label className="choice" key={value}>
            <input type="radio" name="theme" checked={prefs.theme === value} onChange={() => onChange({ theme: value })} />
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Wording</legend>
        {TONES.map(([value, label, hint]) => (
          <label className="choice" key={value}>
            <input type="radio" name="tone" checked={prefs.tone === value} onChange={() => onChange({ tone: value })} />
            <span>{label}<small>{hint}</small></span>
          </label>
        ))}
      </fieldset>
      {connection ?? <fieldset disabled={!available}>
        <legend>This computer</legend>
        {!available && <p className="note">These options are available in the desktop app.</p>}
        <label className="choice">
          <input
            type="checkbox"
            checked={prefs.closeToTray}
            onChange={(event) => onChange({ closeToTray: event.target.checked })}
          />
          <span>Keep running in the tray when closed<small>Quit from the tray icon.</small></span>
        </label>
        <label className="choice">
          <input type="checkbox" checked={prefs.openShellPanel} onChange={(event) => onChange({ openShellPanel: event.target.checked })} />
          <span>Show OpenShell live status<small>Read the local JSON snapshot only. No commands or jobs are run.</small></span>
        </label>
        {available && prefs.openShellPanel && <OpenShellPanel />}
        {available && <div className="release-launch">
          <button type="button" className="button" onClick={() => void native.openReleaseMonitor().then(() => setReleaseMessage("Release monitor opened without activating this window."), () => setReleaseMessage("Release monitor could not be opened."))}>
            Open release monitor
          </button>
          <p className="note" role="status">{releaseMessage || "Opens a separate, read-only OpenShell release view."}</p>
        </div>}
        <label className="choice">
          <input
            type="checkbox"
            checked={system?.notifications ?? false}
            disabled={!system}
            onChange={(event) =>
              void apply(native.setNativeNotifications(event.target.checked), "Notifications could not be changed.")
            }
          />
          <span>Windows notifications<small>Shown when this window is not in front.</small></span>
        </label>
        <label className="choice">
          <input
            type="checkbox"
            checked={system?.links ?? false}
            disabled={!system}
            onChange={(event) => void apply(native.setLinkHandler(event.target.checked), "Links could not be changed.")}
          />
          <span>Open BitCadence links in this app<small>A link only shows a screen. It never approves anything.</small></span>
        </label>
        <button
          type="button"
          className="button"
          disabled={!system?.notifications}
          onClick={() => void apply(native.notify("test"), "The test notification could not be shown.")}
        >
          Send a test notification
        </button>
        <p className="note" role="status">{message}</p>
      </fieldset>}
    </>
  );
}

function OpenShellPanel() {
  const [snapshot, setSnapshot] = useState<native.OpenShellSnapshot | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let alive = true;
    const refresh = () => native.readOpenShellSnapshot().then((value) => { if (alive) { setSnapshot(value); setError(""); } }, () => { if (alive) setError("Waiting for the OpenShell snapshot."); });
    void refresh();
    const poll = setInterval(() => { setNow(Date.now()); void refresh(); }, 5000);
    return () => { alive = false; clearInterval(poll); };
  }, []);
  const timestamp = snapshot ? Date.parse(snapshot.updated_at) : NaN;
  const stale = !Number.isFinite(timestamp) || now - timestamp > 30_000 || timestamp > now + 30_000;
  const show = (value: unknown) => typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : value == null ? "—" : JSON.stringify(value);
  return <section className="card" aria-label="OpenShell live status">
    <h2>OpenShell</h2>
    {error ? <p role="status">{error}</p> : snapshot && <>
      <p role="status"><strong>{stale ? "Stale snapshot" : "Live snapshot"}</strong> · Updated {snapshot.updated_at}</p>
      <dl className="machine-facts">
        {(["sandbox", "policy", "foreman", "job", "status"] as const).map((key) => <div key={key}><dt>{key}</dt><dd>{show(snapshot[key])}</dd></div>)}
      </dl>
      <h3>Recent events</h3>
      {snapshot.events.length ? <ul>{snapshot.events.slice(-8).reverse().map((event, index) => <li key={`${index}-${event}`}>{event}</li>)}</ul> : <p>No events reported.</p>}
    </>}
    <p className="note">Read only · refreshed every 5 seconds · source: ~/.bitcadence/openshell.json</p>
  </section>;
}
