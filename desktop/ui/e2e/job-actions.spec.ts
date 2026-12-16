import { expect, test } from "@playwright/test";
import { calls, GATE, JOB, open, sample } from "./mock";

test("create, approve, retry and reassign through the native job transport", async ({ page }) => {
  const data = sample();
  const failed = data.jobs.find((job) => job.status === "failed")!;
  await open(page, "#/jobs", { data, operator: true });
  await page.getByRole("button", { name: "New job" }).click();
  const create = page.getByRole("form", { name: "Create job" });
  await create.getByLabel("Title").fill("Review the preview");
  await create.getByLabel("Instructions").fill("Read the release notes.");
  await create.getByLabel("Worker role").fill("reviewer");
  await create.getByLabel("Worker ID (optional)").fill("reviewer-beast");
  await create.getByRole("button", { name: "Create job" }).click();
  await expect(page.getByRole("heading", { name: "Review the preview" })).toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);

  const go = (id: string) => page.evaluate((jobId) => { location.hash = "#/jobs/" + jobId; }, id);
  await go(failed.id);
  await page.getByRole("button", { name: "Reassign job", exact: true }).click();
  await page.getByLabel("Worker ID (optional)").fill("reviewer-next");
  await page.getByRole("button", { name: "Create reassigned job" }).click();
  await expect(page.getByText("reviewer-next", { exact: true })).toBeVisible();

  await go(GATE);
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await page.getByRole("button", { name: "Retry job" }).click();
  await expect(page.getByRole("button", { name: "Retry job" })).toHaveCount(0);

  await go(JOB);
  await expect(page.getByRole("heading", { name: "Draft the weekly summary" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Retry job|Reassign job|Approve|Reject/ })).toHaveCount(0);
  const requests = (await calls(page)).filter(([command]) => command === "gateway_job_action");
  expect(requests.map(([, params]) => (params as { action: { kind: string } }).action.kind))
    .toEqual(["create", "approve", "reassign", "reject", "retry"]);
});

test("declining the native confirmation keeps the job awaiting approval", async ({ page }) => {
  await open(page, "#/approvals/" + GATE, { data: sample(), operator: true, declined: true });
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Confirmation declined" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
});
