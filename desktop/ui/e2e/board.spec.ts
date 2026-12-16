// Core screens on the desktop transport (mocked IPC).
import { expect, test } from "@playwright/test";
import { calls, GATE, JOB, open, sample, type Win } from "./mock";
import { check, THEMES, WIDTHS } from "./support";

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`board screens at ${width} in ${theme}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 800 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await open(page, "#/now", { data: sample() });
      await expect(page.getByRole("link", { name: /Publish the release page/ })).toBeVisible();
      await expect(page.getByText("Reading the change list.")).toBeVisible();
      await check(page, info, `desktop-now-${width}-${theme}`);
      for (const [name, path, ready] of [
        ["jobs", "#/jobs", /Check the install page/],
        ["job", `#/jobs/${JOB}`, "Back to all jobs"],
        ["approvals", "#/approvals", /Publish the release page/],
        ["activity", "#/activity", /Draft the weekly summary/],
      ] as const) {
        await page.evaluate((hash) => (window.location.hash = hash), path);
        await expect(page.getByRole("link", { name: ready }).first()).toBeVisible();
        if (name === "job" || name === "approvals") {
          await expect(page.getByRole("region", { name: "Job details" }).getByRole("listitem")).toHaveCount(1);
        }
        await check(page, info, `desktop-${name}-${width}-${theme}`);
      }
      expect(await page.evaluate(() => (window as unknown as Win).violations)).toEqual([]);
    });
  }
}

test("a read-only enrollment has no decision buttons or write calls", async ({ page }) => {
  await open(page, `#/approvals/${GATE}`, { data: sample() });
  const detail = page.getByRole("region", { name: "Job details" });
  await expect(detail).toContainText("Publish after a person agrees.");
  await expect(detail).toContainText("Enroll a desktop operator");
  await expect(page.getByRole("button", { name: /Approve|Reject|Cancel job|Try again/ })).toHaveCount(0);
  const gateway = (await calls(page)).filter(([name]) => name.startsWith("gateway_"));
  expect(new Set(gateway.map(([name]) => name))).toEqual(
    new Set(["gateway_jobs", "gateway_approvals", "gateway_job_events", "gateway_next_event", "gateway_operator", "gateway_job"]),
  );
  for (const [name, args] of gateway) {
    expect(args, name).toEqual(["gateway_job_events", "gateway_job"].includes(name) ? { jobId: GATE } : {});
  }
});

test("job search, filters and the palette find work", async ({ page }) => {
  await open(page, "#/jobs", { data: sample() });
  await expect(page.getByText("4 of 4 recent jobs")).toBeVisible();
  await page.getByRole("button", { name: "Problems" }).click();
  await expect(page.getByText("1 of 4 recent jobs")).toBeVisible();
  await page.getByRole("button", { name: "All" }).click();
  await page.getByRole("searchbox", { name: "Search jobs" }).fill("release");
  await expect(page.getByText("1 of 4 recent jobs")).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search commands" }).fill("weekly summary");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`#/jobs/${JOB}$`));
  await expect(page.getByRole("region", { name: "Job details" })).toContainText("Collect the week's changes");
});

test("push channel down: the screen says so, keeps reading by polling, and recovers", async ({ page }) => {
  await open(page, "#/jobs", { data: sample(), socketDown: true });
  await expect(page.getByText("Checking every few seconds.")).toBeVisible();
  await page.evaluate(() => {
    const board = (window as unknown as Win).board;
    board.jobs = [{ ...board.jobs[0], id: "00000000-0000-4000-8000-000000000001", title: "Arrived while offline" }, ...board.jobs];
  });
  await expect(page.getByRole("link", { name: /Arrived while offline/ })).toBeVisible({ timeout: 9_000 });
  await page.evaluate(() => ((window as unknown as Win).socketDown = false));
  await expect(page.getByText("Updating as things happen.")).toBeVisible({ timeout: 9_000 });
});

test("a desktop without a gateway identity says what to do", async ({ page }, info) => {
  await open(page, "#/now", { gatewayError: "not_enrolled" });
  await expect(page.getByRole("alert").first()).toContainText("isn’t connected to a gateway yet");
  await check(page, info, "desktop-not-enrolled-1280-light");
});
