// The built desktop page under the desktop's CSP, with the native side replaced by a recorder.
import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { toEvent, toJob } from "../src/transport/wire";
import type { Overview } from "../src/core/plugins";
import type { Job, JobEvent } from "../src/core/types";

const CSP = (
  JSON.parse(readFileSync(new URL("../../app/tauri.conf.json", import.meta.url), "utf8")) as {
    app: { security: { csp: string } };
  }
).app.security.csp;

export const JOB = "0f8fad5b-d9cb-469f-a165-70867728950e";
export const GATE = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export function sample() {
  const jobs: Job[] = [
    toJob({
      id: JOB, title: "Draft the weekly summary", description: "Collect the week's changes and write them up.",
      status: "in_progress", target_agent_role: "writer", created_at: ago(30), started_at: ago(2),
      output_payload: { progress: "Reading the change list." },
    }),
    toJob({
      id: GATE, title: "Publish the release page", description: "Publish after a person agrees.",
      status: "needs_approval", target_agent_role: "publisher", requires_approval: true, created_at: ago(12),
    }),
    toJob({
      id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", title: "Check the install page", status: "failed",
      target_agent_role: "reviewer", error_message: "The page did not load.", created_at: ago(90),
    }),
    toJob({
      id: "16fd2706-8baf-433b-82eb-8c7fada847da", title: "Tidy the example data", status: "completed",
      target_agent_role: "writer", approved_by: "operator", created_at: ago(300),
    }),
  ];
  const events: JobEvent[] = [
    toEvent({ id: 2, job_id: GATE, event: "created", actor_id: "planner", created_at: ago(12), job_title: "Publish the release page" }),
    toEvent({ id: 1, job_id: JOB, event: "leased", actor_id: "writer-1", created_at: ago(2), job_title: "Draft the weekly summary" }),
  ];
  return { jobs, events };
}

export type Mock = {
  installed?: boolean;
  runtime?: { state: string; stop_active: boolean; maintenance: boolean };
  data?: ReturnType<typeof sample>;
  /** The push channel fails until a test brings it up. */
  socketDown?: boolean;
  /** Every gateway read fails with this native error name. */
  gatewayError?: string;
  /** herdr is found on this computer. Without it the native side answers nothing about a cockpit. */
  herdr?: boolean;
  loseLaunchReply?: boolean;
  hangFirstRead?: boolean;
  quotaStream?: boolean;
  operator?: boolean;
  plugins?: Overview;
  pluginError?: string;
  /** The owner answers no in the native dialog. */
  declined?: boolean;
};

export type Win = Window & {
  isTauri?: boolean;
  __TAURI_INTERNALS__?: unknown;
  calls: [string, unknown][];
  routes: unknown[];
  violations: string[];
  board: ReturnType<typeof sample>;
  socketDown: boolean;
  plugins: Overview;
};

