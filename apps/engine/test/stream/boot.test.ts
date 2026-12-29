import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mapClaudeCodeHook } from "@taskville/adapters/claude-code";
import {
  type ProjectState,
  projectStateHash,
  REDUCER_VERSION,
  RETAIN_CLOSED_REQUESTS,
  replay,
} from "@taskville/domain/reducer";
import { ID_MAX_LENGTH, storedEnvelopeSchema } from "@taskville/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { commitEngineEvent } from "../../src/bridge/commit.ts";
import { openStorage } from "../../src/storage/index.ts";
import { addProject, bootInProcess, type Engine, ingest, input, useDbPath } from "./helpers.ts";

const dbPath = useDbPath();
let engine: Engine | undefined;
afterEach(() => {
  engine?.close();
  engine = undefined;
});

describe("bootEngine", () => {
  it("creates the database, the Unsorted project, and its projection on first boot", () => {
    engine = bootInProcess(dbPath()).engine;
    expect(engine.storage.project("unsorted")).toMatchObject({ builtin: true, head: 1 });
    expect(engine.storage.projection("unsorted")).toMatchObject({
      head: 1,
      reducerVersion: REDUCER_VERSION,
    });
    expect(engine.rebuilt).toEqual(["unsorted"]);
  });

  it("rebuilds projections whose reducer version is stale before serving", async () => {
    const first = bootInProcess(dbPath());
    addProject(first.engine.storage, "demo");
    await ingest(first.app, [input("e1")]);
    const good = first.engine.storage.projection("demo");
    first.engine.close();

    // Pretend an older reducer wrote the projections.
    const raw = new DatabaseSync(dbPath());
    raw.exec("UPDATE projections SET reducer_version = 0, state_hash = '0:x', state_json = '{}'");
    raw.close();

    const second = bootInProcess(dbPath());
    engine = second.engine;
    expect(engine.rebuilt.sort()).toEqual(["demo", "unsorted"]);
    expect(engine.storage.projection("demo")).toEqual(good);
  });

  it("does nothing extra on a warm boot", () => {
    bootInProcess(dbPath()).engine.close();
    engine = bootInProcess(dbPath()).engine;
    expect(engine.rebuilt).toEqual([]);
    expect([...engine.storage.events("unsorted")]).toHaveLength(1);
  });

  it("expires every request still open, once, when the engine starts", async () => {
    // Windows names no boot, and the request's date is long before the machine came up.
    const computer = () => ({ bootId: "boot-1", uptimeMs: 60_000 });
    const first = bootInProcess(dbPath(), { computer });
    addProject(first.engine.storage, "demo");
    await ingest(first.app, [
      input("q1", {
        type: "request.opened",
        sessionId: "sess-1",
        payload: { requestId: "req-1", kind: "permission", toolName: "Bash" },
      }),
    ]);
    const before = first.engine.storage.projection<ProjectState>("demo");
    expect(before?.state.requests["req-1"]?.state).toBe("open");
    first.engine.close();

    const second = bootInProcess(dbPath(), { computer });
    engine = second.engine;
    expect(engine.expired).toEqual([{ projectId: "demo", requestId: "req-1" }]);
    const projection = engine.storage.projection<ProjectState>("demo");
    expect(projection?.state.requests["req-1"]?.state).toBe("open");
    expect(projection?.head).toBe(3);
    const last = [...engine.storage.events("demo", 2)][0];
    expect(last).toMatchObject({
      type: "request.expired",
      sourceId: "taskville:engine",
      ingestSequence: 3,
      payload: { requestId: "req-1", stillWaits: "possibly" },
    });
    expect(storedEnvelopeSchema.parse(last)).toEqual(last);
    expect(projection?.stateHash).toBe(
      projectStateHash(replay("demo", engine.storage.events("demo"))),
    );
    engine.close();

    engine = bootInProcess(dbPath(), { computer }).engine;
    expect(engine.expired).toEqual([]);
    expect(engine.storage.head("demo")).toBe(3);
  });

  it("expires a folded unheld wait once on restart after its displayed hold was answered", async () => {
    const projectId = "demo";
    const sessionId = "sess-1";
    const subject = { sessionId, agentId: `claude-code:${sessionId}` };
    const prompt = "prompt-one";
    const aliasId = "bridge:request:unheld-edit";
    const editId = "bridge:request:held-edit";
    const bashId = "bridge:request:held-bash";
    const at = (ms: number) => new Date(Date.UTC(2026, 9, 30, 12) + ms);
    const bootAt = (ms: number) => bootInProcess(dbPath(), { now: () => at(ms) });
    const commitAt = (
      target: Engine,
      ms: number,
      sourceEventId: string,
      fields: Record<string, unknown>,
    ) => {
      const committed = commitEngineEvent(
        { storage: target.storage, hub: target.hub, onCommit: target.onCommit, now: () => at(ms) },
        input(sourceEventId, { ...subject, occurredAt: at(ms).toISOString(), ...fields }),
      );
      expect(committed).toBeDefined();
    };
    const open = (target: Engine, ms: number, requestId: string, toolName: string, held: boolean) =>
      commitAt(target, ms, `request.opened:${requestId}`, {
        type: "request.opened",
        sourceId: held ? "taskville:bridge" : "taskville:bridge-unheld",
        correlationId: prompt,
        payload: { requestId, kind: "permission", toolName },
      });
    const allow = (target: Engine, ms: number, requestId: string) =>
      commitAt(target, ms, `request.resolved:${requestId}`, {
        type: "request.resolved",
        sourceId: "taskville:engine",
        payload: { requestId, resolution: "answered_here", decision: "allow" },
      });
    const projection = (target: Engine) => {
      const projected = target.storage.projection<ProjectState>(projectId);
      if (projected === undefined) throw new Error("Expected a demo projection");
      return projected;
    };
    const expectReplay = (target: Engine) =>
      expect(projection(target).stateHash).toBe(
        projectStateHash(replay(projectId, target.storage.events(projectId))),
      );

    engine = bootAt(0).engine;
    addProject(engine.storage, projectId);
    open(engine, 100, aliasId, "Edit", false);
    open(engine, 300, editId, "Edit", true);
    const folded = projection(engine).state.requests;
    expect(Object.keys(folded)).toEqual([editId]);
    expect(folded[editId]).toMatchObject({
      state: "open",
      answerable: true,
      mergedRequestIds: [aliasId],
    });
    allow(engine, 500, editId);
    const prior = projection(engine);
    const answeredEdit = prior.state.requests[editId];
    expect(answeredEdit).toMatchObject({
      state: "answered_here",
      resolvedAt: at(500).toISOString(),
    });
    engine.close();

    engine = bootAt(1000).engine;
    expect.soft(engine.expired).toEqual([{ projectId, requestId: aliasId }]);
    const appended = [...engine.storage.events(projectId, prior.head)];
    expect.soft(appended).toMatchObject([
      {
        type: "request.expired",
        sourceId: "taskville:engine",
        payload: { requestId: aliasId },
      },
    ]);
    for (const event of appended) expect(storedEnvelopeSchema.parse(event)).toEqual(event);
    expect(projection(engine).state.requests[editId]).toEqual(answeredEdit);
    expectReplay(engine);
    const headAfterExpiry = projection(engine).head;
    engine.close();

    const restarted = bootAt(1100);
    engine = restarted.engine;
    expect(engine.expired).toEqual([]);
    expect(engine.storage.head(projectId)).toBe(headAfterExpiry);

    open(engine, 1200, bashId, "Bash", true);
    const { events } = mapClaudeCodeHook(
      {
        session_id: sessionId,
        hook_event_name: "Notification",
        notification_type: "permission_prompt",
        message: "Claude Code needs your permission",
        prompt_id: prompt,
      },
      { projectId, sourceEventId: "notice-bash", receivedAt: at(1300).toISOString(), late: false },
    );
    const [notice] = events;
    if (events.length !== 1 || notice?.type !== "request.opened") {
      throw new Error("Expected one mapped Claude permission notice");
    }
    await ingest(restarted.app, [notice]);
    allow(engine, 1400, bashId);
    const afterAllow = projection(engine).state.requests;
    expect(afterAllow[editId]).toEqual(answeredEdit);
    expectReplay(engine);
    expect({
      bash: afterAllow[bashId],
      notice: afterAllow[notice.payload.requestId],
    }).toMatchObject({
      bash: { state: "answered_here", mergedRequestIds: [notice.payload.requestId] },
      notice: undefined,
    });
  });

  it("uses valid distinct startup expiry keys for a maximum-length ID and a retired reused ID", async () => {
    const projectId = "demo";
    const reusedId = "reused";
    const longId = "x".repeat(ID_MAX_LENGTH);
    const originalKey = `request.expired:${reusedId}`;
    const at = (ms: number) => new Date(Date.UTC(2026, 9, 30, 12) + ms);
    const bootAt = (ms: number) => {
      // Each start is a new boot of the computer, so what was open closes and can be retired.
      const computer = () => ({ bootId: `boot-${ms}`, uptimeMs: 1000 });
      const booted = bootInProcess(dbPath(), { now: () => at(ms), computer });
      engine = booted.engine;
      return booted;
    };
    const open = (sourceEventId: string, requestId: string, ms: number) =>
      input(sourceEventId, {
        type: "request.opened",
        occurredAt: at(ms).toISOString(),
        payload: { requestId, kind: "permission", toolName: "Bash" },
      });

    const first = bootAt(0);
    addProject(first.engine.storage, projectId);
    await ingest(first.app, [open("first-open", reusedId, 100)]);
    first.engine.close();

    const fill = bootAt(1000);
    const [firstExpiry] = [...fill.engine.storage.events(projectId, 2)];
    expect(firstExpiry).toMatchObject({
      type: "request.expired",
      sourceEventId: originalKey,
      payload: { requestId: reusedId },
    });
    await ingest(
      fill.app,
      Array.from({ length: RETAIN_CLOSED_REQUESTS }, (_, index) =>
        open(`filler-open-${index}`, `filler-${index}`, 1100 + index),
      ),
    );
    fill.engine.close();

    const reopen = bootAt(2000);
    const retired = reopen.engine.storage.projection<ProjectState>(projectId)?.state;
    expect(retired?.requests[reusedId]).toBeUndefined();
    expect(retired?.retired.requests).toBe(1);
    await ingest(reopen.app, [
      open("reused-open", reusedId, 2100),
      open("long-open", longId, 2200),
    ]);
    const before = reopen.engine.storage.projection<ProjectState>(projectId);
    expect(before?.state.requests[reusedId]?.state).toBe("open");
    expect(before?.state.requests[longId]?.state).toBe("open");
    reopen.engine.close();

    const restarted = bootAt(3000).engine;
    expect(restarted.expired).toEqual([
      { projectId, requestId: reusedId },
      { projectId, requestId: longId },
    ]);
    const expiries = [...restarted.storage.events(projectId, before?.head)];
    expect(expiries).toMatchObject(
      [reusedId, longId].map((requestId) => ({
        type: "request.expired",
        sourceId: "taskville:engine",
        payload: { requestId },
      })),
    );
    for (const expiry of expiries) expect(storedEnvelopeSchema.parse(expiry)).toEqual(expiry);
    expect(new Set([originalKey, ...expiries.map((expiry) => expiry.sourceEventId)]).size).toBe(3);
    const projection = restarted.storage.projection<ProjectState>(projectId);
    expect(projection?.state.requests[reusedId]?.state).toBe("expired");
    expect(projection?.state.requests[longId]?.state).toBe("expired");
    expect(projection?.stateHash).toBe(
      projectStateHash(replay(projectId, restarted.storage.events(projectId))),
    );
    restarted.close();

    const again = bootAt(4000).engine;
    expect(again.expired).toEqual([]);
    expect(again.storage.projection(projectId)).toEqual(projection);
  });

  it("reports storage health for /health", () => {
    engine = bootInProcess(dbPath()).engine;
    expect(engine.health()).toEqual({ db: "ok", walMode: true });
    engine.close();
    expect(engine.health()).toEqual({ db: "error", walMode: false });
    engine = undefined;
  });

  /** Every table the migrations create, as the database lists them. */
  const tables = (): { name: string; rootpage: number }[] => {
    const raw = new DatabaseSync(dbPath());
    const rows = raw
      .prepare("SELECT name, rootpage FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .all() as { name: string; rootpage: number }[];
    raw.close();
    return rows;
  };

  it("says for /health that a table is gone while it runs, whichever one", () => {
    engine = bootInProcess(dbPath()).engine;
    const names = tables().map((table) => table.name);
    expect(names.length).toBeGreaterThan(11);
    const raw = new DatabaseSync(dbPath());
    for (const name of names) {
      raw.exec(`ALTER TABLE ${name} RENAME TO scratch_gone`);
      expect({ name, ...engine.health() }).toEqual({ name, db: "error", walMode: false });
      raw.exec(`ALTER TABLE scratch_gone RENAME TO ${name}`);
      expect({ name, ...engine.health() }).toEqual({ name, db: "ok", walMode: true });
    }
    raw.close();
  });

  // Tables that starting does not read: the engine starts, and only asking them notices.
  it.each(["otlp_seen", "agent_events"])(
    "says for /health that the pages of %s are damaged",
    (name) => {
      bootInProcess(dbPath()).engine.close();
      const root = tables().find((table) => table.name === name)?.rootpage as number;
      const bytes = readFileSync(dbPath());
      const pageSize = bytes.readUInt16BE(16);
      bytes.fill(0x5a, (root - 1) * pageSize, root * pageSize);
      writeFileSync(dbPath(), bytes);
      engine = bootInProcess(dbPath()).engine;
      expect(engine.health()).toEqual({ db: "error", walMode: false });
    },
  );

  it("closes open streams and the database on close", async () => {
    const booted = bootInProcess(dbPath());
    engine = booted.engine;
    const res = await booted.app.request("http://127.0.0.1:4807/v1/projects/unsorted/events", {
      headers: {
        Host: "127.0.0.1:4807",
        Authorization: `Bearer ${"cli-token-0123456789abcdefghijklmnopqrstuvwxyzAB"}`,
      },
    });
    const reader = res.body?.getReader();
    await reader?.read();
    engine.close();
    engine = undefined;
    let done = false;
    for (let i = 0; i < 10 && !done; i++) done = (await reader?.read())?.done ?? true;
    expect(done).toBe(true);
    expect(() => openStorage(dbPath()).close()).not.toThrow();
  });
});
