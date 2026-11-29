import { homeGroups, homeLine, words } from "../core/jobs";
import { JobCard, useBoard, type ScreenProps } from "./shared";

const SHOWN = 20;

export function Now({ board, tone }: ScreenProps) {
  const { jobs, approvals, loaded } = useBoard(board);
  if (!loaded) return null;
  // The approval queue is complete; the recent job list may not reach every pending decision.
  const known = new Set(jobs.map((job) => job.id));
  const all = [...jobs, ...approvals.jobs.filter((job) => !known.has(job.id))];
  const { attention, running } = homeGroups(all);

  return (
    <>
      <section aria-labelledby="needs-title">
        <h2 id="needs-title">What needs you <span className="count">{attention.length}</span></h2>
        {/* Never report "nothing" from an incomplete read. */}
        {approvals.failure && (
          <p role="alert">The approval queue could not be read, so this list may be incomplete.</p>
        )}
        {attention.length === 0 ? (
          !approvals.failure && <p className="note">Nothing needs your attention.</p>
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
          <p className="note">No work is running right now.</p>
        ) : (
          <ul className="list">
            {running.slice(0, SHOWN).map(({ key, title, current }) => (
              <JobCard
                key={key}
                job={{ ...current, title: words(title) }}
                tone={tone}
                line={`${homeLine(current)}${current.attempt > 1 ? ` (round ${current.attempt})` : ""}`}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
