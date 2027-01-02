import { useEffect, useState } from "react";
import * as native from "../native";
import "./release-monitor.css";

const ROLES = ["Foreman", "Builder", "Reviewer", "Delivery"];
export function ReleaseMonitor() {
  const [snapshot, setSnapshot] = useState<native.OpenShellRelease | null>(null);
  const [message, setMessage] = useState("Reading the release snapshot…");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let alive = true;
    const refresh = () => native.readOpenShellRelease().then((value) => {
      if (alive) { setSnapshot(value); setMessage(""); }
    }, () => { if (alive) setMessage("Release snapshot unavailable · waiting for ~/.bitcadence/openshell.json"); });
    void refresh();
    const timer = setInterval(() => { setNow(Date.now()); void refresh(); }, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  const updated = snapshot ? Date.parse(snapshot.updated_at) : NaN;
  const stale = !Number.isFinite(updated) || now - updated > 45_000 || updated > now + 30_000;
  const byRole = new Map((snapshot?.profiles ?? []).map((profile) => [profile.role, profile]));
  return <main className="release-monitor" aria-label="OpenShell release monitor">
    <header className="release-header">
      <div><p className="release-kicker">BITCADENCE · OPENSHELL</p><h1>Release monitor</h1><p className="release-subtitle">Execution profiles · read only</p></div>
      <div className="release-mark" data-stale={stale}><span className="release-mark-dot" /> {stale ? "STALE SNAPSHOT" : "SNAPSHOT VIEW"}</div>
    </header>
    {snapshot ? <>
      <section className="release-meta" aria-label="Release details">
        <div><span>RELEASE</span><strong>{snapshot.id}</strong></div>
        <div><span>ARTIFACT</span><strong>{snapshot.artifact}</strong></div>
        <div className="release-hash"><span>SHA-256</span><code>{snapshot.sha256}</code></div>
      </section>
      <section className="release-profiles" aria-label="Execution profiles">
        {ROLES.map((role, index) => {
          const profile = byRole.get(role);
          return <article className="release-profile" key={role} data-state={stale ? "stale" : profile?.status?.toLowerCase()}>
            <div className="release-profile-top"><span className="release-index">0{index + 1}</span><span className="release-state"><i />{profile?.status ?? "unknown"}</span></div>
            <h2>{role}</h2>
            <p className="release-detail">{profile?.detail ?? "No profile detail reported."}</p>
            <dl><div><dt>SANDBOX</dt><dd>{profile?.sandbox ?? "—"}</dd></div><div><dt>POLICY</dt><dd>{profile?.policy ?? "—"}</dd></div></dl>
          </article>;
        })}
      </section>
      <section className="release-events"><div className="release-events-heading"><h2>Recent events</h2><span>LAST {snapshot.events.length} ENTRIES</span></div>
        {snapshot.events.length ? <ol>{snapshot.events.slice().reverse().map((event, index) => <li key={`${index}-${event}`}><span className="event-index">{String(index + 1).padStart(2, "0")}</span>{event}</li>)}</ol> : <p>No release events reported.</p>}
      </section>
      <footer><span>LOCAL SNAPSHOT · REFRESHED EVERY 5 SECONDS</span><span>NO COMMANDS OR JOBS ARE RUN</span></footer>
    </> : <section className="release-empty" role="status"><span className="release-empty-mark">R</span><h2>Waiting for release data</h2><p>{message}</p><small>The monitor reads only the release fields in ~/.bitcadence/openshell.json.</small></section>}
  </main>;
}
