import type { AskClient } from "../core/ask";
import { GatewayFailure } from "../core/transport";
import { gatewayText as text } from "./wire";

function invalid(): never {
  throw new GatewayFailure("invalid", "The gateway sent an answer this app cannot read.");
}

function row(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : invalid();
}

export function askClient(api: (path: string, body?: object) => Promise<unknown>): AskClient {
  return {
    async role() {
      let result: unknown;
      try {
        result = await api("/api/agents");
      } catch (error) {
        // Planning can be authorized without permission to read the agent registry.
        if (error instanceof GatewayFailure && error.kind === "denied") return "claude";
        throw error;
      }
      if (!Array.isArray(result)) invalid();
      const workers = result.map(row).filter((agent) =>
        typeof agent.role === "string" && agent.role && !["admin", "operator", "human"].includes(agent.role.toLowerCase()));
      const online = workers.find((agent) => (agent.effective_status || agent.status) === "online");
      return text((online ?? workers[0])?.role) || "claude";
    },
    async draft(request) {
      const plan = row(row(await api("/api/ask/plan", request)).plan);
      if (!Array.isArray(plan.steps) || plan.steps.length === 0) invalid();
      const steps = plan.steps.map((value) => {
        const step = row(value);
        const id = text(step.id);
        const label = text(step.label);
        if (!id || !label || typeof step.gate !== "boolean") invalid();
        return { id, label, note: text(step.note), gate: step.gate };
      });
      return { steps, repeat: plan.repeat ? text(row(plan.repeat).words) : "" };
    },
    async start(request) {
      const result = row(await api("/api/ask/start", request));
      if (result.success !== true) invalid();
      return { repeat: text(result.repeat), repeatError: text(result.repeat_error) };
    },
  };
}
