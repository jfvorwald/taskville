import { expect, it } from "vitest";
import { createCommandService } from "../../src/commands/index.ts";
import {
  bootHarness,
  commandEvents,
  decideBody,
  REQUEST_ID,
  requestOpened,
  SESSION_ID,
  types,
} from "../commands/helpers.ts";
import { ORIGIN, sessionHeaders } from "../http/helpers.ts";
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
  bootBridge,
  eventsOf,
  HOLD_MS,
  PROJECT,
  permissionHook,
  postPermission,
  projectState,
  SESSION,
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
