// Plugins and Needs you on the desktop transport (mocked IPC).
import { expect, test } from "@playwright/test";
import type { Overview, Plugin } from "../src/core/plugins";
import { calls, open, sample, type Win } from "./mock";
import { check, THEMES, WIDTHS } from "./support";

const hash = (letter: string) => letter.repeat(64);
const trust = hash("a");

function overview(): Overview {
  const ready: Plugin = {
    id: "example-hello", state: "ready", paused_by_owner: false, error: null, trust, candidate: null,
    actions: { greet: { dangerous: false, parameters: [{ name: "name", type: "string", choices: [] }] } },
    views: {
      overview: {
        schema: "bitcadence.view/1",
        title: "Example hello",
        components: [
          { type: "metric", label: "Example count", field: "/metrics/count" },
          { type: "table", label: "Waiting items", field: "/needs_you" },
          { type: "action", label: "Greet", action: "greet" },
        ],
      },
      broken: { schema: "bitcadence.view/1", title: "Broken", components: [{ type: "iframe", label: "x" }] },
    },
    status: { schema: "bitcadence.status/1", health: "ok", metrics: { count: 1 }, needs_you: ["Pick an example."] },
    health: null,
  };
  const review: Plugin = {
    id: "example-report", state: "review", paused_by_owner: false, error: null, trust: null, actions: {},
    views: null, status: null, health: null,
    candidate: {
      trust: hash("b"), manifest_sha256: hash("c"), approved_manifest_sha256: hash("d"),
      identity: { instance: "example-report-agent", role: "plugin" },
      commands: { status: ["python", "-I", "report.py", "status"] },
      files: [{
        key: "status/1", change: "changed", path: "plugins/example-report/report.py", sha256: hash("e"),
        approved_path: "plugins/example-report/report.py", approved_sha256: hash("f"),
      }],
    },
  };
  return { plugins: [ready, review], owner: { ready: true, instance: "example-owner", public_key: hash("9") } };
}

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`plugin screens at ${width} in ${theme}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 800 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await open(page, "#/now", { data: sample(), plugins: overview() });
      await expect(page.getByRole("link", { name: /Pick an example/ })).toBeVisible();
      await expect(page.getByRole("link", { name: /Review it before it can run/ })).toBeVisible();
      await expect(page.getByRole("link", { name: /Publish the release page/ })).toBeVisible();
      await check(page, info, `desktop-needs-you-${width}-${theme}`);
      await page.getByRole("link", { name: "Plugins", exact: true }).click();
      await expect(page.getByRole("region", { name: "example-report" })).toContainText(hash("f"));
      await expect(page.getByRole("alert")).toContainText("can’t be shown");
      await check(page, info, `desktop-plugins-${width}-${theme}`);
      expect(await page.evaluate(() => (window as unknown as Win).violations)).toEqual([]);
    });
  }
}

test("review, approve, pause, enable and an action use only typed plugin commands", async ({ page }) => {
  await open(page, "#/plugins", { plugins: overview() });
  const report = page.getByRole("region", { name: "example-report" });
  await report.getByRole("button", { name: "Approve example-report" }).click();
  await expect(report).toContainText("Running");
  await report.getByRole("button", { name: "Pause example-report" }).click();
  await expect(report).toContainText("Paused");
  await report.getByRole("button", { name: "Enable example-report" }).click();
  await expect(report).toContainText("Running");

  const hello = page.getByRole("region", { name: "example-hello", exact: true });
  await hello.getByRole("textbox", { name: "name" }).fill("Example");
  await hello.getByRole("button", { name: "Greet" }).click();
  await expect(hello.getByText("Finished.")).toBeVisible();

  const sent = (await calls(page)).filter(([name]) => name.startsWith("plugin_") && name !== "plugin_list");
  expect(sent).toEqual([
    ["plugin_approve", { plugin: "example-report", trust: hash("b") }],
    ["plugin_pause", { plugin: "example-report" }],
    ["plugin_enable", { plugin: "example-report", trust: hash("b") }],
    ["plugin_run_action", { plugin: "example-hello", action: "greet", trust, parameters: { name: "Example" } }],
    ["plugin_action_result", { run: "0".repeat(32) }],
  ]);
});

test("declining the native confirmation changes nothing", async ({ page }) => {
  await open(page, "#/plugins", { plugins: overview(), declined: true });
  const report = page.getByRole("region", { name: "example-report" });
  await report.getByRole("button", { name: "Approve example-report" }).click();
  await expect(report.getByText("Nothing changed.")).toBeVisible();
  await expect(report).toContainText("Needs your review");
});

test("without an owner key on file, approving and actions are off but pausing works", async ({ page }) => {
  const data = overview();
  data.owner = { ready: false, instance: "desktop-owner", public_key: hash("9") };
  await open(page, "#/plugins", { plugins: data });
  await expect(page.getByText(`public_key = "${hash("9")}"`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve example-report" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Greet" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Pause example-report" })).toBeEnabled();
});

test("an unreadable runtime is never reported as nothing to do", async ({ page }) => {
  await open(page, "#/now", { data: { jobs: [], events: [] }, pluginError: "offline" });
  await expect(page.getByText(/Plugins could not be checked/)).toBeVisible();
  await expect(page.getByText("Nothing needs your attention.")).toHaveCount(0);
});
