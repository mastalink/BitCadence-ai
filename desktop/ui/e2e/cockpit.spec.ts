import { expect, test } from "@playwright/test";
import { calls, open, type Win } from "./mock";
import { check, THEMES, WIDTHS } from "./support";

const names = async (page: Parameters<typeof calls>[0]) => (await calls(page)).map(([name]) => name);

test("without herdr the cockpit is hidden and nothing else changes", async ({ page }) => {
  await open(page, "#/cockpit");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Now");
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link")).toHaveText([
    "Workspaces", "Agents", "Schedules", "Connections", "Settings", "Now", "Jobs", "Approvals", "Activity", "Governance", "Portfolio", "Helpers", "Plugins", "Machine",
  ]);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("cockpit");
  await expect(page.getByRole("option")).toHaveCount(0);
  expect((await names(page)).filter((name) => name.startsWith("cockpit_") && name !== "cockpit_status")).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as Win).violations)).toEqual([]);
});

test("the terminal runs under the desktop policy and leaving the screen ends it", async ({ page }) => {
  await open(page, "#/cockpit", { herdr: true });
  const input = page.getByRole("textbox", { name: "Terminal input" });
  await expect.poll(() => names(page)).toContain("cockpit_terminal_read");
  await input.focus();
  await page.keyboard.type("ls");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(async () => (await calls(page)).filter(([name]) => name === "cockpit_terminal_write")
      .map(([, args]) => (args as { data: string }).data).join(""))
    .toBe("ls\u000b");
  await page.keyboard.press("Control+Shift+M");
  await expect(page.getByRole("heading", { name: "Panes" })).toBeFocused();
  // The library's rules apply through constructed sheets; the policy refused nothing.
  expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as unknown as Win).violations)).toEqual([]);

  await page.getByRole("link", { name: "Jobs" }).click();
  await expect.poll(() => names(page)).toContain("cockpit_terminal_close");
  expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(0);
});

test("a pane can be read and a job started", async ({ page }) => {
  await open(page, "#/cockpit", { herdr: true });
  await page.getByRole("button", { name: "Read example-watcher" }).click();
  await expect(page.getByRole("region", { name: "Pane output" })).toHaveText("watcher: 3 files checked");
  await page.getByLabel("Pane name").fill("example-job");
  await page.getByLabel("Command").fill("python example.py");
  await page.getByRole("button", { name: "Run job" }).click();
  await expect(page.getByText("Job started in a new pane.")).toBeVisible();
  expect(await calls(page)).toContainEqual(["cockpit_run_job", { label: "example-job", command: "python example.py" }]);
});

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`cockpit at ${width} ${theme}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await open(page, "#/cockpit", { herdr: true });
      await page.getByRole("button", { name: "Read example-watcher" }).click();
      await expect(page.getByRole("region", { name: "Pane output" })).toHaveText("watcher: 3 files checked");
      await check(page, info, `desktop-cockpit-${width}-${theme}`);
    });
  }
}
