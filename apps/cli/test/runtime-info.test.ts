// When `engine.json` counts as a running engine: `taskville start`, `serve` and the desktop app
// all ask this.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { liveEngine, processRuns, readRecord } from "../src/runtime-info.ts";

const servers: Server[] = [];
const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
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

function record(url: string, pid = process.pid, startedAt: unknown = "x"): string {
  const home = mkdtempSync(join(tmpdir(), "tv-record-"));
  homes.push(home);
  writeFileSync(join(home, "engine.json"), JSON.stringify({ url, pid, startedAt }));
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
    expect(await liveEngine(record(origin))).toEqual({ origin, keyListener: undefined });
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
    expect(found?.origin).toBe(`http://127.0.0.1:${port}`);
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
