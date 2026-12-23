import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  EVERYDAY_SCORE_MS,
  loadMoment,
  type Moment,
  type MomentName,
  type MomentSource,
  type TimedEvent,
} from "../../../../../fixtures/moments/index.ts";
import { PROJECTS } from "../../../../../fixtures/moments/sources.ts";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
import { eventBatchResponseSchema } from "../../../../../packages/protocol/src/index.ts";
import {
  agentIdOf,
  type HeldHook,
  holdHook,
  logEvents,
  type PermissionEngine,
  REPO,
  startPermissionEngine,
} from "../../../../../tests/e2e/permission/harness.ts";
import { type Browser, expect, type Page } from "../../../../../tests/e2e/web/playwright.ts";
import { installProbe, readProbe } from "./probe.ts";

const OUTPUT = resolve(import.meta.dirname, "../../captures/today");
const METRICS = resolve(REPO, "node_modules/.cache/m11-capture-metrics");
const [kite, lantern] = PROJECTS;
const CLOCK_WARMUP_MS = 4_000;

type Viewport = { width: number; height: number };
type Image = { name: string; viewport: Viewport };
type Scene = Image & {
  moment: MomentName | "empty";
  night?: boolean;
  selected?: boolean;
  walk?: readonly number[];
};

type Bridge = Extract<MomentSource, { kind: "bridge" }>;
type Beat = { atMs: number; events: TimedEvent[]; bridge?: Bridge };

export function replayPlan(moment: Moment): Beat[] {
  const beats = new Map<number, Beat>();
  function beat(atMs: number): Beat {
    const seen = beats.get(atMs);
    if (seen) return seen;
    const entry = { atMs, events: [] };
    beats.set(atMs, entry);
    return entry;
  }
  for (const event of moment.events) {
    if (event.input.sourceId !== BRIDGE_SOURCE_ID) beat(event.atMs).events.push(event);
  }
  for (const source of moment.sources) {
    if (source.kind === "bridge") beat(source.atMs).bridge = source;
  }
  return [...beats.values()].sort((a, b) => a.atMs - b.atMs);
}

