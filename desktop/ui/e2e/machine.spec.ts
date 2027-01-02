import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const CSP = (
  JSON.parse(readFileSync(new URL("../../app/tauri.conf.json", import.meta.url), "utf8")) as {
    app: { security: { csp: string } };
  }
).app.security.csp;

const WIDTHS = [1280, 390];
const THEMES = ["light", "dark"] as const;

type Runtime = { state: string; stop_active: boolean; maintenance: boolean };
type Mock = { runtime?: Runtime };
type Win = Window & {
  isTauri?: boolean;
  __TAURI_INTERNALS__?: unknown;
  calls: [string, unknown][];
  violations: string[];
  runtime?: Runtime;
  lastTerminalState?: string;
  confirmControl: boolean;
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
    win.calls = [];
    win.violations = [];
    win.runtime = runtime;
    win.confirmControl = false;
    document.addEventListener("securitypolicyviolation", (event) => win.violations.push(event.violatedDirective));
    win.isTauri = true;
    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { action?: string; id?: string }) => {
        win.calls.push([cmd, args]);
        if (cmd === "runtime_status") {
          if (!win.runtime) throw "offline";
          return win.runtime;
        }
        if (cmd === "machine_overview") {
          return {
            runtime: win.runtime ? { Ok: win.runtime } : { Err: "offline" },
            last_terminal_state: win.lastTerminalState ?? null,
            workers: { Ok: [
              { name: "primary-worker", role: "worker", instance: "primary-worker", mode: "daemon",
                state: "running", pid: 111, uptime_s: 42, restarts: 1, last_exit: null,
                board: "offline", divergence: "process_only" },
              { name: "secondary-worker", role: "worker", instance: "secondary-worker", mode: "daemon",
                state: "stopped", pid: null, uptime_s: null, restarts: 0, last_exit: 1,
                board: "online", divergence: "board_only" },
            ] },
            board_error: null,
            dispatch: { paused: false, slots: 2, total: 2, pending: [
              ["21baae90-e090-4f37-9c2e-ac57014963c0", "external-worker", "external"],
              ["cb194a96-edae-4893-8f51-f2b8a56a726b", "studio", "quota"],
            ] },
            logs: { Ok: [{ timestamp: "2026-11-29T12:00:00Z", event: "Standard error [redacted]" }] },
          };
        }
        if (cmd === "worker_setup_plan") {
          if (args.id === "primary-worker") {
            return { state: "held", message: "The current launcher owns this worker.", actions: [] };
          }
          return { state: "ready", message: "The worker task is ready.", actions: ["recover"] };
        }
        if (cmd === "worker_setup_apply") {
          return { state: "starting", message: "Windows accepted the start request.", actions: [] };
        }
        if (cmd === "machine_inventory") {
          return {
            nodes: { Ok: [{ schema: "bitcadence.node/1", id: "primary-node",
              endpoint: "https://node.example", health: "unknown", capabilities: { worker: true } }] },
            tasks: { Ok: [{ path: "Legacy Worker", state: "ready", managed: false }] },
          };
        }
        if (cmd === "machine_control") {
          if (!win.confirmControl) return "cancelled";
          if (args.action === "stop") {
            win.runtime = undefined;
            win.lastTerminalState = "stopped";
          } else {
            const enabled = args.action === "enter_maintenance";
            win.runtime = { state: enabled ? "maintenance" : "running", maintenance: enabled, stop_active: false };
          }
          return "applied";
        }
        if (cmd === "next_navigation") {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return null;
        }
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

const running = { state: "running", stop_active: false, maintenance: false };

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`Machine accessibility at ${width} in ${theme}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 800 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await open(page, "#/machine", { runtime: running });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByRole("heading", { name: "Runtime running" })).toBeVisible();
      await expect(page.getByText("primary-node")).toBeVisible();
      await page.locator("summary").click();
      await expect(page.getByText("Legacy Worker")).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await expectAccessible(page, `Machine ${width} ${theme}`);
      await expect(page.getByRole("main")).toBeVisible();
      expect(await page.evaluate(() => (window as unknown as Win).violations)).toEqual([]);
      const path = `e2e-results/machine-${width}-${theme}.png`;
      await page.screenshot({ path, animations: "disabled", fullPage: true });
      await info.attach("Machine", { path, contentType: "image/png" });
    });
  }
}

test("Machine compares process and board state and keeps inventory read-only", async ({ page }) => {
  await open(page, "#/machine", { runtime: running });
  await expect(page.getByText("Process is running without online board presence.")).toBeVisible();
  await expect(page.getByText("The board shows this worker online but the runtime sees no process.")).toBeVisible();
  await expect(page.getByText("Standard error [redacted]")).toBeVisible();
  const nodes = page.getByRole("region", { name: "Nodes" });
  await expect(nodes.getByText("bitcadence.node/1")).toBeVisible();
  await expect(nodes.getByRole("button")).toHaveCount(0);
  const tasks = page.getByRole("region", { name: "Scheduled tasks" });
  await tasks.locator("summary").click();
  await expect(tasks.getByText("Unmanaged", { exact: false })).toBeVisible();
  await expect(tasks.locator("button")).toHaveCount(0);
});

test("Machine uses typed native controls and displays the stopped state after runtime loss", async ({ page }) => {
  await open(page, "#/machine", { runtime: running });
  const stop = page.getByRole("button", { name: "Stop runtime" });
  await stop.click();
  await expect(page.getByText("Action cancelled.")).toBeVisible();
  await expect(stop).toBeEnabled();

  await page.evaluate(() => { (window as unknown as Win).confirmControl = true; });
  await page.getByRole("button", { name: "Enter maintenance" }).click();
  await page.getByRole("button", { name: "Leave maintenance" }).click();
  await expect(page.getByRole("button", { name: "Enter maintenance" })).toBeEnabled();
  await stop.click();
  await expect(page.getByRole("heading", { name: "Runtime stopped" })).toBeVisible();
  await expect(page.getByText("Last recorded state.")).toBeVisible();
  await expect(stop).toBeDisabled();
  await expect(page.getByRole("button", { name: "Enter maintenance" })).toBeDisabled();
  expect((await calls(page)).filter(([cmd]) => cmd === "machine_control")).toEqual([
    ["machine_control", { action: "stop" }],
    ["machine_control", { action: "enter_maintenance" }],
    ["machine_control", { action: "leave_maintenance" }],
    ["machine_control", { action: "stop" }],
  ]);
});

test("Machine disables controls when the running runtime disappears between polls", async ({ page }) => {
  await open(page, "#/machine", { runtime: running });
  const stop = page.getByRole("button", { name: "Stop runtime" });
  await expect(stop).toBeEnabled();
  await page.evaluate(() => { (window as unknown as Win).runtime = undefined; });
  await expect(page.getByRole("heading", { name: "Runtime offline" })).toBeVisible({ timeout: 10_000 });
  await expect(stop).toBeDisabled();
  await expect(page.getByRole("button", { name: "Enter maintenance" })).toBeDisabled();
  expect((await calls(page)).some(([cmd]) => cmd === "machine_control")).toBe(false);
});

test("worker checks protect a running worker and target an idle worker by ID", async ({ page }) => {
  await open(page, "#/machine", { runtime: { state: "observing", stop_active: false, maintenance: false } });
  const primary = page.locator("li").filter({ has: page.getByRole("heading", { name: "primary-worker", exact: true }) });
  const secondary = page.locator("li").filter({ has: page.getByRole("heading", { name: "secondary-worker", exact: true }) });
  await primary.getByRole("button", { name: "Check setup and recovery" }).click();
  await expect(primary.getByText("The current launcher owns this worker.")).toBeVisible();
  await expect(primary.getByRole("button", { name: "Start worker" })).toHaveCount(0);
  await secondary.getByRole("button", { name: "Check setup and recovery" }).click();
  await secondary.getByRole("button", { name: "Start worker" }).click();
  await expect(secondary.getByText("Windows accepted the start request.")).toBeVisible();
  expect((await calls(page)).filter(([cmd]) => cmd === "worker_setup_apply"))
    .toEqual([["worker_setup_apply", { id: "secondary-worker", action: "recover" }]]);
});

test("dispatch explains assignments and quota waits without starting workers", async ({ page }) => {
  await open(page, "#/machine", { runtime: { state: "running", stop_active: false, maintenance: false } });
  await expect(page.getByRole("link", {name: /No enabled local worker/})).toHaveAttribute("href", "#/jobs/21baae90-e090-4f37-9c2e-ac57014963c0");
  await expect(page.getByText(/All matching workers are out of quota/)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as Win).calls.some(([c]) => c === "agent_start" || c === "agent_write"))).toBe(false);
});
