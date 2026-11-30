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
    "cockpit_status",
    "cockpit_panes",
  ];
  const switches = ["set_link_handler", "set_native_notifications", "set_close_to_tray"];
  const notices = ["runtime_connected", "runtime_disconnected", "stop_active", "maintenance", "test"];
  const controls = ["stop", "enter_maintenance", "leave_maintenance"];
  const jobId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const paneId = /^[A-Za-z0-9_.:][A-Za-z0-9_.:-]{0,63}$/;
  const jobLabel = /^[A-Za-z0-9]([A-Za-z0-9 _.:-]{0,62}[A-Za-z0-9_.:-])?$/;
  const hidden = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;
  const whole = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
  const text = (value, max) => typeof value === "string" && value.length >= 1 && value.length <= max;
  const exactly = (...keys) =>
    isRecord && Object.keys(payload).length === keys.length && keys.every((key) => Object.hasOwn(payload, key));
  const session = () => whole(payload.session, 4294967295);
  const size = () => whole(payload.columns, 500) && whole(payload.rows, 300);
  const cockpit = {
    "cockpit_pane_read": () => only("paneId") && typeof payload.paneId === "string" && paneId.test(payload.paneId),
    "cockpit_run_job": () =>
      exactly("label", "command") &&
      typeof payload.label === "string" &&
      jobLabel.test(payload.label) &&
      text(payload.command, 1024) &&
      !hidden.test(payload.command),
    "cockpit_terminal_open": () => exactly("columns", "rows") && size(),
    "cockpit_terminal_read": () => only("session") && session(),
    "cockpit_terminal_write": () => exactly("session", "data") && session() && text(payload.data, 8192),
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
