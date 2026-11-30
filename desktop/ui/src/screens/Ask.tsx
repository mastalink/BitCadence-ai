import { useRef, useState } from "react";
import type { AskClient, AskPlan, AskRequest } from "../core/ask";
import { toHash } from "../route";
import { GatewayFailure } from "../core/transport";
import { gatewayText } from "../transport/wire";

const EXAMPLES = [
  ["Summarize my week", "Look at what happened this week, then write a short summary"],
  ["Check my website daily", "Check my website, then tell me if anything looks wrong"],
];
const REPEATS = ["Every day at 9 AM", "Every weekday at 9 AM", "Every Friday at 9 AM"];

export function Ask({ client, onStarted }: { client: AskClient; onStarted: () => void }) {
  const [request, setRequest] = useState("");
  const [draft, setDraft] = useState<{ request: AskRequest; plan: AskPlan } | null>(null);
  const [result, setResult] = useState<{ repeat: string; repeatError: string } | null>(null);
  const [removeMode, setRemoveMode] = useState(false);
  const [repeatMode, setRepeatMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);

  async function run(action: () => Promise<void>, starting = false) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (caught) {
      const message = caught instanceof Error ? gatewayText(caught.message) : "Try again.";
      const uncertain = starting && (!(caught instanceof GatewayFailure)
        || ["unavailable", "invalid"].includes(caught.kind));
      setError(uncertain ? `${message} Check Jobs before trying again. Some work may already have started.` : message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function preview(next: AskRequest) {
    const plan = await client.draft(next);
    setDraft({ plan, request: next });
  }

  function changeRequest() {
    setDraft(null);
    setError("");
    setRemoveMode(false);
    setRepeatMode(false);
  }

  if (result) {
    return (
      <section className="card" aria-live="polite">
        <h2>Approved. Starting now.</h2>
        <p>{result.repeat ? `It will also repeat ${result.repeat.toLowerCase()}.` : "Your helpers have the plan."}</p>
        {result.repeatError && <p role="alert">{result.repeatError}</p>}
        <div className="row">
          <a className="button primary" href={toHash({ page: "now", jobId: null })}>Watch it on Now</a>
          <button className="button" onClick={() => { changeRequest(); setRequest(""); setResult(null); }}>
            Ask for something else
          </button>
        </div>
      </section>
    );
  }

  return (
    <>
      {error && <p role="alert">{error}</p>}
      {busy && <p className="note" role="status">Working…</p>}
      {!draft ? (
        <form className="card ask-request" onSubmit={(event) => {
          event.preventDefault();
          if (request.trim()) void run(async () => preview({
            request, role: await client.role(), remove: [], ask_at_end: false, repeat: "",
          }));
        }}>
          <label className="field">
            What should happen?
            <textarea required maxLength={2000} rows={4} disabled={busy} value={request}
              onChange={(event) => setRequest(event.target.value)} />
          </label>
          <div className="row">
            {EXAMPLES.map(([label, example]) => (
              <button key={label} className="button" type="button" disabled={busy} onClick={() => setRequest(example)}>
                {label}
              </button>
            ))}
          </div>
          <div className="row">
            <button className="button primary" disabled={busy || !request.trim()}>Draft a plan</button>
          </div>
        </form>
      ) : (
        <section className="card">
          <h2>Here’s the plan</h2>
          <ol className="list" aria-label="Plan steps">
            {draft.plan.steps.map((step) => (
              <li className="item ask-step" key={step.id}>
                <p>
                  {step.note && <span className="meta">{step.note}</span>}
                  <strong>{step.label}</strong>{step.gate && " (you decide)"}
                </p>
                {removeMode && draft.plan.steps.length > 1 && (
                  <button className="button" aria-label={`Remove this step: ${step.label}`} disabled={busy}
                    onClick={() => void run(() => preview({
                      ...draft.request, remove: [...draft.request.remove, step.id],
                    }))}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ol>
          {draft.plan.repeat && <p>Repeats {draft.plan.repeat.toLowerCase()}.</p>}
          <div className="row">
            <button className="button" aria-pressed={removeMode} disabled={busy || draft.plan.steps.length < 2}
              onClick={() => setRemoveMode(!removeMode)}>Remove a step</button>
            <button className="button" aria-pressed={draft.request.ask_at_end} disabled={busy}
              onClick={() => void run(() => preview({ ...draft.request, ask_at_end: !draft.request.ask_at_end }))}>
              Always ask me at the end
            </button>
            <button className="button" aria-expanded={repeatMode} disabled={busy}
              onClick={() => setRepeatMode(!repeatMode)}>Make it repeat</button>
          </div>
          {repeatMode && (
            <div className="row" role="group" aria-label="How often">
              {[...REPEATS, ...(draft.request.repeat ? [""] : [])].map((repeat) => (
                <button key={repeat} className="button" disabled={busy} aria-pressed={draft.request.repeat === repeat}
                  onClick={() => void run(async () => {
                    await preview({ ...draft.request, repeat });
                    setRepeatMode(false);
                  })}>
                  {repeat || "Don’t repeat"}
                </button>
              ))}
            </div>
          )}
          <div className="row">
            <button className="button primary" disabled={busy} onClick={() => void run(async () => {
              setResult(await client.start(draft.request));
              onStarted();
            }, true)}>Approve and start</button>
            <button className="button" disabled={busy} onClick={changeRequest}>Change my request</button>
          </div>
        </section>
      )}
    </>
  );
}
