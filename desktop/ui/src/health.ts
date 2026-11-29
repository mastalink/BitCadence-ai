export type RuntimeStatus = { state: string; stop_active: boolean; maintenance: boolean };
/** `status` is null until the runtime answers, and again whenever it stops answering. */
export type Connection = { status: RuntimeStatus | null; error: string | null };

export const DISCONNECTED: Connection = { status: null, error: null };

export type Health =
  | "offline" | "running" | "starting" | "stopping" | "stopped" | "crashed"
  | "observing" | "maintenance" | "stop_active" | "unknown";

const STATES: readonly Health[] = ["running", "starting", "stopping", "stopped", "crashed", "observing"];

export function healthOf({ status }: Connection): Health {
  if (!status) return "offline";
  if (status.stop_active) return "stop_active";
  if (status.maintenance || status.state === "maintenance") return "maintenance";
  return STATES.find((state) => state === status.state) ?? "unknown";
}

/** States that wait for a person. Only these may use the orange accent. */
export const needsPerson = (health: Health): boolean => health === "stop_active" || health === "crashed";

export type NoticeKind = "runtime_connected" | "runtime_disconnected" | "stop_active" | "maintenance";

/** What is worth telling the owner when health changes. `previous` is null on the first reading. */
export function noticeFor(previous: Health | null, next: Health): NoticeKind | null {
  if (previous === next) return null;
  if (next === "stop_active") return "stop_active";
  if (next === "maintenance") return "maintenance";
  if (previous === null) return null;
  if (next === "offline") return "runtime_disconnected";
  return next === "running" ? "runtime_connected" : null;
}
