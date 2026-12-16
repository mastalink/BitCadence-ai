import { useEffect, useState } from "react";
import { DesktopJobForm } from "./DesktopJobActions";
import { eventLabel } from "../core/activity";
import { eligible, statusLabel, timeAgo, words } from "../core/jobs";
import { asFailure } from "../core/board";
import type { Decision, GatewayFailure } from "../core/transport";
import type { Job, JobEvent } from "../core/types";
import { attentionOf, Decisions, Problem, useBoard, type ScreenProps } from "./shared";

const ACTIONS: Decision[] = ["approve", "reject", "retry", "cancel"];

type Loaded<T> = { id: string; value: T | null; failure: GatewayFailure | null };
const nothing = <T,>(id: string): Loaded<T> => ({ id, value: null, failure: null });

export function JobDetail({ board, transport, tone, jobId }: ScreenProps & { jobId: string }) {
  const { jobs, approvals, loaded } = useBoard(board);
  const listed = approvals.jobs.find((job) => job.id === jobId) ?? jobs.find((job) => job.id === jobId);
  const [record, setRecord] = useState<Loaded<Job>>(() => nothing(jobId));
  const [history, setHistory] = useState<Loaded<JobEvent[]>>(() => nothing(jobId));
  // Read again when the listed job changes. A job outside the list is read again with every board read.
  const version = listed ? `${listed.status} ${listed.updated_at}` : jobs;

  useEffect(() => {
    let current = true;
    transport.job?.(jobId).then(
      (value) => current && setRecord({ id: jobId, value, failure: null }),
      (error) => current && setRecord({ id: jobId, value: null, failure: asFailure(error) }),
    );
    transport.jobEvents(jobId).then(
      (value) => current && setHistory({ id: jobId, value, failure: null }),
      (error) => current && setHistory({ id: jobId, value: null, failure: asFailure(error) }),
    );
    return () => {
      current = false;
    };
  }, [transport, jobId, version]);

  const full = record.id === jobId ? record.value : null;
  // The list is newer than the full record for everything it carries; the record adds the result.
  const job = listed ? { ...listed, result: listed.result || full?.result || "" } : full;
  const events = history.id === jobId ? history : nothing<JobEvent[]>(jobId);

  if (!job) {
    const failure = record.id === jobId ? record.failure : null;
    if (failure) return <Problem failure={failure} transport={transport} tone={tone} what="This job could not be read" />;
    return (
      <section className="card" aria-label="Job details">
        <p role="status">
          {loaded && !transport.job ? "This job is not in the recent list this app can read." : "Loading this job…"}
        </p>
      </section>
    );
  }

  const actions = ACTIONS.filter((action) => eligible(action, job));
  const facts: [string, string][] = [
    ["Assigned to", job.target_agent_id || words(job.target_agent_role)],
    ["Updated", timeAgo(job.updated_at || job.created_at)],
    ["Part of", job.workflow || words(job.score_id)],
    ["Approved by", tone === "expert" ? job.approved_by : ""],
    ["Requested by", tone === "expert" ? job.source_agent_id : ""],
    ["Worker", tone === "expert" ? job.leased_by_instance_id : ""],
    ["Priority", tone === "expert" && job.priority ? String(job.priority) : ""],
    ["Job ID", tone === "expert" ? job.id : ""],
  ];

  return (
    <section className="card detail" aria-label="Job details" data-attention={attentionOf(job)}>
      <p className="meta"><span className="state">{statusLabel(job.status, tone)}</span></p>
      <h2>{job.title || "Untitled job"}</h2>
      {job.progress && <p>{job.progress}</p>}
      <dl>
        {facts.filter(([, value]) => value).map(([name, value]) => (
          <div key={name}><dt>{name}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <h3>What was asked</h3>
      <p className="body">{job.description || "No further instructions were attached."}</p>
      {job.error_message && (<><h3>Problem</h3><p className="body">{job.error_message}</p></>)}
      {job.result && (<><h3>Result</h3><p className="body">{job.result}</p></>)}
      {transport.desktopAction && <DesktopJobForm board={board} transport={transport} job={job} />}
      {!transport.desktopAction && actions.length > 0 &&
        (transport.decide ? (
          <Decisions key={job.id} board={board} job={job} actions={actions} />
        ) : (
          <p className="note">This app can only read. Make decisions in the web console.</p>
        ))}
      <h3>History</h3>
      {events.failure ? (
        <p role="alert">The history could not be read.</p>
      ) : !events.value ? (
        <p role="status">Loading history…</p>
      ) : events.value.length === 0 ? (
        <p className="note">Nothing recorded yet.</p>
      ) : (
        <ol className="history">
          {events.value.map((event, index) => (
            <li key={event.id || index}>
              <strong>{eventLabel(event.event, tone)}</strong>
              <span className="meta">
                <span>{timeAgo(event.created_at)}</span>
                {tone === "expert" && event.actor_id && <code>{event.actor_id}</code>}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
