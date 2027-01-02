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

test("isolation allows only the typed shell commands", () => {
  const validate = loadIsolation();
  for (const cmd of ["set_link_handler", "set_native_notifications", "set_close_to_tray"]) {
    const request = { cmd, payload: { enabled: false } };
    expect(validate(request)).toBe(request);
    for (const payload of [{}, { enabled: "true" }, { enabled: true, path: "x" }, { other: true }, [true], null]) {
      expect(() => validate({ cmd, payload })).toThrow("Desktop IPC request denied");
    }
  }
  for (const kind of ["runtime_connected", "runtime_disconnected", "stop_active", "maintenance", "test"]) {
    const request = { cmd: "notify", payload: { kind } };
    expect(validate(request)).toBe(request);
  }
  for (const payload of [{}, { kind: "custom" }, { kind: ["test"] }, { kind: "test", body: "x" }, { title: "x" }, null]) {
    expect(() => validate({ cmd: "notify", payload })).toThrow("Desktop IPC request denied");
  }
});

test("every command the app registers is covered by the hook and the capability", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const registered = [...read("../../app/src/main.rs").matchAll(/generate_handler!\[([\s\S]*?)\]/g)]
    .flatMap(([, commands]) => commands.split(",").map((name) => name.trim().split("::").at(-1) ?? ""))
    .filter((name, index, all) => Boolean(name) && all.indexOf(name) === index);
  const hook = read("../../app/isolation/validate.js");
  const capability = JSON.parse(read("../../app/capabilities/main.json")) as { permissions: string[] };
  const build = read("../../app/build.rs");
  for (const name of registered) {
    expect(hook, name).toContain(`"${name}"`);
    expect(build, name).toContain(`"${name}"`);
  }
  // Nothing beyond the app's own commands is granted: no core or plugin permissions.
  expect(capability.permissions.sort()).toEqual(registered.map((name) => `allow-${name.replaceAll("_", "-")}`).sort());
});

test("isolation allows only argument-free native reads", () => {
  const validate = loadIsolation();
  const reads = [
    "runtime_status", "openshell_snapshot", "openshell_release_snapshot", "open_release_monitor", "gateway_jobs", "gateway_approvals", "gateway_events", "gateway_next_event",
    "gateway_portfolio", "gateway_helpers", "gateway_schedules", "gateway_schedule_calendar",
    "next_navigation", "integration_status", "plugin_list",
  ];
  for (const cmd of reads) {
    const request = { cmd, payload: {} };
    expect(validate(request)).toBe(request);
    expect(() => validate({ cmd, payload: { method: "POST" } })).toThrow("Desktop IPC request denied");
    expect(() => validate({ cmd, payload: { url: "https://gateway.example" } })).toThrow("Desktop IPC request denied");
    expect(() => validate({ cmd, payload: [] })).toThrow("Desktop IPC request denied");
  }
  for (const cmd of ["gateway_request", "gateway_job_sample", "gateway_approve", "runtime_stop", "plugin:event|emit"]) {
    expect(() => validate({ cmd, payload: {} })).toThrow("Desktop IPC request denied");
  }
});

test("isolation allows fixed Machine reads and runtime actions only", () => {
  const validate = loadIsolation();
  for (const cmd of ["machine_overview", "machine_inventory"]) {
    const request = { cmd, payload: {} };
    expect(validate(request)).toBe(request);
    expect(() => validate({ cmd, payload: { path: "/v1/runtime" } })).toThrow("Desktop IPC request denied");
  }
  for (const action of ["stop", "enter_maintenance", "leave_maintenance"]) {
    const request = { cmd: "machine_control", payload: { action } };
    expect(validate(request)).toBe(request);
    expect(() => validate({ ...request, payload: { action, confirmed: true } })).toThrow("Desktop IPC request denied");
  }
  for (const action of ["start", "rollback", "delete_task", { enabled: true }]) {
    expect(() => validate({ cmd: "machine_control", payload: { action } })).toThrow("Desktop IPC request denied");
  }
});

test("a job history read takes exactly one canonical job id", () => {
  const validate = loadIsolation();
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const request = { cmd: "gateway_job_events", payload: { jobId: id } };
  expect(validate(request)).toBe(request);
  for (const payload of [
    {}, null, [id], { jobId: id.toUpperCase() }, { jobId: `${id}/../x` }, { jobId: `${id}?all=1` },
    { jobId: 5 }, { jobId: [id] }, { jobId: id, method: "POST" }, { job_id: id },
  ]) {
    expect(() => validate({ cmd: "gateway_job_events", payload })).toThrow("Desktop IPC request denied");
  }
});

