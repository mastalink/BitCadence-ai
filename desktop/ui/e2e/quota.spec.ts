import { expect, test } from "@playwright/test";
import { open, sample, calls } from "./mock";

test("automatic quota updates preserve active terminal input and split panes", async ({page}) => {
  await page.addInitScript(() => {
    const folder = "C:\\Projects";
    sessionStorage.setItem("test.sessions", JSON.stringify([
      {id:"interactive", folder, profile:"Codex", ended:false},
      {id:"meter", folder, profile:"Gemini Studio 5", ended:true},
    ]));
    localStorage.setItem("bitcadence.studio.v1", JSON.stringify({
      recent:[folder], tabs:["interactive","meter"], active:"interactive", split:"meter", names:{}
    }));
    localStorage.setItem("bitcadence.replay.meter","1");
  });
  await open(page, "", {data:sample(), quotaStream:true});
  const input = page.getByRole("textbox", {name:"Terminal input"}).first();
  await expect(page.getByText("Connected",{exact:true})).toBeVisible();
  await input.focus();
  await page.keyboard.type("draft");
  await expect(page.getByText(/Week 72%/)).toBeVisible();
  await expect(page.getByText(/Week 64%/)).toBeVisible({timeout:9000});
  await expect(input).toBeFocused();
  await page.keyboard.type("-intact");
  const events = await calls(page);
  const writes = events.filter(([cmd]) => cmd === "agent_write").map(([,args]) => args as {id:string; data:string});
  expect(writes.every(w => w.id === "interactive")).toBe(true);
  expect(writes.map(w => w.data).join("")).toBe("draft-intact");
  expect(events.filter(([cmd]) => ["agent_start", "agent_stop"].includes(cmd))).toHaveLength(0);
  expect(events.filter(([cmd]) => cmd === "agent_meter")).toHaveLength(1);
  expect(page.context().pages()).toHaveLength(1);
});
