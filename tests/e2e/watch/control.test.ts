// The control of `wire.test.ts`: the same rehearsal with a changed copy of the publisher and the
// relay (`preload/broken.mjs`) that lets a canary and the key through. The same searches find
// them in every place, so their empty answers there mean something.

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
import { type Stage, stage } from "./lib/stage.ts";
import { CANARIES, send } from "./lib/world.ts";

let s: Stage;
let all: Places = {};
let found: Found[] = [];

beforeAll(async () => {
  s = await stage({ broken: true });
  await s.on();
  // The relay has heard a state, and so has something to leak, before anybody looks.
  await s.sending();
  await settled(s);
  const viewer = await s.look();
  for (const source of s.show.moment.sources.filter((one) => one.atMs >= 0).slice(0, 4)) {
    await send(s.engine, s.show, source);
    await sleep(300);
  }
  await settled(s);
  await viewer.next("a state with the canary", (view) =>
    JSON.stringify(view).includes(CANARIES.projectId),
  );
  const names = needles(s);
  all = await places(s, viewer);
  found = search(all, names);
}, 90_000);

afterAll(async () => {
  await s?.close();
});

describe("a changed copy that leaks", () => {
  it("is found by the canary search in every place it may not be", () => {
    // The changed copy sends the project's ID as its name.
    const leaked = found.filter((one) => one.needle === CANARIES.projectId);
    const where = new Set(leaked.map((one) => one.place));
    expect([...where].sort()).toEqual(
      [
        "bytes sent",
        "bytes answered",
        "view",
        "view's headers",
        "relay's files",
        "relay's log",
        "bytes the preview shows",
        "publisher's output after the preview",
      ].sort(),
    );
  });

  it("is found by the key search outside the Authorization header", () => {
    const uses = keyUses(s.keys.rig, s.record.requests, {
      "bytes answered": all["bytes answered"] as string,
      "view's headers": all["view's headers"] as string,
      "relay's files": all["relay's files"] as string,
      "relay's log": all["relay's log"] as string,
      "publisher's output": all["publisher's output after the preview"] as string,
    }).map(({ where }) => where);
    expect(uses).toEqual(
      expect.arrayContaining([
        "PUT /v1/state header x-debug",
        "bytes answered",
        "view's headers",
        "relay's files",
        "relay's log",
        "publisher's output",
      ]),
    );
  });

  it("is found by the route list", () => {
    expect(routesAsked(s.record.requests).filter((route) => !ROUTES.includes(route))).toEqual([
      "GET /v1/debug",
    ]);
  });
});
