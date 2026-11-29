import { rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/** The gateway's package data: the web build it serves at /app. */
const WEB_OUT = new URL("../../src/mco/static/app/", import.meta.url);

// Fonts come from the website, the single source for the brand; they ship as files (CSP: font-src 'self').
export default defineConfig(({ mode }) => {
  const web = mode === "web";
  return {
    plugins: [
      react(),
      web && {
        name: "web-index",
        closeBundle: () => rename(new URL("web.html", WEB_OUT), new URL("index.html", WEB_OUT)),
      },
    ],
    clearScreen: false,
    base: web ? "/app/" : "/",
    build: {
      assetsInlineLimit: 0,
      ...(web ? { outDir: fileURLToPath(WEB_OUT), emptyOutDir: true, rollupOptions: { input: "web.html" } } : {}),
    },
    server: { fs: { allow: [".", "../../website/fonts"] } },
    test: { include: ["src/**/*.test.{ts,tsx}"] },
  };
});
