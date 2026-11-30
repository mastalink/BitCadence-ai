export type JobLink = { id: string; title: string };

export type Portfolio = {
  configured: boolean;
  warning: string | null;
  projects: {
    id: string;
    name: string;
    health: string;
    done_definition: string;
    milestones: { title: string; status: string }[];
    recent_jobs: JobLink[];
  }[];
  flags: { id: string; title: string; detail: string; job_id: string | null }[];
  queues: {
    cpu: { running: JobLink[]; pending: JobLink[] };
    gpu: { available: boolean; running: number | null; queued: number | null };
  };
};

export type Helpers = {
  helpers: { id: string; name: string; role: string; word: string; doing: string; last_heard: string }[];
  problems: { kind: string; helper: string; summary: string }[];
};

export type Schedules = {
  schedules: { id: string; name: string; when: string; next: string; on: boolean }[];
  timezone: string;
  problem: string;
};

export type Calendar = {
  start: string;
  days: number;
  occurrences: { id: string; name: string; at: string; timezone: string; utc_date: string }[];
  truncated: boolean;
};

export type Workspace = {
  portfolio: () => Promise<Portfolio>;
  helpers: () => Promise<Helpers>;
  schedules: () => Promise<Schedules>;
  calendar: () => Promise<Calendar>;
};

export type ScoreRun = {
  title: string;
  status: string;
  partial: boolean;
  tasks: { id: string; title: string; onReject: string; role: string; reviewRole: string }[];
  dispatch: { task: string; phase: string; jobId: string; status: string }[];
  jobs: import("./types").Job[];
};