async function post(engine: PermissionEngine, path: string, body: unknown, status: number) {
  const response = await fetch(engine.url + path, {
    method: "POST",
    headers: { Authorization: `Bearer ${engine.cliToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  expect(response.status, `POST ${path}`).toBe(status);
  return response;
}

async function ingest(engine: PermissionEngine, entries: readonly TimedEvent[], epoch: number) {
  if (entries.length === 0) return;
  const events = entries.map(({ atMs, input }) => ({
    ...input,
    occurredAt: new Date(epoch + atMs).toISOString(),
  }));
  const response = await post(engine, "/v1/events/batch", { events }, 200);
  const result = eventBatchResponseSchema.parse(await response.json());
  expect(result.results.map(({ status }) => status)).toEqual(events.map(() => "accepted"));
}

function verifyLog(engine: PermissionEngine, moment: Moment, atMs: number) {
  for (const { id } of moment.projects) {
    const expected = moment.events
      .filter(({ atMs: eventMs, input }) => eventMs <= atMs && input.projectId === id)
      .map(({ input }) => input.type);
    const logged = logEvents(engine.home, id);
    expect(logged.map(({ type }) => type)).toEqual(["project.created", ...expected]);
  }
  for (const id of [...moment.projects.map(({ id }) => id), "unsorted"]) {
    expect(logEvents(engine.home, id).filter(({ type }) => type.startsWith("command."))).toEqual(
      [],
    );
  }
}

const pngPath = (name: string) => resolve(OUTPUT, `${name}.png`);

async function recordFrame(page: Page, name: string, atMs: number, start: number) {
  const beganMs = Math.round(performance.now() - start);
  if (atMs !== 0) {
    expect(beganMs, `${name} screenshot dispatch`).toBeGreaterThanOrEqual(atMs - 1);
    expect(beganMs, `${name} screenshot dispatch`).toBeLessThan(atMs + 500);
  }
  await page.screenshot({ path: pngPath(name), timeout: 7_000 });
  return { name, targetMs: atMs, beganMs, finishedMs: Math.round(performance.now() - start) };
}

export async function capture(browser: Browser, scene: Scene) {
  await mkdir(OUTPUT, { recursive: true });
  await mkdir(METRICS, { recursive: true });
  // The inherited harness buffers engine output containing a one-time code. Never print it.
  const engine = await startPermissionEngine(90).catch(() => {
    throw new Error("The isolated permission engine failed to start");
  });
  const context = await browser.newContext({
    baseURL: engine.url,
    viewport: scene.viewport,
    deviceScaleFactor: 1,
    timezoneId: "UTC",
  });
  let hook: HeldHook | undefined;
  let hookSettled = false;
  try {
    const moment = scene.moment === "empty" ? undefined : loadMoment(scene.moment);
    const projects = moment?.projects ?? [kite];
    for (const { id, name, root } of projects) {
      await post(engine, "/v1/projects", { id, name, roots: [root] }, 201);
    }

    const plan = moment ? replayPlan(moment) : [];
    const source = plan.find(({ bridge }) => bridge)?.bridge;
    const walker = source ? agentIdOf(source.payload.session_id) : "";
    const page = await context.newPage();
    let streamStatus = 0;
    let commands = 0;
    page.on("response", (response) => {
      const path = new URL(response.url()).pathname;
      if (path === `/v1/projects/${kite.id}/events`) streamStatus = response.status();
    });
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.startsWith("/v1/commands")
      ) {
        commands++;
      }
    });
    await page.addInitScript(
      ({ project, lighting, pairCode }) => {
        localStorage.setItem("taskville.project", project);
        localStorage.setItem("taskville.overlay.settings-panel.dayNight", JSON.stringify(lighting));
        if (!sessionStorage.getItem("m11-pair-started")) {
          sessionStorage.setItem("m11-pair-started", "true");
          history.replaceState(null, "", `#pair=${pairCode}`);
        }
      },
      { project: kite.id, lighting: scene.night ? "night" : "day", pairCode: engine.pairingCode },
    );
    const epoch = Date.now() + CLOCK_WARMUP_MS;
    const start = performance.now() + CLOCK_WARMUP_MS;
    await ingest(
      engine,
      plan.filter(({ atMs }) => atMs <= 0).flatMap(({ events }) => events),
      epoch,
    );
    await page.goto("/");
    await expect(page.getByTestId("scene-root").locator("canvas")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Project", exact: true })).toHaveValue(kite.id);
    await expect(page.locator('[data-theme="cyberpunk"]').first()).toBeAttached();
    expect(await page.evaluate(() => devicePixelRatio)).toBe(1);
    const rows = page.getByTestId("agent-list").locator("[data-agent-id]");
    const localCount = moment ? Object.keys(moment.stateAt(0)[kite.id]?.agents ?? {}).length : 0;
    await expect(rows).toHaveCount(localCount);
    if (localCount > 0) await expect(rows.first()).toContainText("Brindlefin");

    const clockBefore = performance.now();
    const browserNow = await page.evaluate(() => performance.now());
    const clockAfter = performance.now();
    const midpoint = (clockBefore + clockAfter) / 2;
    const clockErrorMs = Math.ceil((clockAfter - clockBefore) / 2) + 1;
    await page.evaluate(installProbe, {
      walker,
      start: browserNow + start - midpoint,
      sampleBusy: scene.moment === "busy",
    });
    const frames = [];
    const dispatch: Record<number, number> = {};
    const snapshots = new Map(
      scene.walk
        ? scene.walk.map((atMs, index) => [atMs, `walk-${index + 1}`])
        : [[moment ? EVERYDAY_SCORE_MS : 0, scene.name]],
    );
    const times = [
      ...new Set([
        ...snapshots.keys(),
        ...plan.filter(({ atMs }) => atMs > 0).map(({ atMs }) => atMs),
        ...(scene.selected ? [25_000] : []),
        ...(source && !scene.walk ? [29_200] : []),
        moment?.durationMs ?? 0,
      ]),
    ].sort((a, b) => a - b);
    const positive = new Map(plan.filter(({ atMs }) => atMs > 0).map((beat) => [beat.atMs, beat]));

    for (const atMs of times) {
      const wait = start + atMs - performance.now();
      if (wait > 0) await sleep(wait);
      const beat = positive.get(atMs);
      if (beat) {
        dispatch[atMs] = Math.round(performance.now() - start);
        await ingest(engine, beat.events, epoch);
        if (beat.bridge) {
          expect(streamStatus, "subscribed Kite Fen SSE before bridge beat").toBe(200);
          const project = projects.find(({ id }) => id === beat.bridge?.projectId);
          if (!project) throw new Error("No registered synthetic bridge project");
          hook = holdHook(engine, { ...beat.bridge.payload, cwd: project.root });
          void hook.answer.then(
            () => {
              hookSettled = true;
            },
            () => {
              hookSettled = true;
            },
          );
        }
      }
      if (scene.selected && atMs === 25_000) {
        const row = rows.and(page.locator(`[data-agent-id="${walker}"]`));
        await expect(row).toHaveAttribute("data-urgent", "true");
        await row.click();
        await page.mouse.move(1, 1);
        await verifyCard(page);
      }
      if (source && !scene.walk && atMs === 29_200) {
        const total = scene.moment === "busy" ? 3 : 2;
        await expect(page.locator("[data-needs-you=true]")).toContainText(`${total} need you`);
        await expect(
          page.getByRole("button", { name: new RegExp(`^${lantern.name}:`) }),
        ).toBeVisible();
      }
      const name = snapshots.get(atMs);
      if (name) {
        if (moment) verifyLog(engine, moment, atMs);
        if (source && atMs >= source.atMs) expect(hookSettled, "raw hook remains held").toBe(false);
        frames.push(await recordFrame(page, name, atMs, start));
      }
    }
    // The empty project has no live event to flush the response before its first heartbeat.
    await expect
      .poll(() => streamStatus, {
        message: "successful Kite Fen project stream",
        timeout: 20_000,
      })
      .toBe(200);
    if (moment) verifyLog(engine, moment, moment.durationMs);
    if (source) expect(hookSettled, "raw hook remains held at the end of playback").toBe(false);
    expect(commands).toBe(0);
    const probe = await page.evaluate(readProbe);
    await writeFile(
      resolve(METRICS, `${scene.name}.json`),
      JSON.stringify(
        { browser: browser.version(), frames, dispatch, clockErrorMs, ...probe },
        null,
        2,
      ),
    );
  } finally {
    hook?.abort();
    await context.close();
    await engine.stop();
  }
}

