import { useEffect, useState } from "react";
import { asFailure } from "../core/board";
import { homeLine, homeState, words } from "../core/jobs";
import type { GatewayFailure } from "../core/transport";
import type { ScoreRun } from "../core/workspace";
import { isJobId, toHash } from "../route";
import { JobCard, Problem, useBoard, type ScreenProps } from "./shared";

const REFRESH_MS = 10_000;

const VERDICTS = new Map([
  ["accepted", "completed"], ["rejected", "rejected"], ["failed", "failed"], ["waiting_on_gate", "needs_approval"],
]);
const taskTitle = (task: ScoreRun["tasks"][number]) => task.title || words(task.id);

export function ScoreLive({ runId, read, board, transport, tone }: ScreenProps & {
  runId: string;
  read: (runId: string) => Promise<ScoreRun>;
}) {
  const { jobs } = useBoard(board);
  const [run, setRun] = useState<ScoreRun | null>(null);
  const [failure, setFailure] = useState<GatewayFailure | null>(null);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!document.hidden) {
        try {
          const next = await read(runId);
          if (active) {
            setRun(next);
            setFailure(null);
          }
        } catch (error) {
          if (active) {
            setRun(null);
            setFailure(asFailure(error));
          }
        }
      }
      if (active) timer = setTimeout(() => void refresh(), REFRESH_MS);
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [read, runId]);

  const byId = new Map([...jobs, ...(run?.jobs ?? [])].map((job) => [job.id, job]));

  return (
    <>
      <p><a className="back" href={toHash({ page: "now", jobId: null })}>Back to Now</a></p>
      {failure && <Problem failure={failure} transport={transport} tone={tone} what="The live plan is unavailable" />}
      {!run && !failure && <p role="status">Loading the plan…</p>}
      {run && (
        <section aria-label="Run plan">
          <h2>{run.title || "Score run"}</h2>
          {run.status && <p className="note">Run status {words(run.status)}</p>}
          {run.partial && <p className="note">Some job details are outside this view. All stages are shown.</p>}
          {run.tasks.map((task, index) => {
            const stage = `score-stage-${index}`;
            const repeat = run.tasks.find((candidate) => candidate.id === task.onReject);
            const dispatches = run.dispatch.filter((item) => item.task === task.id);
            return (
              <section className="card" key={task.id} aria-labelledby={stage}>
                <h3 id={stage}>{taskTitle(task)}</h3>
                {repeat && <p>Repeats with {taskTitle(repeat)} if changes are needed.</p>}
                {dispatches.length === 0 ? <p>No job dispatched yet.</p> : (
                  <ul className="list">
                    {dispatches.map(({ phase, jobId, status }) => {
                      const job = byId.get(jobId);
                      const verdict = VERDICTS.get(status);
                      const review = phase === "review";
                      const key = `${phase} ${jobId}`;
                      const phaseLabel = review ? "Review" : "Work";
                      if (job && isJobId(jobId)) {
                        const current = verdict ? { ...job, status: verdict } : job;
                        return <JobCard key={key} job={current} tone={tone}
                          line={`${homeState(current)} · ${phaseLabel}, round ${current.attempt}. ${homeLine(current)}`} />;
                      }
                      const role = review ? task.reviewRole : task.role;
                      return <li key={key}>{phaseLabel}{role && ` by ${words(role)}`} · {words(verdict ?? status)}</li>;
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </section>
      )}
    </>
  );
}
