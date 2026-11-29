import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type TestInfo } from "@playwright/test";

export const WIDTHS = [1280, 390];
export const THEMES = ["light", "dark"] as const;

export async function expectAccessible(page: Page, where: string) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations
    .filter(({ impact }) => impact === "serious" || impact === "critical")
    .map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.target.join(" ")).join(", ")}`);
  expect(serious, where).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${where} scrolls sideways`).toBeLessThanOrEqual(0);
}

/** Check accessibility and keep one picture per state, width and theme as evidence. */
export async function check(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expectAccessible(page, name);
  const path = `e2e-results/${name}.png`;
  await page.screenshot({ path, animations: "disabled", fullPage: true });
  await info.attach(name, { path, contentType: "image/png" });
}
