import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("brand tokens match the website", () => {
  const website = read("../../../website/index.html");
  const tokens = read("./styles/tokens.css");
  const value = (source: string, name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]+);`, "i").exec(source)?.[1];
  for (const name of ["paper", "ink", "mute", "line", "indigo", "brass", "brass-ink", "orange", "night"]) {
    expect(value(tokens, name), name).toBeDefined();
    expect(value(tokens, name), name).toBe(value(website, name));
  }
});
