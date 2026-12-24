import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createCommandService } from "../../src/commands/index.ts";
import {
  CODEX_HOOKS_PATH,
  CODEX_SOURCE_ID,
  CodexSource,
  registerCodexRoutes,
} from "../../src/sources/codex/index.ts";
import {
  bootHarness,
  commandEvents,
  decideBody,
  REQUEST_ID,
  requestOpened,
  SESSION_ID,
  types,
} from "../commands/helpers.ts";
import { bearer, CLI_TOKEN, ORIGIN, postJson, sessionHeaders } from "../http/helpers.ts";
import { SseReader, streamRequest } from "../stream/helpers.ts";
import {
  CODEX_AGENT,
  CODEX_HOLD_MS,
  CODEX_SESSION,
  codexPermissionHook,
  postCodexPermission,
  registerCodexAgent,
} from "./codex-helpers.ts";
import {
  AGENT,
  BASE,
  bootBridge,
  eventsOf,
  fakeGithubToken,
  HOLD_MS,
  PROJECT,
  permissionHook,
  postPermission,
  projectState,
  requestsOf,
  SESSION,
  T0,
  useDbPath,
  within,
} from "./helpers.ts";

const dbPath = useDbPath();
const interactiveTools = ["AskUserQuestion", "ExitPlanMode"];

// Within each provider's synthetic hook fixture only the wire name changes.
it.each([
  ["Claude Code", "AskUserQuestion", "AskUserQuestion", false],
  ["Claude Code", "ExitPlanMode", "ExitPlanMode", false],
  ["Claude Code", "AskUserQuestionnaire", "AskUserQuestionnaire", true],
  ["Claude Code", "Bash", "Bash", true],
  ["Codex", "AskUserQuestion", "AskUserQuestion", false],
  ["Codex", "ExitPlanMode", "ExitPlanMode", false],
  ["Codex", "collaborationAskUserQuestion", "AskUserQuestion", false],
  ["Codex", "collaborationExitPlanMode", "ExitPlanMode", false],
  ["Codex", "collaborationAskUserQuestionnaire", "AskUserQuestionnaire", true],
  ["Codex", "Bash", "Bash", true],
] as const)(
  "%s records %s as %s with a paired live subscriber (hold=%s)",
  async (provider, wireToolName, toolName, hold) => {
    const { app, bridge, engine, pairing, scheduler } = bootBridge(dbPath());
    const codex = provider === "Codex";
    const agentId = codex ? CODEX_AGENT : AGENT;
    const sessionId = codex ? CODEX_SESSION : SESSION;
    let reader: SseReader | undefined;
    try {
      if (codex) registerCodexAgent(engine);
      const session = pairing.exchange(pairing.issueCode()) ?? "";
      const after = engine.storage.head(PROJECT);
      const stream = await streamRequest(
        app,
        PROJECT,
        { ...sessionHeaders(session), Origin: ORIGIN },
        `?after=${after}`,
      );
      expect(stream.status).toBe(200);
      reader = new SseReader(stream);
      expect(engine.hub.subscriberCount(PROJECT)).toBe(1);

      const hook = { tool_name: wireToolName };
      const pending = codex
        ? postCodexPermission(app, codexPermissionHook(hook))
        : postPermission(app, permissionHook(hook));
      const [frame] = await reader.events(1);
      const [notice] = eventsOf(engine).filter((event) => event.type === "request.opened");
      if (notice === undefined) throw new Error("Expected a committed permission notice");
      expect(notice).toMatchObject({
        projectId: PROJECT,
        agentId,
        sessionId,
        payload: { kind: "permission", toolName },
      });
      expect(frame?.data).toEqual(notice);

      const { requestId } = notice.payload;
      const request = projectState(engine).requests[requestId];
      expect(request).toMatchObject({
        state: "open",
        kind: "permission",
        toolName,
        sessionId,
      });

      if (codex && !hold) {
        const service = createCommandService({
          engine,
          bridge,
          opener: { config: { sessionOpener: null }, execFile: async () => undefined },
        });
        expect(await service.submit(decideBody({ requestId }))).toMatchObject({
          status: 422,
          body: { error: { code: "not_answerable" } },
        });
      }

      expect({
        held: bridge.stats().held,
        holdTimers: scheduler.pending,
        hasHeldInput: bridge.lookup(requestId) !== undefined,
        answerable: request?.answerable,
      }).toEqual({
        held: hold ? 1 : 0,
        holdTimers: hold ? 1 : 0,
        hasHeldInput: hold,
        answerable: hold,
      });

      if (hold) scheduler.advance(codex ? CODEX_HOLD_MS : HOLD_MS);
      const response = await within(pending);
      expect(response.ok).toBe(true);
      expect(await response.text()).toBe("");
    } finally {
      bridge.close();
      try {
        await reader?.cancel();
      } finally {
        engine.close();
      }
    }
  },
);

