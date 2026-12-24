import { expect, it } from "vitest";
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

// These synthetic hooks vary only the name. The shared input is not a capture of either tool.
it.each([
  { toolName: "AskUserQuestion", hold: false },
  { toolName: "ExitPlanMode", hold: false },
  { toolName: "AskUserQuestionnaire", hold: true },
  { toolName: "Bash", hold: true },
])("records $toolName with a paired live subscriber (hold=$hold)", async ({ toolName, hold }) => {
  const { app, bridge, engine, pairing, scheduler } = bootBridge(dbPath());
  let reader: SseReader | undefined;
  try {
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

    const pending = postPermission(app, permissionHook({ tool_name: toolName }));
    const [frame] = await reader.events(1);
    const [notice] = eventsOf(engine).filter((event) => event.type === "request.opened");
    if (notice === undefined) throw new Error("Expected a committed permission notice");
    expect(notice).toMatchObject({
      projectId: PROJECT,
      agentId: AGENT,
      sessionId: SESSION,
      payload: { kind: "permission", toolName },
    });
    expect(frame?.data).toEqual(notice);

    const { requestId } = notice.payload;
    const request = projectState(engine).requests[requestId];
    expect(request).toMatchObject({
      state: "open",
      kind: "permission",
      toolName,
      sessionId: SESSION,
    });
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

    if (hold) scheduler.advance(HOLD_MS);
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
});

it.each(interactiveTools)(
  "refuses plain Allow for an otherwise eligible %s hold",
  async (toolName) => {
    const opened = requestOpened({});
    const { bridge, engine, service } = bootHarness(dbPath(), {
      seed: [{ ...opened, payload: { ...opened.payload, toolName } }],
    });
    try {
      // Seed an open, answerable projection and a matching in-memory hold to exercise the service
      // guard independently of the bridge guard. The fake bridge cannot answer a real hook.
      const held = {
        requestId: REQUEST_ID,
        projectId: PROJECT,
        sessionId: SESSION_ID,
        toolName,
        toolInput: { example: "synthetic" },
      };
      bridge.lookup.mockImplementation((id) => (id === REQUEST_ID ? held : undefined));
      expect(projectState(engine).requests[REQUEST_ID]).toMatchObject({
        state: "open",
        answerable: true,
        toolName,
        sessionId: SESSION_ID,
      });

      const result = await service.submit(decideBody());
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
