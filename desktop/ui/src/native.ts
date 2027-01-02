import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Connection, NoticeKind, RuntimeStatus } from "./health";
import { isPage, type Route } from "./route";

/** Every native call the shell makes. The isolation hook allows exactly these shapes. */
export const desktop = () => isTauri();

export type Integrations = { links: boolean; notifications: boolean };

export async function readRuntime(): Promise<Connection> {
  try {
    return { status: await invoke<RuntimeStatus>("runtime_status"), error: null };
  } catch (error) {
    return { status: null, error: typeof error === "string" ? error : "unavailable" };
  }
}

export type OpenShellSnapshot = {
  updated_at: string; sandbox?: unknown; policy?: unknown; foreman?: unknown; job?: unknown; status?: unknown; events: string[];
};
export const readOpenShellSnapshot = () => invoke<OpenShellSnapshot>("openshell_snapshot");
export type ReleaseProfile = { role: string; sandbox: string; policy: string; status: string; detail: string };
export type OpenShellRelease = { updated_at: string; id: string; sha256: string; artifact: string; profiles: ReleaseProfile[]; events: string[] };
export const readOpenShellRelease = () => invoke<OpenShellRelease>("openshell_release_snapshot");
export const openReleaseMonitor = () => invoke<void>("open_release_monitor");

/** Resolves with null when nothing asked to navigate during the native wait. */
export async function nextNavigation(): Promise<Route | null> {
  const route = await invoke<{ page: unknown; job_id: string | null } | null>("next_navigation");
  return route && isPage(route.page) ? { page: route.page, jobId: route.job_id } : null;
}

export const notify = (kind: NoticeKind | "test") => invoke<void>("notify", { kind });
export const integrationStatus = () => invoke<Integrations>("integration_status");
export const setLinkHandler = (enabled: boolean) => invoke<void>("set_link_handler", { enabled });
export const setNativeNotifications = (enabled: boolean) => invoke<void>("set_native_notifications", { enabled });
export const setCloseToTray = (enabled: boolean) => invoke<void>("set_close_to_tray", { enabled });

export type Pane = { id: string; label: string; workspace: string; agent_status: string };
export type Panes = { server_running: boolean; panes: Pane[] };
export type JobOutcome = { outcome: "started"; pane_id: string } | { outcome: "cancelled" };

/** Anything but a clear yes hides the cockpit. */
export async function cockpitAvailable(): Promise<boolean> {
  try {
    return (await invoke<{ available?: unknown } | null>("cockpit_status"))?.available === true;
  } catch {
    return false;
  }
}

export const cockpitPanes = () => invoke<Panes>("cockpit_panes");
export const readPane = (paneId: string) => invoke<string>("cockpit_pane_read", { paneId });
export const runJob = (label: string, command: string) => invoke<JobOutcome>("cockpit_run_job", { label, command });

export const terminal = {
  open: (columns: number, rows: number) => invoke<number>("cockpit_terminal_open", { columns, rows }),
  /** Raw output bytes; empty when there was nothing new. */
  read: async (session: number) =>
    new Uint8Array(await invoke<ArrayBuffer | number[]>("cockpit_terminal_read", { session })),
  write: (session: number, data: string) => invoke<void>("cockpit_terminal_write", { session, data }),
  resize: (session: number, columns: number, rows: number) =>
    invoke<void>("cockpit_terminal_resize", { session, columns, rows }),
  close: (session: number) => invoke<void>("cockpit_terminal_close", { session }),
};
