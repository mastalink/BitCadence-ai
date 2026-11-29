// The live board: one store for every screen. The push channel only says "read again";
// the gateway's reads stay authoritative, and polling carries on when the channel is down.
import { GatewayFailure, type Decision, type Transport } from "./transport";
import type { Job, JobEvent } from "./types";

export const POLL_MS = 4_000;
const ACTIVITY_DELAY_MS = 300;

export type Link = "connecting" | "live" | "polling";

export type Board = {
  link: Link;
  jobs: Job[];
  /** False until one job read has succeeded. */
  loaded: boolean;
  failure: GatewayFailure | null;
  approvals: { jobs: Job[]; loaded: boolean; truncated: boolean; failure: GatewayFailure | null };
  events: { rows: JobEvent[]; loaded: boolean; failure: GatewayFailure | null };
};

export const EMPTY_BOARD: Board = {
  link: "connecting",
  jobs: [],
  loaded: false,
  failure: null,
  approvals: { jobs: [], loaded: false, truncated: false, failure: null },
  events: { rows: [], loaded: false, failure: null },
};

export const asFailure = (error: unknown) =>
  error instanceof GatewayFailure ? error : new GatewayFailure("unavailable");

/** A rejected identity must not keep showing what it read before. */
const forgets = ({ kind }: GatewayFailure) => kind === "signed_out" || kind === "not_enrolled";

type Visibility = Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;

export function createBoard(transport: Transport, page: Visibility | undefined = globalThis.document) {
  let state = EMPTY_BOARD;
  let running = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let soon: ReturnType<typeof setTimeout> | undefined;
  let stopWatching = () => {};
  let reading: Promise<void> | null = null;
  let again = false;
  let wantEvents = 0;
  const listeners = new Set<() => void>();

  const set = (next: Partial<Board>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };

  async function readOnce(started: number) {
    const [jobs, approvals, events] = await Promise.allSettled([
      transport.jobs(),
      transport.approvals(),
      wantEvents ? transport.events() : Promise.resolve(null),
    ]);
    if (started !== generation) return;
    const next: Partial<Board> = {};
    if (jobs.status === "fulfilled") {
      Object.assign(next, { jobs: jobs.value, loaded: true, failure: null });
    } else {
      const failure = asFailure(jobs.reason);
      Object.assign(next, forgets(failure) ? { jobs: [], loaded: false, failure } : { failure });
    }
    if (approvals.status === "fulfilled") {
      next.approvals = { ...approvals.value, loaded: true, failure: null };
    } else {
      const failure = asFailure(approvals.reason);
      next.approvals = forgets(failure) ? { ...EMPTY_BOARD.approvals, failure } : { ...state.approvals, failure };
    }
    if (events.status === "rejected") {
      const failure = asFailure(events.reason);
      next.events = forgets(failure) ? { ...EMPTY_BOARD.events, failure } : { ...state.events, failure };
    } else if (events.value) {
      next.events = { rows: events.value, loaded: true, failure: null };
    }
    set(next);
  }

  /** Concurrent requests share one read; a request made during it causes exactly one more. */
  function refresh(): Promise<void> {
    if (reading) {
      again = true;
      return reading;
    }
    const started = generation;
    const pending: Promise<void> = (async () => {
      do {
        again = false;
        await readOnce(started);
      } while (again && started === generation);
    })().finally(() => {
      if (reading === pending) reading = null;
    });
    reading = pending;
    return pending;
  }

  function schedule() {
    clearTimeout(timer);
    if (!running) return;
    timer = setTimeout(() => {
      if (!page?.hidden) void refresh();
      schedule();
    }, state.link === "live" ? transport.liveMs : POLL_MS);
  }

  const setLink = (link: Link) => {
    if (state.link === link) return;
    set({ link });
    schedule();
    // Whatever was missed while the channel changed is read now.
    void refresh();
  };

  const visible = () => {
    if (!page?.hidden) void refresh();
  };

  function start() {
    if (running) return;
    running = true;
    const started = ++generation;
    page?.addEventListener("visibilitychange", visible);
    void refresh();
    schedule();
    stopWatching = transport.watch({
      up: () => {
        if (started === generation) setLink("live");
      },
      down: () => {
        if (started === generation) setLink("polling");
      },
      activity: () => {
        if (started !== generation || page?.hidden || soon !== undefined) return;
        // A burst of events becomes one read.
        soon = setTimeout(() => {
          soon = undefined;
          void refresh();
        }, ACTIVITY_DELAY_MS);
      },
    });
  }

  function stop() {
    running = false;
    generation++;
    clearTimeout(timer);
    clearTimeout(soon);
    soon = undefined;
    reading = null;
    page?.removeEventListener("visibilitychange", visible);
    stopWatching();
    stopWatching = () => {};
  }

  return {
    start,
    stop,
    refresh,
    /** The identity changed: drop everything read under the old one. */
    restart() {
      stop();
      set(EMPTY_BOARD);
      start();
    },
    /** The audit feed is read only while a screen shows it. */
    watchEvents() {
      wantEvents++;
      void refresh();
      return () => {
        wantEvents--;
      };
    },
    async decide(action: Decision, id: string, reason = "") {
      if (!transport.decide) throw new GatewayFailure("denied", "This app can only read.");
      try {
        await transport.decide(action, id, reason);
      } finally {
        // Also after a refusal: someone else may have decided it first.
        await refresh();
      }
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

export type BoardStore = ReturnType<typeof createBoard>;
