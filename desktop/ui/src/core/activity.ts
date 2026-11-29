// Audit feed rules ported from the console's activity screen.
import type { Tone } from "../prefs";
import { humanDuration, statusLabel, words } from "./jobs";
import type { Job, JobEvent } from "./types";

const EVENT_COPY: Record<Tone, Record<string, string>> = {
  expert: {
    created: "Created", leased: "Leased", approved: "Approved", rejected: "Rejected",
    retried: "Retried", escalated: "Escalated",
  },
  plain: {
    created: "Created", leased: "Picked up", approved: "Approved", rejected: "Declined",
    retried: "Trying again", escalated: "Handed to a person",
  },
};

export function eventLabel(event: string, tone: Tone): string {
  if (event.startsWith("status:")) return statusLabel(event.slice(7), tone);
  return EVENT_COPY[tone][event] ?? words(event);
}

export function matchesEvent(event: JobEvent, type: string, query: string): boolean {
  if (type !== "all" && event.event !== type) return false;
  const text = [event.job_id, event.job_title, event.event, event.actor_id, event.actor_role].join(" ").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((term) => text.includes(term));
}

export type FeedStats = { events24h: number; failureRate: string; medianWait: string; activeAgents: number };

export function feedStats(events: JobEvent[], jobs: Job[], now = Date.now()): FeedStats {
  const recent = events.filter((event) => now - Date.parse(event.created_at) <= 86_400_000);
  const completed = jobs.filter((job) => job.status === "completed").length;
  const failed = jobs.filter((job) => job.status === "failed").length;

  // Median approval wait: pair each job's approval request with the next decision in the fetched window.
  const asked = new Map<string, number>();
  const waits: number[] = [];
  for (const event of [...events].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
    const name = event.event.toLowerCase();
    const decision = name === "approved" || name === "rejected";
    if (!decision && name.includes("approv")) {
      asked.set(event.job_id, Date.parse(event.created_at));
    } else if (decision && asked.has(event.job_id)) {
      waits.push(Date.parse(event.created_at) - asked.get(event.job_id)!);
      asked.delete(event.job_id);
    }
  }
  waits.sort((a, b) => a - b);
  const middle = Math.floor(waits.length / 2);
  const median = waits.length % 2 ? waits[middle] : (waits[middle - 1] + waits[middle]) / 2;

  return {
    events24h: recent.length,
    failureRate: completed + failed ? `${Math.round((failed / (completed + failed)) * 100)}%` : "—",
    medianWait: waits.length ? humanDuration(median) : "—",
    activeAgents: new Set(recent.map((event) => event.actor_id).filter(Boolean)).size,
  };
}
