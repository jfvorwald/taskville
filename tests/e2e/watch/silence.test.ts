// M12.07: a rig that falls silent, a rig that is cancelled, and who may look. The silent rig is
// offline after 45 s by the relay's clock, which is this computer's, and nothing else changes.

import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyPair, sign } from "../../../deploy/staging/test/access-support.ts";
import { AUDIENCE, OWNER, rigIn, TEAM, type Viewer } from "./lib/relay.ts";
import { put } from "./lib/rigs.ts";
import { RIG, SIM_A, SIM_B, type Stage, stage } from "./lib/stage.ts";

let s: Stage;
let viewer: Viewer;
let others: Awaited<ReturnType<Stage["others"]>>;

beforeAll(async () => {
  s = await stage();
  await s.on();
  viewer = await s.look();
  others = await s.others();
  await viewer.next("three rigs", (view) => view.rigs.filter((r) => r.online).length === 3);
}, 60_000);

afterAll(async () => {
  await s?.close();
});

const answerTo = (headers: Record<string, string>) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(`${s.relay.url}/v1/view`, { headers, agent: false }, (res) => {
      let body = "";
      res.on("data", (chunk) => {
        body += chunk;
      });
      // A viewer who is let in gets a stream that does not end.
      if (res.statusCode === 200) res.once("data", () => resolve({ status: 200, body }));
      else res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
    s.stack.add(() => req.destroy());
  });

describe("who may look", () => {
  const header = "cf-access-jwt-assertion";

  it("is nobody who is signed out or not on the list, who get an error code alone", async () => {
    const stranger = await keyPair();
    const now = Math.floor(Date.now() / 1000);
    const forged = await sign(stranger.privateKey, {
      iss: `https://${TEAM}`,
      aud: [AUDIENCE],
      email: OWNER,
      exp: now + 600,
    });
    const refused: [string, Record<string, string>, number, string][] = [
      ["no sign-in", {}, 401, "signed_out"],
      ["a rig's key", { authorization: `Bearer ${s.keys.rig}` }, 401, "signed_out"],
      [
        "a sign-in that ran out",
        { [header]: await s.signing.token({ exp: now - 1 }) },
        401,
        "signed_out",
      ],
      ["a sign-in signed by another", { [header]: forged }, 401, "signed_out"],
      [
        "an address that is not on the list",
        { [header]: await s.signing.token({ email: "other@example.invalid" }) },
        403,
        "not_allowed",
      ],
    ];
    for (const [who, headers, status, code] of refused) {
      expect([who, await answerTo(headers)]).toEqual([
        who,
        { status, body: JSON.stringify({ error: code }) },
      ]);
    }
  });

  it("is the owner who is signed in, so the refusals above can fail", async () => {
    const answer = await answerTo({ [header]: await s.signing.token() });
    expect(answer.status).toBe(200);
    expect(answer.body).toContain(SIM_A);
  });
});

describe("a rig that falls silent", () => {
  it("is offline after 45 s by the relay's clock, and the others do not change", async () => {
    const before = viewer.latest();
    others.b.silence();
    const since = others.b.lastSent();
    const from = viewer.views.length;
    const gone = await viewer.next(
      "the silent rig offline",
      (view) => rigIn(view, SIM_B)?.online === false,
      from,
      60_000,
    );
    const after = gone.at - since;
    console.log(`silent rig offline after ${(after / 1000).toFixed(2)} s`);
    expect(after).toBeGreaterThanOrEqual(44_900);
    expect(after).toBeLessThan(47_500);
    for (const name of [RIG, SIM_A]) {
      expect(rigIn(gone.view, name)).toEqual(rigIn(before as NonNullable<typeof before>, name));
    }
    const offline = rigIn(gone.view, SIM_B);
    expect(offline).toEqual({ name: SIM_B, online: false, lastHeard: expect.any(String) });
    // Every view before that one had it online.
    for (const seen of viewer.views.slice(from, viewer.views.indexOf(gone))) {
      expect(rigIn(seen.view, SIM_B)?.online).toBe(true);
    }
  });
});

describe("a cancelled rig", () => {
  it.each([
    ["that was silent already", SIM_B],
    ["that is online", SIM_A],
  ])("is gone at once, one %s", async (_what, name) => {
    const from = viewer.views.length;
    const started = performance.now();
    await s.relay.cancel(name);
    const done = performance.now();
    const gone = await viewer.next(`${name} gone`, (view) => rigIn(view, name) === undefined, from);
    console.log(
      `cancel of a rig ${name === SIM_A ? "online" : "offline"}: gone from the view ${((gone.at - done) / 1000).toFixed(2)} s after the command ended (${((done - started) / 1000).toFixed(2)} s)`,
    );
    expect(gone.at - done).toBeLessThan(2_000);
    expect(rigIn(gone.view, RIG)?.online).toBe(true);
  });

  it("has no key any more: what it sends is refused", async () => {
    others.a.silence();
    await sleep(100);
    expect(await put(s.relay.url, others.a.key, others.a.body)).toBe(401);
    expect(await put(s.relay.url, s.keys.rig, undefined)).toBe(204);
  });
});
