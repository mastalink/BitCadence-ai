window.__TAURI_ISOLATION_HOOK__ = (message) => {
  const { cmd, payload } = message;
  const isRecord = payload != null && typeof payload === "object" && !Array.isArray(payload);
  if (["runtime_status", "gateway_job_sample", "gateway_next_event"].includes(cmd)) {
    if (payload == null || (isRecord && Object.keys(payload).length === 0)) {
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
