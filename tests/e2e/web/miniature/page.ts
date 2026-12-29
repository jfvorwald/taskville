// One paired page of a throwaway engine, as a viewer would open it, with a record of what it sent.

import type { Browser, BrowserContext, Page } from "../playwright.ts";
import type { Engine } from "./engine.ts";
import { installProbe } from "./probe.ts";

export interface Look {
  viewport?: { width: number; height: number };
  /** The browser's own time zone setting. */
  timeZone?: string;
  theme?: string;
  dayNight?: "day" | "night";
  privacy?: boolean;
  reducedMotion?: boolean;
  noWebgl?: boolean;
  /** Record what the page received and showed (probe.ts). */
  probe?: boolean;
  /** A session already paired: a code is good once, and the engine keeps five. */
  session?: string;
  /** The page's query, which turns on a test hook of the built client. */
  query?: string;
  /** Runs on the context before the page loads. */
  before?(context: BrowserContext): Promise<unknown>;
}

export interface CityPage {
  page: Page;
  context: BrowserContext;
  errors: string[];
  /** The body of every command the page sent. */
  commands: string[];
  close(): Promise<void>;
}

/** Where the settings store keeps a choice (apps/web/src/overlays/settings/store.ts). */
export const SETTING = "taskville.overlay.settings-panel.";

export async function openCity(
  browser: Browser,
  engine: Engine,
  look: Look = {},
): Promise<CityPage> {
  const context = await browser.newContext({
    baseURL: engine.url,
    viewport: look.viewport ?? { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    timezoneId: look.timeZone ?? "UTC",
    reducedMotion: look.reducedMotion ? "reduce" : "no-preference",
  });
  try {
    return await drawn(context, engine, look);
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}

/** The page of `context`, paired with `engine` and drawn. */
async function drawn(context: BrowserContext, engine: Engine, look: Look): Promise<CityPage> {
  const commands: string[] = [];
  // Nothing here ever allows: such a command is stopped before it leaves the page, and recorded.
  await context.route("**/v1/commands**", async (route) => {
    const body = route.request().postData() ?? "";
    commands.push(body);
    if (body.includes('"allow"')) await route.abort();
    else await route.fallback();
  });
  const settings = {
    theme: look.theme ?? "cyberpunk",
    dayNight: look.dayNight ?? "night",
    privacyMode: look.privacy ?? false,
  };
  await context.addInitScript(
    ({ prefix, chosen }) => {
      if (sessionStorage.getItem("miniature-set") !== null) return;
      sessionStorage.setItem("miniature-set", "true");
      for (const [key, value] of Object.entries(chosen)) {
        localStorage.setItem(prefix + key, JSON.stringify(value));
      }
    },
    { prefix: SETTING, chosen: settings },
  );
  if (look.noWebgl) {
    await context.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext as (...args: unknown[]) => unknown;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args) {
        return args[0] === "webgl2" ? null : get.apply(this, args);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });
  }
  if (look.probe) await context.addInitScript(installProbe);
  if (look.session !== undefined) {
    await context.addInitScript((session) => {
      localStorage.setItem("taskville.session", session);
    }, look.session);
  }
  await look.before?.(context);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const path = `/${look.query ?? ""}`;
  await page.goto(look.session === undefined ? `${path}#pair=${engine.codes.miniature}` : path);
  await page.getByRole("button", { name: "History", exact: true }).waitFor({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  return { page, context, errors, commands, close: () => context.close() };
}
