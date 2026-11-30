import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { feedStats } from "./core/activity";
import { createBoard, POLL_MS } from "./core/board";
import { eligible, homeGroups, homeLine, homeState, selectJobs } from "./core/jobs";
import { GatewayFailure, type Transport, type Watcher } from "./core/transport";
import type { Job, JobEvent } from "./core/types";
import { CONNECTION_KEY, webTransport } from "./transport/web";
import { toEvent, toJob } from "./transport/wire";

const fixture = JSON.parse(readFileSync(new URL("../../tests/fixtures/projection.json", import.meta.url), "utf8")) as {
  jobs: { wire: unknown; screen: Job }[];
  events: { wire: unknown; screen: JobEvent }[];
};

const job = (over: Partial<Job>): Job => ({ ...toJob({}), ...over });
const NOW = Date.parse("2026-01-01T00:10:00Z");

test("the web projection matches the shared fixture the native bridge is held to", () => {
  for (const { wire, screen } of fixture.jobs) expect(toJob(wire)).toEqual(screen);
  for (const { wire, screen } of fixture.events) expect(toEvent(wire)).toEqual(screen);
});

test("structured or sensitive progress is never shown", () => {
  for (const progress of ["mco_tok_private", "MCO_TOK_x", '{"secret":1}', "Bearer abc", "token: abc", "line\nbreak"]) {
    expect(toJob({ output_payload: { progress } }).progress).toBe("");
  }
  expect(toJob({ output_payload: { progress: "Checking the changes." } }).progress).toBe("Checking the changes.");
});

test("the stall clock uses the newest sign of life and only active jobs", () => {
  const started = "2026-01-01T00:00:00Z";
  expect(homeState(job({ status: "in_progress", started_at: started }), NOW)).toBe("Stuck");
  expect(homeState(job({ status: "in_progress", started_at: started, progress_at: "2026-01-01T00:09:00Z" }), NOW)).toBe("Working");
  expect(homeState(job({ status: "pending", created_at: started }), NOW)).toBe("Waiting");
  expect(homeState(job({ status: "in_progress" }), NOW)).toBe("Working");
  expect(homeState(job({ status: "needs_approval" }), NOW)).toBe("Needs you");
  expect(homeState(job({ status: "cancelled" }), NOW)).toBe("Stopped");
  expect(homeLine(job({ status: "in_progress", started_at: started }), NOW)).toContain("No sign of life");
});

test("home puts decisions first and keeps distinct runs apart", () => {
  const { attention, running } = homeGroups([
    job({ id: "done", status: "completed" }),
    job({ id: "bad", status: "failed" }),
    job({ id: "gate", status: "needs_approval" }),
    job({ id: "a", status: "pending", score_run: "one" }),
    job({ id: "b", status: "pending", score_run: "two" }),
  ]);
  expect(attention.map((item) => item.id)).toEqual(["gate", "bad"]);
  expect(running.map((group) => group.key)).toEqual(["one", "two"]);
});

test("actions, filters, search and order follow the job board rules", () => {
  expect(eligible("approve", job({ status: "needs_approval" }))).toBe(true);
  expect(eligible("approve", job({ status: "pending" }))).toBe(false);
  expect(eligible("retry", job({ status: "completed" }))).toBe(false);
  expect(eligible("cancel", job({ status: "in_progress" }))).toBe(true);
  const jobs = [
    job({ id: "1", title: "Alpha", status: "pending", priority: 0, created_at: "2026-01-01T00:00:00Z" }),
    job({ id: "2", title: "Beta report", status: "failed", priority: 5, created_at: "2026-01-02T00:00:00Z" }),
  ];
  const pick = (filter: "all" | "problems", query: string, sort: "priority" | "newest" | "title") =>
    selectJobs(jobs, { filter, query, sort }).map((item) => item.id);
  expect(pick("all", "", "priority")).toEqual(["2", "1"]);
  expect(pick("all", "", "title")).toEqual(["1", "2"]);
  expect(pick("problems", "", "newest")).toEqual(["2"]);
  expect(pick("all", "beta REPORT", "newest")).toEqual(["2"]);
});