const questionPrefix = "Which canopy label with";
const later = "Later mock context must stay in the originating session.";
const previewCases: {
  scenario: string;
  text: string;
  retainPrefix: boolean;
  expectedText?: string;
}[] = [
  {
    scenario: "password before a line break",
    text: `${questionPrefix} password=mock-secret\n${later}`,
    retainPrefix: true,
  },
  {
    scenario: "blank first line",
    text: `\n${later}`,
    retainPrefix: false,
  },
  {
    scenario: "sensitive name on a later line",
    text: `Check {"value":"mock-secret",\n"name":"DB_PASSWORD"}\n${later}`,
    retainPrefix: false,
  },
  ...["mysql", "mysqldump"].map((command) => ({
    scenario: `nested sshpass and ${command} passwords`,
    text: `Review sshpass -p first123 ${command} -phunter42`,
    retainPrefix: false,
  })),
  {
    scenario: "a benign SSH port after sshpass",
    text: "Review sshpass -p first123 ssh -p 2222 mock-host",
    retainPrefix: false,
    expectedText: "ssh -p 2222",
  },
];
const bashInput = {
  command: "echo canopy label\necho another label",
  description: "Print two labels",
};

it.each([
  ...interactiveTools.flatMap((toolName) =>
    previewCases.map(({ scenario, text, retainPrefix, expectedText }) => ({
      toolName,
      scenario,
      retainPrefix,
      expectedText,
      toolInput:
        toolName === "AskUserQuestion" ? { questions: [{ question: text }] } : { plan: text },
    })),
  ),
  {
    toolName: "Bash",
    scenario: "ordinary multiline input",
    retainPrefix: false,
    expectedText: undefined,
    toolInput: bashInput,
  },
])(
  "stores a safe $toolName bridge preview for $scenario",
  async ({ toolName, retainPrefix, expectedText, toolInput }) => {
    const { app, bridge, engine, pairing, scheduler } = bootBridge(dbPath());
    let reader: SseReader | undefined;
    try {
      const session = pairing.exchange(pairing.issueCode()) ?? "";
      const stream = await streamRequest(
        app,
        PROJECT,
        { ...sessionHeaders(session), Origin: ORIGIN },
        `?after=${engine.storage.head(PROJECT)}`,
      );
      expect(stream.status).toBe(200);
      reader = new SseReader(stream);
      expect(engine.hub.subscriberCount(PROJECT)).toBe(1);

      const pending = postPermission(
        app,
        permissionHook({ tool_name: toolName, tool_input: toolInput }),
      );
      const [frame] = await reader.events(1);
      const [notice] = eventsOf(engine).filter((event) => event.type === "request.opened");
      if (!notice) throw new Error("Expected a committed permission notice");
      expect(frame?.data).toEqual(notice);
      const { requestId, inputPreview } = notice.payload;
      const request = projectState(engine).requests[requestId];
      const held = toolName === "Bash";
      expect(request).toMatchObject({ state: "open", toolName, answerable: held });
      expect(request?.inputPreview).toBe(inputPreview);
      expect(bridge.stats().held).toBe(held ? 1 : 0);

      if (held) {
        expect(bridge.lookup(requestId)?.toolInput).toEqual(bashInput);
        scheduler.advance(HOLD_MS);
      } else {
        expect(bridge.lookup(requestId)).toBeUndefined();
        expect(scheduler.pending).toBe(0);
        const service = createCommandService({
          engine,
          bridge,
          opener: { config: { sessionOpener: null }, execFile: async () => undefined },
        });
        expect(await service.submit(decideBody({ requestId }))).toMatchObject({
          status: 422,
          body: { error: { code: "not_answerable" } },
        });
      }
      const response = await within(pending);
      expect(response.ok).toBe(true);
      expect(await response.text()).toBe("");

      if (held) {
        expect(inputPreview).toBe(JSON.stringify(bashInput));
      } else {
        const stored = inputPreview ?? "";
        expect.soft(stored).not.toMatch(/mock context must stay|mock-secret|DB_PASSWORD/);
        const exposed = JSON.stringify([notice, request]).match(/first123|hunter42/g) ?? [];
        expect.soft(exposed, "passwords in stored event and projection").toEqual([]);
        if (expectedText !== undefined) expect(stored).toContain(expectedText);
        if (retainPrefix) {
          expect(stored).not.toBe("");
          const decoded = JSON.parse(stored) as {
            questions?: { question?: string }[];
            plan?: string;
          };
          const line =
            toolName === "AskUserQuestion" ? decoded.questions?.[0]?.question : decoded.plan;
          expect(line).toContain(questionPrefix);
          expect(line).toContain("[REDACTED:");
        }
      }
    } finally {
      bridge.close();
      try {
        await reader?.cancel();
      } finally {
        engine.close();
      }
    }
  },
);

