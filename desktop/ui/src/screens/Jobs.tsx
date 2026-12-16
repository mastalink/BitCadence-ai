import { useEffect, useState } from "react";
import { FILTERS, selectJobs, SORTS, type FilterId, type SortId } from "../core/jobs";
import { JobCard, useBoard, type ScreenProps } from "./shared";
import { DesktopJobForm } from "./DesktopJobActions";

const KEY = "bitcadence.job_view";
const PAGE = 50;

type View = { filter: FilterId; query: string; sort: SortId };
const DEFAULT_VIEW: View = { filter: "all", query: "", sort: "newest" };

function savedView(): View {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as Partial<View>;
    return {
      filter: FILTERS.some((item) => item.id === saved.filter) ? saved.filter! : DEFAULT_VIEW.filter,
      query: typeof saved.query === "string" ? saved.query : "",
      sort: SORTS.some((item) => item.id === saved.sort) ? saved.sort! : DEFAULT_VIEW.sort,
    };
  } catch {
    return DEFAULT_VIEW;
  }
}

export function Jobs({ board, tone, transport }: ScreenProps) {
  const { jobs, loaded } = useBoard(board);
  const [view, setView] = useState(savedView);
  const [limit, setLimit] = useState(PAGE);
  const change = (next: Partial<View>) => {
    setView((old) => ({ ...old, ...next }));
    setLimit(PAGE);
  };
  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(view));
    } catch {
      // The view then lasts while this screen is open.
    }
  }, [view]);

  if (!loaded) return null;
  const found = selectJobs(jobs, view);
  return (
    <>
      {transport.kind === "web" && <p><a className="back" href="/console-legacy">Create a job in the legacy console</a></p>}
      {transport.desktopAction && <DesktopJobForm board={board} transport={transport} />}
      <div className="toolbar">
        <label className="field">
          Search jobs
          <input type="search" value={view.query} onChange={(event) => change({ query: event.target.value })} />
        </label>
        <label className="field">
          Order
          <select value={view.sort} onChange={(event) => change({ sort: event.target.value as SortId })}>
            {SORTS.map((sort) => <option key={sort.id} value={sort.id}>{sort.label}</option>)}
          </select>
        </label>
      </div>
      <div className="chips" role="group" aria-label="Show">
        {FILTERS.map((filter) => (
          <button
            key={filter.id}
            type="button"
            className="button"
            aria-pressed={view.filter === filter.id}
            onClick={() => change({ filter: filter.id })}
          >
            {filter.label}
          </button>
        ))}
      </div>
      <p className="note" role="status">{found.length} of {jobs.length} recent jobs</p>
      <ul className="list">
        {found.slice(0, limit).map((job) => <JobCard key={job.id} job={job} tone={tone} />)}
      </ul>
      {found.length > limit && (
        <button type="button" className="button" onClick={() => setLimit(limit + PAGE)}>Show more</button>
      )}
    </>
  );
}
