// Same-origin transport for the web build served by the gateway at /console. It signs in the way the console does:
// the gateway's session cookie, or the access token this browser already saved for this gateway.
import { GatewayFailure, type FailureKind, type Transport, type Watcher } from "../core/transport";
import { toEvent, toJob } from "./wire";
import * as workspace from "./workspace";
import { askClient } from "./ask";

/** Shared with the legacy console, so signing in once covers both. */
export const CONNECTION_KEY = "bitcadence_conn";
export const JOB_LIMIT = 500;
export const EVENT_LIMIT = 200;
const TIMEOUT_MS = 20_000;
const MAX_BACKOFF_MS = 30_000;
const UNREADABLE = "The gateway sent an answer this app cannot read.";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Options = {
  origin?: string;
  store?: Store;
  fetch?: typeof fetch;
  socket?: (url: string) => WebSocket;
};

const kindOf = (status: number): FailureKind =>
  status === 401 ? "signed_out" : status === 403 ? "denied" : status >= 500 ? "unavailable" : "rejected";

export function webTransport(options: Options = {}) {
  const origin = options.origin ?? location.origin;
  const store = () => options.store ?? localStorage;
  const send = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const open = options.socket ?? ((url: string) => new WebSocket(url));

  /** A token saved for another gateway is never sent to this one. */
  function token(): string {
    try {
      const savedValue = store().getItem(CONNECTION_KEY) || store().getItem("baton_conn");
      const saved = JSON.parse(savedValue ?? "null") as { url?: string; token?: string } | null;
      const url = (saved?.url ?? "").replace(/\/+$/, "");
      return saved && (!url || url === origin) && typeof saved.token === "string" ? saved.token : "";
    } catch {
      return "";
    }
  }

  async function api(path: string, body?: object): Promise<unknown> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const saved = token();
    if (saved) headers.Authorization = `Bearer ${saved}`;
    const controller = new AbortController();
    // Only reads time out: an abandoned write would leave its outcome unknown.
    const timer = body ? undefined : setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await send(origin + path, {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
        headers,
        credentials: "same-origin",
        cache: "no-store",
        // A redirect could carry the token elsewhere.
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = await response.json().then(
          (value) => value?.detail,
          () => "",
        );
        const message = typeof detail === "string" ? detail : (detail?.message ?? detail?.reason ?? "");
        throw new GatewayFailure(
          kindOf(response.status),
          String(message) || `The gateway answered ${response.status}.`,
        );
      }
      return await response.json().catch(() => {
        throw new GatewayFailure("invalid", UNREADABLE);
      });
    } catch (error) {
      if (error instanceof GatewayFailure) throw error;
      throw new GatewayFailure("unavailable", "The gateway did not answer.");
    } finally {
      clearTimeout(timer);
    }
  }

  const list = (value: unknown): unknown[] => {
    if (!Array.isArray(value)) throw new GatewayFailure("invalid", UNREADABLE);
    return value;
  };
  const segment = (id: string) => encodeURIComponent(id);

  function watch(watcher: Watcher) {
    let watching = true;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout>;
    let backoff = 2_000;
    const again = () => {
      watcher.down();
      retry = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    };
    function connect() {
      if (!watching) return;
      let current: WebSocket;
      try {
        current = open(`${origin.replace(/^http/, "ws")}/ws/broadcast`);
      } catch {
        again();
        return;
      }
      socket = current;
      const mine = () => watching && socket === current;
      current.onopen = () => {
        if (mine()) current.send(JSON.stringify({ type: "authenticate", payload: { token: token() } }));
      };
      current.onmessage = (message) => {
        if (!mine()) return;
        let frame: { type?: string; payload?: { success?: boolean } };
        try {
          frame = JSON.parse(String(message.data));
        } catch {
          return;
        }
        if (frame.type === "authenticated" && frame.payload?.success === false) {
          current.close();
        } else if (frame.type === "authenticated" || frame.type === "event") {
          // A gateway with no configured token sends no acknowledgement, only events.
          backoff = 2_000;
          watcher.up();
          if (frame.type === "event") watcher.activity();
        }
      };
      current.onerror = () => current.close();
      current.onclose = () => {
        if (!mine()) return;
        socket = null;
        again();
      };
    }
    connect();
    return () => {
      watching = false;
      clearTimeout(retry);
      socket?.close();
      socket = null;
    };
  }

  const transport: Transport = {
    kind: "web",
    liveMs: 30_000,
    jobs: async () => list(await api(`/api/jobs?compact=true&limit=${JOB_LIMIT}`)).map(toJob),
    approvals: async () => {
      const view = (await api("/api/jobs/approval-view")) as { jobs?: unknown; truncated?: unknown } | null;
      return { jobs: list(view?.jobs).map(toJob), truncated: view?.truncated === true };
    },
    job: async (id) => toJob(await api(`/api/jobs/${segment(id)}`)),
    events: async () => list(await api(`/api/events?limit=${EVENT_LIMIT}`)).map(toEvent),
    jobEvents: async (id) => list(await api(`/api/jobs/${segment(id)}/events`)).map(toEvent),
    decide: async (action, id, reason) => {
      const body = action === "approve" || action === "retry" ? {} : { reason };
      await api(`/api/jobs/${segment(id)}/${action}`, body);
    },
    workspace: {
      portfolio: async () => workspace.portfolio(await api("/api/portfolio")),
      helpers: async () => workspace.helpers(await api("/api/helpers")),
      schedules: async () => workspace.schedules(await api("/api/schedules")),
      calendar: async () => workspace.calendar(await api("/api/schedules/calendar")),
    },
    watch,
  };

  return {
    transport,
    ask: askClient(api),
    scoreRun: async (id: string) => workspace.scoreRun(await api(`/api/score/autonomy/runs/${segment(id)}`)),
    hasToken: () => token() !== "",
    saveToken(value: string) {
      store().setItem(CONNECTION_KEY, JSON.stringify({ url: origin, token: value.trim() }));
    },
    forgetToken() {
      store().removeItem(CONNECTION_KEY);
      // The pre-BitCadence key the console still reads.
      store().removeItem("baton_conn");
    },
  };
}

export type WebSession = ReturnType<typeof webTransport>;
