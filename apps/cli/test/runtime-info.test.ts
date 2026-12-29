// When `engine.json` counts as a running engine: `taskville start`, `serve` and the desktop app
// all ask this.
import { createHmac, randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingHttpHeaders,
  type RequestListener,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { liveEngine, processRuns, proves, readRecord, recordText } from "../src/runtime-info.ts";
import { reapAll, unreaped } from "./zombie.ts";

const servers: Server[] = [];
const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  reapAll();
  for (const server of servers.splice(0)) server.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

async function listen(answer: RequestListener): Promise<number> {
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
}

const refuses: RequestListener = (_request, response) => {
  response.writeHead(401, { "content-type": "application/json" });
  response.end('{"error":{"code":"unauthorized","message":"no"}}');
};

function record(url: string, pid = process.pid, startedAt: unknown = "x", more = {}): string {
  const home = mkdtempSync(join(tmpdir(), "tv-record-"));
  homes.push(home);
  const text = JSON.stringify({ url, pid, startedAt, ...more });
  writeFileSync(join(home, "engine.json"), text, { mode: 0o600 });
  return home;
}

function signalling(code: string): void {
  vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error(code), { code });
  });
}

describe("liveEngine", () => {
  it("is the engine that answers as one: /health refused for want of a credential", async () => {
    const port = await listen(refuses);
    const origin = `http://127.0.0.1:${port}`;
    // No proof in the record: an engine from before proofs, which is asked and handed nothing.
    expect(await liveEngine(record(origin))).toEqual({
      origin,
      keyListener: undefined,
      proven: false,
    });
  });

  it.each([
    [200, '{"status":"ok"}'],
    [404, '{"error":{"code":"not_found"}}'],
    [401, "Unauthorized"],
  ])("is not another program that answers %i %s on the recorded port", async (status, body) => {
    const port = await listen((_request, response) => {
      response.writeHead(status);
      response.end(body);
    });
    expect(await liveEngine(record(`http://127.0.0.1:${port}`))).toBeUndefined();
  });

  it("follows no redirect", async () => {
    const engine = await listen(refuses);
    const port = await listen((_request, response) => {
      response.writeHead(302, { location: `http://127.0.0.1:${engine}/health` });
      response.end();
    });
    expect(await liveEngine(record(`http://127.0.0.1:${port}`))).toBeUndefined();
  });

  // The engine listens on 127.0.0.1: `localhost` could reach another program on [::1].
  it("reads localhost as 127.0.0.1", async () => {
    const port = await listen(refuses);
    const found = await liveEngine(record(`http://localhost:${port}`));
    expect(found).toMatchObject({ origin: `http://127.0.0.1:${port}` });
  });

  it("takes a process of another account for a stale record", async () => {
    const port = await listen(refuses);
    signalling("EPERM");
    expect(await liveEngine(record(`http://127.0.0.1:${port}`), "linux")).toBeUndefined();
  });

  // There the account's own engine, started as administrator, answers EPERM too.
  it("does not on Windows", async () => {
    const port = await listen(refuses);
    signalling("EPERM");
    expect(await liveEngine(record(`http://127.0.0.1:${port}`), "win32")).toBeDefined();
  });

  it("is nothing where no such process is", async () => {
    const port = await listen(refuses);
    signalling("ESRCH");
    expect(await liveEngine(record(`http://127.0.0.1:${port}`), "win32")).toBeUndefined();
  });
});

// The desktop app reads the record by itself too: what it names, running or not.
describe("readRecord", () => {
  it("is what the record names, without asking whether that engine runs", () => {
    expect(readRecord(record("http://localhost:4807", 2147483647))).toEqual({
      origin: "http://127.0.0.1:4807",
      pid: 2147483647,
      startedAt: "x",
      keyListener: undefined,
      proof: undefined,
    });
    expect(processRuns(2147483647)).toBe(false);
    expect(processRuns(process.pid)).toBe(true);
  });

  it("is nothing without a record, or where it names another computer", () => {
    expect(readRecord(join(tmpdir(), "tv-no-such-home"))).toBeUndefined();
    expect(readRecord(record("http://example.com:4807"))).toBeUndefined();
  });
});

// The file is anybody's to write: what is not as the engine writes it is no record, never a throw.
describe("a record whose startedAt is not a string", () => {
  it.each([
    ["an object that cannot be a string", { toString: null }],
    ["a number", 5],
    ["null", null],
  ])("is none: %s", async (_what, startedAt) => {
    const port = await listen(refuses);
    const home = record(`http://127.0.0.1:${port}`, process.pid, startedAt);
    expect(readRecord(home)).toBeUndefined();
    await expect(liveEngine(home)).resolves.toBeUndefined();
  });
});

describe.skipIf(process.platform !== "linux")("an engine that died and was not reaped", () => {
  it("does not run", async () => {
    const pid = await unreaped();
    const port = await listen(refuses);
    expect(processRuns(pid)).toBe(false);
    await expect(liveEngine(record(`http://127.0.0.1:${port}`, pid))).resolves.toBeUndefined();
  });
});

