import "./now.css";
import { homeGroups, homeLine, words } from "../core/jobs";
import { pluginError, pluginNeeds, type PluginStore } from "../core/plugins";
import { isRunId, toHash } from "../route";
import { usePluginBoard } from "./Plugins";
import { JobCard, useBoard, type ScreenProps } from "./shared";

const SHOWN = 20;

export function Now({ board, tone, transport, plugins }: ScreenProps & { plugins: PluginStore }) {
  const { jobs, approvals, loaded, failure } = useBoard(board);
  const local = usePluginBoard(plugins);
  const needs = pluginNeeds(local.plugins);
  // Plugins come from the local runtime, so they are shown even while the gateway board is unreadable.
  if (!loaded && needs.length === 0) return null;
  // The approval queue is complete; the recent job list may not reach every pending decision.
  const known = new Set(jobs.map((job) => job.id));
  const all = [...jobs, ...approvals.jobs.filter((job) => !known.has(job.id))];
  const { attention, running } = homeGroups(all);
  const incomplete = !loaded || failure || !approvals.loaded || approvals.failure || approvals.truncated || local.failure;
  const metrics = [
    ["Working", ["leased", "in_progress", "running"]],
    ["Queued", ["pending"]],
    ["Waiting on steps", ["waiting"]],
    ["Finished", ["completed", "accepted"]],
  ] as const;

  return (
    <>
      {loaded && <section className="mission" aria-label="Recent board snapshot">
        <header><strong>Overture / Preview 6</strong>
          <span>{failure ? "Last known jobs" : "Recent jobs"}</span></header>
        <dl>{metrics.map(([label, states]) => <div key={label}>
          <dt>{label}</dt><dd>{jobs.filter(job => states.some(state => state === job.status)).length}</dd>
        </div>)}</dl>
        <details><summary>Before you step away</summary>
          <p>Review pending approvals. Check holds and limits under Machine. Jobs keep running while the desktop stays online. Return to Activity to see what changed.</p>
          <a href="#/activity">See recent activity</a>
        </details>
        <nav aria-label="Workforce shortcuts">
          <a href="#/jobs">Open jobs</a>
          <a href="#/approvals">Review approvals</a>
          {transport.kind !== "web" && <a href="#/machine">Dispatch and quotas</a>}
        </nav>
      </section>}
      <section aria-labelledby="needs-title">
        <h2 id="needs-title">What needs you <span className="count">{attention.length + needs.length}</span></h2>
        {/* Never report "nothing" from an incomplete read. */}
        {approvals.truncated && <p className="note">Only part of the approval queue is shown.</p>}
        {approvals.failure && (
          <p role="alert">The approval queue could not be read, so this list may be incomplete.</p>
        )}
        {local.failure && (
          <p role="alert">Plugins could not be checked, so this list may be incomplete. {pluginError(local.failure)}</p>
        )}
        {needs.length > 0 && (
          <ul className="list" aria-label="Plugins that need you">
            {needs.slice(0, SHOWN).map(({ plugin, text }) => (
              <li key={`${plugin} ${text}`} className="item" data-attention="">
                <a href={toHash({ page: "plugins", jobId: null })}>
                  <strong>{text}</strong>
                  <span className="meta">Plugin {plugin}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
        {needs.length > SHOWN && <p className="note">{needs.length - SHOWN} more are on the Plugins screen.</p>}
        {attention.length === 0 ? (
          !incomplete && needs.length === 0 && <p className="note">Nothing needs your attention.</p>
        ) : (
          <ul className="list">
            {attention.slice(0, SHOWN).map((job) => (
              <JobCard
                key={job.id}
                job={job}
                tone={tone}
                page={job.status === "needs_approval" ? "approvals" : "jobs"}
                line={homeLine(job)}
              />
            ))}
          </ul>
        )}
        {attention.length > SHOWN && <p className="note">{attention.length - SHOWN} more are on the Jobs screen.</p>}
      </section>
      <section aria-labelledby="running-title">
        <h2 id="running-title">What’s running <span className="count">{running.length}</span></h2>
        {running.length === 0 ? (
          !failure && loaded && <p className="note">No work is running right now.</p>
        ) : (
          <ul className="list">
            {running.slice(0, SHOWN).map(({ key, title, current, jobs: steps }) => (
              <JobCard
                key={key}
                job={{ ...current, title: words(title) }}
                tone={tone}
                line={`${homeLine(current)}${current.attempt > 1 ? ` (round ${current.attempt})` : ""}`}
              >
                {steps.length > 1 && <details>
                  <summary>Show related steps</summary>
                  {steps.filter(step => step.id !== current.id).map(step =>
                    <a key={step.id} href={toHash({ page: "jobs", jobId: step.id })}>{step.title} / {words(step.status)}</a>)}
                </details>}
                {transport.kind === "web" && isRunId(current.score_run) && (
                  <a href={toHash({ page: "score-live", jobId: null, runId: current.score_run })}>Watch {title} live</a>
                )}
              </JobCard>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