it.each(["telemetry", "bridge"] as const)(
  "keeps the masked Codex question when %s arrives first",
  async (firstProducer) => {
    let nowMs = Date.parse(T0);
    const now = () => new Date(nowMs);
    const { app, bridge, engine, pairing, scheduler } = bootBridge(dbPath(), { now });
    let reader: SseReader | undefined;
    try {
      registerCodexAgent(engine);
      const source = new CodexSource({ storage: engine.storage, pipeline: engine.pipeline, now });
      registerCodexRoutes(app, source, { observeHook: (raw) => bridge.observeCodexHook(raw) });
      const session = pairing.exchange(pairing.issueCode()) ?? "";
      const stream = await streamRequest(
        app,
        PROJECT,
        { ...sessionHeaders(session), Origin: ORIGIN },
        `?after=${engine.storage.head(PROJECT)}`,
      );
      expect(stream.status).toBe(200);
      reader = new SseReader(stream);
      expect(engine.hub.subscriberCount(PROJECT)).toBe(1);

      // Exercise both producers with a synthetic question shape, not an observed Codex hook.
      const secret = fakeGithubToken();
      const question = "Which synthetic label should use this token";
      const payload = codexPermissionHook({
        tool_name: "collaborationAskUserQuestion",
        tool_input: { questions: [{ question: `${question} ${secret}?` }] },
      });
      const telemetry = async () => {
        const res = await app.request(
          `${BASE}${CODEX_HOOKS_PATH}`,
          postJson({ sourceEventId: randomUUID(), payload }, bearer(CLI_TOKEN)),
        );
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({
          projectId: PROJECT,
          results: [{ status: "accepted" }],
        });
      };
      const bridgeHook = async () => {
        const res = await within(postCodexPermission(app, payload));
        expect(res.ok).toBe(true);
        expect(await res.text()).toBe("");
      };
      const telemetryFirst = firstProducer === "telemetry";
      const [sendFirst, sendSecond] = telemetryFirst
        ? [telemetry, bridgeHook]
        : [bridgeHook, telemetry];
      await sendFirst();
      nowMs += 1000;
      await sendSecond();

      const opened = eventsOf(engine).filter((event) => event.type === "request.opened");
      expect(opened).toHaveLength(2);
      const [first, second] = opened;
      if (!first || !second) throw new Error("Expected both committed request notices");
      expect((await reader.events(2)).map((frame) => frame.data)).toEqual(opened);
      const [mapped, bridged] = telemetryFirst ? [first, second] : [second, first];
      expect(mapped.sourceId).toBe(CODEX_SOURCE_ID);
      expect(mapped.payload.requestId).not.toBe(bridged.payload.requestId);
      for (const notice of opened) {
        expect(notice).toMatchObject({
          agentId: CODEX_AGENT,
          sessionId: CODEX_SESSION,
          payload: { kind: "permission", toolName: "AskUserQuestion" },
        });
      }
      expect(first.occurredAt).not.toBe(second.occurredAt);
      const masked = bridged.payload.inputPreview;
      expect(masked).toContain(question);
      expect(masked).toContain("[REDACTED:github-token]");
      expect(masked).not.toContain(secret);

      const open = requestsOf(engine).filter((request) => request.state === "open");
      expect(open).toHaveLength(1);
      const [request] = open;
      if (!request) throw new Error("Expected one open question");
      expect(request).toMatchObject({ openedAt: first.occurredAt, answerable: false });
      expect(bridge.stats().held).toBe(0);
      expect(scheduler.pending).toBe(0);
      expect(bridge.lookup(bridged.payload.requestId)).toBeUndefined();
      const service = createCommandService({
        engine,
        bridge,
        opener: { config: { sessionOpener: null }, execFile: async () => undefined },
      });
      expect(await service.submit(decideBody({ requestId: request.id }))).toMatchObject({
        status: 422,
        body: { error: { code: "not_answerable" } },
      });
      expect(request).toMatchObject({
        id: bridged.payload.requestId,
        inputPreview: masked,
      });
    } finally {
      bridge.close();
      try {
        await reader?.cancel();
      } finally {
        engine.close();
      }
    }
  },
);

