// M12.03 (#685): a minute of the Everyday and the Busy fixture, played into a real engine while
// the publisher runs. Every body that reaches the relay is the contract's own encoding and holds
// none of what the engine holds. Then the engine and the relay restart, one after the other.

import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectState } from "@taskville/domain/reducer";
import { projectWatch } from "@taskville/domain/watch";
import { encodeWatchState, watchStateSchema } from "@taskville/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadMoment } from "../../../../fixtures/moments/index.ts";
import { start } from "../../src/watch/publisher.ts";
import { putKey, rigKey, type TestEngine, testEngine, testRelay } from "./helpers.ts";

// Names no computer has, so that the search below does not depend on who runs it: an account
// called "agent" would be found in every body. The engine asks the OS for the account's name.
const ACCOUNT = "quillonback-account";
const HOST = "quillonback-computer";
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return {
    ...os,
    userInfo: () => ({ ...os.userInfo(), username: "quillonback-account" }),
    hostname: () => "quillonback-computer",
  };
});

/** Every string value of what was sent. The names of the fields are the contract's own. */
const valuesOf = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : typeof value === "object" && value !== null
      ? Object.values(value).flatMap(valuesOf)
      : [];

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const WAIT = { timeout: 30_000, interval: 25 };
const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The names the owner chose. The engine's names for the projects are not these. */
const NAMES = {
  projects: { "kite-fen": "Paper Tern", "lantern-shoal": "Reed Harbor" },
  session: "Otter",
};
/** Words the contract itself writes, which a canary must not be mistaken for. */
const CONTRACT = new Set([
  ...["session", "sessionName", "projects", "agents", "activity", "parent", "helper", "unknown"],
  ...["needsSince", "possibly", "needs_you", "working", "waiting", "failed", "testing"],
  ...["implementing", "reviewing", "researching", "documenting", "dispatching", "handing_off"],
]);

/** Every string of the fixture, and the words and path segments of each. */
function strings(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    for (const piece of [value, ...value.split(/[\s/:'"]+/)]) {
      if (piece.length >= 5 && !CONTRACT.has(piece)) found.add(piece);
    }
  } else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) strings(item, found);
  }
  return found;
}

/** Posts one raw hook through the engine's own Claude Code source, as the shim does. */
const hook = (engine: TestEngine, payload: Record<string, unknown>) =>
  engine.api("POST", "/v1/sources/claude-code/hooks", { sourceEventId: randomUUID(), payload });

/** What the publisher should be sending: the domain's projection of the engine's own states. */
async function shouldSend(engine: TestEngine): Promise<string> {
  const { projects } = await engine.api<{
    projects: { id: string; builtin: boolean; head: number }[];
  }>("GET", "/v1/projects");
  const states = await Promise.all(
    projects
      .filter((project) => !(project.builtin && project.head <= 1))
      .map(async ({ id }) => {
        const path = `/v1/projects/${id}/snapshot`;
        return (await engine.api<{ state: ProjectState }>("GET", path)).state;
      }),
  );
  const stored = readFileSync(join(engine.home, "watch-id-secret"), "utf8").trim();
  const secret = Buffer.from(stored, "base64url");
  const hash = (message: string) => createHmac("sha256", secret).update(message).digest();
  return encodeWatchState(projectWatch({ projects: states, names: NAMES, hash }));
}

/** An engine, a relay and the publisher, and a way to play a moment into the engine. */
async function watching(name: "everyday" | "busy") {
  const moment = loadMoment(name);
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  const roots: Record<string, string> = {};
  for (const project of moment.projects) {
    roots[project.id] = await engine.project(project.id, project.name);
  }
  const relay = await testRelay();
  cleanup.push(() => relay.close());
  const key = rigKey();
  putKey(engine.home, key);
  const publisher = start({ home: engine.home, relay: relay.url, names: NAMES });
  cleanup.push(() => publisher.stop());

  const began = Date.now() - moment.durationMs;
  async function play(atMs: number): Promise<void> {
    for (const { stored, input } of moment.events.filter((event) => event.atMs === atMs)) {
      const bridge = moment.sources.find((s) => s.kind === "bridge" && s.atMs === atMs);
      if (stored.type === "request.opened" && bridge?.kind === "bridge") {
        // No window is open, so the hook is answered at once.
        await engine.permission({ ...bridge.payload, cwd: roots[bridge.projectId] });
      } else {
        const occurredAt = new Date(began + atMs).toISOString();
        const { results } = await engine.api<{ results: { status: string }[] }>(
          "POST",
          "/v1/events/batch",
          { events: [{ ...input, occurredAt }] },
        );
        expect(results.map((result) => result.status)).toEqual(["accepted"]);
      }
    }
  }
  /** Waits until the relay's latest state is the engine's. */
  async function caughtUp(states = () => relay.states()): Promise<string> {
    const expected = await shouldSend(engine);
    await vi.waitFor(() => expect(states().at(-1)).toBe(expected), WAIT);
    return expected;
  }
  return { moment, engine, roots, relay, key, publisher, play, caughtUp };
}

