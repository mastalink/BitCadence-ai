import { expect, test } from "vitest";
import { quotaState } from "./Machine";

test("an expired timer alone does not authorize a worker", () => {
  const q = { checked: 100, weekly: { remaining: 0, reset: 200 }, five_hour: null, unavailable: false };
  expect(quotaState(q, 150)).toBe("Waiting for reset");
  expect(quotaState(q, 200)).toBe("Awaiting quota confirmation");
  expect(quotaState({ ...q, unavailable: true }, 150)).toBe("Awaiting fresh data");
  expect(quotaState(q, 2000)).toBe("Awaiting fresh data");
  expect(quotaState({ ...q, weekly: { remaining: 80, reset: null } }, 210)).toBe("Quota available");
});
import { quotaRows } from "./Machine";
import type { Overview } from "../machine";

test("roster includes remote and local workers once, grouped by shared account", () => {
  const overview = {
    board_workers: ["chief-beast", "reviewer-beast", "codex-mac", "agy-studio-7"],
    workers: { Ok: [{instance:"codex-beast"}, {instance:"chief-beast"}, {instance:"local-only"}] },
  } as Overview;
  const { meters, others } = quotaRows(overview);
  expect(meters.find(m => m.key === "codex")?.members).toEqual(["codex-beast", "chief-beast", "reviewer-beast"]);
  expect(meters.find(m => m.key === "codex-mac")?.members).toEqual(["codex-mac"]);
  expect(others).toEqual(["local-only"]);
  expect(meters.find(m => m.key === "agy-studio-7")).toBeDefined();
});
