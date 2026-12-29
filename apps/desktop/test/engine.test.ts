import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PairingStore } from "@taskville/engine/src/auth/pairing.ts";
import { createApp } from "@taskville/engine/src/http/app.ts";
import { startServer } from "@taskville/engine/src/http/server.ts";
import { afterEach, describe, expect, it } from "vitest";
import {
  answersAsTaskville,
  chooseEngine,
  engineOver,
  failureSentence,
  lookAtHome,
  saysStopped,
} from "../src/rules/engine.ts";

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

async function listen(status: number, body: string): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(() => new Promise((done) => server.close(done)));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("answersAsTaskville", () => {
  it("knows the real engine by what it tells a caller with no credential", async () => {
    const port = await freePort();
    const app = createApp({
      port,
      cliToken: "cli",
      bridgeToken: "bridge",
      pairing: new PairingStore(),
    });
    const server = await startServer({ app, port });
    closers.push(() => server.close());
    expect(await answersAsTaskville(`http://127.0.0.1:${port}`)).toBe(true);
    expect(await answersAsTaskville(`http://localhost:${port}`)).toBe(true);
  });

  it.each([
    [200, '{"status":"ok"}'],
    [401, "Unauthorized"],
    [401, '{"error":"unauthorized"}'],
    [404, '{"error":{"code":"not_found"}}'],
  ])("does not take another program that answers %i %s for it", async (status, body) => {
    expect(await answersAsTaskville(await listen(status, body))).toBe(false);
  });

  // A refusal is a few dozen bytes: more than 4 KB is not read.
  it("does not read an answer of any size", async () => {
    const long = `{"error":{"code":"unauthorized","message":"${"x".repeat(5000)}"}}`;
    expect(await answersAsTaskville(await listen(401, long))).toBe(false);
  });

  it("is false when nothing listens", async () => {
    expect(await answersAsTaskville(`http://127.0.0.1:${await freePort()}`)).toBe(false);
  });
});

describe("chooseEngine", () => {
  const record = { origin: "http://127.0.0.1:5001", keyListener: false, proven: true };
  const remembered = "http://127.0.0.1:5002";
  const fallback = "http://127.0.0.1:4807";
  const choose = (alive: { record?: boolean; answering?: string[] }) => {
    const asked: string[] = [];
    return chooseEngine({
      recorded: async () => (alive.record === true ? record : undefined),
      remembered: () => remembered,
      fallback,
      answers: async (origin) => {
        asked.push(origin);
        return alive.answering?.includes(origin) === true;
      },
    }).then((chosen) => ({ chosen, asked }));
  };

  it("takes the recorded engine first and asks nobody else", async () => {
    expect(await choose({ record: true, answering: [remembered, fallback] })).toEqual({
      chosen: {
        kind: "show",
        recorded: true,
        origin: record.origin,
        keyListener: false,
      },
      asked: [],
    });
  });

  // Neither is an engine to go looking for elsewhere: nothing is loaded, and no link is asked for.
  it.each([
    ["the home is refused", { refused: "why" }, { kind: "refused", why: "why" }],
    ["the engine is from before keys", { ...record, proven: false }, { kind: "old" }],
  ])("goes no further where %s", async (_what, found, chosen) => {
    const asked: string[] = [];
    expect(
      await chooseEngine({
        recorded: async () => found,
        remembered: () => remembered,
        fallback,
        answers: async (origin) => {
          asked.push(origin);
          return true;
        },
      }),
    ).toEqual(chosen);
    expect(asked).toEqual([]);
  });

  it("then the one whose link was given before, if it answers", async () => {
    expect((await choose({ answering: [remembered, fallback] })).chosen).toEqual({
      kind: "show",
      recorded: false,
      origin: remembered,
    });
  });

  // Anything can answer on a port: nothing of it is loaded until the person gives its link.
  it("only asks for a link when something answers on the default port and nothing vouches", async () => {
    expect(await choose({ answering: [fallback] })).toEqual({
      chosen: { kind: "ask" },
      asked: [remembered, fallback],
    });
  });

  it("and otherwise none, so the app starts one", async () => {
    expect((await choose({})).chosen).toEqual({ kind: "start" });
  });

  it("asks only the default port when no link was ever given", async () => {
    const asked: string[] = [];
    await chooseEngine({
      recorded: async () => undefined,
      remembered: () => undefined,
      fallback,
      answers: async (origin) => {
        asked.push(origin);
        return false;
      },
    });
    expect(asked).toEqual([fallback]);
  });

  // Looking at the home can cost the saved link: it named that address, or was refused.
  it("does not go by a link that went while the home was looked at", async () => {
    let saved: string | undefined = remembered;
    const asked: string[] = [];
    expect(
      await chooseEngine({
        recorded: async () => {
          saved = undefined;
          return undefined;
        },
        remembered: () => saved,
        fallback,
        answers: async (origin) => {
          asked.push(origin);
          return true;
        },
      }),
    ).toEqual({ kind: "ask" });
    expect(asked).toEqual([fallback]);
  });

  it("starts one where the port is not known, and asks no address: the start says why", async () => {
    const asked: string[] = [];
    expect(
      await chooseEngine({
        recorded: async () => undefined,
        remembered: () => undefined,
        fallback: undefined,
        answers: async (origin) => {
          asked.push(origin);
          return true;
        },
      }),
    ).toEqual({ kind: "start" });
    expect(asked).toEqual([]);
  });
});