describe.each(["everyday", "busy"] as const)(
  "a minute of %s on the wire",
  { timeout: 180_000 },
  (name) => {
    it("is the contract's own bytes, with nothing else of the engine's in them", async () => {
      const run = await watching(name);
      const { moment, engine, roots } = run;

      // What no fixture event carries: a prompt, a command and a file name, through the engine's
      // own source, which also names the session after this account.
      const marks = ["canary-prompt-words", "canary-command-words", "canary-file-name.ts"];
      const canary = {
        session_id: "c0ffee00-0000-4000-8000-0000000000aa",
        cwd: roots["kite-fen"],
        permission_mode: "default",
      };
      await hook(engine, { ...canary, hook_event_name: "SessionStart", source: "startup" });
      await hook(engine, {
        ...canary,
        hook_event_name: "UserPromptSubmit",
        prompt_id: "canary",
        prompt: marks[0],
      });
      await hook(engine, {
        ...canary,
        hook_event_name: "PreToolUse",
        tool_use_id: "canary-call",
        tool_name: "Bash",
        tool_input: { command: `echo ${marks[1]} > ${marks[2]}` },
      });

      const times = [...new Set(moment.events.map((event) => event.atMs))];
      for (const atMs of times.filter((t) => t < 0)) await run.play(atMs);
      await run.caughtUp();
      for (const atMs of times.filter((t) => t >= 0)) {
        await run.play(atMs);
        await run.caughtUp();
      }

      const bodies = run.relay.states();
      expect(bodies.length).toBeGreaterThan(8);
      for (const body of bodies) {
        expect(encodeWatchState(watchStateSchema.parse(JSON.parse(body)))).toBe(body);
      }
      const canaries = new Set([
        ...strings(moment.sources),
        ...strings(moment.events.map((event) => [event.input, event.stored])),
        ...marks,
        ...Object.values(roots),
        ...moment.projects.flatMap((project) => [project.id, project.name, project.root]),
        "Brindlefin",
        canary.session_id,
        engine.home,
        ACCOUNT,
        HOST,
        run.key.slice(4),
        readFileSync(join(engine.home, "watch-id-secret"), "utf8").trim(),
        readFileSync(join(engine.home, "token"), "utf8").trim(),
      ]);
      // Enough to mean something: the commands and file names of the moment are among them.
      expect(canaries).toContain("canopy-layer.ts");
      expect(canaries).toContain("pnpm test -- canopy");
      const wire = bodies.join("\n");
      const sent = bodies.flatMap((body) => valuesOf(JSON.parse(body))).join("\n");
      expect([...canaries].filter((text) => sent.includes(text))).toEqual([]);
      // And the engine does hold them.
      const snapshot = JSON.stringify(await engine.api("GET", "/v1/projects/kite-fen/snapshot"));
      expect(snapshot).toContain("canary-command-words");
      expect(snapshot).toContain(ACCOUNT);
      expect(wire).toContain('"needs_you"');
      expect(wire).toContain('"helper"');
    });
  },
);

describe("when either side restarts", { timeout: 180_000 }, () => {
  it("the state is right again, without a burst", async () => {
    const run = await watching("everyday");
    const { engine, relay, publisher } = run;
    const times = [...new Set(run.moment.events.map((event) => event.atMs))];
    for (const atMs of times.filter((t) => t < 15_000)) await run.play(atMs);
    await run.caughtUp();

    // The engine first.
    const before = relay.states().length;
    await engine.stop();
    await vi.waitFor(() => expect(publisher.status().engine).toBe("not_following"), WAIT);
    await engine.restart();
    await vi.waitFor(() => expect(publisher.status().engine).toBe("following"), WAIT);
    await quiet(1_000);
    // Nothing changed, so at most the repeat that happened to be due.
    expect(relay.states().length - before).toBeLessThanOrEqual(1);
    for (const atMs of times.filter((t) => t >= 15_000 && t < 25_000)) await run.play(atMs);
    const current = await run.caughtUp();

    // Then the relay. It has forgotten everything, as a relay does.
    await relay.close();
    for (const atMs of times.filter((t) => t >= 25_000 && t <= 30_000)) await run.play(atMs);
    const changed = await shouldSend(engine);
    expect(changed).not.toBe(current);
    await vi.waitFor(
      () => expect(publisher.status().problems).toContain("relay_unreachable"),
      WAIT,
    );
    // Long enough for several tries.
    await quiet(4_000);
    const back = await testRelay({ port: relay.port });
    cleanup.push(() => back.close());
    await run.caughtUp(() => back.states());
    await quiet(1_500);
    // One state, the newest: nothing of what it missed is played back.
    expect(back.states()).toEqual([changed]);
    expect(publisher.status().problems).toEqual([]);
  });
});
