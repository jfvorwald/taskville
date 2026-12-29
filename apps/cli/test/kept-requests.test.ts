import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderStatus } from "../src/status.ts";
import { cli, proving, recordEngine, tempDir } from "./helpers.ts";

// M11.58 (#789): the text of `status` and `requests` says a wait kept over a restart as the guess it
// is, and an end that was only inferred as unknown.

const RESTARTED = "2026-10-31T10:05:00Z";

const request = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  agentId: "a1",
  sessionId: "s1",
  kind: "permission",
  toolName: "Bash",
  answerable: false,
  openedAt: `2026-10-31T10:00:0${id.slice(1)}Z`,
  state: "open",
  late: false,
  mergedRequestIds: [],
  ...over,
});

const needs = (of: ReturnType<typeof request>) => ({
  agentId: "a1",
  level: "needs_you",
  kind: "permission",
  since: of.openedAt,
  requestId: of.id,
});

const snapshot = (requests: ReturnType<typeof request>[]) => ({
  projectId: "p1",
  cursor: 7,
  stateHash: "h",
  reducerVersion: 32,
  computedAt: "2026-10-31T10:06:00Z",
  state: {
    agents: { a1: { id: "a1", displayName: "Ada", kind: "session", connection: "connected" } },
    tasks: {},
    requests: Object.fromEntries(requests.map((r) => [r.id, r])),
    activity: {},
    teams: {},
    head: 7,
  },
  attention: requests.filter((r) => r.state === "open").map(needs),
});

const kept = request("r1", { restartedAt: RESTARTED });
const certain = request("r2");

const line = (requests: ReturnType<typeof request>[]) =>
  renderStatus(snapshot(requests) as never, { projectName: "Demo", all: false }).split("\n")[1];

describe("status", () => {
  it("says an agent with only a kept request possibly needs you", () => {
    expect(line([kept])).toContain(" · possibly needs you: permission Bash");
  });

  it("says the certain one where the agent has both", () => {
    expect(line([kept, certain])).toContain(" · needs you: permission Bash");
  });
});

describe("requests", () => {
  const home = tempDir();
  let server: Server;
  let url = "";

  beforeAll(async () => {
    mkdirSync(home.path, { recursive: true });
    writeFileSync(join(home.path, "token"), "tok\n", { mode: 0o600 });
    const gone = request("r3", { restartedAt: RESTARTED, state: "answered_elsewhere" });
    const known = request("r4", {
      restartedAt: RESTARTED,
      state: "answered_elsewhere",
      resolvedAt: RESTARTED,
    });
    server = createServer(
      proving((_, res) => {
        res.setHeader("content-type", "application/json");
        // As the store holds one that ended while it was held.
        const held = [
          request("r5", { answerable: true }),
          request("r6", { answerable: true, state: "expired" }),
          request("r7", { answerable: true, state: "answered_here" }),
        ];
        res.end(JSON.stringify(snapshot([kept, certain, gone, known, ...held])));
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    url = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
    recordEngine(home.path, url);
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    home.remove();
  });

  it("says of none that is closed that it can be answered", async () => {
    const at = ["requests", "--all", "--project", "p1", "--home", home.path, "--url", url];
    const rows = (await cli(at)).stdout.split("\n").slice(4, 7);
    expect(rows.map((row) => row.split("\t")[5])).toEqual([
      "answerable: yes",
      "answerable: no",
      "answerable: no",
    ]);
    const { requests } = JSON.parse((await cli([...at, "--json"])).stdout);
    expect(requests.slice(4).map((each: { answerable: boolean }) => each.answerable)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("says which requests only possibly wait, and whose answer is not known", async () => {
    const { stdout } = await cli([
      "requests",
      "--all",
      "--project",
      "p1",
      "--home",
      home.path,
      "--url",
      url,
    ]);
    const states = stdout
      .split("\n")
      .slice(0, 4)
      .map((row) => row.split("\t")[6]);
    expect(states).toEqual([
      "open (possibly needs you)",
      "open",
      "closed (answer unknown)",
      "answered_elsewhere",
    ]);
  });
});
