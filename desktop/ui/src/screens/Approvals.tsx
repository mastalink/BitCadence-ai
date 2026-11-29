import { useState } from "react";
import { statusLabel, timeAgo } from "../core/jobs";
import { JobDetail } from "./JobDetail";
import { JobCard, jobHash, Problem, useBoard, type ScreenProps } from "./shared";

const DECIDED_SHOWN = 6;

export function Approvals(props: ScreenProps & { jobId: string | null }) {
  const { board, transport, tone, jobId } = props;
  const { jobs, approvals } = useBoard(board);
  const queue = approvals.jobs;
  // The first request shown stays shown. A refresh must never swap another one under the Approve button.
  const [pinned, setPinned] = useState<string | null>(null);
  if (!jobId && !pinned && queue.length) setPinned(queue[0].id);
  const selected = jobId ?? pinned;
  const gone = approvals.loaded && !jobId && pinned !== null && !queue.some((job) => job.id === pinned);
  const decided = jobs.filter((job) => job.approved_by && job.status !== "needs_approval").slice(0, DECIDED_SHOWN);

  return (
    <>
      {approvals.failure && (
        <Problem failure={approvals.failure} transport={transport} tone={tone} what="The approval queue could not be refreshed" />
      )}
      {approvals.failure && approvals.loaded && (
        <p className="note">Showing the last queue that was read. The gateway checks each decision again.</p>
      )}
      {approvals.truncated && (
        <p role="status">Showing {queue.length} pending decisions from a limited read. More may exist.</p>
      )}
      {!approvals.loaded && !approvals.failure && <p role="status">Loading pending decisions…</p>}
      {approvals.loaded && queue.length === 0 && !approvals.failure && !approvals.truncated && (
        <p className="card">{tone === "plain" ? "Nothing needs your OK." : "The approval queue is empty."}</p>
      )}
      {/* A request the owner opened comes first, so a narrow window does not hide it below the queue. */}
      {jobId && <JobDetail key={jobId} {...props} jobId={jobId} />}
      {queue.length > 0 && (
        <ul className="list" aria-label="Waiting for a decision">
          {queue.map((job) => (
            <JobCard key={job.id} job={job} tone={tone} page="approvals" current={job.id === selected} />
          ))}
        </ul>
      )}
      {gone && (
        <div className="card" role="status">
          <p>The request you were reading is no longer waiting.</p>
          {queue.length > 0 && (
            <button type="button" className="button" onClick={() => setPinned(queue[0].id)}>Show the next one</button>
          )}
        </div>
      )}
      {!jobId && selected && !gone && <JobDetail key={selected} {...props} jobId={selected} />}
      {decided.length > 0 && (
        <section aria-labelledby="decided-title">
          <h2 id="decided-title">Recent decisions</h2>
          <ul className="list">
            {decided.map((job) => (
              <li className="item" key={job.id}>
                <a href={jobHash(job.id)}>
                  <strong>{job.title}</strong>
                  <span className="meta">
                    <span>{job.status === "rejected" ? "Rejected" : "Approved"}</span>
                    <span className="state">{statusLabel(job.status, tone)}</span>
                    <span>{timeAgo(job.updated_at)}</span>
                    {tone === "expert" && <code>{job.approved_by}</code>}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
