import { expect, test, type Page } from "@playwright/test";
import { JOB, open, sample, type Win } from "./mock";
import { expectAccessible } from "./support";

const reads = (page: Page) => page.evaluate(() => (window as unknown as Win).calls.map(([name]) => name));

test("shared screens read through fixed desktop commands and link to jobs", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "#/portfolio", { data: sample() });
  await expect(page.getByRole("heading", { name: "Example project" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Draft the weekly summary" })).toHaveAttribute("href", `#/jobs/${JOB}`);
  await expectAccessible(page, "desktop portfolio");

  await page.getByRole("link", { name: "Helpers" }).click();
  await expect(page.getByRole("heading", { name: "Example worker" })).toBeVisible();
  await page.getByRole("button", { name: "Refresh helpers" }).click();
  await expect.poll(async () => (await reads(page)).filter((name) => name === "gateway_helpers").length).toBe(2);
  await expectAccessible(page, "desktop helpers");

  await page.getByRole("link", { name: "Schedules" }).click();
  await expect(page.getByRole("heading", { name: "Weekly report" })).toBeVisible();
  await expect(page.getByText("2026-01-05T08:00:00Z")).toBeVisible();
  await expectAccessible(page, "desktop schedules");
  expect(await reads(page)).toEqual(expect.arrayContaining(["gateway_portfolio", "gateway_schedules", "gateway_schedule_calendar"]));
  await expect(page.getByRole("link", { name: /legacy console/ })).toHaveCount(0);
});

test("Governance uses the approval queue and shows only decision events", async ({ page }) => {
  const data = sample();
  data.events.push({
    id: "decision", job_id: JOB, event: "approved", actor_id: "operator", actor_role: "operator",
    created_at: new Date().toISOString(), job_title: "Approved summary", job_status: "pending",
  });
  await open(page, "#/governance", { data });
  await expect(page.getByRole("link", { name: /Publish the release page/ })).toHaveAttribute("href", "#/approvals/7c9e6679-7425-40de-944b-e07fc1f90ae7");
  const history = page.getByRole("region", { name: "Decision history" });
  await expect(history.getByRole("link", { name: /Approved summary/ })).toBeVisible();
  await expect(history.getByText("Draft the weekly summary")).toHaveCount(0);
  await expectAccessible(page, "desktop governance");
});
