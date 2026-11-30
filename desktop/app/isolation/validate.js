window.__TAURI_ISOLATION_HOOK__ = (message) => {
  const { cmd, payload } = message;
  const isRecord = payload != null && typeof payload === "object" && !Array.isArray(payload);
  const only = (key) => isRecord && Object.keys(payload).length === 1 && Object.hasOwn(payload, key);
  const noArguments = [
    "runtime_status",
    "machine_overview",
    "machine_inventory",
    "gateway_jobs",
    "gateway_approvals",
    "gateway_events",
    "gateway_next_event",
    "plugin_list",
    "next_navigation",
    "integration_status",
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
  if (noArguments.includes(cmd)) {
    if (payload == null || (isRecord && Object.keys(payload).length === 0)) {
      return message;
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
