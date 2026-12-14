import { PAGE_TITLES } from "./copy";
import type { Prefs } from "./prefs";
import { PAGES, type Page } from "./route";

export type Action =
  | { type: "workspace"; run: () => void }
  | { type: "go"; page: Page }
  | { type: "prefs"; change: Partial<Prefs> }
  | { type: "notifications" }
  | { type: "job"; id: string }
  | { type: "refresh" };

export type Command = { id: string; label: string; keywords: string; hint?: string; action: Action };

const showNotifications: Command = {
  id: "notifications",
  label: "Show notifications",
  keywords: "alerts messages",
  action: { type: "notifications" },
};

/** Offered once the owner types, so an empty palette stays short. */
export const jobCommands = (jobs: { id: string; title: string }[]): Command[] =>
  jobs.map(({ id, title }) => ({
    id: `job-${id}`,
    label: `Open job: ${title || "Untitled job"}`,
    keywords: id,
    action: { type: "job", id },
  }));

/** `notifications` is false where nothing raises them (the web build). `pages` are the screens on offer. */
export function commandsFor(prefs: Prefs, notifications = true, pages: readonly Page[] = PAGES): Command[] {
  const go: Command[] = pages.map((page) => ({
    id: `go-${page}`,
    label: `Go to ${PAGE_TITLES[page]}`,
    keywords: "open screen page",
    action: { type: "go", page },
  }));
  const themes: Command[] = (["light", "dark", "system"] as const)
    .filter((theme) => theme !== prefs.theme)
    .map((theme) => ({
      id: `theme-${theme}`,
      label: theme === "system" ? "Match the system theme" : `Use ${theme} theme`,
      keywords: "appearance colour color mode",
      action: { type: "prefs", change: { theme } },
    }));
  const tone = prefs.tone === "plain" ? "expert" : "plain";
  return [
    ...go,
    ...themes,
    { id: `tone-${tone}`, label: `Use ${tone} wording`, keywords: "tone language", action: { type: "prefs", change: { tone } } },
    { id: "refresh", label: "Refresh now", keywords: "reload read again", action: { type: "refresh" } },
    ...(notifications ? [showNotifications] : []),
  ];
}

/** Every typed word must appear in the label or keywords. */
export function filterCommands(commands: Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return commands.filter((command) => {
    const text = `${command.label} ${command.keywords}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
