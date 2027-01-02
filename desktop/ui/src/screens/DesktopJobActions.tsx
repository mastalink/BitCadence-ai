import { useEffect, useRef, useState, type FormEvent } from "react";
import type { JobAction, JobTarget, Transport } from "../core/transport";
import type { Job } from "../core/types";
import { jobHash, type ScreenProps } from "./shared";

type Props = { board: ScreenProps["board"]; transport: Transport; job?: Job };

export function DesktopJobForm({ board, transport, job }: Props) {
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const createAttempt = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => {
    let active = true;
    const read = async () => {
      try {
        const available = await transport.operatorReady?.();
        if (active) setReady(Boolean(available));
      } catch {
        if (active) setReady(false);
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), 15000);
    return () => { active = false; window.clearInterval(timer); };
  }, [transport]);

  const approval = job?.status === "needs_approval";
  const retry = job?.status === "failed" || job?.status === "rejected" || job?.status === "halted";
  const reassign = job?.status === "failed" || job?.status === "rejected" || job?.status === "cancelled";
  if (job && !approval && !retry && !reassign) return null;

  const send = async (action: JobAction) => {
    if (pending.current || !transport.desktopAction) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const receipt = await transport.desktopAction(action);
      if (action.kind === "create") createAttempt.current = null;
      setOpen(false);
      if (receipt.id) window.location.hash = jobHash(receipt.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The gateway could not save this change.");
    } finally {
      await board.refresh();
      pending.current = false;
      setBusy(false);
    }
  };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const value = (name: string) => String(values.get(name) ?? "").trim();
    if (approval && job) {
      const button = (event.nativeEvent as SubmitEvent).submitter;
      if (button?.getAttribute("value") === "reject") void send({ kind: "reject", id: job.id, reason: value("reason") });
      if (button?.getAttribute("value") === "approve") void send({ kind: "approve", id: job.id });
      return;
    }
    const target: JobTarget = { role: value("role"), worker: value("worker") || null };
    if (job) {
      void send({ kind: "reassign", id: job.id, target });
      return;
    }
    const draft = { title: value("title"), instructions: value("instructions"), target, approval: values.has("approval") };
    const key = JSON.stringify(draft);
    if (createAttempt.current?.key !== key) createAttempt.current = { key, id: crypto.randomUUID() };
    void send({ kind: "create", id: createAttempt.current.id, ...draft });
  }

  if (!ready) return ready === false && <p className="note">Operator access is unavailable. Check the gateway connection. Enroll a desktop operator or renew the existing credential to manage jobs here.</p>;
  return (
    <div className="decisions">
      {!job && !open && <button className="button primary" type="button" onClick={() => setOpen(true)}>New job</button>}
      {retry && job && <button className="button" type="button" disabled={busy} onClick={() => void send({ kind: "retry", id: job.id })}>Retry job</button>}
      {reassign && !open && <button className="button" type="button" disabled={busy} onClick={() => setOpen(true)}>Reassign job</button>}
      {(approval || open) && (
        <form onSubmit={submit} aria-label={approval ? "Job approval" : job ? "Reassign job" : "Create job"}>
          <fieldset disabled={busy}>
            {approval ? (
              <>
                <label className="field">Reason for rejecting (optional)<input name="reason" maxLength={500} /></label>
                <button className="button primary" type="submit" value="approve">Approve</button>
                <button className="button" type="submit" value="reject">Reject</button>
              </>
            ) : (
              <>
                {!job && <>
                  <label className="field">Title<input name="title" required maxLength={160} /></label>
                  <label className="field">Instructions<textarea name="instructions" required maxLength={6000} rows={4} /></label>
                </>}
                <label className="field">Worker role<input name="role" required pattern={"[a-zA-Z0-9_.\\-]+"} maxLength={128} defaultValue={job?.target_agent_role} /></label>
                <label className="field">Worker ID (optional)<input name="worker" pattern={"[a-zA-Z0-9_.\\-]+"} maxLength={128} placeholder="Any worker in this role" /></label>
                {!job && <label><input type="checkbox" name="approval" defaultChecked /> Require approval</label>}
                <div className="row">
                  <button className="button primary" type="submit">{job ? "Create reassigned job" : "Create job"}</button>
                  <button className="button" type="button" onClick={() => { setOpen(false); setError(""); }}>Close</button>
                </div>
              </>
            )}
          </fieldset>
        </form>
      )}
      {busy && <p role="status">Saving job…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
