// M12.07: the Everyday minute through a real engine, the real publisher and the real relay, with a
// recorder between the last two. Canary text is in every place text can enter the engine. None of
// it may be in any byte sent, in the view, in the relay's files or log, or in what the publisher
// prints after its preview. `control.test.ts` shows that the same searches find it.

import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type Found,
  keyUses,
  needles,
  type Places,
  places,
  ROUTES,
  routesAsked,
  search,
  settled,
} from "./lib/audit.ts";
import { RIG, SIM_A, SIM_B, type Stage, stage } from "./lib/stage.ts";
import {
  CANARIES,
  CHOSEN,
  engineHolds,
  extraEvents,
  extraHooks,
  send,
  telemetry,
} from "./lib/world.ts";

/**
 * What the engine drops at the door. It was sent to it all the same: the transcript's path, a
 * task's description, and the model name and address of the telemetry.
 */
const NOT_KEPT = ["transcript", "taskText", "model", "email"];

let s: Stage;
let holds = "";
let found: Found[] = [];
let all: Places = {};
let rigView = "";
let notFirst: string[] = [];

beforeAll(async () => {
  s = await stage();
  await s.on();
  const viewer = await s.look();
  await s.others();
  for (const source of s.show.moment.sources.filter((one) => one.atMs >= 0)) {
    await send(s.engine, s.show, source);
    await sleep(300);
  }
  await extraHooks(s.engine, s.show);
  await sleep(600);
  await extraEvents(s.engine, s.show);
  await telemetry(s.engine);
  // The engine's Git watcher looks every 5 s: the branch and the commit go in by then.
  await sleep(5_500);
  await settled(s);
  holds = `${engineHolds(s.engine.home)}\n${s.engine.proc().all()}`;
  const last = s.record.states().at(-1)?.body as string;
  const shown = await viewer.next("the last state", (view) => {
    const rig = view.rigs.find((one) => one.name === RIG);
    return rig?.online === true && JSON.stringify(rig.state) === last;
  });
  rigView = JSON.stringify(shown.view.rigs.map((rig) => rig.name));
  notFirst = needles(s);
  all = await places(s, viewer);
  found = search(all, notFirst);
}, 90_000);

afterAll(async () => {
  await s?.close();
});

describe("the minute of Everyday on the wire", () => {
  it("had every canary in the engine, but for what the engine drops", () => {
    const missing = Object.entries(CANARIES)
      .filter(([, text]) => !holds.includes(text))
      .map(([place]) => place);
    expect(missing).toEqual(NOT_KEPT);
  });

  it("has none of them, and no token or path, in any place", () => {
    for (const text of Object.values(all)) expect(text.length).toBeGreaterThan(0);
    expect(found).toEqual([]);
  });

  it("was a minute of work: states sent, and what the page needs in them", () => {
    const bodies = s.record.states().map((request) => request.body);
    expect(bodies.length).toBeGreaterThan(8);
    const wire = bodies.join("\n");
    for (const word of [...CHOSEN.projects, CHOSEN.session, '"needs_you"', '"helper"']) {
      expect(wire).toContain(word);
    }
    expect(rigView).toBe(JSON.stringify([RIG, SIM_A, SIM_B]));
  });

  it("has the rig's key in the Authorization header of the two rig routes and nowhere else", () => {
    const states = s.record.requests.filter((r) => ROUTES.includes(`${r.method} ${r.path}`));
    const uses = keyUses(s.keys.rig, s.record.requests, {
      "bytes answered": all["bytes answered"] as string,
      view: all.view as string,
      "view's headers": all["view's headers"] as string,
      "relay's files": all["relay's files"] as string,
      "relay's log": all["relay's log"] as string,
      "publisher's output": s.publisher().all(),
      "engine's home": holds,
    }).filter(({ where }) => where !== "engine's home");
    expect(uses.map(({ where }) => where).sort()).toEqual(
      ["DELETE /v1/state header authorization", "PUT /v1/state header authorization"].sort(),
    );
    expect(uses.reduce((sum, { count }) => sum + count, 0)).toBe(states.length);
  });

  it("asks the two routes of the plan and no other", () => {
    expect(routesAsked(s.record.requests).sort()).toEqual([...ROUTES].sort());
    expect(s.record.requests.at(-1)?.method).toBe("DELETE");
  });
});