// Whoever can write the record says where the next request with a secret goes. That it was not
// read is said: to take it for absent would be to look for the engine elsewhere.
describe.skipIf(process.platform === "win32")("a record another account can have written", () => {
  const origin = "http://127.0.0.1:4807";
  const file = (home: string) => join(home, "engine.json");
  /** A home of its own with the record moved there and a link left in its place. */
  const moved = (from: string, link: string) => {
    renameSync(from, `${from}-moved`);
    symlinkSync(`${from}-moved`, link);
    homes.push(`${from}-moved`);
  };

  it.each([
    ["as written", 0o600],
    ["others can read it", 0o644],
  ])("is this account's own: %s", (_what, mode) => {
    const home = record(origin);
    chmodSync(file(home), mode);
    expect(readRecord(home)).toMatchObject({ origin });
  });

  it.each([
    ["a file the group can write", /writable/, (home: string) => chmodSync(file(home), 0o620)],
    ["a file others can write", /writable/, (home: string) => chmodSync(file(home), 0o602)],
    ["a home the group can write", /writable/, (home: string) => chmodSync(home, 0o775)],
    ["a home others can write", /writable/, (home: string) => chmodSync(home, 0o707)],
    ["a link in the file's place", /link/, (home: string) => moved(file(home), file(home))],
    ["a link in the home's place", /symlink/, (home: string) => moved(home, home)],
    [
      "a folder in the file's place",
      /plain file/,
      (home: string) => {
        rmSync(file(home));
        mkdirSync(file(home), { mode: 0o700 });
      },
    ],
  ])("is refused, with why: %s", async (_what, why, spoil) => {
    const home = record(origin);
    spoil(home);
    expect(readRecord(home)).toEqual({ refused: expect.stringMatching(why) });
    expect(await liveEngine(home)).toEqual({ refused: expect.stringMatching(why) });
  });

  it("is refused where the home belongs to another account, record or none", () => {
    const home = record(origin);
    const mine = process.getuid?.() ?? 0;
    vi.spyOn(process, "getuid").mockReturnValue(mine + 1);
    expect(readRecord(home)).toEqual({ refused: expect.stringMatching(/another user/) });
    rmSync(file(home));
    expect(readRecord(home)).toEqual({ refused: expect.stringMatching(/another user/) });
  });

  // Only what is not there is no record: what cannot be looked at may name anything.
  it.skipIf(process.getuid?.() === 0)(
    "is refused, by name, where a folder on the way may not be searched",
    () => {
      const above = mkdtempSync(join(tmpdir(), "tv-record-"));
      homes.push(above);
      const home = join(above, "home");
      mkdirSync(home, { mode: 0o700 });
      expect(readRecord(join(above, "missing"))).toBeUndefined();
      chmodSync(above, 0o600);
      try {
        expect(readRecord(home)).toEqual({ refused: expect.stringContaining(home) });
      } finally {
        chmodSync(above, 0o700);
      }
    },
  );

  it.skipIf(process.getuid?.() === 0)("is refused where the home may not be searched", () => {
    const home = record(origin);
    chmodSync(home, 0o620);
    try {
      expect(readRecord(home)).toEqual({ refused: expect.stringContaining(home) });
    } finally {
      chmodSync(home, 0o700);
    }
  });

  it("is none where the home is this account's and holds no record", () => {
    const home = record(origin);
    rmSync(file(home));
    expect(readRecord(home)).toBeUndefined();
  });

  // As `mkdir` under umask 002 leaves it: the engine's own start tightens such a home.
  it.each([
    ["the group", 0o775],
    ["others", 0o707],
  ])("is none where %s can write the home and it holds no record", (_what, mode) => {
    const home = record(origin);
    rmSync(file(home));
    chmodSync(home, mode);
    expect(readRecord(home)).toBeUndefined();
  });

  // A link to nothing is a record all the same: somebody put it there.
  it("is refused where such a home holds a link to nothing in the record's place", () => {
    const home = record(origin);
    rmSync(file(home));
    symlinkSync(join(home, "nothing"), file(home));
    chmodSync(home, 0o775);
    expect(readRecord(home)).toEqual({ refused: expect.stringMatching(/writable/) });
  });
});

