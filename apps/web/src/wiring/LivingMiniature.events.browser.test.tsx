import { describe, expect, it, vi } from "vitest";
import { eventLog, SECRET } from "../../test/data/fake-city-engine.ts";
import { envelopeFor } from "../city/crew/envelopes/envelopes.ts";
import { feedFocus } from "../city/crew/envelopes/feedFocus.ts";
import type { StoredEnvelope } from "../data/domain.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import "../styles/tokens.css";
import { createLiveCity } from "./liveCity.ts";
import { appEngine, livingPage, member, twins, WAIT } from "./livingMiniature.fixture.tsx";

// M11.19: the events the city scene hears.
// The engine is scripted; all data is synthetic.
vi.mock(
  "../audio/backend.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).audioBackend,
);
vi.mock("../audio/loops.ts", async () => (await import("./livingMiniature.mocks.tsx")).audioLoops);
vi.mock(
  "../../../engine/src/sources/git/watcher.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).watcher,
);
vi.mock(
  "../pairing/PairingNotice.tsx",
  async () => (await import("./livingMiniature.mocks.tsx")).pairingNotice,
);
vi.mock("../pairing/session.tsx", async (original) =>
  (await import("./livingMiniature.mocks.tsx")).pairingSession(await original()),
);

livingPage();

