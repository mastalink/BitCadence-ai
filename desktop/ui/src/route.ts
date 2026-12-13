export const PAGES = ["workspaces", "agents", "connections", "now", "jobs", "approvals", "activity", "governance", "ask", "score-live", "portfolio", "helpers", "schedules", "plugins", "machine", "cockpit", "settings"] as const;
export type Page = (typeof PAGES)[number];
export type Route = { page: Page; jobId: string | null; runId?: string };

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isJobId = (value: string): boolean => JOB_ID.test(value);

export const isPage = (value: unknown): value is Page => PAGES.includes(value as Page);

/** Hash routes work the same in the desktop webview and a web build. Anything unknown shows "now". */
export function parseHash(hash: string): Route {
  const [page, jobId, ...rest] = hash.replace(/^#\/?/, "").split("/");
  if (!isPage(page) || rest.length) return { page: "now", jobId: null };
  if (page === "score-live") {
    try {
      const runId = decodeURIComponent(jobId ?? "");
      if (isRunId(runId)) return { page, jobId: null, runId };
    } catch { /* Malformed percent encoding. */ }
    return { page: "now", jobId: null };
  }
  const takesJob = page === "jobs" || page === "approvals";
  return { page, jobId: takesJob && jobId && isJobId(jobId) ? jobId : null };
}

export function isRunId(value: string): boolean {
  return value.length > 0 && value.length <= 8000 && value !== "." && value !== ".." && !/[\/\\\x00-\x1f\x7f]/.test(value);
}

export function toHash({ page, jobId, runId }: Route): string {
  if (page === "score-live" && runId) return `#/score-live/${encodeURIComponent(runId)}`;
  return jobId ? `#/${page}/${jobId}` : `#/${page}`;
}
