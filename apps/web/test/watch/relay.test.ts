// M12.06: the page's source against the real relay on 127.0.0.1, with invented rigs that send
// through the publisher's encoder and a sign-in signed here. Loopback only, on a free port.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeWatchState, type WatchState } from "../../../../packages/protocol/src/index.ts";
import { rigsFile } from "../../../relay/src/node/rigs-file.ts";
import { type RunningRelay, serveRelay } from "../../../relay/src/node/serve.ts";
import { AUDIENCE, OWNER, signInKey, TEAM } from "../../../relay/test/support.ts";
import { createCityStore } from "../../src/data/city.ts";
import { viewSource } from "../../src/watch/source.ts";

const id = (n: number): string => n.toString(16).padStart(16, "0");

const stateOf = (rig: number, asks: boolean): WatchState => ({
  sessionName: "Brindlefin",
  projects: [
    {
      id: id(rig * 100),
      name: "Kite Fen",
      agents: [
        { id: id(rig * 100 + 1), kind: "session", activity: "implementing" },
        asks
          ? {
              id: id(rig * 100 + 2),
              kind: "session",
              activity: "needs_you",
              needsSince: "2026-12-28T11:00:00Z",
            }
          : { id: id(rig * 100 + 2), kind: "session", activity: "testing" },
      ],
    },
  ],
});

let folder: string;
let relay: RunningRelay;
let port = 0;
let signIn: Awaited<ReturnType<typeof signInKey>>;
const allowed = [OWNER];

async function listen(): Promise<void> {
  relay = await serveRelay({
    rigsPath: join(folder, "rigs.json"),
    port,
    access: { teamDomain: TEAM, audience: AUDIENCE, fetch: signIn.fetch },
    allowed: () => allowed,
  });
  port = relay.port;
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "tv-watch-"));
  signIn = await signInKey();
  await listen();
});
afterAll(async () => {
  await relay.close();
  await rm(folder, { recursive: true, force: true });
});

const origin = () => `http://127.0.0.1:${port}`;

async function send(key: string, state: WatchState): Promise<void> {
  const response = await fetch(`${origin()}/v1/state`, {
    method: "PUT",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: encodeWatchState(state),
  });
  expect(response.ok).toBe(true);
}

/** Until `check` is true. */
async function until(check: () => boolean): Promise<void> {
  await expect.poll(check, { timeout: 15_000 }).toBe(true);
}

describe("the page's source against the real relay", () => {
  it("shows three rigs, a request, a goodbye, a restart and a sign-in that is gone", async () => {
    const rigs = rigsFile(join(folder, "rigs.json"));
    const tern = await rigs.add("Paper Tern");
    const heron = await rigs.add("Spool Heron");
    const snipe = await rigs.add("Copper Snipe");
    await send(tern, stateOf(1, false));
    await send(heron, stateOf(2, false));
    await send(snipe, stateOf(3, false));

    const paths: string[] = [];
    const source = viewSource({
      // What the browser adds by itself: the address, and in front of a hosted relay the sign-in.
      fetch: async (path, init) => {
        paths.push(String(path));
        const headers = new Headers(init?.headers);
        headers.set("cf-access-jwt-assertion", await signIn.token({}, Date.now()));
        return fetch(`${origin()}${String(path)}`, {
          headers,
          redirect: "manual",
          ...(init?.signal ? { signal: init.signal } : {}),
        });
      },
      onWake: () => () => {},
    });
    const store = createCityStore();
    const feed = source.start(store, { observer: false });
    const status = () => source.status.getSnapshot();
    const names = () => status().rigs.map((rig) => `${rig.name} ${rig.state}`);
    try {
      await until(() => status().link.state === "live" && store.getState().agents.length === 6);
      expect(names()).toEqual(["Paper Tern online", "Spool Heron online", "Copper Snipe online"]);
      expect(store.getState().requests).toHaveLength(0);

      await send(tern, stateOf(1, true));
      await until(() => store.getState().requests.length === 1);
      const request = store.getState().requests[0]?.requestId;

      const goodbye = await fetch(`${origin()}/v1/state`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${snipe}` },
      });
      expect(goodbye.ok).toBe(true);
      await until(() => names()[2] === "Copper Snipe offline");
      expect(status().rigs[2]?.lastHeard).toMatch(/^\d{4}-/);
      expect(store.getState().agents).toHaveLength(4);

      await relay.close();
      await until(() => status().link.state === "lost");
      expect(status().link).toMatchObject({ why: "offline" });
      // Kept as last known.
      expect(store.getState().agents).toHaveLength(4);

      await listen();
      // A relay started anew has heard nobody yet.
      await until(() => status().link.state === "live");
      await send(tern, stateOf(1, true));
      await send(heron, stateOf(2, false));
      await until(() => store.getState().agents.length === 4);
      expect(store.getState().requests[0]?.requestId).toBe(request);

      allowed.length = 0;
      await until(() => {
        const { link } = status();
        return link.state === "lost" && link.why === "signed_out";
      });
      expect(store.getState().agents).toHaveLength(0);
      expect(new Set(paths)).toEqual(new Set(["/v1/view"]));
    } finally {
      feed.stop();
      allowed.push(OWNER);
    }
  }, 120_000);
});
