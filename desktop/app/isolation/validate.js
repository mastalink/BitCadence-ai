window.__TAURI_ISOLATION_HOOK__ = (message) => {
  const { cmd, payload } = message;
  const isRecord = payload != null && typeof payload === "object" && !Array.isArray(payload);
  const only = (key) => isRecord && Object.keys(payload).length === 1 && Object.hasOwn(payload, key);
  const noArguments = [
    "runtime_status",
    "openshell_snapshot",
    "openshell_release_snapshot",
    "open_release_monitor",
    "machine_overview",
    "machine_inventory",
    "gateway_jobs",
    "gateway_operator",
    "gateway_portfolio",
    "gateway_helpers",
    "gateway_schedules",
    "gateway_schedule_calendar",
    "gateway_approvals",
    "gateway_events",
    "gateway_next_event",
    "plugin_list",
    "next_navigation",
    "integration_status",
    "agent_profiles", "agent_folder", "agent_sessions",
    "cockpit_status",
    "cockpit_panes",
  ];
  const switches = ["set_link_handler", "set_native_notifications", "set_close_to_tray"];
  const notices = ["runtime_connected", "runtime_disconnected", "stop_active", "maintenance", "test"];
  // Names, fingerprints and run identifiers have one canonical form each.
  const name = /^[a-z][a-z0-9-]{0,63}$/;
  const fingerprint = /^[0-9a-f]{64}$/;
  const runId = /^[0-9a-f]{32}$/;
  const text = (value, pattern) => typeof value === "string" && pattern.test(value);
  const exactly = (...keys) =>
    isRecord && Object.keys(payload).length === keys.length && keys.every((key) => Object.hasOwn(payload, key));
  const parameters = (value) =>
    value != null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length <= 32 &&
    Object.entries(value).every(([key, item]) =>
      name.test(key) &&
      (typeof item === "boolean" || Number.isSafeInteger(item) || (typeof item === "string" && item.length <= 512)));
  const controls = ["stop", "enter_maintenance", "leave_maintenance"];
  const jobId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const paneId = /^[A-Za-z0-9_.:][A-Za-z0-9_.:-]{0,63}$/;
  const jobLabel = /^[A-Za-z0-9]([A-Za-z0-9 _.:-]{0,62}[A-Za-z0-9_.:-])?$/;
  const hidden = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;
  const whole = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
  const sized = (value, max) => typeof value === "string" && value.length >= 1 && value.length <= max;
  const session = () => whole(payload.session, 4294967295);
  const size = () => whole(payload.columns, 500) && whole(payload.rows, 300);
  const agent = () => typeof payload.id === "string" && jobId.test(payload.id);
  const cockpit = {
    "agent_start": () => exactly("id", "profile", "folder") && agent() &&
      ["Codex", "Claude", "PowerShell", "Grok", "Gemini Beast", "Gemini Studio 5", "Gemini Studio 6", "Gemini Studio 7", "Gemini Studio 8"].includes(payload.profile) && sized(payload.folder, 512) && !hidden.test(payload.folder),
    "agent_meter": () => exactly("id") && agent(),
    "agent_read": () => exactly("id", "cursor") && agent() && Number.isSafeInteger(payload.cursor) && payload.cursor >= 0,
    "agent_write": () => exactly("id", "data") && agent() && sized(payload.data, 8192),
    "agent_resize": () => exactly("id", "columns", "rows") && agent() && size(),
    "agent_changes": () => only("id") && agent(),
    "agent_stop": () => only("id") && agent(),
    "cockpit_pane_read": () => only("paneId") && typeof payload.paneId === "string" && paneId.test(payload.paneId),
    "cockpit_run_job": () =>
      exactly("label", "command") &&
      typeof payload.label === "string" &&
      jobLabel.test(payload.label) &&
      sized(payload.command, 1024) &&
      !hidden.test(payload.command),
    "cockpit_terminal_open": () => exactly("columns", "rows") && size(),
    "cockpit_terminal_read": () => only("session") && session(),
    "cockpit_terminal_write": () => exactly("session", "data") && session() && sized(payload.data, 8192),
    "cockpit_terminal_resize": () => exactly("session", "columns", "rows") && session() && size(),
    "cockpit_terminal_close": () => only("session") && session(),
  };
  if (Object.hasOwn(cockpit, cmd)) {
    if (cockpit[cmd]()) {
      return message;
    }
  } else if (noArguments.includes(cmd)) {
    if (payload == null || (isRecord && Object.keys(payload).length === 0)) {
      return message;
    }
  } else if (cmd === "worker_setup_plan" && only("id") && text(payload.id, name)) {
    return message;
  } else if (cmd === "worker_setup_apply" && exactly("id", "action") &&
      text(payload.id, name) && ["setup", "repair", "recover"].includes(payload.action)) {
    return message;
  } else if (cmd === "gateway_job" && only("jobId") && text(payload.jobId, jobId)) {
    return message;
  } else if (cmd === "gateway_job_action" && only("action")) {
    const action = payload.action;
    const objectKeys = (obj, ...keys) => obj && typeof obj === "object" && !Array.isArray(obj) &&
      Object.keys(obj).length === keys.length && keys.every((key) => Object.hasOwn(obj, key));
    const worker = /^[a-zA-Z0-9_.-]{1,128}$/;
    const target = (t) => objectKeys(t, "role", "worker") && text(t.role, worker) &&
      (t.worker === null || text(t.worker, worker));
    if (action && text(action.id, jobId)) {
      if (objectKeys(action, "kind", "id") && ["approve", "retry"].includes(action.kind)) return message;
      if (objectKeys(action, "kind", "id", "reason") && action.kind === "reject" &&
          typeof action.reason === "string" && action.reason.length <= 500) return message;
      if (objectKeys(action, "kind", "id", "target") && action.kind === "reassign" &&
          target(action.target)) return message;
      if (objectKeys(action, "kind", "id", "title", "instructions", "target", "approval") &&
          action.kind === "create" && sized(action.title, 240) && sized(action.instructions, 24000) &&
          target(action.target) && typeof action.approval === "boolean") return message;
    }
  } else if (cmd === "plugin_pause") {
    if (exactly("plugin") && text(payload.plugin, name)) {
      return message;
    }
  } else if (cmd === "plugin_approve" || cmd === "plugin_enable") {
    if (exactly("plugin", "trust") && text(payload.plugin, name) && text(payload.trust, fingerprint)) {
      return message;
    }
  } else if (cmd === "plugin_run_action") {
    if (
      exactly("plugin", "action", "trust", "parameters") && text(payload.plugin, name) &&
      text(payload.action, name) && text(payload.trust, fingerprint) && parameters(payload.parameters)
    ) {
      return message;
    }
  } else if (cmd === "plugin_action_result") {
    if (exactly("run") && text(payload.run, runId)) {
      return message;
    }
  } else if (cmd === "machine_control") {
    if (only("action") && controls.includes(payload.action)) {
      return message;
    }
  } else if (switches.includes(cmd)) {
    if (only("enabled") && typeof payload.enabled === "boolean") {
      return message;
    }
  } else if (cmd === "gateway_job_events") {
    if (only("jobId") && typeof payload.jobId === "string" && jobId.test(payload.jobId)) {
      return message;
    }
  } else if (cmd === "notify") {
    if (only("kind") && notices.includes(payload.kind)) {
      return message;
    }
  } else if (
    cmd === "report_first_paint" &&
    isRecord &&
    Object.keys(payload).length === 3 &&
    Number.isFinite(payload.firstPaintMs) &&
    payload.firstPaintMs >= 0 &&
    Number.isFinite(payload.firstContentfulPaintMs) &&
    payload.firstContentfulPaintMs >= payload.firstPaintMs &&
    typeof payload.offlineVisible === "boolean"
  ) {
    return message;
  }
  throw new Error("Desktop IPC request denied");
};
