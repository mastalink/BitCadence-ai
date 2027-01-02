import { invoke, isTauri } from "@tauri-apps/api/core";
import { lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { FirstRun, shouldShowFirstRun } from "./components/FirstRun";
import { applyStoredTheme } from "./prefs";
import { desktopTransport } from "./transport/desktop";
import { ReleaseMonitor } from "./components/ReleaseMonitor";
import "./style.css";
import "./desktop.css";

declare global { interface Window { __releaseMonitor?: boolean } }

// Loaded only when the screen opens; the web build never includes it.
const Studio = lazy(() => import("./screens/Studio"));
const Cockpit = lazy(() => import("./screens/Cockpit"));

applyStoredTheme();

let report: Promise<boolean> | undefined;
if (isTauri() && !window.__releaseMonitor && PerformanceObserver.supportedEntryTypes.includes("paint")) {
  let resolve: (installed: boolean) => void;
  report = new Promise((done) => { resolve = done; });
  // The root is empty until React renders. Observe the browser's first contentful paint.
  const observer = new PerformanceObserver((entries) => {
    const contentfulPaint = entries.getEntriesByName("first-contentful-paint")[0];
    if (!contentfulPaint) return;
    observer.disconnect();

    const status = document.querySelector<HTMLElement>('[role="status"] h2');
    const offlineVisible = Boolean(
      status?.textContent?.trim() === "Runtime offline" &&
        status.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
    );
    const firstPaint = performance.getEntriesByName("first-paint", "paint")[0];
    if (!firstPaint) {
      resolve(false);
      return;
    }
    invoke<boolean>("report_first_paint", {
      firstPaintMs: firstPaint.startTime,
      firstContentfulPaintMs: contentfulPaint.startTime,
      offlineVisible,
    }).then(resolve, (error: unknown) => {
      console.error("Desktop paint report failed", error);
      resolve(false);
    });
  });
  observer.observe({ type: "paint", buffered: true });
}

function Desktop() {
  const [firstRun, setFirstRun] = useState(false);
  useEffect(() => {
    void report?.then((installed) => setFirstRun(installed === true && shouldShowFirstRun()));
  }, []);
  return (
    <>
      <App transport={desktopTransport} cockpit={Cockpit} studio={Studio} />
      {firstRun && <FirstRun onFinish={() => setFirstRun(false)} />}
    </>
  );
}

createRoot(document.getElementById("root")!).render(window.__releaseMonitor ? <ReleaseMonitor /> : <Desktop />);
