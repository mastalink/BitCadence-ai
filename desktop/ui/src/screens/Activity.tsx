import { useEffect, useState } from "react";
import { eventLabel, feedStats, matchesEvent } from "../core/activity";
import { timeAgo } from "../core/jobs";
import { jobHash, Problem, useBoard, type ScreenProps } from "./shared";

const PAGE = 50;

export function Activity({ board, transport, tone }: ScreenProps) {
  const { jobs, events } = useBoard(board);
  const [type, setType] = useState("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => board.watchEvents(), [board]);

  if (events.failure && !events.loaded) {
    return <Problem failure={events.failure} transport={transport} tone={tone} what="Activity could not be read" />;
  }
  if (!events.loaded) return <p role="status">Loading activity…</p>;

  const stats = feedStats(events.rows, jobs);
  const types = Array.from(new Set(events.rows.map((event) => event.event))).sort();
  const found = events.rows.filter((event) => matchesEvent(event, type, query));
  return (
    <>
      {events.failure && (
        <Problem failure={events.failure} transport={transport} tone={tone} what="Activity could not be refreshed" />
      )}
      <dl className="stats">
        <div><dt>Events, last 24 hours</dt><dd>{stats.events24h}</dd></div>
        <div><dt>Failure rate</dt><dd>{stats.failureRate}</dd></div>
        <div><dt>Typical approval wait</dt><dd>{stats.medianWait}</dd></div>
        <div><dt>Active helpers</dt><dd>{stats.activeAgents}</dd></div>
      </dl>
      <div className="toolbar">
        <label className="field">
          Search activity
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <label className="field">
          Kind
          <select value={type} onChange={(event) => setType(event.target.value)}>
            <option value="all">All</option>
            {types.map((name) => <option key={name} value={name}>{eventLabel(name, tone)}</option>)}
          </select>
        </label>
      </div>
      <p className="note" role="status">{found.length} of {events.rows.length} recent events</p>
      <ol className="list">
        {found.slice(0, limit).map((event, index) => (
          <li className="item" key={event.id || `${event.job_id} ${event.created_at} ${index}`}>
            <a href={jobHash(event.job_id)}>
              <strong>{event.job_title || "A job outside the recent list"}</strong>
              <span className="meta">
                <span className="state">{eventLabel(event.event, tone)}</span>
                <span>{timeAgo(event.created_at)}</span>
                {tone === "expert" && event.actor_id && <code>{event.actor_id}</code>}
              </span>
            </a>
          </li>
        ))}
      </ol>
      {found.length > limit && (
        <button type="button" className="button" onClick={() => setLimit(limit + PAGE)}>Show more</button>
      )}
    </>
  );
}
