import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ProjectState, projectStateHash, replay } from "@taskville/domain/reducer";
import { afterEach, describe, expect, it } from "vitest";
import { type Computer, computerNow } from "../../src/stream/computer.ts";
import { addProject, bootInProcess, type Engine, ingest, input, useDbPath } from "./helpers.ts";

// M11.58 (#789): a start of the engine ends every hold. It ends the need only where the computer
// itself was started since the request was asked, as no session outlives that.

const dbPath = useDbPath();
let engine: Engine | undefined;
afterEach(() => {
  engine?.close();
  engine = undefined;
});

const HOUR = 60 * 60_000;
const ASKED = Date.parse("2026-10-30T10:00:00Z");
/** A computer that says which boot this is, up for a day. */
const boot = (bootId: string | undefined, uptimeMs = 24 * HOUR): Computer => ({
  ...(bootId === undefined ? {} : { bootId }),
  uptimeMs,
});

const start = (computer: Computer, at = ASKED) => {
  engine?.close();
  const started = bootInProcess(dbPath(), { computer: () => computer, now: () => new Date(at) });
  engine = started.engine;
  return started;
};

const asking = (requestId: string) =>
  input(`open:${requestId}`, {
    type: "request.opened",
    sessionId: "sess-1",
    occurredAt: new Date(ASKED).toISOString(),
    payload: { requestId, kind: "permission", toolName: "Bash" },
  });

/** An engine under boot `bootId` with one request waiting. */
async function waiting(computer = boot("boot-1")) {
  const { app, engine: first } = start(computer);
  addProject(first.storage, "demo");
  await ingest(app, [asking("req-1")]);
}

const request = () => engine?.storage.projection<ProjectState>("demo")?.state.requests["req-1"];
const expiries = () =>
  [...(engine?.storage.events("demo") ?? [])]
    .filter((event) => event.type === "request.expired")
    .map((event) => event.payload);

describe("a request open when the engine starts", () => {
  it("still waits, and is written so once", async () => {
    await waiting();
    start(boot("boot-1"), ASKED + 1000);
    expect(engine?.expired).toEqual([{ projectId: "demo", requestId: "req-1" }]);
    expect(expiries()).toEqual([{ requestId: "req-1", stillWaits: "possibly" }]);
    expect(request()).toMatchObject({ state: "open", answerable: false });

    start(boot("boot-1"), ASKED + 2000);
    expect(engine?.expired).toEqual([]);
    expect(expiries()).toHaveLength(1);
    expect(request()?.restartedAt).toBe(new Date(ASKED + 1000).toISOString());
  });

  it("is over where the computer was started since, however short it has been up", async () => {
    await waiting();
    start(boot("boot-2", 40 * HOUR), ASKED + 1000);
    expect(expiries()).toEqual([{ requestId: "req-1" }]);
    expect(request()?.state).toBe("expired");
  });

  it("is over at a later start of another boot, after having been kept", async () => {
    await waiting();
    start(boot("boot-1"), ASKED + 1000);
    start(boot("boot-2"), ASKED + 2000);
    expect(expiries()).toEqual([
      { requestId: "req-1", stillWaits: "possibly" },
      { requestId: "req-1" },
    ]);
    expect(request()?.state).toBe("expired");
    const state = engine?.storage.projection<ProjectState>("demo");
    expect(state?.stateHash).toBe(
      projectStateHash(replay("demo", engine?.storage.events("demo") ?? [])),
    );
  });

  it("is kept under the same boot however short the computer says it has been up", async () => {
    await waiting();
    // A virtual machine that slept counts less time than has passed.
    start(boot("boot-1", 1000), ASKED + 30 * HOUR);
    expect(request()?.state).toBe("open");
  });

  it.each([
    ["no boot can be named", undefined, undefined],
    ["this boot cannot be named", "boot-1", undefined],
  ])("goes by the uptime where %s", async (_, before, after) => {
    await waiting(boot(before));
    // Asked before the computer came up, by more than the clock can be trusted to.
    start(boot(after, HOUR), ASKED + 3 * HOUR);
    expect(request()?.state).toBe("expired");
  });

  it("is kept by the uptime where it is close", async () => {
    await waiting(boot(undefined));
    start(boot(undefined, HOUR), ASKED + HOUR + 30 * 60_000);
    expect(request()?.state).toBe("open");
  });

  it("remembers the boot in a file of the user's own", async () => {
    await waiting();
    const file = join(dirname(dbPath()), "boot-id");
    expect(readFileSync(file, "utf8")).toBe("boot-1\n");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
    // A boot nobody can name leaves no name behind to compare the next one with.
    start(boot(undefined), ASKED + 1000);
    expect(existsSync(file)).toBe(false);
  });

  it.runIf(process.platform === "linux")("names this computer's boot", () => {
    const computer = computerNow();
    expect(computer.bootId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(computer.uptimeMs).toBeGreaterThan(0);
  });
});
