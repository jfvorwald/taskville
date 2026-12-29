import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ANSWER_HOLD_WINDOW_SECONDS,
  holdHook,
  listedRequests,
  type PermissionEngine,
  recordedPermissionRequest,
  registerSession,
  startPermissionEngine,
  TELEMETRY_PATH,
} from "./harness.ts";
import { type BrowserContext, expect, type Page, test } from "./playwright.ts";

// M11.58 (#789): a request says truly whether it still waits, and where it can be answered. A real
// engine is stopped and started while a real hook waits, and History is opened over a live city.

const SESSION_ID = String(recordedPermissionRequest("/").session_id);

let root: string;
let engine: PermissionEngine;
let context: BrowserContext | undefined;

const start = (port?: number) =>
  startPermissionEngine(ANSWER_HOLD_WINDOW_SECONDS, {
    root,
    keepRoot: true,
    ...(port === undefined ? {} : { port }),
  });

test.beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "taskville-restart-e2e-"));
  engine = await start();
});

test.afterEach(async () => {
  await context?.close();
  context = undefined;
  await engine?.stop();
  rmSync(root, { recursive: true, force: true });
});

const card = (page: Page) => page.getByTestId("action-card");
const label = (page: Page) => page.locator('[data-testid="agent-label"][data-request]');
const allow = (page: Page) => page.getByRole("button", { name: "Allow once", exact: true });
const raiseRequest = () => holdHook(engine, recordedPermissionRequest(engine.cwd));

async function openCity(browser: import("./playwright.ts").Browser): Promise<Page> {
  context = await browser.newContext({ baseURL: engine.url });
  const page = await context.newPage();
  await page.goto(`/#pair=${engine.pairingCode}`);
  await expect(page.getByTestId("scene-root")).toBeVisible({ timeout: 20_000 });
  await registerSession(engine, SESSION_ID);
  await expect(page.getByRole("button", { name: /^Agents \d+$/ })).toBeVisible({ timeout: 30_000 });
  return page;
}

/** The terminal's answer as telemetry has it: the tool of the request has run. */
async function toolRan(): Promise<void> {
  const asked = recordedPermissionRequest(engine.cwd);
  const res = await fetch(`${engine.url}${TELEMETRY_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${engine.cliToken}` },
    body: JSON.stringify({
      sourceEventId: "00000000-0000-4000-8000-000000000002",
      payload: {
        session_id: SESSION_ID,
        transcript_path: asked.transcript_path,
        cwd: engine.cwd,
        prompt_id: asked.prompt_id,
        hook_event_name: "PostToolUse",
        tool_use_id: "toolu_restart_1",
        tool_name: asked.tool_name,
        tool_input: asked.tool_input,
        tool_response: {},
      },
    }),
  });
  expect(res.status).toBeLessThan(300);
}

test("an agent still waits after the engine is stopped and started", async ({ browser }) => {
  const page = await openCity(browser);
  const hook = raiseRequest();
  await label(page).click({ timeout: 15_000 });
  await expect(allow(page)).toBeEnabled({ timeout: 10_000 });

  const port = Number(new URL(engine.url).port);
  await engine.stop();
  // The hook comes back with no decision, and the terminal goes on asking.
  expect((await hook.answer).text).toBe("");
  engine = await start(port);

  await expect(card(page)).toContainText("Possibly needs you for", { timeout: 30_000 });
  await expect(card(page)).toContainText("Taskville restarted and cannot tell");
  await expect(card(page)).toHaveAttribute("data-state", "open");
  await expect(card(page)).toHaveAttribute("data-variant", "open-only");
  await expect(allow(page)).toHaveCount(0);
  await expect(label(page)).toContainText("Possibly needs you");
  await expect(page.locator("body")).toContainText("1 needs you");
  const [listed] = listedRequests(engine);
  expect(listed).toMatchObject({ state: "open", answerable: false });
  expect(listed?.restartedAt).toEqual(expect.any(String));

  // A reload says the same.
  await page.reload();
  await expect(label(page)).toContainText("Possibly needs you", { timeout: 30_000 });

  // The answer given in the terminal ends it.
  await toolRan();
  await expect(label(page)).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("body")).toContainText("0 need you");
  expect(listedRequests(engine)).toEqual([]);
});

test("History says that requests are answered in the terminal, and Back to live agrees", async ({
  browser,
}) => {
  const page = await openCity(browser);
  const said = page.getByText("While History is open, requests are answered in the terminal.");
  await expect(said).toHaveCount(0);
  // The window says so a moment before it leaves the live city, and until then it can answer.
  const left = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/events?view=city"));
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(said).toBeVisible({ timeout: 15_000 });
  await left;

  // Nothing is held for a window that replays: the hook is back at once, unanswered.
  const hook = raiseRequest();
  expect((await hook.answer).text).toBe("");
  const back = page.getByRole("button", { name: /Back to live.*1 needs you/ });
  await expect(back).toBeVisible({ timeout: 15_000 });
  await expect(said).toBeVisible();
  await back.click();

  await expect(said).toHaveCount(0);
  await label(page).click({ timeout: 15_000 });
  await expect(card(page)).toContainText(/answer it in the terminal/i);
  await expect(card(page)).toHaveAttribute("data-variant", "open-only");
  await expect(allow(page)).toHaveCount(0);
});
