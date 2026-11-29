// Native IPC transport. The native bridge holds the credential and chooses the host and path;
// this side only names one of its typed reads. The desktop identity is read-only, so there is no `decide`.
import { invoke } from "@tauri-apps/api/core";
import { GatewayFailure, type FailureKind, type Transport, type Watcher } from "../core/transport";
import type { Approvals, Job, JobEvent } from "../core/types";

const RETRY_MS = 4_000;
const SPACING_MS = 500;

/** The bridge's fixed error names (`GatewayError`). "rejected" is a refused identity (401 or 403). */
const KINDS: Record<string, FailureKind> = {
  not_enrolled: "not_enrolled",
  credential_unavailable: "not_enrolled",
  denied: "denied",
  unavailable: "unavailable",
  rejected: "signed_out",
  invalid_response: "invalid",
};

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw new GatewayFailure((typeof error === "string" && KINDS[error]) || "unavailable");
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function watch(watcher: Watcher) {
  let watching = true;
  void (async () => {
    while (watching) {
      try {
        // Resolves on the next gateway event, or "idle" after a short native wait.
        const event = await invoke<string>("gateway_next_event");
        if (!watching) return;
        if (event !== "activity" && event !== "idle") throw new Error("unknown signal");
        watcher.up();
        if (event === "activity") watcher.activity();
        await wait(SPACING_MS);
      } catch {
        if (!watching) return;
        watcher.down();
        await wait(RETRY_MS);
      }
    }
  })();
  return () => {
    watching = false;
  };
}

export const desktopTransport: Transport = {
  kind: "desktop",
  // The gateway routes events per identity, so a read-only identity may hear little: keep reading often.
  liveMs: 10_000,
  jobs: () => call<Job[]>("gateway_jobs"),
  approvals: () => call<Approvals>("gateway_approvals"),
  events: () => call<JobEvent[]>("gateway_events"),
  jobEvents: (id) => call<JobEvent[]>("gateway_job_events", { jobId: id }),
  watch,
};