describe("the events the city scene hears", () => {
  it("are the live ones, and never let one project act on another's", async () => {
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    // A registered agent has a name; one only seen connecting has none.
    const agent = (emit: typeof alpha, id: string) =>
      emit(
        "agent.registered",
        { sourceAgentId: id, displayName: id, role: "dev", kind: "session" },
        { agentId: id },
      );
    const unnamed = (emit: typeof alpha) => emit("agent.connected", {}, { agentId: "lead" });
    const tests = (emit: typeof alpha, failed: number) =>
      emit("test.result", { passed: 1, failed, skipped: 0 });
    const harness = appEngine();
    harness.engine.add("alpha", [unnamed(alpha), agent(alpha, "friend")]);
    harness.engine.add("beta", [unnamed(beta), agent(beta, "helper")]);
    vi.stubGlobal("fetch", harness.fetch);

    const preview = createLiveCity("browser");
    const heard: StoredEnvelope[] = [];
    preview.scene.onEvent((event) => heard.push(event));
    const stop = preview.start(
      SECRET,
      () => {},
      () => {},
    );
    const agents = () => Object.values(preview.scene.getState().state?.agents ?? {});
    try {
      await expect.poll(() => agents().length, WAIT).toBe(4);
      expect(heard).toEqual([]);
      // Two agents, one ID, no name: the project put in front of the ID is never shown.
      expect(
        agents()
          .filter((a) => a.id.includes("lead"))
          .map((a) => a.displayName ?? "")
          .sort(),
      ).toEqual(["", "lead"]);

      harness.engine.publish(tests(alpha, 1));
      harness.engine.publish(tests(beta, 0));
      await expect
        .poll(() => heard.map((e) => e.type), WAIT)
        .toEqual(["test.result", "test.result"]);
      const [red, green] = heard;
      expect(red?.agentId).toBeDefined();
      expect(green?.agentId).toBeDefined();
      expect(green?.agentId).not.toBe(red?.agentId);
    } finally {
      stop();
    }
  });

  it("lead a message to the agent its sender's own project calls by that name", async () => {
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    const harness = appEngine();
    harness.engine.add("alpha", [member(alpha, "lead", "lead"), member(alpha, "scout", "scout")]);
    harness.engine.add("beta", [
      member(beta, "lead", "lead"),
      member(beta, "scout", "scout"),
      member(beta, "helper", "helper"),
    ]);
    vi.stubGlobal("fetch", harness.fetch);

    const preview = createLiveCity("browser");
    const agents = () => preview.scene.getState().state?.agents ?? {};
    const sent: unknown[] = [];
    // One broken listener does not starve the others, as the store promises.
    preview.scene.onEvent(() => {
      throw new Error("broken listener");
    });
    // As the envelope layer does it: the agents are read as the event is heard.
    preview.scene.onEvent((event) => {
      const envelope = envelopeFor(event, agents(), 0);
      sent.push({ from: envelope?.fromAgentId, to: envelope?.toAgentId });
    });
    const stop = preview.start(
      SECRET,
      () => {},
      () => {},
    );
    const say = (emit: typeof alpha, to: string) =>
      emit("team.message", { to, kind: "message" }, { agentId: "lead" });
    try {
      await expect.poll(() => Object.keys(agents()).length, WAIT).toBe(5);
      harness.engine.publish(say(alpha, "scout"));
      harness.engine.publish(say(beta, "scout"));
      // Alpha has no helper, and beta's is not who it wrote to.
      harness.engine.publish(say(alpha, "helper"));
      const inBeta = (id: string) => JSON.stringify(["beta", id]);
      await expect
        .poll(() => sent, WAIT)
        .toEqual([
          { from: "lead", to: "scout" },
          { from: inBeta("lead"), to: inBeta("scout") },
          { from: "lead", to: null },
        ]);
      expect(Object.keys(agents())).toHaveLength(5);
    } finally {
      stop();
    }
  });

  it("do not call a project that is still catching up quiet", async () => {
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    const connected = (emit: typeof alpha, agentId: string) =>
      emit("agent.connected", {}, { agentId });
    const harness = appEngine();
    harness.engine.add("alpha", [connected(alpha, "a1")]);
    harness.engine.add("beta", [connected(beta, "b1")]);
    vi.stubGlobal("fetch", harness.fetch);

    const preview = createLiveCity("browser");
    const stop = preview.start(
      SECRET,
      () => {},
      () => {},
    );
    const silent = () =>
      preview.scene
        .getState()
        .attention.filter((record) => record.kind === "silent")
        .map((record) => record.agentId)
        .sort();
    try {
      await expect.poll(silent, WAIT).toEqual(["a1", "b1"]);
      const slow = harness.engine.hold((url) => url.includes("beta") && !url.includes("view=city"));
      harness.engine.drop();
      harness.engine.append(connected(beta, "b2"));
      await expect.poll(() => slow.held(), WAIT).toBeGreaterThan(0);
      await expect.poll(() => preview.scene.getState().connection, WAIT).toBe("live");
      await expect.poll(silent, WAIT).toEqual(["a1"]);
      expect(preview.scene.getState().counts.trouble).toBe(1);

      slow.release();
      await expect.poll(silent, WAIT).toEqual(["a1", "b1", "b2"]);
      expect(preview.scene.getState().counts.trouble).toBe(3);
    } finally {
      stop();
    }
  });

  it("do not call a project quiet before its first catch-up ends", async () => {
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    const connected = (emit: typeof alpha, agentId: string) =>
      emit("agent.connected", {}, { agentId });
    const harness = appEngine();
    harness.engine.add("alpha", [connected(alpha, "a1")]);
    harness.engine.add("beta", [connected(beta, "b1"), connected(beta, "b2")]);
    harness.engine.snapshotAt.set("beta", 1);
    const slow = harness.engine.hold((url) => url.includes("/timelines/"));
    vi.stubGlobal("fetch", harness.fetch);

    const preview = createLiveCity("browser");
    const stop = preview.start(
      SECRET,
      () => {},
      () => {},
    );
    const { getState } = preview.scene;
    const silent = () =>
      getState()
        .attention.filter((record) => record.kind === "silent")
        .map((record) => record.agentId)
        .sort();
    try {
      await expect.poll(() => slow.held(), WAIT).toBeGreaterThan(0);
      await expect.poll(() => Object.keys(getState().state?.agents ?? {}), WAIT).toHaveLength(2);
      await expect.poll(silent, WAIT).toEqual(["a1"]);
      expect(Object.keys(attentionStore.getState().feed)).toEqual(["alpha"]);
      slow.release();
      await expect.poll(silent, WAIT).toEqual(["a1", "b1", "b2"]);
    } finally {
      stop();
    }
  });

  it("leave no feed link behind when the city stops", async () => {
    const harness = twins();
    vi.stubGlobal("fetch", harness.fetch);
    const stop = createLiveCity("browser").start(
      SECRET,
      () => {},
      () => {},
    );
    feedFocus.request("lead", "envelope-1");
    stop();
    expect(feedFocus.getSnapshot()).toBeNull();
  });

  it("name the requester of a card from the project that holds the request", async () => {
    const harness = twins();
    vi.stubGlobal("fetch", harness.fetch);
    const preview = createLiveCity("browser");
    const stop = preview.start(
      SECRET,
      () => {},
      () => {},
    );
    const inBeta = (id: string) => JSON.stringify(["beta", id]);
    try {
      await expect
        .poll(() => preview.scene.getState().state?.requests[inBeta("r1")]?.state, WAIT)
        .toBe("open");
      const target = preview.plain({
        agentId: inBeta("lead"),
        agentName: "someone else",
        requestId: inBeta("r1"),
        sessionId: inBeta("s1"),
        toolName: "Bash",
        inputPreview: undefined,
        reason: undefined,
        sinceMs: 0,
        answerable: true,
        requestState: "open",
      });
      expect(target).toMatchObject({
        agentId: "lead",
        agentName: "beta lead",
        requestId: "r1",
        sessionId: "s1",
      });
    } finally {
      stop();
    }
  });
});
