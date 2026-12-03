// The web build served by a temporary gateway: real routes, real embedded store, real websocket.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { check, THEMES, WIDTHS } from "./support";

const ORIGIN = "http://127.0.0.1:4174";
// Matches desktop/tests/temp_gateway.py.
const TOKEN = "e2e-operator-credential";
const AUTH = { Authorization: `Bearer ${TOKEN}` };

test.use({ baseURL: ORIGIN });
test.describe.configure({ mode: "serial" });

async function createJob(request: APIRequestContext, title: string, approval = false) {
  const response = await request.post(`${ORIGIN}/api/jobs`, {
    headers: AUTH,
    data: { title, description: `${title}.`, target_agent_role: "writer", requires_approval: approval },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).job as { id: string };
}

const status = async (request: APIRequestContext, id: string) =>
  (await (await request.get(`${ORIGIN}/api/jobs/${id}`, { headers: AUTH })).json()).status as string;

/** Open the web app already signed in, and record anything the content policy blocks. */
async function open(page: Page, hash = "", token: string | null = TOKEN) {
  const blocked: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) blocked.push(message.text());
  });
  if (token) {
    await page.addInitScript((value) => localStorage.setItem("bitcadence_conn", JSON.stringify({ url: "", token: value })), token);
  }
  await page.goto(`/console${hash}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  return blocked;
}

test("signing in under Settings reads the board over the live channel", async ({ page, request }) => {
  await createJob(request, "Write the first note");
  const blocked = await open(page, "", null);
  await expect(page.getByRole("alert").first()).toContainText("not signed in");
  await expect(page.getByRole("link", { name: /Write the first note/ })).toHaveCount(0);
  await page.getByRole("link", { name: "Open Settings" }).first().click();
  await page.getByLabel("Access token").fill(TOKEN);
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("link", { name: "Now" }).click();
  await expect(page.getByRole("link", { name: /Write the first note/ })).toBeVisible();
  await expect(page.getByText("Updating as things happen.")).toBeVisible();

  // A pushed event shows up well before the 30 s safety poll.
  await createJob(request, "Pushed while watching");
  await expect(page.getByRole("link", { name: /Pushed while watching/ })).toBeVisible({ timeout: 10_000 });

  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Forget token" }).click();
  await page.getByRole("link", { name: "Jobs" }).click();
  await expect(page.getByRole("alert").first()).toContainText("not signed in");
  await expect(page.getByRole("link", { name: /Pushed while watching/ })).toHaveCount(0);
  expect(blocked).toEqual([]);
});

test("approve and reject are recorded by the gateway", async ({ page, request }) => {
  const yes = await createJob(request, "Publish the notes", true);
  const no = await createJob(request, "Delete the drafts", true);
  await open(page, `#/approvals/${yes.id}`);
  const detail = page.getByRole("region", { name: "Job details" });
  await detail.getByRole("button", { name: "Approve" }).click();
  await expect.poll(() => status(request, yes.id)).toBe("pending");
  await expect(detail.getByRole("button", { name: "Approve" })).toHaveCount(0);

  await page.evaluate((id) => (window.location.hash = `#/approvals/${id}`), no.id);
  await expect(detail).toContainText("Delete the drafts");
  await detail.getByLabel(/Reason/).fill("Keep them for now");
  await detail.getByRole("button", { name: "Reject" }).click();
  await expect.poll(() => status(request, no.id)).toBe("rejected");

  // Cancelling asks twice.
  await page.evaluate((id) => (window.location.hash = `#/jobs/${id}`), yes.id);
  await detail.getByRole("button", { name: "Cancel job" }).click();
  expect(await status(request, yes.id)).toBe("pending");
  await detail.getByRole("button", { name: "Confirm cancel" }).click();
  await expect.poll(() => status(request, yes.id)).toBe("cancelled");
});

