import { expect, test } from "vitest";
// @ts-expect-error plain script without type declarations
import { lintFile } from "../scripts/lint-orange.mjs";

const lint = (path: string, source: string) => (lintFile(path, source) as unknown[]).length;

test("the token and attention rules may use orange", () => {
  expect(lint("tokens.css", ":root { --orange: #ff7a18; --brass: #b88a1f; --brass-ink: #8f6a12; }")).toBe(0);
  expect(lint("a.css", ".card[data-attention] { border-color: var(--orange); }")).toBe(0);
  expect(lint("a.css", "@media (max-width: 1px) { .brand-beat { fill: var(--orange) } }")).toBe(0);
  expect(lint("a.css", "/* orange: #ff7a18 */ .orange-free { color: #4a4ac4; }")).toBe(0);
  expect(lint("a.tsx", '<span data-attention="" className="badge" />')).toBe(0);
});

test.each([
  ["a.css", ".button { color: var(--orange); }"],
  ["a.css", ".button, .card[data-attention] { color: var(--orange); }"],
  ["a.css", ".brand-beating { fill: var(--orange); }"],
  ["a.css", ":root { --alias: var(--orange); }"],
  ["a.css", ".a { color: var(--missing, var(--orange)); }"],
  ["a.css", ".a { color: #FF7A18 }"],
  ["a.css", ".a { color: #f60; }"],
  ["a.css", ".a { color: rgb(255 122 24); }"],
  ["a.css", ".a { color: hsl(26, 100%, 55%); }"],
  ["a.css", ".a { color: orange; }"],
  ["a.css", ".card[data-attention] { color: #ff7a18; }"],
  ["tokens.css", ":root { --accent: #ff7a18; }"],
  ["a.tsx", '<circle fill="#ff7a18" />'],
  ["a.tsx", '<circle fill="orange" />'],
  ["a.ts", 'element.style.setProperty("color", "var(--orange)");'],
])("%s rejects %s", (path, source) => {
  expect(lint(path, source)).toBeGreaterThan(0);
});
