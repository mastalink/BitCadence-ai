export const PAGES = ["now", "jobs", "approvals", "activity", "portfolio", "helpers", "schedules", "plugins", "machine", "cockpit", "settings"] as const;
export type Page = (typeof PAGES)[number];
export type Route = { page: Page; jobId: string | null };

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isJobId = (value: string): boolean => JOB_ID.test(value);

export const isPage = (value: unknown): value is Page => PAGES.includes(value as Page);

/** Hash routes work the same in the desktop webview and a web build. Anything unknown shows "now". */
export function parseHash(hash: string): Route {
  const [page, jobId, ...rest] = hash.replace(/^#\/?/, "").split("/");
  if (!isPage(page) || rest.length) return { page: "now", jobId: null };
  const takesJob = page === "jobs" || page === "approvals";
  return { page, jobId: takesJob && jobId && isJobId(jobId) ? jobId : null };
}

export function toHash({ page, jobId }: Route): string {
  return jobId ? `#/${page}/${jobId}` : `#/${page}`;
}
