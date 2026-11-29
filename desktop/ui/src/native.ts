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
