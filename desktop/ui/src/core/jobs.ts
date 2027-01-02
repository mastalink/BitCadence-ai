// Job rules ported from the console (job board, home and approvals screens).
import type { Tone } from "../prefs";
import type { Decision } from "./transport";
import type { Job } from "./types";

/** Mirrors orchestrator/contracts.py. The server remains authoritative at mutation time. */
const ELIGIBLE: Record<Decision, string[]> = {
  approve: ["needs_approval"],
  reject: ["needs_approval"],
  retry: ["failed", "rejected", "halted"],
  cancel: ["waiting", "needs_approval", "pending", "leased", "in_progress"],
};
export const eligible = (action: Decision, job: Job) => ELIGIBLE[action].includes(job.status);

export const FILTERS = [
  { id: "all", label: "All", match: null },
  { id: "active", label: "Active", match: ["pending", "leased", "in_progress"] },
  { id: "needs_approval", label: "Needs approval", match: ["needs_approval"] },
  { id: "waiting", label: "Waiting", match: ["waiting"] },
  { id: "done", label: "Done", match: ["completed"] },
  { id: "problems", label: "Problems", match: ["failed", "rejected", "halted", "cancelled"] },
] as const;
export type FilterId = (typeof FILTERS)[number]["id"];

export const SORTS = [
  { id: "priority", label: "Priority, then oldest" },
  { id: "newest", label: "Newest first" },
  { id: "oldest", label: "Oldest first" },
  { id: "status", label: "Status" },
  { id: "role", label: "Assigned role" },
  { id: "title", label: "Title A–Z" },
] as const;
export type SortId = (typeof SORTS)[number]["id"];

export const jobTime = (job: Job) => Date.parse(job.updated_at || job.created_at) || 0;
const created = (job: Job) => Date.parse(job.created_at) || 0;

const STATUS_ORDER = [
  "needs_approval", "in_progress", "leased", "pending", "waiting",
  "failed", "halted", "rejected", "cancelled", "completed",
];
const statusRank = (status: string) => {
  const rank = STATUS_ORDER.indexOf(status);
  return rank < 0 ? STATUS_ORDER.length : rank;
};

// Workers take the first job in their inbox, so priority is scheduling, not decoration.
const byPriority = (a: Job, b: Job) => b.priority - a.priority || created(a) - created(b);
const ORDER: Record<SortId, (a: Job, b: Job) => number> = {
  priority: byPriority,
  newest: (a, b) => jobTime(b) - jobTime(a),
  oldest: (a, b) => jobTime(a) - jobTime(b),
  status: (a, b) => statusRank(a.status) - statusRank(b.status) || byPriority(a, b),
  role: (a, b) => a.target_agent_role.localeCompare(b.target_agent_role) || byPriority(a, b),
  title: (a, b) => a.title.localeCompare(b.title),
};

export function matchesSearch(job: Job, query: string): boolean {
  const text = [job.id, job.title, job.target_agent_role, job.target_agent_id,
    job.leased_by_instance_id, job.source_agent_id, job.workflow].join(" ").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((term) => text.includes(term));
}

export function selectJobs(jobs: Job[], view: { filter: FilterId; query: string; sort: SortId }): Job[] {
  const match: readonly string[] | null = FILTERS.find((filter) => filter.id === view.filter)?.match ?? null;
  return jobs
    .filter((job) => (!match || match.includes(job.status)) && matchesSearch(job, view.query))
    .sort(ORDER[view.sort]);
}

/** A display setting: it flags silence, it never changes a job's state. */
export const STALL_MINUTES = 10;
export type HomeState = "Needs you" | "Stuck" | "Done" | "Stopped" | "Waiting" | "Working";

export function overdue(job: Job, now = Date.now()) {
  const last = jobTime(job);
  return job.status === "pending" && last > 0 && now - last >= STALL_MINUTES * 60_000;
}