describe("what an engine proves", () => {
  const KEY = randomBytes(32).toString("base64url");
  /** The contract's formula, written out. */
  const hmac = (key: string, at: string, challenge: string) =>
    createHmac("sha256", Buffer.from(key, "base64url"))
      .update(`taskville-engine\n${at}\n${challenge}`)
      .digest("base64url");
  /** Answers as an engine that holds `key` does; `say` changes what it puts in the header. */
  async function engine(say: (at: string, challenge: string) => string | undefined) {
    const heard: IncomingHttpHeaders[] = [];
    const port = await listen((request, response) => {
      heard.push(request.headers);
      const challenge = request.headers["taskville-challenge"];
      const proof =
        typeof challenge === "string" ? say(`http://127.0.0.1:${port}`, challenge) : undefined;
      if (proof !== undefined) response.setHeader("taskville-proof", proof);
      refuses(request, response);
    });
    const origin = `http://127.0.0.1:${port}`;
    return { origin, heard, home: record(origin, process.pid, "x", { proof: KEY }) };
  }
  const held = (at: string, challenge: string) => hmac(KEY, at, challenge);

  it("is that it holds the record's key, asked anew each time and sent nothing else", async () => {
    const { origin, heard, home } = await engine(held);
    expect(await proves({ origin, proof: KEY })).toBe("proved");
    expect(await liveEngine(home)).toEqual({ origin, keyListener: undefined, proven: true });
    const [first, second] = heard.map((headers) => headers["taskville-challenge"]);
    expect([first, second]).toEqual([expect.stringMatching(/^[\w-]{43}$/), expect.anything()]);
    expect(first).not.toBe(second);
    for (const headers of heard) {
      expect(headers.authorization).toBeUndefined();
      expect(headers["x-taskville-session"]).toBeUndefined();
    }
  });

  it.each([
    ["says nothing of it", () => undefined],
    ["holds another key", (at: string, c: string) => hmac("B".repeat(43), at, c)],
    // Passed on from the real engine, which listens elsewhere: its proof names its own address.
    ["passes on another address's", (_at: string, c: string) => hmac(KEY, "http://127.0.0.1:1", c)],
    // What the real engine once answered to some other challenge.
    ["repeats an old one", (at: string) => hmac(KEY, at, "A".repeat(43))],
    ["says something short", () => "proof"],
  ])("is not believed of one that %s", async (_what, say) => {
    const { origin, home } = await engine(say);
    expect(await proves({ origin, proof: KEY })).toBe("wrong");
    expect(await liveEngine(home)).toBeUndefined();
  });

  it("is asked of nobody where the record has no key", async () => {
    const { origin, heard } = await engine(held);
    expect(await proves({ origin, proof: undefined })).toBe("wrong");
    expect(heard).toEqual([]);
    expect(readRecord(record(origin, process.pid, "x", { proof: "short" }))).toMatchObject({
      proof: undefined,
    });
  });

  it("is waited for two seconds, twice, and no longer", async () => {
    let asked = 0;
    const port = await listen(() => {
      asked++;
    });
    const before = Date.now();
    expect(await proves({ origin: `http://127.0.0.1:${port}`, proof: KEY })).toBe("no answer");
    expect(Date.now() - before).toBeGreaterThan(3500);
    expect(Date.now() - before).toBeLessThan(6000);
    expect(asked).toBe(2);
  });

  it("is taken from the second asking where the first had no answer", async () => {
    let asked = 0;
    const port = await listen((request, response) => {
      if (++asked === 1) return;
      const challenge = request.headers["taskville-challenge"] as string;
      response.setHeader("taskville-proof", held(`http://127.0.0.1:${port}`, challenge));
      refuses(request, response);
    });
    expect(await proves({ origin: `http://127.0.0.1:${port}`, proof: KEY })).toBe("proved");
  });

  // A number used again, where nothing listens: that is not a silent engine, and blocks nothing.
  it("is wrong, not unanswered, where nothing listens", async () => {
    const port = await listen(() => {});
    servers.pop()?.close();
    expect(await proves({ origin: `http://127.0.0.1:${port}`, proof: KEY })).toBe("wrong");
  });
});

// A stopped or stuck engine is not a gone one: to take it for gone is to start a second one on its
// home, or to tell the person to delete its record.
describe("a recorded engine whose process runs and that gives no answer", () => {
  it.each([
    ["with a key", { proof: "A".repeat(43) }],
    ["from before keys", {}],
  ])("is said, with its record and its process: %s", async (_what, more) => {
    const port = await listen(() => {});
    const home = record(`http://127.0.0.1:${port}`, process.pid, "x", more);
    const file = join(home, "engine.json");
    expect(await liveEngine(home)).toEqual({
      refused: `The engine recorded in ${file} does not answer. Try again; if it stays so and process ${process.pid} is Taskville's engine, end it.`,
    });
  });

  it("is asked of nobody where the process is gone", async () => {
    let asked = 0;
    const port = await listen(() => {
      asked++;
    });
    signalling("ESRCH");
    expect(await liveEngine(record(`http://127.0.0.1:${port}`))).toBeUndefined();
    expect(asked).toBe(0);
  });
});

// Otherwise a good record: the length alone says it is not one.
describe("a record that is too long (M13.04)", () => {
  const platforms: NodeJS.Platform[] =
    process.platform === "win32" ? ["win32"] : [process.platform, "win32"];

  it.each(platforms)("is not read, by the rules of %s", (platform) => {
    const home = record("http://127.0.0.1:4807");
    const file = join(home, "engine.json");
    writeFileSync(file, `${readFileSync(file, "utf8")}${" ".repeat(65_536)}`);
    expect(recordText(home, platform)).toBe("");
    expect(readRecord(home, platform)).toBeUndefined();
  });
});
