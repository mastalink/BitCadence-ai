import { afterEach, expect, it, vi } from "vitest";
import { defaults, readSettings, resolvePreset, type Preset } from "./workspaceSettings";

const preset: Preset = {
  title: "Review", folder: "A", tabs: ["a", "b", "c"], active: "b", split: "a", expanded: true,
};
const sessions = ["a", "b", "c", "d", "x"].map(id => ({
  id, profile: "PowerShell", folder: id === "x" ? "B" : "A", ended: false,
}));
afterEach(() => vi.unstubAllGlobals());

it("preserves other project tabs while restoring saved order and split", () => {
  expect(resolvePreset(preset, sessions, ["d", "x", "c"])).toEqual({
    tabs: ["x", "a", "b", "c"], active: "b", split: "a", missing: 0,
  });
});

it("never replaces ended or moved sessions with another shell", () => {
  const changed = sessions.map(s => s.id === "b" ? { ...s, ended: true } :
    s.id === "c" ? { ...s, folder: "B" } : s);
  expect(resolvePreset(preset, changed, ["x", "c", "d"])).toEqual({
    tabs: ["x", "c", "a"], active: "a", split: "", missing: 2,
  });
  expect(resolvePreset(preset, changed.slice(1), ["x"])).toBeNull();
});

it("keeps usable layouts when stored keys collide or include a reserved key", () => {
  for (const focus of ["K", "M", "C", "V"]) {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({
      keys: { ...defaults, focus }, presets: [null, preset, { ...preset, tabs: ["b", "b"] }],
    }) });
    expect(readSettings()).toEqual({ keys: defaults, presets: [preset], arrows: false });
  }
});

it("falls back to defaults if local storage is blocked", () => {
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); } });
  expect(readSettings()).toEqual({ keys: defaults, presets: [], arrows: false });
});
