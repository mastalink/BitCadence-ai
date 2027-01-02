import { expect, test } from "vitest";
import { commandsFor, filterCommands } from "./commands";
import { COPY } from "./copy";
import { DISCONNECTED, healthOf, needsPerson, noticeFor } from "./health";
import { DEFAULT_PREFS, loadPrefs, resolveTheme, savePrefs } from "./prefs";
import { parseHash, toHash } from "./route";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

test("routes round-trip and unknown input falls back to now", () => {
  expect(parseHash(`#/jobs/${ID}`)).toEqual({ page: "jobs", jobId: ID });
  expect(parseHash(toHash({ page: "settings", jobId: null }))).toEqual({ page: "settings", jobId: null });
  for (const hash of ["", "#", "#/admin", "#/jobs/a/b", "#content"]) {
    expect(parseHash(hash)).toEqual({ page: "now", jobId: null });
  }
  expect(parseHash("#/jobs/<script>")).toEqual({ page: "jobs", jobId: null });
  expect(parseHash(`#/settings/${ID}`)).toEqual({ page: "settings", jobId: null });
});

test("preferences survive bad or unavailable storage", () => {
  const memory = new Map<string, string>();
  const store = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
  };
  expect(loadPrefs(store)).toEqual(DEFAULT_PREFS);
  savePrefs({ theme: "dark", tone: "expert", closeToTray: true, openShellPanel: true }, store);
  expect(loadPrefs(store)).toEqual({ theme: "dark", tone: "expert", closeToTray: true, openShellPanel: true });
  for (const junk of ["{", "null", '{"theme":"pink","tone":1,"closeToTray":"yes"}']) {
    expect(loadPrefs({ ...store, getItem: () => junk })).toEqual(DEFAULT_PREFS);
  }
  const broken = {
    getItem: (): string => {
      throw new Error("blocked");
    },
    setItem: (): void => {
      throw new Error("full");
    },
  };
  expect(loadPrefs(broken)).toEqual(DEFAULT_PREFS);
  expect(() => savePrefs(DEFAULT_PREFS, broken)).not.toThrow();
  expect(resolveTheme("system", true)).toBe("dark");
  expect(resolveTheme("light", true)).toBe("light");
});

test("health reflects stop and maintenance before the reported state", () => {
  const status = { state: "running", stop_active: false, maintenance: false };
  expect(healthOf(DISCONNECTED)).toBe("offline");
  expect(healthOf({ status, error: null })).toBe("running");
  expect(healthOf({ status: { ...status, maintenance: true }, error: null })).toBe("maintenance");
  expect(healthOf({ status: { ...status, maintenance: true, stop_active: true }, error: null })).toBe("stop_active");
  expect(healthOf({ status: { ...status, state: "later" }, error: null })).toBe("unknown");
  expect(needsPerson("stop_active")).toBe(true);
  expect(needsPerson("offline")).toBe(false);
});

test("only meaningful changes notify", () => {
  expect(noticeFor(null, "offline")).toBeNull();
  expect(noticeFor(null, "running")).toBeNull();
  expect(noticeFor(null, "stop_active")).toBe("stop_active");
  expect(noticeFor("running", "running")).toBeNull();
  expect(noticeFor("running", "offline")).toBe("runtime_disconnected");
  expect(noticeFor("offline", "running")).toBe("runtime_connected");
  expect(noticeFor("running", "maintenance")).toBe("maintenance");
});

test("both tones describe every screen and state", () => {
  expect(Object.keys(COPY.expert.status)).toEqual(Object.keys(COPY.plain.status));
  expect(Object.keys(COPY.expert.pages)).toEqual(Object.keys(COPY.plain.pages));
  expect(COPY.plain.status.offline.title).toBe("Runtime offline");
  expect(COPY.expert.status.offline.title).toBe("Runtime offline");
});

test("the palette filters by words and never offers the current choice", () => {
  const commands = commandsFor({ ...DEFAULT_PREFS, theme: "dark" });
  expect(commands.map((command) => command.id)).not.toContain("theme-dark");
  expect(filterCommands(commands, "go appr").map((command) => command.id)).toEqual(["go-approvals"]);
  expect(filterCommands(commands, "zzz")).toEqual([]);
  expect(filterCommands(commands, "  ")).toHaveLength(commands.length);
});
