import { useCallback, useEffect, useRef, useState } from "react";
import { commandsFor, type Action } from "./commands";
import { Brand } from "./components/Brand";
import { CommandPalette } from "./components/CommandPalette";
import { Machine } from "./components/Machine";
import { Notifications, type Notice } from "./components/Notifications";
import { Settings } from "./components/Settings";
import { COPY, PAGE_TITLES } from "./copy";
import { DISCONNECTED, healthOf, needsPerson, noticeFor, type Connection, type Health } from "./health";
import * as native from "./native";
import { loadPrefs, resolveTheme, savePrefs, type Prefs } from "./prefs";
import { PAGES, parseHash, toHash, type Route } from "./route";

const POLL_MS = 5_000;
const RETRY_MS = 2_000;
const MAX_NOTICES = 20;

const currentRoute = () => parseHash(globalThis.location?.hash ?? "");
const go = (route: Route) => {
  window.location.hash = toHash(route);
};

function usePrefs() {
  const [prefs, setPrefs] = useState(() => loadPrefs());

  useEffect(() => {
    savePrefs(prefs);
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(prefs.theme, dark.matches);
    };
    apply();
    dark.addEventListener("change", apply);
    return () => dark.removeEventListener("change", apply);
  }, [prefs]);

  useEffect(() => {
    if (native.desktop()) native.setCloseToTray(prefs.closeToTray).catch(console.error);
  }, [prefs.closeToTray]);

  const change = useCallback((next: Partial<Prefs>) => setPrefs((old) => ({ ...old, ...next })), []);
  return [prefs, change] as const;
}

function useRoute() {
  const [route, setRoute] = useState(currentRoute);
  useEffect(() => {
    const changed = () => setRoute(currentRoute());
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);

  // Deep links and the tray arrive on the native side; the webview asks for the next one.
  useEffect(() => {
    if (!native.desktop()) return;
    let alive = true;
    void (async () => {
      while (alive) {
        try {
          const next = await native.nextNavigation();
          if (next && alive) go(next);
        } catch {
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  return route;
}

function useRuntime(onHealth: (previous: Health | null, next: Health) => void) {
  const [connection, setConnection] = useState<Connection>(DISCONNECTED);
  useEffect(() => {
    if (!native.desktop()) return;
    let alive = true;
    let previous: Health | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const next = await native.readRuntime();
      if (!alive) return;
      const health = healthOf(next);
      setConnection(next);
      onHealth(previous, health);
      previous = health;
      timer = setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [onHealth]);
  return connection;
}

export function App() {
  const [prefs, changePrefs] = usePrefs();
  const route = useRoute();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [unread, setUnread] = useState(0);
  const nextId = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const bell = useRef<HTMLButtonElement>(null);

  const onHealth = useCallback((previous: Health | null, next: Health) => {
    const kind = noticeFor(previous, next);
    if (!kind) return;
    const notice = { id: nextId.current++, kind, at: new Date() };
    setNotices((old) => [notice, ...old].slice(0, MAX_NOTICES));
    setUnread((count) => Math.min(count + 1, MAX_NOTICES));
    // Rejected while Windows notifications are off; the in-app list still has the notice.
    if (!document.hasFocus()) native.notify(kind).catch(() => undefined);
  }, []);

  const connection = useRuntime(onHealth);
  const health = healthOf(connection);
  const attention = needsPerson(health) ? "" : undefined;
  const copy = COPY[prefs.tone];

  const openPanel = useCallback(() => {
    setPanelOpen(true);
    setUnread(0);
  }, []);
  const closePanel = () => {
    setPanelOpen(false);
    setUnread(0);
    bell.current?.focus();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPanelOpen(false);
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const hash = toHash(route);
  const shown = useRef(hash);
  useEffect(() => {
    document.title = `${PAGE_TITLES[route.page]} · BitCadence Desktop`;
    // Move focus on navigation, not on first paint.
    if (shown.current !== hash) heading.current?.focus();
    shown.current = hash;
  }, [hash, route.page]);

  const run = (action: Action) => {
    if (action.type === "go") go({ page: action.page, jobId: null });
    else if (action.type === "prefs") changePrefs(action.change);
    else openPanel();
  };

  return (
    <div className="app">
      <a
        className="skip"
        href="#content"
        onClick={(event) => {
          // The hash is the router, so move focus without changing it.
          event.preventDefault();
          heading.current?.focus();
        }}
      >
        Skip to content
      </a>
      <header className="topbar">
        <Brand />
        <button type="button" className="button" aria-keyshortcuts="Control+K" onClick={() => setPaletteOpen(true)}>
          Commands <kbd>Ctrl K</kbd>
        </button>
        <button
          ref={bell}
          type="button"
          className="button"
          aria-expanded={panelOpen}
          aria-controls={panelOpen ? "notifications" : undefined}
          onClick={() => (panelOpen ? closePanel() : openPanel())}
        >
          Alerts
          {unread > 0 && !panelOpen && (
            <span className="badge" data-attention={attention}>
              {unread}<span className="visually-hidden"> unread</span>
            </span>
          )}
        </button>
      </header>
      <nav className="nav" aria-label="Main">
        {PAGES.map((page) => (
          <a key={page} href={toHash({ page, jobId: null })} aria-current={route.page === page ? "page" : undefined}>
            {PAGE_TITLES[page]}
          </a>
        ))}
      </nav>
      <main className="main" id="content">
        <p className="eyebrow">BitCadence Desktop</p>
        <h1 ref={heading} tabIndex={-1}>{PAGE_TITLES[route.page]}</h1>
        <p className="lede">{copy.pages[route.page]}</p>
        {/* A state that waits for a person follows the owner to every screen. */}
        {(route.page === "now" || (route.page !== "machine" && attention === "")) && (
          <section className="card status" role="status" data-attention={attention}>
            <h2>
              <span className="indicator" data-health={health} data-attention={attention} aria-hidden="true" />
              {copy.status[health].title}
            </h2>
            <p>{copy.status[health].detail}</p>
            {prefs.tone === "expert" && connection.error && <p><code>{connection.error}</code></p>}
          </section>
        )}
        {route.jobId && (
          <section className="card" aria-label="Linked job">
            <p>{copy.linkedJob} {prefs.tone === "expert" && <code>{route.jobId}</code>}</p>
          </section>
        )}
        {route.page === "settings" ? (
          <Settings prefs={prefs} onChange={changePrefs} />
        ) : route.page === "machine" ? (
          <Machine tone={prefs.tone} />
        ) : (
          route.page !== "now" && (
            <section className="card">
              <h2>Not here yet</h2>
              <p>This screen arrives in a later update.</p>
            </section>
          )
        )}
      </main>
      {panelOpen && <Notifications notices={notices} onClear={() => setNotices([])} onClose={closePanel} />}
      {paletteOpen && (
        <CommandPalette commands={commandsFor(prefs)} onRun={run} onClose={() => setPaletteOpen(false)} />
      )}
    </div>
  );
}
