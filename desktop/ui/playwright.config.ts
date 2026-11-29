import { defineConfig } from "@playwright/test";

// Runs the production builds in Edge, the engine behind the desktop's WebView2. Run `pnpm build` and
// `pnpm build:web` first. The web build is served by a temporary gateway (needs Python with this package's
// dependencies).
export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  forbidOnly: Boolean(process.env.CI),
  // The JSON report is the source of the committed evidence (scripts/evidence.mjs).
  reporter: [["list"], ["json", { outputFile: "e2e-results/report.json" }]],
  use: { baseURL: "http://127.0.0.1:4173", channel: "msedge" },
  webServer: [
    {
      command: "pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort",
      url: "http://127.0.0.1:4173",
      reuseExistingServer: false,
    },
    {
      command: "python ../tests/temp_gateway.py 4174",
      url: "http://127.0.0.1:4174/healthz",
      reuseExistingServer: false,
    },
  ],
});
