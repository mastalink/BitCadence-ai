import { expect, test } from "@playwright/test";
import { calls, JOB, open, sample, type Win } from "./mock";
import { check as keep, expectAccessible, THEMES, WIDTHS } from "./support";

const stopped = { runtime: { state: "running", stop_active: true, maintenance: false } };

test("the first-run wizard checks the installed runtime and remembers completion", async ({ page }) => {
  await open(page, "", { installed: true, runtime: { state: "running", stop_active: false, maintenance: false } });
  const guide = page.getByRole("dialog");
  await expect(guide.getByRole("heading", { name: "Welcome to BitCadence" })).toBeVisible();
  await expectAccessible(page, "first run welcome");
  await guide.getByRole("button", { name: "Continue" }).click();
  await expect(guide.getByRole("heading", { name: "Background runtime" })).toBeFocused();
  await expect(guide.getByRole("status")).toHaveText("Runtime connected.");
  await guide.getByRole("button", { name: "Open BitCadence" }).click();
  await expect(guide).toHaveCount(0);
  await page.reload();
  await expect.poll(async () => (await calls(page)).some(([name]) => name === "report_first_paint")).toBe(true);
  await expect(guide).toHaveCount(0);
});

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`accessible at ${width} in ${theme}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 800 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      const check = (name: string) => keep(page, info, `${name}-${width}-${theme}`);

      await open(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await check("now-offline");
      for (const name of ["Jobs", "Approvals", "Activity"]) {
        await page.getByRole("link", { name }).click();
        await expect(page.getByRole("heading", { level: 1, name })).toBeFocused();
        await expectAccessible(page, `${name} ${width} ${theme}`);
      }
      await page.getByRole("link", { name: "Settings" }).click();
      await expect(page.getByRole("checkbox", { name: /Windows notifications/ })).toBeEnabled();
      await check("settings");
      await page.keyboard.press("Control+k");
      await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
      await check("palette");
      await page.getByRole("combobox").fill("zzz");
      await expectAccessible(page, "empty palette");

      await page.goto("about:blank");
      await open(page, "#/now", stopped);
      await expect(page.getByRole("heading", { name: "Stop is on" })).toBeVisible();
      await page.getByRole("button", { name: /Alerts/ }).click();
      await expect(page.getByRole("region", { name: "Notifications" })).toBeFocused();
      await check("stop-notifications");

      expect(await page.evaluate(() => (window as unknown as Win).violations)).toEqual([]);
      expect(await page.evaluate(() => document.fonts.check('1rem "Inter"') && document.fonts.check('300 2rem "Fraunces"'))).toBe(true);
    });
  }
}

test("the command palette works from the keyboard and returns focus", async ({ page }) => {
  await open(page);
  const trigger = page.getByRole("button", { name: /Commands/ });
  await trigger.focus();
  await page.keyboard.press("Control+k");
  const search = page.getByRole("combobox", { name: "Search commands" });
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await page.keyboard.press("Control+k");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("option", { selected: true })).toContainText("Manage saved layouts");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("option", { selected: true })).toHaveText("Show notifications");
  await search.fill("appro");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Approvals" })).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("theme and wording persist across a reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await open(page, "#/settings");
  await page.getByRole("radio", { name: "Dark" }).check();
  await page.getByRole("radio", { name: /Expert/ }).check();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("radio", { name: /Expert/ })).toBeChecked();
  await page.getByRole("link", { name: "Now" }).click();
  await expect(page.getByText("No authenticated answer from the runtime control API.")).toBeVisible();
});

test("a native navigation opens the linked job without showing its id in plain wording", async ({ page }) => {
  await open(page, "", { data: sample() });
  await page.evaluate((job) => (window as unknown as Win).routes.push({ page: "jobs", job_id: job }), JOB);
  await expect(page).toHaveURL(new RegExp(`#/jobs/${JOB}$`));
  await expect(page.getByRole("region", { name: "Job details" })).toContainText("Draft the weekly summary");
  await expect(page.getByText(JOB)).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("expert");
  await page.keyboard.press("Enter");
  await expect(page.getByText(JOB)).toBeVisible();
});

test("the skip link moves focus without changing the screen", async ({ page }) => {
  await open(page, "#/activity");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Activity" })).toBeFocused();
  await expect(page).toHaveURL(/#\/activity$/);
});

test("computer options are sent as typed switches and read back", async ({ page }) => {
  await open(page, "#/settings");
  const links = page.getByRole("checkbox", { name: /BitCadence links/ });
  await links.click();
  await expect(links).toBeChecked();
  await page.getByRole("checkbox", { name: /Windows notifications/ }).click();
  await page.getByRole("button", { name: "Send a test notification" }).click();
  await page.getByRole("checkbox", { name: /tray/ }).check();
  await expect.poll(() => calls(page)).toEqual(
    expect.arrayContaining([
      ["set_link_handler", { enabled: true }],
      ["set_native_notifications", { enabled: true }],
      ["notify", { kind: "test" }],
      ["set_close_to_tray", { enabled: true }],
    ]),
  );
});
