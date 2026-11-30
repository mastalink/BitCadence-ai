import { useEffect } from "react";
import { eventLabel } from "../core/activity";
import { timeAgo } from "../core/jobs";
import { isJobId } from "../route";
import { JobCard, Problem, jobHash, useBoard, type ScreenProps } from "./shared";

export function Governance({ board, transport, tone }: ScreenProps) {
  const { approvals, events } = useBoard(board);
  useEffect(() => board.watchEvents(), [board]);
  const decisions = events.rows.filter(({ event }) => event === "approved" || event === "rejected").slice(0, 12);

  return (
    <>
      <button className="button" onClick={() => void board.refresh()}>Refresh governance</button>
      <section aria-labelledby="governance-pending">
        <h2 id="governance-pending">Pending approvals</h2>
        {approvals.failure && <Problem failure={approvals.failure} transport={transport} tone={tone}
          what="The approval queue could not be refreshed" />}
        {approvals.truncated && <p className="note">More approvals are waiting than the gateway returned.</p>}
        {!approvals.loaded && !approvals.failure && <p role="status">Loading approvals…</p>}
        {approvals.loaded && !approvals.failure && approvals.jobs.length === 0 && <p>No approvals are waiting.</p>}
        {approvals.jobs.length > 0 && (
          <ul className="list">
            {approvals.jobs.map((job) => <JobCard key={job.id} job={job} tone={tone} page="approvals" />)}
          </ul>
        )}
      </section>
      <section aria-labelledby="governance-history">
        <h2 id="governance-history">Decision history</h2>
        {events.failure && <Problem failure={events.failure} transport={transport} tone={tone}
          what="Decision history could not be refreshed" />}
        {!events.loaded && !events.failure && <p role="status">Loading decisions…</p>}
        {events.loaded && <p className="note">Showing up to 12 decisions from the recent audit feed.</p>}
        {events.loaded && !events.failure && decisions.length === 0 && <p>No decisions in the recent feed.</p>}
        {decisions.length > 0 && (
          <ol className="list">
            {decisions.map((event) => {
              const name = event.job_title || event.job_id || "Job detail unavailable";
              const detail = (
                <>
                  <strong>{name}</strong>
                  <span className="meta">
                    <span className="state">{eventLabel(event.event, tone)}</span>
                    {event.actor_id && <span>{event.actor_id}</span>}
                    <span>{timeAgo(event.created_at)}</span>
                  </span>
                </>
              );
              return (
                <li className="item" key={event.id || `${event.job_id} ${event.created_at} ${event.event}`}>
                  {isJobId(event.job_id) ? <a href={jobHash(event.job_id)}>{detail}</a> : <p>{detail}</p>}
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </>
  );
}
