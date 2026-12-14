export type Session = { id: string; profile: string; folder: string; ended: boolean };
export type Preset = {
  title: string; folder: string; tabs: string[]; active: string; split: string; expanded: boolean;
};
export const defaults = { commands: "P", guide: "K", launcher: "Space", focus: "F", first: "J", second: "L", layouts: "B" };
export type Binding = keyof typeof defaults;
export const actions = Object.keys(defaults) as Binding[];
export const descriptions: Record<Binding,string> = {
  commands: "Search commands", guide: "Workspace shortcuts", launcher: "Open agent launcher",
  focus: "Toggle focus mode", first: "First pane", second: "Second pane", layouts: "Saved layouts",
};
export const choices = ["Space", ..."ABDEFGHJKLOPRSUY"];
export type Settings = { keys: typeof defaults; arrows: boolean; presets: Preset[] };
export const storageKey = "bitcadence.workspace.preferences.v1";

function validPreset(item: Preset) {
  return item && typeof item.title === "string" && item.title.trim() && typeof item.folder === "string" &&
    Array.isArray(item.tabs) && item.tabs.every(id => typeof id === "string" && !!id) &&
    new Set(item.tabs).size === item.tabs.length && item.tabs.includes(item.active) &&
    (item.split === "" || (item.tabs.includes(item.split) && item.split !== item.active)) &&
    typeof item.expanded === "boolean";
}

export function readSettings(): Settings {
  const fallback = { keys: defaults, arrows: false, presets: [] };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (!saved) return fallback;
    const keys = saved.keys;
    const valid = keys && actions.every(action => choices.includes(keys[action])) &&
      new Set(actions.map(action => keys[action])).size === actions.length;
    return { keys: valid ? keys : defaults, arrows: saved.arrows === true,
      presets: Array.isArray(saved.presets) ? saved.presets.filter(validPreset) : [] };
  } catch { return fallback; }
}

// A preset is a view of existing processes. Never match a replacement by profile or display name.
export function resolvePreset(saved: Preset, sessions: Session[], tabs: string[]) {
  const project = new Set(sessions.filter(s => s.folder === saved.folder).map(s => s.id));
  const available = new Set(sessions.filter(s => !s.ended && project.has(s.id)).map(s => s.id));
  const live = saved.tabs.filter(id => available.has(id));
  if (!live.length) return null;
  const active = live.includes(saved.active) ? saved.active : live[0];
  return {
    tabs: [...tabs.filter(id => !project.has(id)), ...live], active,
    split: live.includes(saved.split) && active !== saved.split ? saved.split : "",
    missing: saved.tabs.length - live.length,
  };
}