test("feed statistics cover the last day, failures and approval waits", () => {
  const event = (name: string, minutes: number, actor = "a"): JobEvent => ({
    ...toEvent({}), job_id: "j", event: name, actor_id: actor, created_at: new Date(NOW - minutes * 60_000).toISOString(),
  });
  const stats = feedStats(
    [event("approval_requested", 20), event("approved", 10, "b"), event("created", 60 * 48, "c")],
    [job({ status: "completed" }), job({ status: "failed" })],
    NOW,
  );
  expect(stats).toEqual({ events24h: 2, failureRate: "50%", medianWait: "10m", activeAgents: 2 });
  expect(feedStats([], [], NOW)).toEqual({ events24h: 0, failureRate: "—", medianWait: "—", activeAgents: 0 });
});

// ── The board: websocket down -> polling fallback ───────────────────────────

function fakeTransport() {
  let watcher: Watcher | null = null;
  const transport = {
    kind: "web" as const,
    liveMs: 30_000,
    jobs: vi.fn(async () => [job({ id: "1" })]),
    approvals: vi.fn(async () => ({ jobs: [], truncated: false })),
    events: vi.fn(async () => []),
    jobEvents: vi.fn(async () => []),
    watch: vi.fn((next: Watcher) => {
      watcher = next;
      return () => {
        watcher = null;
      };
    }),
  } satisfies Transport;
  return { transport, push: () => watcher! };
}

const visible = { hidden: false, addEventListener: () => {}, removeEventListener: () => {} };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("a lost push channel falls back to fast polling and recovers", async () => {
  const { transport, push } = fakeTransport();
  const board = createBoard(transport, visible);
  board.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(board.get().link).toBe("connecting");

  push().up();
  await vi.advanceTimersByTimeAsync(0);
  expect(board.get().link).toBe("live");
  let reads = transport.jobs.mock.calls.length;
  await vi.advanceTimersByTimeAsync(transport.liveMs - 1);
  expect(transport.jobs.mock.calls.length).toBe(reads);
  await vi.advanceTimersByTimeAsync(1);
  expect(transport.jobs.mock.calls.length).toBe(reads + 1);

  push().down();
  await vi.advanceTimersByTimeAsync(0);
  expect(board.get().link).toBe("polling");
  reads = transport.jobs.mock.calls.length;
  await vi.advanceTimersByTimeAsync(POLL_MS * 3);
  expect(transport.jobs.mock.calls.length).toBe(reads + 3);

  // Repeated failures of the channel must not reset the polling clock.
  reads = transport.jobs.mock.calls.length;
  for (let i = 0; i < 4; i++) {
    push().down();
    await vi.advanceTimersByTimeAsync(POLL_MS / 2);
  }
  expect(transport.jobs.mock.calls.length).toBe(reads + 2);

  push().up();
  await vi.advanceTimersByTimeAsync(0);
  expect(board.get().link).toBe("live");
  board.stop();
  reads = transport.jobs.mock.calls.length;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(transport.jobs.mock.calls.length).toBe(reads);
});

test("a burst of activity becomes one read", async () => {
  const { transport, push } = fakeTransport();
  const board = createBoard(transport, visible);
  board.start();
  await vi.advanceTimersByTimeAsync(0);
  push().up();
  await vi.advanceTimersByTimeAsync(0);
  const reads = transport.jobs.mock.calls.length;
  for (let i = 0; i < 20; i++) push().activity();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(transport.jobs.mock.calls.length).toBe(reads + 1);
  board.stop();
});

test("a failed read keeps the last board, a refused identity forgets it", async () => {
  const { transport } = fakeTransport();
  const board = createBoard(transport, visible);
  board.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(board.get().jobs).toHaveLength(1);

  transport.jobs.mockRejectedValueOnce(new GatewayFailure("unavailable"));
  await board.refresh();
  expect(board.get().jobs).toHaveLength(1);
  expect(board.get().failure?.kind).toBe("unavailable");

  transport.jobs.mockRejectedValueOnce(new GatewayFailure("signed_out"));
  await board.refresh();
  expect(board.get().jobs).toEqual([]);
  expect(board.get().loaded).toBe(false);
  board.stop();
});

test("the audit feed is read only while a screen shows it, and read-only clients cannot decide", async () => {
  const { transport } = fakeTransport();
  const board = createBoard(transport, visible);
  board.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(transport.events).not.toHaveBeenCalled();
  const leave = board.watchEvents();
  await vi.advanceTimersByTimeAsync(0);
  expect(transport.events).toHaveBeenCalled();
  leave();
  transport.events.mockClear();
  await board.refresh();
  expect(transport.events).not.toHaveBeenCalled();
  await expect(board.decide("approve", "1")).rejects.toThrow("only read");
  board.stop();
});

