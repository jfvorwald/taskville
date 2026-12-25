import { describe, expect, it } from "vitest";
import { IngestPipeline } from "../../src/ingest/index.ts";
import {
  ClaudeCodeSource,
  type ClaudeCodeSourceOptions,
  type HookIngested,
  mapClaudeCodeHook,
} from "../../src/sources/claude-code/index.ts";
import { CodexSource } from "../../src/sources/codex/index.ts";
import { fixedNow, hookId, useProjects } from "./claude-code/helpers.ts";

// M11.21 (#590): what each telemetry source reports to an observer that has to know what had
// already happened when a hook arrived, so a turn boundary already on its way can be told apart.

const storage = useProjects([{ id: "demo", roots: ["/tmp/released/proj"] }]);
const CWD = "/tmp/released/proj";
const SESSION = "5b0c1d2e-0000-4000-8000-000000000001";

type Observer = NonNullable<ClaudeCodeSourceOptions["onReceipt"]>;

interface Runtime {
  name: string;
  agentId: string;
  make: (onReceipt: Observer) => ClaudeCodeSource | CodexSource;
  /** Each boundary hook with the event it becomes. */
  boundaries: [hook: string, type: string][];
}

const sources: Runtime[] = [
  {
    name: "claude-code",
    agentId: `claude-code:${SESSION}`,
    make: (onReceipt: Observer) =>
      new ClaudeCodeSource({
        pipeline: new IngestPipeline({ storage: storage(), now: fixedNow }),
        storage: storage(),
        mapper: mapClaudeCodeHook,
        now: fixedNow,
        onReceipt,
      }),
    boundaries: [
      ["Stop", "session.turn_ended"],
      ["StopFailure", "session.turn_failed"],
      ["UserPromptSubmit", "session.prompt_submitted"],
      ["SessionEnd", "session.ended"],
    ],
  },
  {
    name: "codex",
    agentId: `codex:${SESSION}`,
    make: (onReceipt: Observer) =>
      new CodexSource({
        pipeline: new IngestPipeline({ storage: storage(), now: fixedNow }),
        storage: storage(),
        now: fixedNow,
        onReceipt,
      }),
    boundaries: [
      ["Stop", "session.turn_ended"],
      ["Interrupt", "session.turn_failed"],
      ["UserPromptSubmit", "session.prompt_submitted"],
      ["SessionEnd", "session.ended"],
    ],
  },
];

const hook = (name: string) => ({
  session_id: SESSION,
  turn_id: "turn-1",
  cwd: CWD,
  hook_event_name: name,
});

/** Records each receipt at once, and what was reported for it. */
function observer() {
  const log: { receipts: number; reports: HookIngested[] } = { receipts: 0, reports: [] };
  const onReceipt: Observer = () => {
    log.receipts += 1;
    return (done) => {
      log.reports.push(done);
    };
  };
  return { log, onReceipt };
}

const reported = (done: HookIngested | undefined, type: string) => {
  const index = done?.mapped.events.findIndex((e) => (e as { type?: string }).type === type) ?? -1;
  return { event: done?.mapped.events[index], result: done?.results[index] };
};

describe.each(sources)("the $name source", (runtime) => {
  it.each(runtime.boundaries)(
    "reports a %s hook's %s with the project, agent, session and ingest sequence",
    async (name, type) => {
      const { log, onReceipt } = observer();
      const source = runtime.make(onReceipt);
      // A Codex SessionEnd counts only for a session that was seen to start.
      await source.ingestHook({ sourceEventId: hookId("start"), payload: hook("SessionStart") });
      log.reports.length = 0;
      await source.ingestHook({ sourceEventId: hookId(name), payload: hook(name) });

      expect(log.reports).toHaveLength(1);
      expect(log.reports[0]?.projectId).toBe("demo");
      const { event, result } = reported(log.reports[0], type);
      expect(event).toMatchObject({ agentId: runtime.agentId, sessionId: SESSION });
      const logged = [...storage().events("demo")].find((e) => e.type === type);
      expect(result).toMatchObject({
        status: "accepted",
        ingestSequence: logged?.ingestSequence,
      });
    },
  );

  it("takes the receipt before anything yields, and reports after the commit", async () => {
    const { log, onReceipt } = observer();
    const pending = runtime.make(onReceipt).ingestHook({
      sourceEventId: hookId("stop"),
      payload: hook("Stop"),
    });
    expect([log.receipts, log.reports.length]).toEqual([1, 0]);
    await pending;
    expect([log.receipts, log.reports.length]).toEqual([1, 1]);
  });

  it("takes no receipt for a spooled hook", async () => {
    const { log, onReceipt } = observer();
    await runtime.make(onReceipt).ingestHook({
      sourceEventId: hookId("spooled"),
      payload: hook("Stop"),
      late: true,
    });
    expect([log.receipts, log.reports.length]).toEqual([0, 0]);
  });

  it("reports a repeated hook as a duplicate, never as newly accepted", async () => {
    const { log, onReceipt } = observer();
    const source = runtime.make(onReceipt);
    await source.ingestHook({ sourceEventId: hookId("twice"), payload: hook("Stop") });
    await source.ingestHook({ sourceEventId: hookId("twice"), payload: hook("Stop") });
    expect(log.reports.map((done) => reported(done, "session.turn_ended").result?.status)).toEqual([
      "accepted",
      "duplicate",
    ]);
  });

  it("answers the hook as before when the observer throws", async () => {
    const source = runtime.make(() => () => {
      throw new Error("observer");
    });
    const response = await source.ingestHook({
      sourceEventId: hookId("thrown"),
      payload: hook("Stop"),
    });
    expect(response.results.map((r) => r.status)).toEqual(["accepted", "accepted"]);
  });
});