export function homeState(job: Job, now = Date.now()): HomeState {
  if (job.status === "needs_approval" || job.status === "waiting_on_gate") return "Needs you";
  if (["failed", "halted", "rejected"].includes(job.status)) return "Stuck";
  if (["completed", "accepted"].includes(job.status)) return "Done";
  if (job.status === "cancelled") return "Stopped";
  if (!["leased", "in_progress"].includes(job.status)) return "Waiting";
  const stamps = [job.started_at, job.updated_at, job.progress_at]
    .map((value) => Date.parse(value))
    .filter(Number.isFinite);
  return stamps.length && now - Math.max(...stamps) >= STALL_MINUTES * 60_000 ? "Stuck" : "Working";
}

export const words = (value: string) => value.replace(/[_-]+/g, " ");

const LINES: Record<string, string> = {
  needs_approval: "Waiting for your approval.",
  completed: "Finished.",
  failed: "This work needs attention.",
  halted: "Work has stopped and needs attention.",
  waiting: "Waiting for the earlier steps.",
  pending: "Waiting for a free helper.",
  rejected: "Changes are needed before continuing.",
  cancelled: "This work was stopped.",
};

export function homeLine(job: Job, now = Date.now()): string {
  if (overdue(job, now)) {
    return "No queue update for at least " + STALL_MINUTES + " minutes. Check " + (job.target_agent_id || job.target_agent_role || "the assignment") + " before retrying.";
  }
  if (homeState(job, now) === "Stuck" && ["leased", "in_progress"].includes(job.status)) {
    return `No sign of life for ${STALL_MINUTES} minutes. Check on the helper.`;
  }
  if (job.progress) return job.progress.slice(0, 180);
  return LINES[job.status] ?? `${words(job.target_agent_role) || "Helper"} is working on this step.`;
}

export type Group = { key: string; title: string; jobs: Job[]; current: Job };

export function homeGroups(jobs: Job[], now = Date.now()): { attention: Job[]; running: Group[] } {
  const needsYou = (job: Job) => Number(homeState(job, now) === "Needs you");
  const attention = jobs
    .filter((job) => overdue(job, now) || ["Needs you", "Stuck"].includes(homeState(job, now)))
    .sort((a, b) => needsYou(b) - needsYou(a) || jobTime(b) - jobTime(a));
  const groups = new Map<string, Job[]>();
  for (const job of jobs) {
    if (["completed", "cancelled", "rejected", "halted", "failed"].includes(job.status)) continue;
    if (job.status === "needs_approval" && !job.score_run) continue;
    const key = job.score_run || job.workflow || job.id;
    groups.set(key, [...(groups.get(key) ?? []), job]);
  }
  const running = Array.from(groups, ([key, members]) => {
    const current = members.find((job) => ["leased", "in_progress"].includes(job.status)) ?? members[0];
    const title = current.score_run ? words(current.score_id || current.title) : current.workflow || current.title;
    return { key, title, jobs: members, current };
  });
  return { attention, running };
}

const STATUS_COPY: Record<Tone, Record<string, string>> = {
  expert: {
    waiting: "Waiting", needs_approval: "Needs approval", pending: "Pending", leased: "Leased",
    in_progress: "In progress", completed: "Completed", halted: "Halted", cancelled: "Cancelled",
    failed: "Failed", rejected: "Rejected",
  },
  plain: {
    waiting: "Waiting its turn", needs_approval: "Needs your OK", pending: "Ready to start", leased: "Picked up",
    in_progress: "Working…", completed: "Done", halted: "Stopped by operator", cancelled: "Called off",
    failed: "Hit a problem", rejected: "Declined",
  },
};
export const statusLabel = (status: string, tone: Tone) => STATUS_COPY[tone][status] ?? words(status);

export function humanDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 90) return `${Math.round(seconds)}s`;
  const minutes = seconds / 60;
  if (minutes < 90) return `${Math.round(minutes)}m`;
  const hours = minutes / 60;
  if (hours < 48) return `${hours < 10 ? hours.toFixed(1) : Math.round(hours)}h`;
  const days = hours / 24;
  return `${days < 10 ? days.toFixed(1) : Math.round(days)}d`;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const elapsed = Math.max(0, now - then);
  return elapsed < 60_000 ? "just now" : `${humanDuration(elapsed)} ago`;
}
