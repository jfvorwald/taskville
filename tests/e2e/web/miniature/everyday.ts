// The Everyday minute, played as it happens into a throwaway engine while a paired page watches.
// It plays to 00:30, the fixture's score time, and keeps what the page showed on the way.

import { shortHash } from "../../../../apps/engine/src/sources/git/watcher.ts";
import {
  EVERYDAY_SCORE_MS,
  EVERYDAY_WALK_FRAMES_MS,
  loadMoment,
  type TimedEvent,
} from "../../../../fixtures/moments/index.ts";
import { fixtureUuid, PROJECTS, timestamp } from "../../../../fixtures/moments/sources.ts";
import type { Browser } from "../playwright.ts";
import { type Engine, startEngine } from "./engine.ts";
import { type CityPage, openCity } from "./page.ts";
import type { Awaited_, Probe } from "./probe.ts";
import { type Held, hold, ingest, ingested, play, register } from "./replay.ts";

const [kite, lantern] = PROJECTS;

/** The sessions of the recording, by the minute they started. */
export const SESSION = {
  codex: fixtureUuid(0, 4),
  walker: fixtureUuid(0, 1),
  layer: fixtureUuid(0, 2),
  asker: fixtureUuid(0, 5),
  palette: fixtureUuid(0, 3),
} as const;
export const HELPER = "ridge-scout";
/** Seconds before the opening frame that each started. */
export const STARTED = { codex: 540, walker: 480, layer: 420, asker: 360, palette: 300 } as const;

/** A change in the other project while the first walk is under way: not in the recording. */
const EBB = "Note the ebb marks";
const ebbSha = "bb22000000000000000000000000000000000001";
export const EBB_AT = 5_000;
const ebb = {
  atMs: EBB_AT,
  input: {
    schemaVersion: 1,
    projectId: lantern.id,
    sourceId: `git:${shortHash(lantern.root)}`,
    sourceEventId: `commit:${ebbSha}`,
    occurredAt: timestamp(EBB_AT),
    type: "git.commit",
    payload: { repo: lantern.root, sha: ebbSha, parents: [], subject: EBB },
    provenance: "live",
  },
} as unknown as TimedEvent;

/** A helper's id ends in its own name, after its parent's: match the end. */
export const card = (session: string) => `[data-testid="agent-label"][data-agent-id$="${session}"]`;
const RECENT = '[data-testid="recent-line"]';

/**
 * Those that arrive while the walker is on its way (to Archives from 00:01 to about 00:18, then
 * toward Test Lab from 00:21): a label, a change in the other project and the request.
 */
export const MID_WALK = ["other project at 00:05", "label at 00:12", "request at 00:24"];

/** What is measured: the recorded event, where the page says it, and in which words. */
export function updates(): Awaited_[] {
  const moment = loadMoment("everyday");
  const at = (ms: number) => {
    const found = moment.events.find((e) => e.atMs === ms)?.input.sourceEventId;
    if (found === undefined) throw new Error(`no event at ${ms}`);
    return [found];
  };
  return [
    {
      id: "label at 00:01",
      frame: at(1_000),
      selector: card(SESSION.walker),
      words: ["canopy-index.md"],
    },
    { id: "other project at 00:05", frame: [`commit:${ebbSha}`], selector: RECENT, words: [EBB] },
    {
      id: "label at 00:12",
      frame: at(12_000),
      selector: card(SESSION.codex),
      words: ["running tests"],
    },
    {
      id: "label at 00:21",
      frame: at(21_000),
      selector: card(SESSION.walker),
      words: ["running tests"],
    },
    {
      id: "request at 00:24",
      frame: ['"type":"request.opened"', SESSION.walker],
      selector: card(SESSION.walker),
      words: ["pnpm test -- canopy"],
    },
    {
      id: "other project's request at 00:26",
      frame: at(26_000),
      selector: card(SESSION.asker),
      words: ["Input unknown"],
    },
    {
      id: "commit at 00:29",
      frame: at(29_000),
      selector: RECENT,
      words: ["Add windward color samples"],
    },
  ];
}

export interface Read {
  /** The visible text of every card, in the order of the page. */
  cards: { agent: string; text: string }[];
  recent: string;
  /** The page's accessibility tree. */
  tree: string;
  probe: Probe;
}

export async function read({ page }: CityPage): Promise<Read> {
  const tree = await page.locator("body").ariaSnapshot();
  const { cards, recent } = await page.evaluate(() => ({
    cards: [...document.querySelectorAll<HTMLElement>('[data-testid="agent-label"]')]
      .filter((e) => e.checkVisibility({ visibilityProperty: true }))
      .map((e) => ({
        agent: e.dataset.agentId ?? "",
        // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
        text: e.innerText.replace(/\s+/g, " ").trim(),
      })),
    // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
    recent: document.querySelector<HTMLElement>('[data-testid="recent-line"]')?.innerText ?? "",
  }));
  const probe = await page.evaluate(() => (window as unknown as { tvProbe(): Probe }).tvProbe());
  return { cards, recent, tree, probe };
}

export interface Minute {
  engine: Engine;
  city: CityPage;
  held: Held;
  /** The wall time of the opening frame. */
  epoch: number;
  /** The fixture's three walk times, then its score time. */
  frames: Map<number, Read>;
  /** How far behind its time each beat was sent, ms. */
  late: number[];
  stop(): Promise<void>;
}

export async function playEveryday(browser: Browser): Promise<Minute> {
  const moment = loadMoment("everyday");
  const engine = await startEngine();
  await register(engine, moment.projects);
  // Time to pair and draw before the opening frame.
  const epoch = Date.now() + 8_000;
  const events = ingested(moment);
  await ingest(
    engine,
    events.filter((e) => e.atMs <= 0),
    epoch,
  );
  const city = await openCity(browser, engine, { probe: true, dayNight: "day" });
  await city.page.waitForFunction(
    () => document.querySelectorAll('[data-testid="agent-label"]').length >= 6,
    undefined,
    { timeout: 30_000 },
  );
  await city.page.evaluate(
    (next) => (window as unknown as { tvWait(w: Awaited_[]): void }).tvWait(next),
    updates(),
  );
  if (Date.now() > epoch) throw new Error("the page was not ready by the opening frame");

  let held: Held | undefined;
  const frames = new Map<number, Read>();
  const late: number[] = [];
  const later = [...events.filter((e) => e.atMs > 0 && e.atMs <= EVERYDAY_SCORE_MS), ebb];
  const times = [...new Set(later.map((e) => e.atMs))];
  await play(
    [
      ...times.map((atMs) => ({
        atMs,
        run: () =>
          ingest(
            engine,
            later.filter((e) => e.atMs === atMs),
            epoch,
          ),
      })),
      {
        atMs: 24_000,
        run: async () => {
          held = hold(engine, moment);
        },
      },
      ...[...EVERYDAY_WALK_FRAMES_MS, EVERYDAY_SCORE_MS + 200].map((atMs) => ({
        atMs,
        run: async () => {
          frames.set(atMs === EVERYDAY_SCORE_MS + 200 ? EVERYDAY_SCORE_MS : atMs, await read(city));
        },
      })),
    ],
    epoch,
    (_, by) => late.push(by),
  );
  if (held === undefined) throw new Error("no request was held");
  return {
    engine,
    city,
    held,
    epoch,
    frames,
    late,
    stop: async () => {
      held?.abort();
      await city.close();
      await engine.stop();
    },
  };
}

export { kite, lantern };
