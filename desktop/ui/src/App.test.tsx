import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { App } from "./App";

test("the disconnected shell exposes an offline status, navigation and no runtime controls", () => {
  const markup = renderToStaticMarkup(<App />);
  expect(markup).toContain('role="status"');
  expect(markup).toContain("Runtime offline");
  expect(markup).toContain('aria-label="Main"');
  expect(markup).not.toMatch(/<form\b/);
  expect(markup).not.toMatch(/<button[^>]*>[^<]*(Start|Stop|Restart|Approve)/);
});
