// Native IPC transport. The native bridge holds the credential and chooses the host and path;
// this side only calls typed operations. Native job writes use a separate operator credential.
// Plugin requests go to the local runtime through the bridge, which confirms owner operations natively.
import { invoke } from "@tauri-apps/api/core";
import { GatewayFailure, type FailureKind, type JobAction, type Transport, type Watcher } from "../core/transport";
import type { ActionResult, Outcome, Overview, PluginClient } from "../core/plugins";
import type { Approvals, Job, JobEvent } from "../core/types";
import type { Calendar, Helpers, Portfolio, Schedules } from "../core/workspace";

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

// Failures stay the bridge's fixed error names (`PluginError`).
const plugins: PluginClient = {
  list: () => invoke<Overview>("plugin_list"),
  pause: (plugin) => invoke<void>("plugin_pause", { plugin }),
  approve: (plugin, trust) => invoke<Outcome>("plugin_approve", { plugin, trust }),
  enable: (plugin, trust) => invoke<Outcome>("plugin_enable", { plugin, trust }),
  run: (plugin, action, trust, parameters) =>
    invoke<Outcome>("plugin_run_action", { plugin, action, trust, parameters }),
  result: (run) => invoke<ActionResult>("plugin_action_result", { run }),
};

export const desktopTransport: Transport = {
  plugins,
  kind: "desktop",
  // The gateway routes events per identity, so a read-only identity may hear little: keep reading often.
  liveMs: 10_000,
  jobs: () => call<Job[]>("gateway_jobs"),
  job: (id) => call<Job>("gateway_job", { jobId: id }),
  operatorReady: () => call<boolean>("gateway_operator"),
  desktopAction: async (action: JobAction) => {
    try {
      return await invoke<{ id: string | null }>("gateway_job_action", { action });
    } catch (reason) {
      const messages: Record<string, string> = {
        operator_required: "Enroll an operator for this gateway to manage jobs.",
        job_changed: "The gateway declined the operation. Refresh and check the current job state.",
        action_cancelled: "Confirmation declined.",
        rejected: "The gateway refused the operator credential or scope.",
        denied: "The requested operation or input is invalid.",
      };
      throw new GatewayFailure("denied", typeof reason === "string" && messages[reason]
        ? messages[reason] : "The gateway did not acknowledge the operation. Check the board before trying again.");
    }
  },
  approvals: async () => {
    const view = await call<Approvals>("gateway_approvals");
    if (!Array.isArray(view?.jobs) || typeof view.truncated !== "boolean") throw new GatewayFailure("invalid");
    return view;
  },
  events: () => call<JobEvent[]>("gateway_events"),
  jobEvents: (id) => call<JobEvent[]>("gateway_job_events", { jobId: id }),
  workspace: {
    portfolio: () => call<Portfolio>("gateway_portfolio"),
    helpers: () => call<Helpers>("gateway_helpers"),
    schedules: () => call<Schedules>("gateway_schedules"),
    calendar: () => call<Calendar>("gateway_schedule_calendar"),
  },
  watch,
};
