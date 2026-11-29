// Turn the last Playwright run into committed evidence: a report without machine paths, and a few snapshots.
// Usage (after `pnpm test:a11y`): node scripts/evidence.mjs <output directory>
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2];
if (!out) throw new Error("Name the output directory.");
const report = JSON.parse(readFileSync("e2e-results/report.json", "utf8"));

const rows = [];
function walk(suite, file) {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests) {
      const result = test.results.at(-1);
      rows.push({ file, title: spec.title, status: result?.status ?? test.status, ms: result?.duration ?? 0 });
    }
  }
  for (const child of suite.suites ?? []) walk(child, file);
}
for (const suite of report.suites) walk(suite, suite.file);
rows.sort((a, b) => a.file.localeCompare(b.file) || a.title.localeCompare(b.title));

const { expected, unexpected, flaky, skipped } = report.stats;
mkdirSync(out, { recursive: true });
const shots = ["desktop-now", "desktop-job", "web-now", "web-approvals"].flatMap((name) =>
  ["1280-light", "1280-dark", "390-light", "390-dark"].map((size) => `${name}-${size}.png`),
);
for (const shot of shots) copyFileSync(join("e2e-results", shot), join(out, shot));

writeFileSync(
  join(out, "playwright-report.md"),
  [
    "# Playwright report",
    "",
    `Playwright ${report.config.version}, Edge channel, run started ${report.stats.startTime}.`,
    "",
    `**${expected} passed, ${unexpected} failed, ${flaky} flaky, ${skipped} skipped.**`,
    "",
    "| Spec | Test | Result | ms |",
    "| --- | --- | --- | ---: |",
    ...rows.map((row) => `| ${row.file} | ${row.title} | ${row.status} | ${Math.round(row.ms)} |`),
    "",
  ].join("\n"),
);
console.log(`Wrote ${rows.length} results and ${shots.length} snapshots.`);
