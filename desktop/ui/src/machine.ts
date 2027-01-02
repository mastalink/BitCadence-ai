import { invoke } from "@tauri-apps/api/core";
import type { RuntimeStatus } from "./health";

type Result<T> = { Ok: T } | { Err: string };

export const valueOf = <T,>(result?: Result<T>): T | undefined =>
  result && "Ok" in result ? result.Ok : undefined;

export type Worker = {
  name: string;
  role: string;
  instance: string | null;
  mode: string;
  state: string;
  pid: number | null;
  uptime_s: number | null;
  restarts: number;
  last_exit: number | null;
  board: "online" | "offline" | "disabled" | "unregistered" | "unknown" | "not_applicable";
  divergence: "process_only" | "board_only" | null;
};

type Limit = { reported?: boolean; remaining: number; reset: number | null };
export type Quota = {
  remote?: boolean; total?: number | null; available?: number | null; next_permit?: number | null;

  checked: number; weekly: Limit | null; five_hour: Limit | null; unavailable: boolean;
};
export type Overview = {
  dispatch?: { recovery?: boolean; budget?: [number, number, number, number] | null; paused: boolean; slots: number; total: number; pending: [string, string, "held" | "receipt" | "external" | "quota" | "busy" | "pending"][] } | null;
  board_workers?: string[];
  board_states?: Record<string, "working" | "standby" | "out_of_quota" | "broken" | "offline" | "unknown">;
  quotas?: Record<string, Quota>;
  runtime: Result<RuntimeStatus>;
  last_terminal_state: "stopped" | "crashed" | null;
  workers: Result<Worker[]>;
  board_error: string | null;
  logs: Result<{ timestamp: string; event: string }[]>;
};

type Node = {
  schema: "bitcadence.node/1";
  id: string;
  endpoint: string;
  health: "ok" | "degraded" | "offline" | "unknown";
  capabilities: Record<string, string | number | boolean>;
};

export type Inventory = {
  nodes: Result<Node[]>;
  tasks: Result<{ path: string; state: string; managed: boolean }[]>;
};

export type Control = "stop" | "enter_maintenance" | "leave_maintenance";

export const readOverview = () => invoke<Overview>("machine_overview");
export const readInventory = () => invoke<Inventory>("machine_inventory");
export const controlRuntime = (action: Control) => invoke<"applied" | "cancelled">("machine_control", { action });

export type WorkerTaskAction = "setup" | "repair" | "recover";
export type WorkerTaskPlan = {
  task: string;
  state: string;
  message: string;
  actions: WorkerTaskAction[];
};
export const readWorkerTask = (id: string) => invoke<WorkerTaskPlan>("worker_setup_plan", { id });
export const applyWorkerTask = (id: string, action: WorkerTaskAction) =>
  invoke<WorkerTaskPlan>("worker_setup_apply", { id, action });
