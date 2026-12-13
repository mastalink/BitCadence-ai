import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

type Snapshot = { branch: string; files: [string, string][]; truncated: boolean };
const labels: Record<string,string> = { M: "Modified", A: "Added", D: "Deleted", T: "Type changed", U: "Conflict" };
function describe(code: string) {
  if (code === "??") return "Untracked";
  if (code.includes("U") || code === "AA" || code === "DD") return "Conflict";
  return [code[0] !== " " && "Staged · " + (labels[code[0]] || code[0]),
    code[1] !== " " && (labels[code[1]] || code[1])].filter(Boolean).join(" / ");
}

/** Mounted only while the user is inspecting a workspace. Never polls Git in the background. */
export function Changes({ id }: { id: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [generation, refresh] = useState(0);
  const [query, search] = useState("");
  useEffect(() => {
    let current = true;
    setError("");
    setSnapshot(undefined);
    invoke<Snapshot>("agent_changes", { id }).then(
      result => { if (current) setSnapshot(result); },
      failure => { if (current) setError(String(failure)); },
    );
    return () => { current = false; };
  }, [id, generation]);
  const filtered = snapshot?.files.filter(([, path]) => path.toLowerCase().includes(query.toLowerCase())) ?? [];
  return <section className="changes" aria-label="Project changes">
    <div className="desk-tools">
      <h2>Project changes</h2>
      <button disabled={!snapshot && !error} onClick={() => refresh(n => n + 1)}>Refresh changes</button>
    </div>
    {error ? <p role="alert">{error}</p> : !snapshot ? <p role="status">Reading Git status…</p> : <>
      <p className="revision"><code>{snapshot.branch}</code> · {snapshot.files.length}{snapshot.truncated ? "+" : ""} changed</p>
      {snapshot.truncated && <p className="note">Showing the first 200 entries.</p>}
      {snapshot.files.length ? <>
        <input type="search" aria-label="Filter changed files" placeholder="Filter by path" value={query} onChange={e => search(e.target.value)} />
        {filtered.length ? <ul tabIndex={0} aria-label="Changed paths">{filtered.map(([code, path], i) =>
          <li key={i}><code><bdi>{path.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "�")}</bdi></code><span>{describe(code)}</span></li>
        )}</ul> : <p role="status">No matching paths.</p>}
      </> : <p role="status">Working tree clean.</p>}
      <p className="note">Snapshot of the whole project, including changes made outside this session. Submodules are excluded.</p>
    </>}
  </section>;
}