it.each(
  interactiveTools.flatMap(
    (toolName) =>
      [
        ["allow", toolName, "Bash"],
        ["deny", toolName, "Bash"],
        ["allow", "Bash", toolName],
        ["deny", "Bash", toolName],
      ] as const,
  ),
)(
  "refuses plain %s when the stored tool is %s and the held tool is %s",
  async (behavior, storedToolName, heldToolName) => {
    const opened = requestOpened({});
    const { bridge, engine, service } = bootHarness(dbPath(), {
      seed: [{ ...opened, payload: { ...opened.payload, toolName: storedToolName } }],
    });
    try {
      // The request ID, project and session agree. Only one record names the session-only tool,
      // so each command guard is exercised independently with a fake hold.
      const held = {
        requestId: REQUEST_ID,
        projectId: PROJECT,
        sessionId: SESSION_ID,
        toolName: heldToolName,
        toolInput: { example: "synthetic" },
      };
      bridge.lookup.mockImplementation((id) => (id === REQUEST_ID ? held : undefined));
      expect(projectState(engine).requests[REQUEST_ID]).toMatchObject({
        state: "open",
        answerable: true,
        toolName: storedToolName,
        sessionId: SESSION_ID,
      });

      const result = await service.submit(decideBody({ decision: { behavior } }));
      expect({
        ...result,
        decisionCalls: bridge.decide.mock.calls.length,
        events: types(commandEvents(engine)),
      }).toMatchObject({
        status: 422,
        body: { error: { code: "not_answerable" } },
        decisionCalls: 0,
        events: ["command.requested", "command.unsupported"],
      });
    } finally {
      engine.close();
    }
  },
);
