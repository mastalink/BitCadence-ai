import { useState, useSyncExternalStore, type ReactNode } from "react";
import type { BoardStore } from "../core/board";
import { homeState, statusLabel, timeAgo, words } from "../core/jobs";
import type { Decision, GatewayFailure, Transport } from "../core/transport";
import type { Job } from "../core/types";
import { FAILURES } from "../copy";
import type { Tone } from "../prefs";
import { toHash, type Page } from "../route";

export type ScreenProps = { board: BoardStore; transport: Transport; tone: Tone };

export const useBoard = (board: BoardStore) => useSyncExternalStore(board.subscribe, board.get, board.get);

export const jobHash = (id: string, page: Page = "jobs") => toHash({ page, jobId: id });

/** Only states that wait for a person may use the orange accent. */
export const attentionOf = (job: Job) =>
  ["Needs you", "Stuck"].includes(homeState(job)) ? "" : undefined;

export function Problem({ failure, transport, tone, what }: {
  failure: GatewayFailure;
  transport: Transport;
  tone: Tone;
  what: string;
}) {
  const copy = FAILURES[tone][failure.kind];
  return (
    <div className="card problem" role="alert">
      <h2>{what}</h2>
      <p>{typeof copy === "string" ? copy : copy[transport.kind]}</p>
      {tone === "expert" && failure.message !== failure.kind && <p><code>{failure.message}</code></p>}
      {failure.kind === "signed_out" && transport.kind === "web" && (
        <p><a href={toHash({ page: "settings", jobId: null })}>Open Settings</a></p>
      )}
    </div>
  );
}

export function JobCard({ job, tone, page = "jobs", line, current, children }: {
  job: Job;
  tone: Tone;
  page?: Page;
  line?: ReactNode;
  current?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className="item" data-attention={attentionOf(job)}>
      <a href={jobHash(job.id, page)} aria-current={current ? "true" : undefined}>
        <strong>{job.title || "Untitled job"}</strong>
        <span className="meta">
          <span className="state">{statusLabel(job.status, tone)}</span>
          {job.target_agent_role && <span>{words(job.target_agent_role)}</span>}
          <span>{timeAgo(job.updated_at || job.created_at)}</span>
          {tone === "expert" && <code>{job.id.slice(0, 8)}</code>}
        </span>
        {line && <span className="line">{line}</span>}
      </a>
      {children}
    </li>
  );
}

const VERBS: Record<Decision, string> = { approve: "Approve", reject: "Reject", retry: "Try again", cancel: "Cancel job" };

/** Buttons for the decisions this job allows. The gateway checks each one again. */
export function Decisions({ board, job, actions }: { board: BoardStore; job: Job; actions: Decision[] }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<Decision | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");

  const decide = async (action: Decision) => {
    if (busy) return;
    setBusy(action);
    setError("");
    try {
      await board.decide(action, job.id, reason.trim());
      setConfirming(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The decision could not be saved.");
    } finally {
      setBusy(null);
    }
  };

  const needsReason = actions.includes("reject") || confirming;
  return (
    <div className="decisions">
      {needsReason && (
        <label className="field">
          Reason (kept in the history)
          <input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
        </label>
      )}
      <div className="row">
        {actions.map((action) =>
          action === "cancel" && !confirming ? (
            <button key={action} type="button" className="button" disabled={busy !== null} onClick={() => setConfirming(true)}>
              {VERBS.cancel}
            </button>
          ) : (
            <button
              key={action}
              type="button"
              className={action === "approve" ? "button primary" : "button"}
              disabled={busy !== null}
              onClick={() => void decide(action)}
            >
              {busy === action ? "Saving…" : action === "cancel" ? "Confirm cancel" : VERBS[action]}
            </button>
          ),
        )}
        {confirming && (
          <button type="button" className="button" disabled={busy !== null} onClick={() => setConfirming(false)}>
            Keep job
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