describe("lookAtHome", () => {
  // A record can come and go while the engine it names is asked: whatever it named loses its link.
  it.each([
    ["before the look", ["http://127.0.0.1:5001", undefined], ["http://127.0.0.1:5001", undefined]],
    ["after it", [undefined, "http://127.0.0.1:5002"], [undefined, "http://127.0.0.1:5002"]],
  ])("drops the link to an address that the home named %s", async (_when, named, dropped) => {
    const reads = [...named];
    const gone: (string | undefined)[] = [];
    const order: string[] = [];
    const found = await lookAtHome({
      names: () => {
        order.push("read");
        return reads.shift();
      },
      live: async () => {
        order.push("live");
        return undefined;
      },
      drop: async (at) => {
        order.push("drop");
        gone.push(at);
      },
    });
    expect(found).toBeUndefined();
    expect(gone).toEqual(dropped);
    // Both reads come first: a record can go while the first address is cleaned.
    expect(order).toEqual(["read", "live", "read", "drop", "drop"]);
  });
});

describe("failureSentence", () => {
  it("gives the engine's own sentence", () => {
    const output =
      '{"level":30}\ntaskville: Port 4807 is already in use by another program; pick a free one with --port.\n';
    expect(failureSentence(output, 1)).toBe(
      "Port 4807 is already in use by another program; pick a free one with --port.",
    );
  });

  it("says what happened and what to do when the engine said nothing", () => {
    expect(failureSentence("noise\n", 3)).toBe(
      "The engine stopped before it gave a link (exit code 3). Run pnpm taskville start in a terminal to see why.",
    );
  });

  it("never carries a pairing code on", () => {
    expect(failureSentence("taskville: bad http://127.0.0.1:1/#pair=abc123&keys=1\n", 1)).toBe(
      "bad http://127.0.0.1:1/#pair=...",
    );
  });
});

// A utility process does not end with its script, so the engine's own last words are what tells.
describe("engineOver", () => {
  it.each([
    ["", "taskville: Port 4807 is already in use by another program.\n"],
    ["Taskville engine stopped\n", ""],
    ["Taskville is already running at http://127.0.0.1:4807\nFor a new link...\n", ""],
  ])("knows that %j %j is the end", (stdout, stderr) => {
    expect(engineOver(stdout, stderr)).toBe(true);
  });

  it.each([
    ["Taskville engine listening on http://127.0.0.1:4807 (home /h)\n", '{"level":30}\n'],
    ["", "warning: the web client is not built\n"],
    ["", "taskville: cut off in the mid"],
    ["", '{"msg":"taskville: inside a log line"}\n'],
  ])("does not take %j %j for it", (stdout, stderr) => {
    expect(engineOver(stdout, stderr)).toBe(false);
  });
});

// The notice waits its turn: what it is about may be gone when the turn comes.
describe("saysStopped: an engine of the app's own has stopped", () => {
  const dead = { link: { origin: "http://127.0.0.1:4807" } };

  it("is said while it is still the app's engine and its city is in front", () => {
    expect(saysStopped(dead, dead, dead.link.origin)).toBe(true);
  });

  it.each([
    ["the app has let it go", undefined, dead.link.origin],
    ["another engine is the app's", { link: dead.link }, dead.link.origin],
    ["another city is in front", dead, "http://127.0.0.1:1"],
    ["a page of the app is in front", dead, undefined],
  ])("is not said once %s", (_what, own, city) => {
    expect(saysStopped(dead, own, city)).toBe(false);
  });
});