test("isolation allows only the typed cockpit requests", () => {
  const validate = loadIsolation();
  const valid: [string, object][] = [
    ["cockpit_status", {}],
    ["cockpit_panes", {}],
    ["cockpit_pane_read", { paneId: "w1:p2" }],
    ["cockpit_run_job", { label: "example job-1", command: "python example.py --all" }],
    ["cockpit_terminal_open", { columns: 80, rows: 24 }],
    ["cockpit_terminal_read", { session: 1 }],
    ["cockpit_terminal_write", { session: 1, data: "\u0003" }],
    ["cockpit_terminal_resize", { session: 1, columns: 500, rows: 300 }],
    ["cockpit_terminal_close", { session: 1 }],
  ];
  for (const [cmd, payload] of valid) {
    const request = { cmd, payload };
    expect(validate(request), cmd).toBe(request);
    expect(() => validate({ cmd, payload: { ...payload, path: "x" } }), cmd).toThrow("Desktop IPC request denied");
    expect(() => validate({ cmd, payload: [payload] }), cmd).toThrow("Desktop IPC request denied");
  }
  const invalid: [string, object][] = [
    ["cockpit_pane_read", { paneId: "--lines" }],
    ["cockpit_pane_read", { paneId: "a b" }],
    ["cockpit_run_job", { label: "-x", command: "example" }],
    ["cockpit_run_job", { label: "example", command: "one\ntwo" }],
    ["cockpit_run_job", { label: "example", command: "one\u202etwo" }],
    ["cockpit_run_job", { label: "example", command: "a".repeat(1025) }],
    ["cockpit_run_job", { label: "example", command: ["example"] }],
    ["cockpit_terminal_open", { columns: 0, rows: 24 }],
    ["cockpit_terminal_open", { columns: 80.5, rows: 24 }],
    ["cockpit_terminal_read", { session: "1" }],
    ["cockpit_terminal_write", { session: 1, data: "" }],
    ["cockpit_terminal_write", { session: 1, data: "a".repeat(8193) }],
    ["cockpit_terminal_resize", { session: 1, columns: 80, rows: 301 }],
    ["cockpit_terminal_close", {}],
    ["cockpit_spawn", {}],
  ];
  for (const [cmd, payload] of invalid) {
    expect(() => validate({ cmd, payload }), `${cmd} ${JSON.stringify(payload)}`).toThrow("Desktop IPC request denied");
  }
});

test("plugin requests take only canonical names, fingerprints and plain parameters", () => {
  const validate = loadIsolation();
  const trust = "a".repeat(64);
  const run = { plugin: "example-hello", action: "greet", trust, parameters: { name: "Example", count: 1, loud: true } };
  const good: [string, object][] = [
    ["plugin_pause", { plugin: "example-hello" }],
    ["plugin_approve", { plugin: "example-hello", trust }],
    ["plugin_enable", { plugin: "example-hello", trust }],
    ["plugin_run_action", run],
    ["plugin_action_result", { run: "0".repeat(32) }],
  ];
  const denied = "Desktop IPC request denied";
  for (const [cmd, payload] of good) {
    expect(validate({ cmd, payload })).toEqual({ cmd, payload });
    for (const bad of [{}, null, [], { ...payload, method: "POST" }, { ...payload, url: "https://gateway.example" }]) {
      expect(() => validate({ cmd, payload: bad }), cmd).toThrow(denied);
    }
  }
  for (const plugin of ["../x", "a/b", "A", "", 5, ["a"], "a?b"]) {
    expect(() => validate({ cmd: "plugin_pause", payload: { plugin } })).toThrow(denied);
  }
  for (const change of [
    { trust: "A".repeat(64) }, { trust: "a" }, { action: "../approve" },
    { parameters: [] }, { parameters: null }, { parameters: { "Bad Name": "x" } }, { parameters: { name: {} } },
    { parameters: { name: ["x"] } }, { parameters: { count: 1.5 } }, { parameters: { name: "x".repeat(513) } },
  ]) {
    expect(() => validate({ cmd: "plugin_run_action", payload: { ...run, ...change } })).toThrow(denied);
  }
  expect(() => validate({ cmd: "plugin_action_result", payload: { run: "../runtime/stop" } })).toThrow(denied);
  for (const cmd of ["plugin_request", "plugin_grant", "plugin_sign"]) {
    expect(() => validate({ cmd, payload: {} })).toThrow(denied);
  }
});

test("agent isolation admits named profiles and bounded interaction only", () => {
  const validate = loadIsolation();
  const id = "12345678-abcd-1234-abcd-123456789012";
  const start = { id, profile: "Codex", folder: "C:\\Projects\\Work" };
  for (const message of [
    { cmd: "agent_start", payload: start },
    { cmd: "agent_read", payload: { id, cursor: 0 } },
    { cmd: "agent_resize", payload: { id, columns: 80, rows: 32 } },
    { cmd: "agent_write", payload: { id, data: "\x03" } },
    { cmd: "agent_changes", payload: { id } },
    { cmd: "agent_stop", payload: { id } },
  ]) {
    expect(validate(message)).toBe(message);
    expect(() => validate({ ...message, payload: { ...message.payload, command: "unexpected" } })).toThrow();
  }
  for (const message of [
    { cmd: "agent_start", payload: { ...start, profile: "cmd.exe" } },
    { cmd: "agent_start", payload: { ...start, folder: "x\nother" } },
    { cmd: "agent_read", payload: { id, cursor: -1 } },
    { cmd: "agent_resize", payload: { id, columns: 501, rows: 32 } },
    { cmd: "agent_write", payload: { id, data: "x".repeat(8193) } },
    { cmd: "agent_changes", payload: { id, folder: "C:" } },
    { cmd: "agent_stop", payload: { id: "*" } },
  ]) expect(() => validate(message)).toThrow("Desktop IPC request denied");
});
