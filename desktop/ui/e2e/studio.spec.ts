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
  await chord("l");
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
  await chord("j");
  await expect(inputs.first()).toBeFocused();
  await chord("l");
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

test("workspace commands, custom keys and terminal-owned input", async ({page}, info) => {
  await open(page);
  const press = (key:string) => page.keyboard.press("Control+Shift+" + key);
  await page.getByRole("button", {name:/Codex/}).click();
  const input = page.getByRole("textbox", {name:"Terminal input"});
  await expect(input).toBeFocused();
  await press("p");
  const search = page.getByRole("combobox", {name:"Search commands"});
  await expect(search).toBeFocused();
  await check(page, info, "workspace-commands");
  await search.fill("rename active");
  await search.press("Enter");
  const label = page.getByLabel("Session name");
  await expect(label).toBeFocused();
  await press("k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await label.press("Escape");
  await press("k");
  const dialog = page.getByRole("dialog");
  const focus = dialog.getByLabel("Toggle focus mode");
  await expect(focus.locator("option").filter({hasText:/^P$/})).toBeDisabled();
  await focus.selectOption({label:"G"});
  await dialog.getByRole("checkbox").check();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(input).toHaveCount(1);
  await input.focus();
  await press("g");
  await expect(page.getByText("Exit focus")).toBeVisible();
  await press("p");
  await search.fill("start powershell");
  await search.press("Enter");
  await expect(page.getByLabel("Split with")).toBeVisible();
  await press("p");
  await search.fill("split codex");
  await search.press("Enter");
  await expect(input).toHaveCount(2);
  await input.first().focus();
  await press("ArrowRight");
  await expect(input.last()).toBeFocused();
  await press("k");
  await dialog.getByText("Reset shortcuts").click();
  await expect(focus).toHaveValue("F");
  await page.keyboard.press("Escape");
  await input.first().focus();
  await press("ArrowRight");
  await expect(input.first()).toBeFocused();
  await expect.poll(async () => (await calls(page)).filter(([name]) => name === "agent_write").length).toBeGreaterThan(0);
});

test("layouts restore the right split and tolerate missing sessions without launching or stopping", async ({page}, info) => {
  await open(page);
  await page.getByRole("button",{name:/Codex/}).click();
  await page.getByText("+ New agent").click();
  await page.getByRole("button",{name:/Claude/}).click();
  await page.getByLabel("Split with").selectOption({index:1});
  const inputs = page.getByRole("textbox",{name:"Terminal input"});
  await expect(inputs).toHaveCount(2);
  await page.getByText("Focus mode",{exact:true}).click();
  await page.keyboard.press("Control+Shift+b");
  const layout = page.getByLabel("Layout name");
  await layout.fill("Research");
  await layout.press("Enter");
  await expect(page.getByText("2 of 2 running")).toBeVisible();
  await check(page,info,"workspace-layouts");
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"Detach"}).first().click();
  await expect(inputs).toHaveCount(1);
  await page.reload();
  await page.getByRole("button",{name:/Commands/}).click();
  const search = page.getByRole("combobox",{name:"Search commands"});
  await search.fill("restore research");
  await search.press("Enter");
  await expect(inputs).toHaveCount(2);
  await expect(inputs.first()).toBeFocused();
  await expect(page.locator(".desk-pane strong").first()).toContainText("Claude");
  await expect(page.getByText("Exit focus")).toBeVisible();
  expect((await calls(page)).some(([cmd]) => ["agent_stop","agent_start","agent_write"].includes(cmd))).toBe(false);
  await page.evaluate(() => {
    const list = JSON.parse(sessionStorage.getItem("test.sessions")!);
    sessionStorage.setItem("test.sessions", JSON.stringify([list[0], {...list[1],id:"replacement"}]));
  });
  await page.reload();
  await page.getByText("Layouts",{exact:true}).click();
  await expect(page.getByText("1 of 2 running")).toBeVisible();
  await page.getByRole("button",{name:"Restore Research"}).click();
  await expect(inputs).toHaveCount(1);
  await expect(page.locator(".desk-pane strong")).toContainText("Codex");
  await expect(page.getByText(/Unavailable sessions skipped/)).toBeVisible();
  expect((await calls(page)).some(([cmd]) => ["agent_stop","agent_start","agent_write"].includes(cmd))).toBe(false);
  await page.evaluate(() => sessionStorage.removeItem("test.sessions"));
  await page.reload();
  await page.getByText("Layouts",{exact:true}).click();
  await expect(page.getByRole("button",{name:"Restore Research"})).toBeDisabled();
  await page.getByRole("button",{name:"Forget Research"}).click();
  await expect(page.getByText(/No saved layouts/)).toBeVisible();
});

test("restore from Agents preserves the other project's tabs and skips an ended process", async ({page}) => {
  await open(page);
  await page.evaluate(() => {
    const sessions = ["a","b","c","x"].map(id => ({
      id, profile:"PowerShell", folder:id === "x" ? "Other" : "Project", ended:id === "b",
    }));
    sessionStorage.setItem("test.sessions",JSON.stringify(sessions));
    localStorage.setItem("bitcadence.studio.v1",JSON.stringify({
      recent:["Other","Project"], tabs:["x","b"], names:{}, active:"x", split:"",
    }));
    localStorage.setItem("bitcadence.workspace.preferences.v1",JSON.stringify({
      presets:[{title:"Pair", folder:"Project", tabs:["c","b","a"], active:"c", split:"a", expanded:true}],
    }));
  });
  await page.goto("/#/agents");
  await page.reload();
  await page.getByRole("button",{name:"Layouts",exact:true}).click();
  await page.getByRole("button",{name:"Restore Pair"}).click();
  await expect(page.getByText("Exit focus")).toBeVisible();
  await expect(page.getByText(/Unavailable sessions skipped/)).toBeVisible();
  await expect(page.locator(".desk-pane strong")).toHaveText(["PowerShell · c","PowerShell · a"]);
  const layout = await page.evaluate(() => JSON.parse(localStorage.getItem("bitcadence.studio.v1")!));
  expect(layout.tabs).toEqual(["x","c","a"]);
  expect((await calls(page)).some(([cmd]) => ["agent_stop","agent_start","agent_write"].includes(cmd))).toBe(false);
});

test("idle shell remains connected through empty replies beyond the watchdog interval", async ({page}) => {
  await open(page);
  await page.getByRole("button",{name:/PowerShell/}).click();
  const status = page.getByText("Connected",{exact:true});
  await expect(status).toBeVisible();
  // The mock returns empty frames every 120 ms after the first frame.
  await expect.poll(async () => (await calls(page)).filter(([cmd]) => cmd === "agent_read").length,
    {timeout:22000}).toBeGreaterThan(90);
  await expect(status).toBeVisible();
  await page.keyboard.type("x");
  await expect.poll(async () => (await calls(page)).filter(([cmd]) => cmd === "agent_write").length).toBe(1);
});

test("narrow workspace dialogs fit the viewport and return focus", async ({page}) => {
  await page.setViewportSize({width:390,height:740});
  await open(page);
  await page.getByRole("button",{name:/Codex/}).click();
  const input = page.getByRole("textbox",{name:"Terminal input"});
  for (const key of ["p","b","k"]) {
    await expect(input).toBeFocused();
    await page.keyboard.press("Control+Shift+" + key);
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expectAccessible(page,"narrow dialog " + key);
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
  }
  await expect(input).toBeFocused();
});