export async function open(page: Page, hash = "", mock: Mock = {}) {
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": CSP } });
  });
  await page.addInitScript((mock: Mock) => {
    const win = window as unknown as Win;
    const system = { links: false, notifications: false };
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    win.calls = [];
    win.routes = [];
    win.violations = [];
    win.board = mock.data ?? { jobs: [], events: [] };
    win.socketDown = mock.socketDown ?? false;
    win.plugins = mock.plugins ?? { plugins: [], owner: null };
    document.addEventListener("securitypolicyviolation", (event) => win.violations.push(event.violatedDirective));
    win.isTauri = true;
    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { enabled?: boolean; jobId?: string; plugin?: string; session?: number }) => {
        win.calls.push([cmd, args]);
        if (cmd === "report_first_paint") return mock.installed === true;
        if (cmd === "agent_profiles") return [["Codex", true], ["Claude", true], ["PowerShell", true]];
        if (cmd === "agent_folder") return "C:\\Projects\\Orchard";
        if (cmd.startsWith("agent_")) {
          type Agent = { id: string; folder: string; profile: string; ended: boolean };
          const sessions: Agent[] = JSON.parse(sessionStorage.getItem("test.sessions") || "[]");
          const request = args as unknown as Agent & { cursor: number };
          if (cmd === "agent_sessions") return sessions;
          if (mock.quotaStream && cmd === "agent_meter")
            return "Weekly Limit Remaining 64% 2026-12-14T17:03:12Z\r\n";
          if (cmd === "agent_changes") return { branch: "main", truncated: false, files: [
            ["MM", "src/feature.ts"], ["??", "notes.md"], [" D", "old file.txt"],
          ] };
          if (cmd === "agent_start") {
            const started = { ...request, ended: false };
            sessionStorage.setItem("test.sessions", JSON.stringify([...sessions, started]));
            if (mock.loseLaunchReply) throw "Session host timed out.";
            return started;
          }
          if (cmd === "agent_read") {
            if (mock.hangFirstRead) {
              mock.hangFirstRead = false;
              return new Promise(() => {});
            }
            await pause(120);
            if (mock.quotaStream) {
              const ended = request.id === "meter";
              const output = ended ? "Weekly Limit Remaining 60% 2026-12-14T17:03:12Z" :
                request.cursor < 100 ? "Weekly limit: 90% left (resets 07:00 20 Dec)" :
                "Weekly limit: 72% left (resets 07:00 20 Dec)";
              const bytes = Array.from(new TextEncoder().encode("\r\x1b[2K" + output));
              return {bytes, cursor: request.cursor + bytes.length, ended, lost:false};
            }
            const bytes = request.cursor ? [] : Array.from(new TextEncoder().encode("Ready\r\n"));
            return { bytes, cursor: request.cursor + bytes.length, ended: false, lost: false };
          }
          if (cmd === "agent_stop") {
            sessionStorage.setItem("test.sessions", JSON.stringify(sessions.map(s => s.id === request.id ? { ...s, ended: true } : s)));
          }
          return null;
        }
        if (mock.herdr && cmd.startsWith("cockpit_")) {
          if (cmd === "cockpit_status") return { available: true, session: "example" };
          if (cmd === "cockpit_panes") {
            return { server_running: true, panes: [{ id: "w1:p1", label: "example-watcher", workspace: "services", agent_status: "idle" }] };
          }
          if (cmd === "cockpit_pane_read") return "watcher: 3 files checked";
          if (cmd === "cockpit_run_job") return { outcome: "started", pane_id: "w1:p2" };
          if (cmd === "cockpit_terminal_open") return 1;
          if (cmd === "cockpit_terminal_read") {
            await pause(100);
            const first = win.calls.filter(([name]) => name === cmd).length === 1;
            const text = first ? "\u001b[38;2;120;200;160mexample herdr session\u001b[0m\r\n$ " : "";
            return new TextEncoder().encode(text).buffer;
          }
          return null;
        }
        if (cmd === "runtime_status") {
          if (!mock.runtime) throw "offline";
          return mock.runtime;
        }
        if (cmd === "next_navigation") {
          await pause(50);
          return win.routes.shift() ?? null;
        }
        if (cmd.startsWith("gateway_")) {
          if (mock.gatewayError) throw mock.gatewayError;
          if (cmd === "gateway_next_event") {
            await pause(200);
            if (win.socketDown) throw "unavailable";
            return "idle";
          }
          if (cmd === "gateway_jobs") return win.board.jobs;
          if (cmd === "gateway_operator") return mock.operator === true;
          if (cmd === "gateway_job") return win.board.jobs.find((job) => job.id === args.jobId);
          if (cmd === "gateway_job_action") {
            if (!mock.operator) throw "operator_required";
            if (mock.declined) throw "action_cancelled";
            const { action } = args as unknown as { action: import("../src/core/transport").JobAction };
            if (action.kind === "create") {
              const now = new Date().toISOString();
              win.board.jobs.unshift({
                id: action.id, title: action.title, description: action.instructions,
                status: action.approval ? "needs_approval" : "pending",
                target_agent_role: action.target.role, target_agent_id: action.target.worker ?? "",
                source_agent_id: "test-operator", leased_by_instance_id: "", priority: 0,
                created_at: now, updated_at: now, started_at: "", completed_at: "",
                approved_by: "", error_message: "", progress: "", progress_at: "", result: "",
                score_run: "", score_id: "", attempt: 0, workflow: "",
              });
              return { id: action.id };
            }
            const job = win.board.jobs.find((item) => item.id === action.id);
            if (!job) throw "job_changed";
            if (action.kind === "reassign") {
              job.target_agent_role = action.target.role;
              job.target_agent_id = action.target.worker ?? "";
            }
            job.status = action.kind === "reject" ? "rejected" : "pending";
            return { id: null };
          }
          if (cmd === "gateway_approvals") {
            return { jobs: win.board.jobs.filter((job) => job.status === "needs_approval"), truncated: false };
          }
          if (cmd === "gateway_events") return win.board.events;
          if (cmd === "gateway_portfolio") return {
            configured: true,
            warning: null,
            projects: [{
              id: "example", name: "Example project", health: "green",
              done_definition: "Publish the example.",
              milestones: [{ title: "Review the draft", status: "next" }],
              recent_jobs: win.board.jobs.slice(0, 1).map(({ id, title }) => ({ id, title })),
            }],
            flags: [],
            queues: { cpu: { running: [], pending: [] }, gpu: { available: false, running: null, queued: null } },
          };
          if (cmd === "gateway_helpers") return {
            helpers: [{ id: "example-worker", name: "Example worker", role: "writer", word: "Ready",
              doing: "Waiting for work.", last_heard: "just now" }],
            problems: [],
          };
          if (cmd === "gateway_schedules") return {
            schedules: [{ id: "weekly-report", name: "Weekly report", when: "Every Monday", next: "Tomorrow", on: true }],
            timezone: "UTC", problem: "",
          };
          if (cmd === "gateway_schedule_calendar") return {
            start: "2026-01-05", days: 7, truncated: false,
            occurrences: [{ id: "weekly-report", name: "Weekly report", at: "2026-01-05T08:00:00Z",
              timezone: "UTC", utc_date: "2026-01-05" }],
          };
          if (cmd === "gateway_job_events") return win.board.events.filter((event) => event.job_id === args.jobId);
        }
        if (cmd === "plugin_list") {
          if (mock.pluginError) throw mock.pluginError;
          return win.plugins;
        }
        if (cmd === "plugin_pause") {
          for (const plugin of win.plugins.plugins) {
            if (plugin.id === args.plugin) Object.assign(plugin, { state: "paused", paused_by_owner: true });
          }
          return null;
        }
        if (cmd === "plugin_approve" || cmd === "plugin_enable") {
          if (mock.declined) return { confirmed: false, run: null };
          for (const plugin of win.plugins.plugins) {
            if (plugin.id !== args.plugin) continue;
            const trust = plugin.candidate?.trust ?? plugin.trust;
            Object.assign(plugin, { state: "ready", paused_by_owner: false, trust, candidate: null });
          }
          return { confirmed: true, run: null };
        }
        if (cmd === "plugin_run_action") {
          return mock.declined ? { confirmed: false, run: null } : { confirmed: true, run: "0".repeat(32) };
        }
        if (cmd === "plugin_action_result") return { plugin: "example-hello", action: "greet", outcome: "ok" };
        if (cmd === "integration_status") return { ...system };
        if (cmd === "set_link_handler") system.links = args.enabled === true;
        if (cmd === "set_native_notifications") system.notifications = args.enabled === true;
        return null;
      },
    };
  }, mock);
  await page.goto(`/${hash}`);
  if (!mock.installed) await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

export const calls = (page: Page) => page.evaluate(() => (window as unknown as Win).calls);
