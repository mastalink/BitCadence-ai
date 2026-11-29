import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { App } from "./App";
import { desktopTransport } from "./transport/desktop";
import { webTransport } from "./transport/web";

test("the disconnected shell exposes an offline status, navigation and no runtime controls", () => {
  const markup = renderToStaticMarkup(<App transport={desktopTransport} />);
  expect(markup).toContain('role="status"');
  expect(markup).toContain("Runtime offline");
  // The desktop self-test reads the first status heading.
  expect(markup.indexOf("Runtime offline")).toBeLessThan(markup.indexOf("Connecting"));
  expect(markup).toContain('aria-label="Main"');
  expect(markup).not.toMatch(/<form\b/);
  expect(markup).not.toMatch(/<button[^>]*>[^<]*(Start|Stop|Restart|Approve)/);
});

test("the web build has no runtime card and no desktop alerts", () => {
  const store = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const session = webTransport({ origin: "https://gateway.example", store });
  const markup = renderToStaticMarkup(<App transport={session.transport} session={session} />);
  expect(markup).not.toContain("Runtime offline");
  expect(markup).not.toContain("BitCadence Desktop");
  expect(markup).not.toContain("Alerts");
  expect(markup).toContain('aria-label="Main"');
});
