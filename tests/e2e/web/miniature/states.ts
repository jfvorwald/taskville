// The states of the city, each on a paired page of its own: a moment of the fixtures sent at once
// with its clock moved so that 00:30 is now, and its one request held at the bridge.

import { loadMoment, type MomentName } from "../../../../fixtures/moments/index.ts";
import { PROJECTS } from "../../../../fixtures/moments/sources.ts";
import { type Browser, expect } from "../playwright.ts";
import { type Engine, sessionOf, startEngine } from "./engine.ts";
import { card, SESSION } from "./everyday.ts";
import { type CityPage, type Look, openCity } from "./page.ts";
import { hold, ingest, ingested, register, watch } from "./replay.ts";

const AT_MS = 30_000;

export interface City {
  engine: Engine;
  /** The wall time of the moment's opening frame. */
  epoch: number;
  /** A page of this city, as `look` has it. */
  open(look?: Look): Promise<CityPage>;
  stop(): Promise<void>;
}

/** An engine holding `moment` as it stands at 00:30; with no moment, a project and nobody. */
export async function city(browser: Browser, moment: MomentName | null): Promise<City> {
  const played = loadMoment(moment ?? "quiet");
  const engine = await startEngine();
  await register(engine, played.projects);
  const epoch = Date.now() - AT_MS;
  if (moment !== null) {
    const events = ingested(played).filter((e) => e.atMs <= AT_MS);
    await ingest(engine, events, epoch);
  }
  const session = await sessionOf(engine);
  const pages: CityPage[] = [];
  const open = async (look: Look = {}) => {
    const page = await openCity(browser, engine, { ...look, session });
    pages.push(page);
    return page;
  };
  const bridged = moment !== null && played.sources.some((s) => s.kind === "bridge");
  const leave = bridged ? await watch(engine, session) : undefined;
  const held = bridged ? hold(engine, played) : undefined;
  return {
    engine,
    epoch,
    open,
    stop: async () => {
      held?.abort();
      leave?.();
      for (const page of pages) await page.close().catch(() => {});
      await engine.stop();
    },
  };
}

export interface State {
  name: string;
  moment: MomentName | null;
  /** The requests open in this state. */
  requests: number;
  look?: Look;
  /** Shows that the state is the one named, and brings the page to it. */
  reach(page: CityPage, stage: City): Promise<void>;
  /** An engine of its own: it is stopped on the way. */
  alone?: boolean;
}

const [, lantern] = PROJECTS;
const cards = async ({ page }: CityPage, at: number) =>
  expect
    .poll(() => page.getByTestId("agent-label").count(), { timeout: 30_000 })
    .toBeGreaterThanOrEqual(at);
const everyday = (name: string, look: Look, reach?: State["reach"]): State => ({
  name,
  moment: "everyday",
  requests: 2,
  look,
  reach: reach ?? ((page) => cards(page, 6)),
});

export const STATES: State[] = [
  { name: "Quiet", moment: "quiet", requests: 0, reach: (page) => cards(page, 1) },
  everyday("Everyday", {}),
  { name: "Busy", moment: "busy", requests: 3, reach: (page) => cards(page, 8) },
  everyday("selected", {}, async (page) => {
    await cards(page, 6);
    await page.page.locator(card(SESSION.walker)).click();
    await expect(page.page.getByTestId("action-card-input")).toBeVisible();
  }),
  {
    name: "empty",
    moment: null,
    requests: 0,
    reach: async ({ page }) => {
      await expect(page.getByTestId("agent-label")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Agents/ })).toContainText("0");
    },
  },
  {
    name: "partial",
    moment: "everyday",
    requests: 1,
    look: {
      // The other project's state never arrives.
      before: (context) => context.route(`**/v1/projects/${lantern.id}/snapshot**`, () => {}),
    },
    reach: async (page) => {
      await cards(page, 1);
      await expect(page.page.locator("body")).toContainText(/partial|loading|still/i);
    },
  },
  {
    name: "offline",
    moment: "everyday",
    requests: 2,
    alone: true,
    reach: async (page, { engine }) => {
      await cards(page, 6);
      await engine.stop();
      await expect(page.page.locator("body")).toContainText("Connection lost", { timeout: 30_000 });
    },
  },
  {
    // The recording of one project: the other's request is counted on the way back to live.
    ...everyday("History", {}, async (page) => {
      await cards(page, 6);
      await page.page.getByRole("button", { name: "History", exact: true }).click();
      await expect(page.page.getByLabel("Timeline time")).toBeVisible({ timeout: 30_000 });
      await expect(page.page.getByRole("button", { name: /^Back to live/ })).toContainText(
        "2 need you",
      );
    }),
    requests: 1,
  },
  everyday("privacy", { privacy: true }, async (page) => {
    await cards(page, 6);
    await expect(page.page.locator("body")).not.toContainText("canopy");
  }),
  everyday("reduced motion", { reducedMotion: true }),
  everyday("no WebGL", { noWebgl: true }, async ({ page }) => {
    await expect(page.locator("canvas")).toHaveCount(0);
    await expect(page.locator("[data-request]")).toHaveCount(2, { timeout: 30_000 });
  }),
];

/** Runs `work` over `items`, `width` at a time. */
export async function sideBySide<T>(
  items: readonly T[],
  width: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const waiting = [...items];
  await Promise.all(
    Array.from({ length: width }, async () => {
      for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) await work(item);
    }),
  );
}