// ── Web sign-in ─────────────────────────────────────────────────────────────

function memory(initial?: object) {
  const values = new Map<string, string>(initial ? [[CONNECTION_KEY, JSON.stringify(initial)]] : []);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

test("a saved token is sent only to the gateway it was saved for", async () => {
  const sent: RequestInit[] = [];
  const respond = (async (_url: unknown, init: RequestInit) => {
    sent.push(init);
    return new Response("[]", { status: 200 });
  }) as typeof fetch;
  const at = async (url: string, key = CONNECTION_KEY) => {
    const store = memory();
    store.setItem(key, JSON.stringify({ url, token: "t1" }));
    await webTransport({ origin: "https://gateway.example", store, fetch: respond }).transport.jobs();
    return (sent.at(-1)!.headers as Record<string, string>).Authorization;
  };
  expect(await at("https://gateway.example/")).toBe("Bearer t1");
  expect(await at("")).toBe("Bearer t1");
  expect(await at("https://other.example")).toBeUndefined();
  expect(await at("https://gateway.example", "baton_conn")).toBe("Bearer t1");
  expect(await at("https://other.example", "baton_conn")).toBeUndefined();
  expect(sent.at(-1)!.redirect).toBe("error");
  expect(sent.at(-1)!.credentials).toBe("same-origin");
});

test("web reads and decisions use the gateway routes and report refusals", async () => {
  const calls: [string, string, unknown][] = [];
  let status = 200;
  const respond = (async (url: string, init: RequestInit) => {
    calls.push([init.method!, url, init.body]);
    return new Response(status === 200 ? "[]" : '{"detail":"Missing scope"}', { status });
  }) as unknown as typeof fetch;
  const { transport } = webTransport({ origin: "https://g.example", store: memory(), fetch: respond });
  await transport.jobs();
  await transport.events();
  await transport.decide!("reject", "a/b", "no");
  await transport.decide!("approve", "x", "ignored");
  expect(calls).toEqual([
    ["GET", "https://g.example/api/jobs?compact=true&limit=500", undefined],
    ["GET", "https://g.example/api/events?limit=200", undefined],
    ["POST", "https://g.example/api/jobs/a%2Fb/reject", '{"reason":"no"}'],
    ["POST", "https://g.example/api/jobs/x/approve", "{}"],
  ]);
  for (const [code, kind] of [[401, "signed_out"], [403, "denied"], [429, "rejected"], [502, "unavailable"]] as const) {
    status = code;
    await expect(transport.jobs()).rejects.toMatchObject({ kind, message: "Missing scope" });
  }
});

test("the web socket authenticates, reports state and reconnects", async () => {
  const sockets: { sent: string[]; socket: Record<string, any> }[] = [];
  const open = (url: string) => {
    const sent: string[] = [];
    const socket: Record<string, any> = { url, send: (data: string) => sent.push(data), close: () => socket.onclose?.() };
    sockets.push({ sent, socket });
    return socket as unknown as WebSocket;
  };
  const seen: string[] = [];
  const { transport } = webTransport({ origin: "https://g.example", store: memory({ url: "", token: "t1" }), socket: open });
  const stop = transport.watch({ up: () => seen.push("up"), down: () => seen.push("down"), activity: () => seen.push("activity") });
  const first = sockets[0];
  expect(first.socket.url).toBe("wss://g.example/ws/broadcast");
  first.socket.onopen();
  expect(JSON.parse(first.sent[0])).toEqual({ type: "authenticate", payload: { token: "t1" } });
  first.socket.onmessage({ data: '{"type":"authenticated","payload":{"success":true}}' });
  first.socket.onmessage({ data: "not json" });
  first.socket.onmessage({ data: '{"type":"event","payload":{}}' });
  first.socket.onclose();
  expect(seen).toEqual(["up", "up", "activity", "down"]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(sockets).toHaveLength(2);
  sockets[1].socket.onmessage({ data: '{"type":"authenticated","payload":{"success":false}}' });
  expect(seen.at(-1)).toBe("down");
  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(2);
});
