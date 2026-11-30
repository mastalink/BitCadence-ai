import { GatewayFailure } from "../core/transport";
import type { Calendar, Helpers, JobLink, Portfolio, Schedules, ScoreRun } from "../core/workspace";
import { gatewayText as text, toJob } from "./wire";

type RecordRow = Record<string, unknown>;

function invalid(): never {
  throw new GatewayFailure("invalid");
}

function row(value: unknown): RecordRow {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordRow : invalid();
}

function rows(value: unknown): RecordRow[] {
  return Array.isArray(value) ? value.map(row) : invalid();
}

function bool(value: unknown): boolean {
  return typeof value === "boolean" ? value : invalid();
}

const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const jobs = (value: unknown): JobLink[] => rows(value).map((job) => ({ id: text(job.id), title: text(job.title) }));

export function portfolio(value: unknown): Portfolio {
  const data = row(value);
  const queues = row(data.queues);
  const cpu = row(queues.cpu);
  const gpu = row(queues.gpu);
  return {
    configured: bool(data.configured),
    warning: text(data.warning) || null,
    projects: rows(data.projects).map((project) => ({
      id: text(project.id),
      name: text(project.name),
      health: text(project.health),
      done_definition: text(project.done_definition),
      milestones: rows(project.milestones).map((item) => ({ title: text(item.title), status: text(item.status) })),
      recent_jobs: jobs(project.recent_jobs),
    })),
    flags: rows(data.flags).map((flag) => ({
      id: text(flag.id), title: text(flag.title), detail: text(flag.detail), job_id: text(flag.job_id) || null,
    })),
    queues: {
      cpu: { running: jobs(cpu.running), pending: jobs(cpu.pending) },
      gpu: { available: bool(gpu.available), running: count(gpu.running), queued: count(gpu.queued) },
    },
  };
}

export function helpers(value: unknown): Helpers {
  const data = row(value);
  return {
    helpers: rows(data.helpers).map((helper) => ({
      id: text(helper.id), name: text(helper.name), role: text(helper.role),
      word: text(helper.word), doing: text(helper.doing), last_heard: text(helper.last_heard),
    })),
    problems: rows(data.problems).map((problem) => ({
      kind: text(problem.kind), helper: text(problem.helper), summary: text(problem.summary),
    })),
  };
}

export function schedules(value: unknown): Schedules {
  const data = row(value);
  return {
    schedules: rows(data.schedules).map((schedule) => ({
      id: text(schedule.id), name: text(schedule.name), when: text(schedule.when),
      next: text(schedule.next), on: bool(schedule.on),
    })),
    timezone: text(data.timezone),
    problem: text(data.problem),
  };
}

export function calendar(value: unknown): Calendar {
  const data = row(value);
  return {
    start: text(data.start),
    days: count(data.days) ?? invalid(),
    occurrences: rows(data.occurrences).map((item) => ({
      id: text(item.id), name: text(item.name), at: text(item.at),
      timezone: text(item.timezone), utc_date: text(item.utc_date),
    })),
    truncated: bool(data.truncated),
  };
}

export function scoreRun(value: unknown): ScoreRun {
  const data = row(value);
  return {
    title: text(data.title),
    status: text(data.status),
    partial: bool(data.partial),
    tasks: rows(data.tasks).map((task) => ({
      id: text(task.id), title: text(task.title), onReject: text(task.on_reject),
      role: text(task.role), reviewRole: text(task.review_role),
    })),
    dispatch: rows(data.dispatch).map((item) => ({
      task: text(item.task), phase: text(item.phase), jobId: text(item.job_id), status: text(item.status),
    })),
    jobs: rows(data.jobs).map(toJob),
  };
}
