// Plugins as the desktop reads them from the runtime, and what in them waits for the owner.
import { isRecord } from "./view";

export type PluginState = "ready" | "paused" | "review" | "unknown";
export type Parameter = { name: string; type: "string" | "integer" | "boolean"; choices: string[] };
export type ActionSpec = { dangerous: boolean; parameters: Parameter[] };
export type FileDiff = {
  key: string;
  change: string;
  path: string;
  sha256: string | null;
  approved_path: string | null;
  approved_sha256: string | null;
};
export type Review = {
  trust: string;
  manifest_sha256: string;
  approved_manifest_sha256: string | null;
  identity: { instance: string; role: string };
  commands: Record<string, string[]>;
  files: FileDiff[];
};
export type Plugin = {
  id: string;
  state: PluginState;
  paused_by_owner: boolean;
  error: string | null;
  trust: string | null;
  candidate: Review | null;
  actions: Record<string, ActionSpec>;
  /** Untrusted until `buildView` has checked it. */
  views: unknown;
  status: unknown;
  health: unknown;
};
export type Owner = { ready: boolean; instance: string; public_key: string };
export type Overview = { plugins: Plugin[]; owner: Owner | null };
export type Outcome = { confirmed: boolean; run: string | null };
export type ActionResult = { plugin: string; action: string; outcome: string };
export type ParameterValue = string | number | boolean;

/** Only the desktop has one. Approving, enabling and actions ask for confirmation natively. */
export interface PluginClient {
  list(): Promise<Overview>;
  pause(plugin: string): Promise<void>;
  approve(plugin: string, trust: string): Promise<Outcome>;
  enable(plugin: string, trust: string): Promise<Outcome>;
  run(plugin: string, action: string, trust: string, parameters: Record<string, ParameterValue>): Promise<Outcome>;
  result(run: string): Promise<ActionResult>;
}

export const PLUGIN_ERRORS: Record<string, string> = {
  offline: "The runtime can’t be reached.",
  credential_unavailable: "This desktop can’t use its stored credentials.",
  rejected: "The runtime refused the request.",
  invalid_response: "The runtime sent an answer this app can’t read.",
  owner_not_set_up: "This desktop isn’t set up as the owner yet.",
  changed: "The plugin changed after this screen was read. Look again.",
  needs_user_verification: "This action needs a stronger identity check than this desktop offers.",
  busy: "Another confirmation is already open.",
};

export const pluginError = (error: unknown) =>
  (typeof error === "string" && PLUGIN_ERRORS[error]) || "The request did not finish.";

export type NeedsYou = { plugin: string; text: string };

const messages = (document: unknown): string[] =>
  isRecord(document) && Array.isArray(document.needs_you)
    ? document.needs_you.filter((item): item is string => typeof item === "string")
    : [];

const failing = (document: unknown) =>
  isRecord(document) && (document.health === "error" || typeof document.error === "string");

/** Everything across plugins that waits for a person, without repeats. */
export function pluginNeeds(plugins: Plugin[]): NeedsYou[] {
  return plugins.flatMap((plugin) => {
    const texts: string[] = [];
    if (plugin.state === "review") texts.push("Review it before it can run.");
    else if (plugin.state === "unknown") texts.push("This app can’t read its state.");
    else {
      texts.push(...messages(plugin.status), ...messages(plugin.health));
      if (plugin.state === "ready" && (failing(plugin.status) || failing(plugin.health))) {
        texts.push("Its status check reports a problem.");
      }
    }
    return [...new Set(texts)].map((text) => ({ plugin: plugin.id, text }));
  });
}

export type PluginBoard = {
  plugins: Plugin[];
  owner: Owner | null;
  loaded: boolean;
  /** A native error name while the latest read failed. */
  failure: string | null;
};

export const NO_PLUGINS: PluginBoard = { plugins: [], owner: null, loaded: false, failure: null };
export const PLUGIN_POLL_MS = 5_000;

export function createPluginStore(client: PluginClient | undefined, interval = PLUGIN_POLL_MS) {
  let state = NO_PLUGINS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let latest = 0;
  const listeners = new Set<() => void>();
  const set = (next: PluginBoard) => {
    state = next;
    for (const listener of listeners) listener();
  };

  async function refresh() {
    if (!client) return;
    const read = ++latest;
    try {
      const overview = await client.list();
      if (!Array.isArray(overview?.plugins)) throw "invalid_response";
      if (read === latest) set({ plugins: overview.plugins, owner: overview.owner, loaded: true, failure: null });
    } catch (error) {
      // What could not be re-read is dropped: stale trust or "needs you" claims must not linger.
      if (read === latest) set({ ...NO_PLUGINS, failure: typeof error === "string" ? error : "offline" });
    }
  }

  return {
    client,
    refresh,
    start() {
      if (!client) return;
      const started = ++generation;
      const poll = async () => {
        if (!globalThis.document?.hidden) await refresh();
        if (started === generation) timer = setTimeout(poll, interval);
      };
      void poll();
    },
    stop() {
      generation++;
      clearTimeout(timer);
    },
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type PluginStore = ReturnType<typeof createPluginStore>;
