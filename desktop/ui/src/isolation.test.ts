import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

function loadIsolation() {
  const window = { __TAURI_ISOLATION_HOOK__: (message: unknown) => message };
  const script = readFileSync(new URL("../../app/isolation/validate.js", import.meta.url), "utf8");
  runInNewContext(script, { window });
  return window.__TAURI_ISOLATION_HOOK__;
}

test("isolation validates the native paint report", () => {
  const validate = loadIsolation();
  const report = {
    cmd: "report_first_paint",
    payload: { firstPaintMs: 10, firstContentfulPaintMs: 12, offlineVisible: true },
  };
  expect(validate(report)).toBe(report);
  expect(() => validate({ ...report, payload: { ...report.payload, extra: true } })).toThrow("Desktop IPC request denied");
  expect(() => validate({ ...report, payload: { ...report.payload, firstPaintMs: 15 } })).toThrow("Desktop IPC request denied");
});

test("isolation allows only argument-free native reads", () => {
  const validate = loadIsolation();
  for (const cmd of ["runtime_status", "gateway_job_sample", "gateway_next_event"]) {
    const request = { cmd, payload: {} };
    expect(validate(request)).toBe(request);
    expect(() => validate({ cmd, payload: { method: "POST" } })).toThrow("Desktop IPC request denied");
    expect(() => validate({ cmd, payload: { url: "https://gateway.example" } })).toThrow("Desktop IPC request denied");
    expect(() => validate({ cmd, payload: [] })).toThrow("Desktop IPC request denied");
  }
  for (const cmd of ["gateway_request", "runtime_stop", "plugin:event|emit"]) {
    expect(() => validate({ cmd, payload: {} })).toThrow("Desktop IPC request denied");
  }
});
