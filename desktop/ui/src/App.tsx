import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { commandsFor, jobCommands, type Action, type Command } from "./commands";
import { DesktopNav } from "./components/DesktopNav";
import { Brand } from "./components/Brand";
import { CommandPalette } from "./components/CommandPalette";
import { Connection as WebConnection } from "./components/Connection";
import { Machine } from "./components/Machine";
import { Notifications, type Notice } from "./components/Notifications";
import { Settings } from "./components/Settings";
import { COPY, LINKS, PAGE_TITLES } from "./copy";
import { createBoard } from "./core/board";
import { createPluginStore } from "./core/plugins";
import type { Transport } from "./core/transport";
import { DISCONNECTED, healthOf, needsPerson, noticeFor, type Connection, type Health } from "./health";
import * as native from "./native";
import { loadPrefs, resolveTheme, savePrefs, type Prefs } from "./prefs";
import { PAGES, parseHash, toHash, type Route } from "./route";
import { Activity } from "./screens/Activity";
import { Approvals } from "./screens/Approvals";
import { JobDetail } from "./screens/JobDetail";
import { Jobs } from "./screens/Jobs";
import { Now } from "./screens/Now";
import { Plugins } from "./screens/Plugins";
import { ScoreLive } from "./screens/ScoreLive";
import { Ask } from "./screens/Ask";
import { Governance } from "./screens/Governance";
import { HelpersScreen, PortfolioScreen, SchedulesScreen } from "./screens/Workspace";
import { Problem, useBoard } from "./screens/shared";
import type { WebSession } from "./transport/web";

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

/** True only while herdr is found. Looked up again when the window regains focus. */
function useCockpit(offered: boolean) {
  const [available, setAvailable] = useState<boolean | null>(offered ? null : false);
  useEffect(() => {
    if (!offered || !native.desktop()) {
      setAvailable(false);
      return;
    }
    let alive = true;
    const look = async () => {
      const found = await native.cockpitAvailable();
      if (alive) setAvailable(found);
    };
    void look();
    window.addEventListener("focus", look);
    return () => {
      alive = false;
      window.removeEventListener("focus", look);
    };
  }, [offered]);
  return available;
}

type AppProps = {
  transport: Transport;
  session?: WebSession;
  /** The desktop's terminal screen. The web build passes none. */
  studio?: ComponentType<{ catalog: boolean; showCommands: () => void; palette: (commands: Command[]) => React.ReactNode }>;
  cockpit?: ComponentType;
};