test("the request under the Approve button is never swapped for another", async ({ page, request }) => {
  const first = await createJob(request, "Oldest waiting request", true);
  await createJob(request, "Newer waiting request", true);
  await open(page, "#/approvals");
  const detail = page.getByRole("region", { name: "Job details" });
  await expect(detail.getByRole("button", { name: "Approve" })).toBeVisible();
  const shown = await detail.getByRole("heading", { level: 2 }).innerText();
  const queue = await (await request.get(`${ORIGIN}/api/jobs/approval-view`, { headers: AUTH })).json();
  const current = queue.jobs.find((job: { title: string }) => job.title === shown);
  // Someone else decides it while it is on screen.
  expect((await request.post(`${ORIGIN}/api/jobs/${current.id}/approve`, { headers: AUTH })).ok()).toBe(true);
  await expect(page.getByText("The request you were reading is no longer waiting.")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await page.getByRole("button", { name: "Show the next one" }).click();
  await expect(detail.getByRole("button", { name: "Approve" })).toBeVisible();
  expect(first.id).toBeTruthy();
});

test("an unreadable approval queue is never reported as nothing to do", async ({ page }) => {
  await page.route(/\/api\/jobs\/approval-view$/, (route) => route.fulfill({ status: 503, json: { detail: "down" } }));
  await open(page, "#/now");
  await expect(page.getByText("The approval queue could not be read, so this list may be incomplete.")).toBeVisible();
  await expect(page.getByText("Nothing needs your attention.")).toHaveCount(0);
});

test("push channel down: polling keeps the web board current", async ({ page, request }) => {
  let attempts = 0;
  await page.routeWebSocket(/\/ws\/broadcast$/, (socket) => {
    attempts++;
    void socket.close();
  });
  await open(page, "#/jobs");
  await expect(page.getByText("Checking every few seconds.")).toBeVisible();
  await createJob(request, "Created without a push channel");
  await expect(page.getByRole("link", { name: /Created without a push channel/ })).toBeVisible({ timeout: 9_000 });
  await expect.poll(() => attempts, { timeout: 9_000 }).toBeGreaterThan(1);
});

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`web screens at ${width} in ${theme}`, async ({ page, request }, info) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 800 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      const gate = await createJob(request, `Review the ${theme} page at ${width}`, true);
      const blocked = await open(page, "#/now");
      await expect(page.getByRole("heading", { name: /What needs you/ })).toBeVisible();
      await expect(page.getByText("Updating as things happen.")).toBeVisible();
      await check(page, info, `web-now-${width}-${theme}`);
      for (const [name, hash] of [
        ["jobs", "#/jobs"],
        ["approvals", `#/approvals/${gate.id}`],
        ["activity", "#/activity"],
        ["settings", "#/settings"],
        ["portfolio", "#/portfolio"],
        ["helpers", "#/helpers"],
        ["schedules", "#/schedules"],
      ]) {
        await page.evaluate((value) => (window.location.hash = value), hash);
        if (name === "approvals") await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
        if (name === "activity") await expect(page.getByText(/recent events/)).toBeVisible();
        if (name === "settings") await expect(page.getByLabel("Access token")).toBeVisible();
        if (name === "portfolio") await expect(page.getByText("No portfolio is configured.")).toBeVisible();
        if (name === "helpers") await expect(page.getByRole("heading", { name: "Local operator" })).toBeVisible();
        if (name === "schedules") {
          await expect(page.getByText("No schedules yet.")).toBeVisible();
          await expect(page.getByText("No runs scheduled in this window.")).toBeVisible();
        }
        await check(page, info, `web-${name}-${width}-${theme}`);
      }
      // The phone layout keeps navigation at the bottom with full-size targets.
      const nav = (await page.getByRole("navigation", { name: "Main" }).boundingBox())!;
      if (width < 700) expect(nav.y).toBeGreaterThan(700);
      else expect(nav.x).toBeLessThan(50);
      for (const link of await page.getByRole("navigation", { name: "Main" }).getByRole("link").all()) {
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      expect(blocked).toEqual([]);
    });
  }
}

test("the legacy console is still served beside the new build", async ({ page }) => {
  const response = await page.goto("/console-legacy");
  expect(response?.status()).toBe(200);
  expect(await response?.headerValue("content-security-policy")).toBeNull();
  await expect(page).toHaveTitle(/BitCadence/i);
});

test("the web build offers no machine controls", async ({ page }) => {
  await open(page, "#/machine");
  await expect(page.getByRole("heading", { name: "Desktop only" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Stop runtime|maintenance/ })).toHaveCount(0);
});

test("Ask previews and edits a plan before creating any work", async ({ page, request }) => {
  const title = "Summarize the test notes";
  const started: unknown[] = [];
  page.on("request", (outgoing) => {
    if (outgoing.url().endsWith("/api/ask/start")) started.push(outgoing.postDataJSON());
  });

  await open(page, "#/ask");
  await page.getByLabel("What should happen?").fill(title);
  await page.getByRole("button", { name: "Draft a plan" }).click();
  await expect(page.getByRole("heading", { name: "Here’s the plan" })).toBeVisible();
  await page.getByRole("button", { name: "Always ask me at the end" }).click();
  await expect(page.getByRole("button", { name: "Always ask me at the end" })).toHaveAttribute("aria-pressed", "true");
  expect(started).toEqual([]);

  await page.getByRole("button", { name: "Approve and start" }).click();
  await expect(page.getByRole("heading", { name: "Approved. Starting now." })).toBeVisible();
  expect(started).toEqual([{ request: title, role: "claude", remove: [], ask_at_end: true, repeat: "" }]);
  const jobs = await (await request.get("/api/jobs", { headers: AUTH })).json();
  expect(jobs.some((job: { title: string }) => /summarize the test notes/i.test(job.title))).toBe(true);
});

test("Score Live follows a running job and shows future stages", async ({ page, request }) => {
  const created = await request.post("/api/jobs", {
    headers: AUTH,
    data: {
      title: "Draft the Score report",
      description: "Collect the figures for the report.",
      target_agent_role: "writer",
      input_payload: { score: { run_id: "report-run", score_id: "report" } },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { job } = await created.json();
  await page.route("**/api/score/autonomy/runs/report-run", (route) => route.fulfill({
    json: {
      title: "Weekly report",
      status: "running",
      partial: true,
      tasks: [{ id: "draft", title: "Draft" }, { id: "finish", title: "Finish", on_reject: "draft" }],
      dispatch: [{ task: "draft", phase: "review", job_id: job.id, status: "accepted" }],
      jobs: [{ id: job.id, title: job.title, status: "in_progress", input_payload: { score: { attempt: 2 } } }],
    },
  }));

  await open(page);
  await page.getByRole("link", { name: "Watch report live" }).click();
  await expect(page.getByRole("heading", { name: "Weekly report" })).toBeVisible();
  const draft = page.getByRole("region", { name: "Draft", exact: true });
  await expect(draft.getByRole("link", { name: /Draft the Score report/ })).toHaveAttribute("href", "#/jobs/" + job.id);
  await expect(draft).toContainText("Done");
  await expect(draft).toContainText("Review, round 2");
  await expect(page.getByRole("region", { name: "Finish", exact: true })).toContainText("No job dispatched yet.");
  await expect(page.getByText(/Some job details are outside this view/)).toBeVisible();
});
