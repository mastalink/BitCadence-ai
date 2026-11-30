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
