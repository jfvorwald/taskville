import {
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { mapClaudeCodeHook } from "@taskville/adapters/claude-code";
import { type ProjectState, projectStateHash, replay } from "@taskville/domain/reducer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commitEngineEvent } from "../../src/bridge/commit.ts";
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

  it("takes the late notice of its own prompt for the same wait, and no new one", async () => {
    const first = start(boot("boot-1"));
    addProject(first.engine.storage, "demo");
    const who = { sessionId: "sess-1", agentId: "claude-code:sess-1", projectId: "demo" };
    const { storage, hub } = first.engine;
    commitEngineEvent(
      { storage, hub, now: () => new Date(ASKED) },
      input("request.opened:req-1", {
        ...who,
        type: "request.opened",
        sourceId: "taskville:bridge",
        occurredAt: new Date(ASKED).toISOString(),
        correlationId: "prompt-1",
        payload: { requestId: "req-1", kind: "permission", toolName: "Bash" },
      }),
    );
    const { app } = start(boot("boot-1"), ASKED + 1000);
    const { events } = mapClaudeCodeHook(
      {
        session_id: who.sessionId,
        hook_event_name: "Notification",
        notification_type: "permission_prompt",
        message: "Claude Code needs your permission",
        prompt_id: "prompt-1",
      },
      {
        projectId: "demo",
        sourceEventId: "notice-1",
        receivedAt: new Date(ASKED + 6000).toISOString(),
        late: false,
      },
    );
    await ingest(app, events);
    const requests = engine?.storage.projection<ProjectState>("demo")?.state.requests ?? {};
    expect(Object.keys(requests)).toEqual(["req-1"]);
    expect(requests["req-1"]).toMatchObject({ state: "open", answerable: false });
    expect(requests["req-1"]?.restartedAt).toBeDefined();
    // The agent goes on: the wait and the notice folded into it end together.
    await ingest(app, [
      input("turn-1", {
        ...who,
        type: "session.turn_ended",
        occurredAt: new Date(ASKED + 9000).toISOString(),
        payload: {},
      }),
    ]);
    expect(request()?.state).toBe("answered_elsewhere");
    expect(request()?.leadNotices?.requests.map((notice) => notice.state) ?? []).not.toContain(
      "open",
    );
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

  it.skipIf(process.platform === "win32")(
    "never reads or writes what a link there names",
    async () => {
      await waiting();
      const file = join(dirname(dbPath()), "boot-id");
      const target = join(dirname(dbPath()), "someone-elses");
      writeFileSync(target, "another-boot\n");
      rmSync(file);
      symlinkSync(target, file);
      start(boot("boot-1"), ASKED + 1000);
      // Read through the link, this would have been another boot, and the request over.
      expect.soft(request()?.state).toBe("open");
      expect.soft(readFileSync(target, "utf8")).toBe("another-boot\n");
      expect.soft(lstatSync(file).isFile()).toBe(true);
      expect.soft(readFileSync(file, "utf8")).toBe("boot-1\n");
    },
  );

  it.skipIf(process.getuid === undefined)("takes no other account's marker", async () => {
    await waiting();
    const file = join(dirname(dbPath()), "boot-id");
    writeFileSync(file, "another-boot\n");
    engine?.close();
    engine = undefined;
    const other = (process.getuid?.() ?? 0) + 1;
    const uid = vi.spyOn(process, "getuid").mockReturnValue(other);
    try {
      // Believed, this would have been another boot, and the request over.
      start(boot("boot-1"), ASKED + 1000);
      expect(request()?.state).toBe("open");
    } finally {
      uid.mockRestore();
    }
  });

  it.runIf(process.platform === "linux")("names this computer's boot", () => {
    const computer = computerNow();
    expect(computer.bootId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(computer.uptimeMs).toBeGreaterThan(0);
  });
});
