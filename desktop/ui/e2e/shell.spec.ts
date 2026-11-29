import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const CSP = (
  JSON.parse(readFileSync(new URL("../../app/tauri.conf.json", import.meta.url), "utf8")) as {
    app: { security: { csp: string } };
  }
).app.security.csp;

const JOB = "0f8fad5b-d9cb-469f-a165-70867728950e";
const WIDTHS = [1280, 390];
const THEMES = ["light", "dark"] as const;

type Mock = { runtime?: { state: string; stop_active: boolean; maintenance: boolean } };
type Win = Window & {
  isTauri?: boolean;
  __TAURI_INTERNALS__?: unknown;
  calls: [string, unknown][];
  routes: unknown[];
  violations: string[];
};

/** Serve the built page under the desktop's CSP, with the native side replaced by a recorder. */
async function open(page: Page, hash = "", mock: Mock = {}) {
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": CSP } });
  });
  await page.addInitScript((runtime) => {
    const win = window as unknown as Win;
    const system = { links: false, notifications: false };
    win.calls = [];
    win.routes = [];
    win.violations = [];
    document.addEventListener("securitypolicyviolation", (event) => win.violations.push(event.violatedDirective));
    win.isTauri = true;
    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { enabled?: boolean }) => {
        win.calls.push([cmd, args]);
        if (cmd === "runtime_status") {
          if (!runtime) throw "offline";
          return runtime;
        }
        if (cmd === "next_navigation") {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return win.routes.shift() ?? null;
        }
        if (cmd === "integration_status") return { ...system };
        if (cmd === "set_link_handler") system.links = args.enabled === true;
        if (cmd === "set_native_notifications") system.notifications = args.enabled === true;
        return null;
      },
    };
  }, mock.runtime);
  await page.goto(`/${hash}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as Win).calls);

async function expectAccessible(page: Page, where: string) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations
    .filter(({ impact }) => impact === "serious" || impact === "critical")
    .map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target.join(" ")).join(", ")}`);
  expect(serious, where).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${where} scrolls sideways`).toBeLessThanOrEqual(0);
}

const stopped = { runtime: { state: "running", stop_active: true, maintenance: false } };

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`accessible at ${width} in ${theme}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 800 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      const check = async (name: string) => {
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await expectAccessible(page, `${name} ${width} ${theme}`);
        // Evidence: one picture per state, width and theme.
        const path = `e2e-results/${name}-${width}-${theme}.png`;
        await page.screenshot({ path, animations: "disabled", fullPage: true });
        await info.attach(name, { path, contentType: "image/png" });
      };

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
  await expect(page.getByRole("option", { selected: true })).toHaveText("Go to Jobs");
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
  await open(page);
  await page.evaluate((job) => (window as unknown as Win).routes.push({ page: "jobs", job_id: job }), JOB);
  await expect(page).toHaveURL(new RegExp(`#/jobs/${JOB}$`));
  await expect(page.getByRole("region", { name: "Linked job" })).toContainText("A link opened one job.");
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
