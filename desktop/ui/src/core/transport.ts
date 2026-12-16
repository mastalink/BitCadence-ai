import type { Workspace } from "./workspace";
import type { PluginClient } from "./plugins";
import type { Approvals, Job, JobEvent } from "./types";

export type FailureKind = "not_enrolled" | "signed_out" | "denied" | "unavailable" | "rejected" | "invalid";

export class GatewayFailure extends Error {
  constructor(readonly kind: FailureKind, message = "") {
    super(message || kind);
    this.name = "GatewayFailure";
  }
}

export type JobTarget = { role: string; worker: string | null };

export type JobAction =
  | { kind: "create"; id: string; title: string; instructions: string; target: JobTarget; approval: boolean }
  | { kind: "approve" | "retry"; id: string }
  | { kind: "reject"; id: string; reason: string }
  | { kind: "reassign"; id: string; target: JobTarget };

export type Decision = "approve" | "reject" | "retry" | "cancel";

/** `up` and `down` describe the push channel only; reads work without it. `activity` means "read again". */
export type Watcher = { up: () => void; activity: () => void; down: () => void };

/** One UI, two transports: native IPC on the desktop, same-origin HTTP in the web build. */
export interface Transport {
  readonly kind: "desktop" | "web";
  /** How often to read again while the push channel is up. */
  readonly liveMs: number;
  jobs(): Promise<Job[]>;
  approvals(): Promise<Approvals>;
  /** The full record, where this transport may read one. */
  job?(id: string): Promise<Job>;
  events(): Promise<JobEvent[]>;
  jobEvents(id: string): Promise<JobEvent[]>;
  /** Absent when this client may only read. The gateway remains the authority either way. */
  decide?(action: Decision, id: string, reason: string): Promise<void>;
  operatorReady?(): Promise<boolean>;
  desktopAction?(action: JobAction): Promise<{ id: string | null }>;
  /** Absent where there is no local runtime to ask. */
  readonly plugins?: PluginClient;
  readonly workspace?: Workspace;
  /** Returns a function that stops watching. */
  watch(watcher: Watcher): () => void;
}
