// Accent-colour lint. Orange is BitCadence's "a person is needed" colour, so it stays rare:
//   1. an orange colour value may appear only as the `--orange` token in tokens.css;
//   2. `var(--orange)` may be used only by rules for `[data-attention]` and the brand mark's beat.
// Usage: node scripts/lint-orange.mjs [directory or file ...]   (default: src index.html)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const ALLOWED_SELECTOR = /\[data-attention\]|\.brand-beat(?![\w-])/;
const NAMED = /(?<![\w.-])(?:orange|darkorange|orangered|coral|tomato)(?![\w-])/i;
const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![\w-])/gi;
const FUNCTIONAL = /\b(rgb|hsl)a?\(\s*([\d.]+)[\s,]+([\d.]+)%?[\s,]+([\d.]+)%?/gi;

/** Saturated, mid-lightness colours between red-orange and amber. Brass (hue about 42) is outside. */
export function isOrange(hue, saturation, lightness) {
  return hue >= 10 && hue < 40 && saturation >= 0.55 && lightness >= 0.25 && lightness <= 0.8;
}

function rgbIsOrange(red, green, blue) {
  const [r, g, b] = [red, green, blue].map((value) => value / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (!delta) return false;
  const lightness = (max + min) / 2;
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  const sector = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return isOrange((sector * 60 + 360) % 360, saturation, lightness);
}

function hasOrangeValue(text) {
  for (const [hex] of text.matchAll(HEX)) {
    const digits = hex.slice(1);
    const wide = digits.length <= 4 ? [...digits].map((digit) => digit + digit).join("") : digits;
    const [r, g, b] = [0, 2, 4].map((start) => parseInt(wide.slice(start, start + 2), 16));
    if (rgbIsOrange(r, g, b)) return true;
  }
  for (const [, kind, a, b, c] of text.matchAll(FUNCTIONAL)) {
    const values = [a, b, c].map(Number);
    if (kind.toLowerCase() === "rgb" ? rgbIsOrange(...values) : isOrange(values[0], values[1] / 100, values[2] / 100)) {
      return true;
    }
  }
  return false;
}

const blank = (text) => text.replace(/[^\n]/g, " ");
const lineAt = (text, index) => text.slice(0, index).split("\n").length;

function lintCss(source, isTokens) {
  const findings = [];
  const css = source.replace(/\/\*[\s\S]*?\*\//g, blank);
  const selectors = [];
  let start = 0;
  // Walk `selector {`, `declaration;` and `}` in order, keeping the enclosing selectors.
  for (const match of css.matchAll(/[{};]/g)) {
    const chunk = css.slice(start, match.index);
    const offset = start + chunk.length - chunk.trimStart().length;
    start = match.index + 1;
    if (match[0] === "{") {
      selectors.push(chunk.trim());
      continue;
    }
    const colon = chunk.indexOf(":");
    if (colon >= 0) {
      const property = chunk.slice(0, colon).trim();
      const value = chunk.slice(colon + 1).replace(/url\([^)]*\)|"[^"]*"|'[^']*'/g, "");
      const line = lineAt(css, offset);
      if (!(isTokens && property === "--orange") && (hasOrangeValue(value) || NAMED.test(value.replace(/var\([^)]*\)/g, "")))) {
        findings.push({ line, message: `orange colour value in "${property}"; use var(--orange) in an attention rule` });
      }
      if (/var\(\s*--orange\s*[,)]/.test(value)) {
        const selector = selectors.at(-1) ?? "";
        if (!selector.split(",").every((part) => ALLOWED_SELECTOR.test(part))) {
          findings.push({ line, message: `var(--orange) outside an attention rule: "${selector}"` });
        }
      }
    }
    if (match[0] === "}") selectors.pop();
  }
  return findings;
}

function lintMarkup(source) {
  return source.split("\n").flatMap((text, index) => {
    const named = /(?:fill|stroke|color|background(?:Color)?)\s*[=:]\s*\{?\s*["'`](?:orange|darkorange|orangered|coral|tomato)\b/i;
    const bad = hasOrangeValue(text) || named.test(text) || text.includes("--orange");
    return bad ? [{ line: index + 1, message: "orange belongs in CSS attention rules, not in markup or scripts" }] : [];
  });
}

export function lintFile(path, source) {
  if (path.endsWith(".css")) return lintCss(source, basename(path) === "tokens.css");
  return lintMarkup(source);
}

function files(path) {
  if (statSync(path).isDirectory()) return readdirSync(path).flatMap((name) => files(join(path, name)));
  return /\.(css|tsx?|jsx?|html|svg)$/.test(path) && !/\.test\.[tj]sx?$/.test(path) ? [path] : [];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const targets = process.argv.length > 2 ? process.argv.slice(2) : ["src", "index.html"];
  const checked = targets.flatMap(files);
  const findings = checked.flatMap((path) =>
    lintFile(path, readFileSync(path, "utf8")).map((found) => `${relative(".", path)}:${found.line}: ${found.message}`),
  );
  if (!checked.length) findings.push("no files were checked");
  for (const finding of findings) console.error(finding);
  if (findings.length) process.exit(1);
  console.log(`Accent-colour lint passed (${checked.length} files).`);
}
