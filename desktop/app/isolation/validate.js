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
    "next_navigation",
    "integration_status",
  ];
  const switches = ["set_link_handler", "set_native_notifications", "set_close_to_tray"];
  const notices = ["runtime_connected", "runtime_disconnected", "stop_active", "maintenance", "test"];
  const controls = ["stop", "enter_maintenance", "leave_maintenance"];
  const jobId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (noArguments.includes(cmd)) {
    if (payload == null || (isRecord && Object.keys(payload).length === 0)) {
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