async function verifyCard(page: Page) {
  const card = page.getByTestId("action-card");
  await expect(card).toHaveAttribute("data-state", "open");
  await expect(card).toHaveAttribute("data-variant", "decision");
  const input = card.getByTestId("action-card-input");
  await expect(input).toContainText('"command": "pnpm test -- canopy"');
  expect(JSON.parse((await input.textContent()) ?? "").command).toBe("pnpm test -- canopy");
  await expect(card.getByTestId("action-card-cwd")).toContainText(kite.root);
  for (const name of ["Allow once", "Deny", "Open session"]) {
    await expect(card.getByRole("button", { name, exact: true })).toBeEnabled();
  }
}

async function decodePng(page: Page, name: string, blur: boolean) {
  const bytes = await readFile(pngPath(name));
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  return page.evaluate(
    async ({ base64, blur }) => {
      const source = await createImageBitmap(
        await (await fetch(`data:image/png;base64,${base64}`)).blob(),
      );
      const { width, height } = source;
      if (!blur) return { width, height, png: "" };
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("No 2D drawing context");
      ctx.filter = "blur(14px)";
      ctx.drawImage(source, 0, 0);
      const blob = await canvas.convertToBlob({ type: "image/png" });
      const png = await new Promise<string>((done, fail) => {
        const reader = new FileReader();
        reader.onerror = fail;
        reader.onload = () => done(String(reader.result).split(",")[1] ?? "");
        reader.readAsDataURL(blob);
      });
      return { width, height, png };
    },
    { base64: bytes.toString("base64"), blur },
  );
}

export async function makeBlur(browser: Browser) {
  const page = await browser.newPage();
  try {
    const { png } = await decodePng(page, "everyday", true);
    await writeFile(pngPath("blur"), Buffer.from(png, "base64"));
  } finally {
    await page.close();
  }
}

export async function verifyPngs(browser: Browser, images: readonly Image[]) {
  const page = await browser.newPage();
  const hashes = new Set<string>();
  try {
    for (const { name, viewport } of images) {
      const { width, height } = await decodePng(page, name, false);
      expect({ width, height }, name).toEqual(viewport);
      hashes.add(
        createHash("sha256")
          .update(await readFile(pngPath(name)))
          .digest("hex"),
      );
    }
    expect(hashes.size).toBe(images.length);
  } finally {
    await page.close();
  }
}
