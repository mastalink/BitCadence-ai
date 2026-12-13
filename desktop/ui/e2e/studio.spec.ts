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
