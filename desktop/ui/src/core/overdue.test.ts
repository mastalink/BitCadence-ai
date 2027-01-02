import { expect, it } from "vitest";
import { homeGroups, homeLine, overdue } from "./jobs";
import type { Job } from "./types";

it("surfaces quiet assignments without changing job state or losing grouped work", () => {
  const now = Date.parse("2027-01-02T11:00:00Z");
  const job = { id: "a", target_agent_id: "studio", updated_at: "2027-01-02T10:50:00Z", status: "pending", workflow: "group" } as Job;
  expect(overdue(job, now - 1)).toBe(false);
  expect(homeLine(job, now)).toContain("studio");
  const group = homeGroups([job, { ...job, id: "b", status: "waiting" }], now);
  expect(group.attention).toEqual([job]);
  expect(group.running[0].jobs).toHaveLength(2);
  expect(job.status).toBe("pending");
  expect(overdue({ ...job, updated_at: "invalid" }, now)).toBe(false);
});
