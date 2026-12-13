import type { Link } from "./core/board";
import type { FailureKind } from "./core/transport";
import type { Health, NoticeKind } from "./health";
import type { Tone } from "./prefs";
import type { Page } from "./route";

/** Screen names stay the same in both tones; the explanations change. */
export const PAGE_TITLES: Record<Page, string> = {
  now: "Now",
  jobs: "Jobs",
  approvals: "Approvals",
  activity: "Activity",
  governance: "Governance",
  ask: "Ask",
  "score-live": "Score Live",
  portfolio: "Portfolio",
  helpers: "Helpers",
  schedules: "Schedules",
  plugins: "Plugins",
  machine: "Machine",
  workspaces: "Workspaces", agents: "Agents", connections: "Connections",
  cockpit: "Cockpit",
  settings: "Settings",
};

type Status = { title: string; detail: string };

type Copy = {
  pages: Record<Page, string>;
  status: Record<Health, Status>;
};

export const LINKS: Record<Tone, Record<Link, string>> = {
  plain: { connecting: "Connecting…", live: "Updating as things happen.", polling: "Checking every few seconds." },
  expert: {
    connecting: "Opening the event channel…",
    live: "Event channel up; polling as a safety net.",
    polling: "Event channel down; polling every 4 s.",
  },
};

type Text = string | { desktop: string; web: string };

export const FAILURES: Record<Tone, Record<FailureKind, Text>> = {
  plain: {
    not_enrolled: "This desktop isn’t connected to a gateway yet.",
    signed_out: {
      desktop: "The gateway no longer accepts this desktop. Connect it again.",
      web: "You are not signed in to this gateway.",
    },
    denied: "You don’t have permission for that.",
    unavailable: "The gateway can’t be reached right now. Trying again.",
    rejected: "The gateway didn’t accept the request.",
    invalid: "The gateway sent an answer this app can’t read.",
  },
  expert: {
    not_enrolled: "No gateway credential. Run `bitcadence desktop enroll --json` with stdout redirected.",
    signed_out: {
      desktop: "The desktop identity was refused (401/403). Enroll again and revoke the old identity.",
      web: "401: no valid session or access token for this gateway.",
    },
    denied: "403: the identity lacks the required scope or role.",
    unavailable: "Gateway unreachable or failing. Retrying.",
    rejected: "The gateway refused the request.",
    invalid: "Unreadable or oversized gateway response.",
  },
};

export const COPY: Record<Tone, Copy> = {
  plain: {
    pages: {
      now: "What needs you, then what’s running.",
      jobs: "All the work your helpers are doing.",
      approvals: "Things that wait for your OK.",
      activity: "What happened, in order.",
      governance: "See what needs approval and who made recent decisions.",
      ask: "Describe what you want done, then review the plan before it starts.",
      "score-live": "Follow the plan as work moves through each stage.",
      portfolio: "Project progress and work that needs attention.",
      helpers: "Who is available and what they’re doing.",
      schedules: "When recurring work is due to run.",
      plugins: "Add-ons on this computer, and what they may run.",
      machine: "What’s running on this computer and what the job board sees.",
      connections: "Check your runtime, board access and installed terminal tools.",
      workspaces: "Open a project or return to a running session.", agents: "View sessions across projects and check installed agents.",
      cockpit: "Watch and run the terminal programs on this computer.",
      settings: "How this app looks and behaves.",
    },
    status: {
      offline: { title: "Runtime offline", detail: "The desktop isn’t connected to the runtime." },
      running: { title: "Runtime running", detail: "Your work can run." },
      starting: { title: "Runtime starting", detail: "Give it a moment." },
      stopping: { title: "Runtime stopping", detail: "Work is winding down." },
      stopped: { title: "Runtime stopped", detail: "No work will run until it is started." },
      crashed: { title: "Runtime needs help", detail: "It stopped unexpectedly. Check on this computer." },
      observing: { title: "Another runtime is in charge", detail: "This one is only watching." },
      maintenance: { title: "Maintenance", detail: "Work is held for now." },
      stop_active: { title: "Stop is on", detail: "All work is paused until a person clears stop." },
      unknown: { title: "Runtime state unclear", detail: "The runtime sent an answer this app doesn’t know." },
    },
  },
  expert: {
    pages: {
      now: "Runtime state, approval gates and running jobs.",
      jobs: "Gateway job board.",
      approvals: "Approval gates awaiting a human decision.",
      activity: "Gateway events and audit history.",
      governance: "Pending approval gates and recent audit decisions.",
      ask: "Draft and review a job plan before creating jobs.",
      "score-live": "Live dispatch, review rounds and run stages.",
      portfolio: "Project milestones, work queues and flow flags.",
      helpers: "Helper status and gateway diagnostics.",
      schedules: "Schedule state and upcoming occurrences.",
      plugins: "Runtime plugins: trust review, pause, views and actions.",
      machine: "Local runtime, worker presence, logs and inventory.",
      connections: "Check your runtime, board access and installed terminal tools.",
      workspaces: "Open a project or return to a running session.", agents: "View sessions across projects and check installed agents.",
      cockpit: "The herdr session: terminal, panes and one-off jobs.",
      settings: "Appearance, wording and per-user OS integration.",
    },
    status: {
      offline: { title: "Runtime offline", detail: "No authenticated answer from the runtime control API." },
      running: { title: "Runtime running", detail: "The supervisor reports state running." },
      starting: { title: "Runtime starting", detail: "The supervisor reports state starting." },
      stopping: { title: "Runtime stopping", detail: "Children are being stopped gracefully." },
      stopped: { title: "Runtime stopped", detail: "Deliberate stop: the bootstrap will not restart it." },
      crashed: { title: "Runtime crashed", detail: "Unexpected exit. Check bootstrap status and logs." },
      observing: { title: "Runtime observing", detail: "Another instance holds the supervisor mutex." },
      maintenance: { title: "Maintenance", detail: "Children stopped and schedules held." },
      stop_active: { title: "Stop is on", detail: "Global STOP: no spawns, schedule fires or external side effects." },
      unknown: { title: "Runtime state unclear", detail: "Unrecognized state from the runtime." },
    },
  },
};

export const NOTICES: Record<NoticeKind, { title: string; body: string }> = {
  runtime_connected: { title: "Runtime connected", body: "The desktop can see the runtime." },
  runtime_disconnected: { title: "Runtime offline", body: "The desktop lost contact with the runtime." },
  stop_active: { title: "Stop is on", body: "Work is paused until stop is cleared." },
  maintenance: { title: "Maintenance", body: "The runtime is in maintenance. Work is held." },
};
