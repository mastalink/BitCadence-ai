import { useEffect, useState, type ReactNode } from "react";
import { GatewayFailure, type Transport } from "../core/transport";
import type { JobLink, Workspace } from "../core/workspace";
import type { Tone } from "../prefs";
import { isJobId } from "../route";
import { jobHash, Problem } from "./shared";

type Props = { workspace: Workspace; transport: Transport; tone: Tone };
type ReadState<T> = { status: "loading" } | { status: "ready"; value: T } | { status: "error"; failure: GatewayFailure };

function Report<T>({ read, transport, tone, what, children }: {
  read: () => Promise<T>;
  transport: Transport;
  tone: Tone;
  what: string;
  children: (value: T) => ReactNode;
}) {
  const [state, setState] = useState<ReadState<T>>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    read().then(
      (value) => { if (current) setState({ status: "ready", value }); },
      (error: unknown) => {
        if (current) setState({
          status: "error",
          failure: error instanceof GatewayFailure ? error : new GatewayFailure("unavailable"),
        });
      },
    );
    return () => { current = false; };
  }, [read, revision]);

  const refresh = () => {
    setState({ status: "loading" });
    setRevision((value) => value + 1);
  };

  return (
    <>
      <button className="button" type="button" onClick={refresh} disabled={state.status === "loading"}>
        Refresh {what}
      </button>
      {state.status === "loading" && <p role="status">Reading {what}…</p>}
      {state.status === "error" && <Problem {...{ transport, tone }} failure={state.failure} what={`Could not read ${what}`} />}
      {state.status === "ready" && children(state.value)}
    </>
  );
}

function JobReference({ job }: { job: JobLink }) {
  const title = job.title || "Untitled job";
  return isJobId(job.id) ? <a href={jobHash(job.id)}>{title}</a> : title;
}

const HEALTH: Record<string, string> = { green: "On track", amber: "Watch", red: "Needs attention" };

export function PortfolioScreen({ workspace, transport, tone }: Props) {
  return (
    <Report read={workspace.portfolio} {...{ transport, tone }} what="portfolio">
      {({ configured, warning, projects, flags, queues }) => (
        <>
          {warning && <p role="status">{warning}</p>}
          {flags.length > 0 && (
            <section className="card detail">
              <h2>Needs attention</h2>
              <ul className="history">
                {flags.map((flag) => (
                  <li key={flag.id}>
                    <strong><JobReference job={{ id: flag.job_id ?? "", title: flag.title }} /></strong>
                    <p>{flag.detail}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section aria-label="Queue totals">
            <h2>Queues</h2>
            <dl className="stats">
              <div><dt>CPU running</dt><dd>{queues.cpu.running.length}</dd></div>
              <div><dt>CPU waiting</dt><dd>{queues.cpu.pending.length}</dd></div>
              {queues.gpu.available && (
                <>
                  <div><dt>GPU running</dt><dd>{queues.gpu.running ?? "Unavailable"}</dd></div>
                  <div><dt>GPU waiting</dt><dd>{queues.gpu.queued ?? "Unavailable"}</dd></div>
                </>
              )}
            </dl>
          </section>
          <section>
            <h2>Projects</h2>
            {!projects.length && <p className="note">{configured ? "No projects in the portfolio." : "No portfolio is configured."}</p>}
            {projects.map((project) => (
              <article className="card detail" key={project.id}>
                <h3>{project.name}</h3>
                <p className="meta">{HEALTH[project.health] ?? "Health unknown"}</p>
                <p>{project.done_definition}</p>
                {project.milestones.length > 0 && <>
                  <h4>Milestones</h4>
                  <ul>
                    {project.milestones.map((item, index) => <li key={index}>{item.title} <span className="meta">{item.status}</span></li>)}
                  </ul>
                </>}
                {project.recent_jobs.length > 0 && <>
                  <h4>Recent jobs</h4>
                  <ul>{project.recent_jobs.map((job) => <li key={job.id}><JobReference job={job} /></li>)}</ul>
                </>}
              </article>
            ))}
          </section>
        </>
      )}
    </Report>
  );
}

export function HelpersScreen({ workspace, transport, tone }: Props) {
  return (
    <>
      {transport.kind === "web" && <p><a className="back" href="/console-legacy">Add, fix or manage helpers in the legacy console</a></p>}
      <Report read={workspace.helpers} {...{ transport, tone }} what="helpers">
        {({ helpers, problems }) => (
          <>
            {problems.length > 0 && <section className="card detail">
              <h2>Problems reported</h2>
              <ul>{problems.map((problem, index) => <li key={index}>{problem.summary}</li>)}</ul>
            </section>}
            {helpers.length === 0 && <p className="note">No helpers registered.</p>}
            {helpers.map((helper) => (
              <section className="card detail" key={helper.id}>
                <h2>{helper.name || helper.id}</h2>
                <p className="meta">{helper.word} · {helper.role}</p>
                <p>{helper.doing}</p>
                <p className="note">Last heard {helper.last_heard}</p>
                {tone === "expert" && <p><code>{helper.id}</code></p>}
              </section>
            ))}
          </>
        )}
      </Report>
    </>
  );
}

export function SchedulesScreen({ workspace, transport, tone }: Props) {
  return (
    <>
      {transport.kind === "web" && <p><a className="back" href="/console-legacy">Create or change schedules in the legacy console</a></p>}
      <Report read={workspace.schedules} {...{ transport, tone }} what="schedules">
        {({ schedules, timezone, problem }) => (
          <>
            {problem ? <p className="problem" role="alert">{problem}</p> : (
              <>
                {timezone && <p className="note">Gateway time zone: {timezone}</p>}
                {schedules.length === 0 && <p className="note">No schedules yet.</p>}
                {schedules.map((schedule) => (
                  <section className="card detail" key={schedule.id}>
                    <h2>{schedule.name}</h2>
                    <p>{schedule.when} · {schedule.on ? "On" : "Off"}</p>
                    {schedule.on && <p className="note">Next: {schedule.next}</p>}
                  </section>
                ))}
              </>
            )}
          </>
        )}
      </Report>
      <section>
        <h2>Upcoming runs</h2>
        <Report read={workspace.calendar} {...{ transport, tone }} what="calendar">
          {({ start, days, occurrences, truncated }) => (
            <>
              <p className="note">{days} days from <time dateTime={start}>{start}</time> (UTC).</p>
              {occurrences.length === 0 && <p className="note">No runs scheduled in this window.</p>}
              {occurrences.length > 0 && <ul className="history detail">
                {occurrences.map((item) => (
                  <li key={`${item.id}/${item.at}`}>
                    <strong>{item.name}</strong>
                    <span className="meta"><time dateTime={item.at}>{item.at}</time> {item.timezone}</span>
                  </li>
                ))}
              </ul>}
              {truncated && <p className="note" role="status">Only the first 250 runs are shown.</p>}
            </>
          )}
        </Report>
      </section>
    </>
  );
}
