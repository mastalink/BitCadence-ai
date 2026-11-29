import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // Fonts come from the website, the single source for the brand; they ship as files (CSP: font-src 'self').
  build: { assetsInlineLimit: 0 },
  server: { fs: { allow: [".", "../../website/fonts"] } },
  test: { include: ["src/**/*.test.{ts,tsx}"] },
});
