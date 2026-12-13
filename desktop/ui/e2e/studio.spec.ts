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

test("navigate a split and open help without sending shortcut bytes to agents", async ({page}, info) => {
  await open(page);
  const chord = (key: string) => page.keyboard.press("Control+Shift+" + key);
  const codex = page.locator(".profile-grid").getByRole("button", {name:/Codex/});
  await expect(codex).toHaveAccessibleDescription("Plan, edit and test code");
  await chord("Space");
  await expect(codex).toBeFocused();
  await page.keyboard.press("Enter");
  const inputs = page.getByRole("textbox", {name:"Terminal input"});
  await expect(inputs).toBeFocused();
  await chord("f");
  await expect(page.getByText("Exit focus")).toBeVisible();
  await chord("Space");
  await expect(codex).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.getByLabel("Split with").selectOption({index:1});
  await expect(page.getByText("Connected", {exact:true})).toHaveCount(2);
  await inputs.first().focus();
  await chord("ArrowRight");
  await expect(inputs.last()).toBeFocused();
  await chord("k");
  await expect(page.getByRole("dialog")).toBeVisible();
  await check(page,info,"workspace-keys");
  await page.keyboard.press("Escape");
  await expect(inputs.last()).toBeFocused();
  await chord("m");
  await expect(page.getByText("Detach",{exact:true}).last()).toBeFocused();
  await chord("m");
  await expect(inputs.last()).toBeFocused();
  await page.setViewportSize({width:390,height:844});
  await chord("ArrowUp");
  await expect(inputs.first()).toBeFocused();
  await chord("ArrowDown");
  await expect(inputs.last()).toBeFocused();
  await check(page,info,"workspace-narrow-split");
  await chord("1");
  await expect(inputs.first()).toBeFocused();
  await expect(page.locator(".tabstrip button[aria-pressed=true]").first()).toContainText("Codex");
  expect((await calls(page)).filter(([cmd]) => ["agent_write","agent_stop"].includes(cmd))).toEqual([]);
  await page.keyboard.press("Control+c");
  await expect.poll(async () => (await calls(page)).filter(([cmd]) => cmd === "agent_write").length).toBe(1);
});

test("a stalled read pauses input and reconnects to the same session by keyboard", async ({page}) => {
  await open(page, "", {hangFirstRead:true});
  await page.getByRole("button", {name:/Codex/}).click();
  const input = page.getByRole("textbox", {name:"Terminal input"});
  await expect(input).toBeFocused();
  await expect(page.getByText("Disconnected",{exact:true})).toBeVisible({timeout:15000});
  await page.keyboard.type("ignored");
  await page.keyboard.press("Control+Shift+m");
  await expect(page.getByRole("button",{name:"Reconnect"})).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Connected",{exact:true})).toBeVisible();
  await expect(input).toBeFocused();
  await page.keyboard.type("x");
  await expect.poll(async () => (await calls(page)).filter(([cmd]) => cmd === "agent_write").length).toBe(1);
  expect((await calls(page)).filter(([cmd]) => cmd === "agent_start")).toHaveLength(1);
});
