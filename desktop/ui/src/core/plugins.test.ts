import { expect, test, vi } from "vitest";
import { createPluginStore, pluginNeeds, type Overview, type Plugin, type PluginClient } from "./plugins";

const plugin = (id: string, change: Partial<Plugin> = {}): Plugin => ({
  id, state: "ready", paused_by_owner: false, error: null, trust: "a".repeat(64), candidate: null, actions: {},
  views: {}, status: null, health: null, ...change,
});

test("needs you gathers reviews, plugin messages and failing checks without repeats", () => {
  const needs = pluginNeeds([
    plugin("new", { state: "review", status: { needs_you: ["not trusted, so not shown"] } }),
    plugin("busy", {
      status: { health: "ok", needs_you: ["Sign in again.", 7] },
      health: { health: "error", needs_you: ["Sign in again."] },
    }),
    plugin("broken", { status: { error: "timed-out" } }),
    plugin("held", { state: "paused", status: { error: "failed" } }),
    plugin("quiet", { status: { health: "ok" } }),
    plugin("odd", { state: "unknown" }),
  ]);
  expect(needs).toEqual([
    { plugin: "new", text: "Review it before it can run." },
    { plugin: "busy", text: "Sign in again." },
    { plugin: "busy", text: "Its status check reports a problem." },
    { plugin: "broken", text: "Its status check reports a problem." },
    { plugin: "odd", text: "This app can’t read its state." },
  ]);
});

test("a failed read drops what was read before", async () => {
  const list = vi.fn<() => Promise<Overview>>().mockResolvedValueOnce({ plugins: [plugin("one")], owner: null });
  const store = createPluginStore({ list } as unknown as PluginClient);
  await store.refresh();
  expect(store.get()).toMatchObject({ loaded: true, failure: null, plugins: [{ id: "one" }] });
  list.mockRejectedValueOnce("offline");
  await store.refresh();
  expect(store.get()).toEqual({ plugins: [], owner: null, loaded: false, failure: "offline" });
  list.mockResolvedValueOnce(null as unknown as Overview);
  await store.refresh();
  expect(store.get().failure).toBe("invalid_response");
});
