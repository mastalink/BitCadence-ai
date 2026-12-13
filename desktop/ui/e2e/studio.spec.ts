import { expect, test } from "@playwright/test";
import { open, sample, calls, type Win } from "./mock";
import { check, expectAccessible } from "./support";

test("workspace launches, splits, detaches and restores without a duplicate", async ({ page }, info) => {
  await open(page, "", { data: sample() });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Workspaces");
  await expect(page.getByRole("link", { name: /Needs you/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Codex/ })).toBeVisible();
  await check(page, info, "workspaces-home");
  await page.getByRole("button", { name: /Codex/ }).click();
  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByLabel("Session name").fill("Review");
  await page.getByText("Save", {exact:true}).click();
  await page.getByText("+ New agent").click();
  await page.getByRole("button", { name: /Claude/ }).click();
  await page.getByLabel("Split with").selectOption({index:1});
  const inputs = page.getByRole("textbox", {name:"Terminal input"});
  await expect(inputs).toHaveCount(2);
  await expect(page.getByText("Connected", { exact: true })).toHaveCount(2);
  for (const [i, char] of ["a","b"].entries()) {
    await inputs.nth(i).focus();
    await page.keyboard.type(char);
  }
  await expect.poll(async () => new Set((await calls(page)).filter(([cmd]) => cmd === "agent_write")
    .map(([,args]) => (args as {id:string}).id)).size).toBe(2);
  await check(page, info, "workspaces-split");
  await page.reload();
  await expect(inputs).toHaveCount(2);
  await page.getByRole("button", { name:"Detach" }).first().click();
  await expect(inputs).toHaveCount(1);
  await page.getByRole("link", {name:"Agents", exact:true}).click();
  await expect(page.getByText("Open session")).toHaveCount(2);
  expect((await calls(page)).some(([cmd]) => ["agent_start","agent_stop"].includes(cmd))).toBe(false);
  await page.setViewportSize({width:390,height:844});
  await expectAccessible(page, "mobile agents");
  expect(await page.evaluate(() => (window as unknown as Win).violations)).toEqual([]);
});

test("review project changes without losing the terminal or sending a filesystem path", async ({ page }, info) => {
  await open(page);
  await page.getByRole("button", { name: /Codex/ }).click();
  const input = page.getByRole("textbox", { name: "Terminal input" });
  await expect(input).toBeFocused();
  await page.keyboard.press("Control+Shift+m");
  await expect(page.getByRole("button", {name: "Detach"})).toBeFocused();
  await page.getByRole("button", { name: "Focus mode" }).click();
  await expect(page.getByRole("button", {name: "Open folder"})).toHaveCount(0);
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  const panel = page.getByRole("region", {name:"Project changes"});
  await expect(panel.getByText("Staged · Modified / Modified")).toBeVisible();
  await expect(panel.getByText("Untracked")).toBeVisible();
  await check(page, info, "workspaces-changes");
  await panel.getByRole("searchbox").fill("OLD");
  await expect(panel.getByRole("listitem")).toHaveCount(1);
  await expect(panel.getByText("old file.txt")).toBeVisible();
  await panel.getByRole("button", {name:"Refresh changes"}).click();
  await expect.poll(async () => (await calls(page)).filter(([name]) => name === "agent_changes").length).toBe(2);
  for (const [name,args] of await calls(page)) if (name === "agent_changes") expect(Object.keys(args as object)).toEqual(["id"]);
  await page.setViewportSize({width:390,height:844});
  await expectAccessible(page,"narrow change review");
  await page.getByRole("button", { name: "Exit focus" }).click();
  await expect(input).toHaveCount(1);
  expect((await calls(page)).filter(([name]) => name === "agent_start")).toHaveLength(1);
});

test("stale tabs are reconciled on reload without starting replacement sessions", async ({ page }) => {
  await open(page);
  await page.getByRole("button", {name:/PowerShell/}).click();
  await expect(page.getByText("Connected",{exact:true})).toBeVisible();
  await page.evaluate(() => sessionStorage.removeItem("test.sessions"));
  await page.reload();
  await expect(page.getByText(/previous session is no longer available/)).toBeVisible();
  expect((await calls(page)).some(([name]) => name === "agent_start")).toBe(false);
  await page.reload();
  await expect(page.getByRole("button", {name:/PowerShell/})).toBeVisible();
  await expect(page.getByText(/previous session is no longer available/)).toHaveCount(0);
});

test("recover an acknowledged session from a lost launch response", async ({page}) => {
  await open(page, "", { loseLaunchReply: true });
  await page.getByRole("button", {name:/Codex/}).click();
  await expect(page.getByText("Connected", {exact:true})).toBeVisible();
  await expect(page.getByRole("textbox", {name:"Terminal input"})).toHaveCount(1);
  expect((await calls(page)).filter(([cmd]) => cmd === "agent_start")).toHaveLength(1);
});
