// Gateway rows -> screen shapes, for the web build. The desktop applies the same projection natively
// (crates/bcd-gateway/src/project.rs); desktop/tests/fixtures/projection.json holds both to one result.
import type { Job, JobEvent } from "../core/types";

const MAX_TEXT = 8_000;
const TOKEN = /mco_tok_[A-Za-z0-9_-]*/g;
const SENSITIVE = /[{}[\]\n]|mco_tok_|bearer |(?:token|password|secret)\s*[:=]/i;

type Row = Record<string, unknown>;

const record = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};

/** The first non-empty string, with gateway tokens removed and the length bounded. */
function text(...values: unknown[]): string {
  const found = values.find((value): value is string => typeof value === "string" && value !== "") ?? "";
  return Array.from(found.replace(TOKEN, "[redacted]")).slice(0, MAX_TEXT).join("");
}

export { text as gatewayText };

const whole = (value: unknown, fallback: number) => (Number.isSafeInteger(value) ? (value as number) : fallback);

export function toJob(value: unknown): Job {
  const row = record(value);
  const input = record(row.input_payload);
  const output = record(row.output_payload);
  const score = record(input.score);
  const flow = record(input.workflow);
  const progress = record(output.progress);
  const sentence = [output.progress, progress.message].find((item): item is string => typeof item === "string");
  return {
    id: text(row.id),
    title: text(row.title),
    description: text(row.description, input.prompt),
    status: text(row.status),
    target_agent_role: text(row.target_agent_role),
    target_agent_id: text(row.target_agent_id),
    source_agent_id: text(row.source_agent_id),
    leased_by_instance_id: text(row.leased_by_instance_id),
    priority: whole(row.priority, 0),
    created_at: text(row.created_at),
    updated_at: text(row.updated_at),
    started_at: text(row.started_at),
    completed_at: text(row.completed_at),
    approved_by: text(row.approved_by),
    error_message: text(row.error_message),
    progress: sentence && !SENSITIVE.test(sentence) ? text(sentence) : "",
    progress_at: text(progress.at, row.progress_at),
    result: text(output.result, output.output),
    score_run: text(score.run_id),
    score_id: text(score.score_id),
    attempt: whole(score.attempt, 1),
    workflow: text(row.workflow, flow.name, flow.run),
  };
}

export function toEvent(value: unknown): JobEvent {
  const row = record(value);
  return {
    id: typeof row.id === "number" ? String(row.id) : text(row.id),
    job_id: text(row.job_id),
    event: text(row.event),
    actor_id: text(row.actor_id),
    actor_role: text(row.actor_role),
    created_at: text(row.created_at),
    job_title: text(row.job_title),
    job_status: text(row.job_status),
  };
}