/** `session` is the web build's sign-in. The desktop passes none: its credential stays native. */
export function App({ transport, session, cockpit: CockpitScreen, studio: Studio }: AppProps) {
  const web = transport.kind === "web";
  const appName = web ? "BitCadence" : "BitCadence Desktop";
  const board = useMemo(() => createBoard(transport), [transport]);
  const data = useBoard(board);
  useEffect(() => {
    // A browser preview of the desktop build has no native side to read from.
    if (!web && !native.desktop()) return;
    board.start();
    return board.stop;
  }, [board, web]);

  const plugins = useMemo(() => createPluginStore(transport.plugins), [transport]);
  useEffect(() => {
    if (!native.desktop()) return;
    plugins.start();
    return plugins.stop;
  }, [plugins]);

  const [prefs, changePrefs] = usePrefs();
  const raw = useRoute();
  const requested: Route = Studio && !globalThis.location?.hash ? { page: "workspaces", jobId: null } : raw;
  const local = requested.page === "workspaces" || requested.page === "agents";
  const workspace = transport.workspace;
  const cockpit = useCockpit(Boolean(CockpitScreen));
  // The web build has no local runtime, so it has no Plugins screen. Without herdr there is no Cockpit.
  // A link to a screen that does not exist shows "now".
  const missing = ((local || requested.page === "connections") && !Studio) ||
    ((requested.page === "ask" || requested.page === "score-live") && !session) || (requested.page === "plugins" && !transport.plugins) || (requested.page === "cockpit" && cockpit === false);
  const route: Route = missing ? { page: "now", jobId: null } : requested;
  const pages = PAGES.filter(
    (page) => (Studio || (page !== "workspaces" && page !== "agents" && page !== "connections")) && page !== "score-live" && (page !== "ask" || session) && (page !== "plugins" || transport.plugins) && (page !== "cockpit" || cockpit === true),
  );
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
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
  const attention = !web && needsPerson(health) ? "" : undefined;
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
      // Keys typed into a terminal belong to the program in it.
      if (event.target instanceof Element && event.target.closest(".terminal-host")) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && !event.isComposing &&
          event.key.toLowerCase() === "k" && !document.querySelector("dialog[open]:not(.palette)")) {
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
    document.title = `${PAGE_TITLES[route.page]} · ${appName}`;
    // Move focus on navigation, not on first paint.
    if (shown.current !== hash) heading.current?.focus();
    shown.current = hash;
  }, [appName, hash, route.page]);

  const run = (action: Action) => {
    if (action.type === "workspace") action.run();
    else if (action.type === "go") go({ page: action.page, jobId: null });
    else if (action.type === "prefs") changePrefs(action.change);
    else if (action.type === "job") go({ page: "jobs", jobId: action.id });
    else if (action.type === "refresh") {
      void board.refresh();
      void plugins.refresh();
      setWorkspaceRevision((value) => value + 1);
    }
    else openPanel();
  };
  const palette = (extra: Command[]) => paletteOpen && (
    <CommandPalette
      commands={[...extra, ...commandsFor(prefs, !web, pages)]}
      searchable={jobCommands(data.jobs)}
      onRun={run}
      onClose={() => setPaletteOpen(false)}
    />
  );
  const screen = { board, transport, tone: prefs.tone };
  const reports = workspace && { workspace, transport, tone: prefs.tone };

  return (
    <div className={Studio ? "app desktop-shell" : "app"}>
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
        {Studio && data.approvals.jobs.length > 0 && (
          <a className="needs-action" href="#/approvals" title="Review pending decisions">
            Needs you <strong>{data.approvals.jobs.length}{data.approvals.truncated ? "+" : ""}</strong>
          </a>
        )}
        <button type="button" className="button" aria-keyshortcuts="Control+K" onClick={() => setPaletteOpen(true)}>
          Commands <kbd>Ctrl K</kbd>
        </button>
        {!web && <button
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
        </button>}
      </header>
      <nav className="nav" aria-label="Main">
        {Studio ? <DesktopNav pages={pages} current={route.page} /> : pages.map((page) => (
          <a key={page} href={toHash({ page, jobId: null })} aria-current={route.page === page ? "page" : undefined}>
            {PAGE_TITLES[page]}
          </a>
        ))}
      </nav>
      <main className={local && Studio ? "main studio-main" : "main"} id="content">
        <p className="eyebrow">{appName}</p>
        <h1 ref={heading} tabIndex={-1}>{PAGE_TITLES[route.page]}</h1>
        <p className="lede">{copy.pages[route.page]}</p>
        {/* A state that waits for a person follows the owner to every screen. */}
        {!web && (route.page === "workspaces" || route.page === "now" || (route.page !== "machine" && route.page !== "cockpit" && attention === "")) && (
          <section className="card status" role="status" data-attention={attention}>
            <h2>
              <span className="indicator" data-health={health} data-attention={attention} aria-hidden="true" />
              {copy.status[health].title}
            </h2>
            <p>{copy.status[health].detail}</p>
            {prefs.tone === "expert" && connection.error && <p><code>{connection.error}</code></p>}
          </section>
        )}
        {local && Studio ? (
          <Suspense fallback={<p className="note">Finding local sessions…</p>}>
            <Studio catalog={route.page === "agents"} palette={palette} showCommands={() => setPaletteOpen(true)} />
          </Suspense>
        ) : route.page === "connections" && Studio ? (
          <section className="card">
            <h2>{copy.status[health].title}</h2>
            <p>{copy.status[health].detail} <a className="back" href="#/machine">Inspect machine</a></p>
            <hr />
            <h2>Gateway</h2>
            {data.failure ? <Problem failure={data.failure} transport={transport} tone={prefs.tone} what="The board could not be read" />
              : <p>{data.loaded ? "Board connected · Read-only desktop access" : "Checking board access…"}</p>}
            <p>{LINKS[prefs.tone][data.link]}</p>
            <button className="button" onClick={() => void board.refresh()}>Test gateway</button>
            <hr />
            <h2>Local terminals</h2>
            <p>{cockpit ? "Herdr detected." : "Herdr is optional."} Local sessions use Windows terminals. <a className="back" href="#/agents">Check agent availability</a></p>
          </section>
        ) : route.page === "settings" ? (
          <>
            <Settings
              prefs={prefs}
              onChange={changePrefs}
              connection={session && <WebConnection session={session} onChange={board.restart} />}
            />
            {web && <p><a className="back" href="/console-legacy">Open the legacy console</a></p>}
          </>
        ) : route.page === "ask" && session ? (
          <Ask client={session.ask} onStarted={() => void board.refresh()} />
        ) : route.page === "score-live" && route.runId && session ? (
          <ScoreLive key={route.runId} {...screen} runId={route.runId} read={session.scoreRun} />
        ) : route.page === "portfolio" && reports ? (
          <PortfolioScreen key={workspaceRevision} {...reports} />
        ) : route.page === "helpers" && reports ? (
          <HelpersScreen key={workspaceRevision} {...reports} />
        ) : route.page === "schedules" && reports ? (
          <SchedulesScreen key={workspaceRevision} {...reports} />
        ) : route.page === "plugins" ? (
          <Plugins store={plugins} />
        ) : route.page === "machine" ? (
          web ? (
            <section className="card">
              <h2>Desktop only</h2>
              <p>Open BitCadence Desktop to see this machine.</p>
            </section>
          ) : (
            <Machine tone={prefs.tone} />
          )
        ) : route.page === "cockpit" ? (
          cockpit && CockpitScreen && (
            <Suspense fallback={<p className="note">Opening the cockpit…</p>}>
              <CockpitScreen />
            </Suspense>
          )
        ) : (
          <>
            <p className="note link-state" data-link={data.link} role="status">{LINKS[prefs.tone][data.link]}</p>
            {data.failure && (
              <Problem
                failure={data.failure}
                transport={transport}
                tone={prefs.tone}
                what={data.loaded ? "The board could not be refreshed" : "The board could not be read"}
              />
            )}
            {route.page === "now" && <Now {...screen} plugins={plugins} />}
            {route.page === "jobs" &&
              (route.jobId ? (
                <>
                  <p><a className="back" href={toHash({ page: "jobs", jobId: null })}>Back to all jobs</a></p>
                  <JobDetail key={route.jobId} {...screen} jobId={route.jobId} />
                </>
              ) : (
                <Jobs {...screen} />
              ))}
            {route.page === "approvals" && <Approvals key={route.jobId ?? ""} {...screen} jobId={route.jobId} />}
            {route.page === "activity" && <Activity {...screen} />}
            {route.page === "governance" && <Governance {...screen} />}
          </>
        )}
      </main>
      {panelOpen && <Notifications notices={notices} onClear={() => setNotices([])} onClose={closePanel} />}
      {!(local && Studio) && palette([])}
    </div>
  );
}
