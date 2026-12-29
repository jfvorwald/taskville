import { readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { StoredEnvelope } from "@taskville/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { run } from "../src/main.ts";
import { readSse } from "../src/sse.ts";
import { cli, freePort, proving, recordEngine, startServe, tempDir } from "./helpers.ts";

// M11.10 (#578): the CLI is not a paired session, so no command prints `title` or `promptLine`,
// while a paired browser reading the same events at the same time gets both.

const TITLE = "Synthetic title marker";
const LINE = "Synthetic prompt marker";
const LOCAL = /Synthetic (title|prompt) marker|"title":|"promptLine":/;

const home = tempDir();
let serve: Awaited<ReturnType<typeof startServe>>;
let url = "";
let session = "";
/** Where the home's record leads, which is where a command of this home may send. */
let recorded = "";
const cleanup: (() => Promise<unknown> | unknown)[] = [];

const at = (...args: string[]) =>
  cli([...args, "--home", home.path, "--url", recorded], { cwd: home.path });

beforeAll(async () => {
  const port = await freePort();
  serve = await startServe(home.path, port, () => new Date("2026-10-30T09:05:00Z"));
  url = serve.url;
  recorded = url;
  const code = /#pair=([A-Za-z0-9_-]+)/.exec(serve.output())?.[1];
  const paired = await fetch(`${url}/v1/pairing`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ code }),
  });
  session = ((await paired.json()) as { session: string }).session;
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
afterAll(async () => {
  expect(await serve.stop()).toBe(0);
  home.remove();
});

async function addProject(id: string): Promise<void> {
  expect((await at("project", "add", "--id", id, "--name", id)).code).toBe(0);
}

/** A session start with a title, or a submitted prompt with a line, posted as a batch. */
async function post(projectId: string, ...kinds: ("started" | "prompted")[]): Promise<void> {
  const file = join(home.path, "events.jsonl");
  const lines = kinds.map((kind) => {
    const id = `${projectId}-${crypto.randomUUID()}`;
    return JSON.stringify({
      schemaVersion: 1,
      projectId,
      sourceId: "claude-code",
      sourceEventId: id,
      occurredAt: new Date().toISOString(),
      agentId: `claude-code:${projectId}`,
      sessionId: projectId,
      provenance: "live",
      ...(kind === "started"
        ? { type: "session.started", payload: { title: TITLE } }
        : { type: "session.prompt_submitted", payload: { promptLine: LINE } }),
    });
  });
  writeFileSync(file, `${lines.join("\n")}\n`);
  const result = await at("events", "ingest", "--file", file);
  expect(result.stdout).toContain(`accepted ${kinds.length} /`);
}

/** A paired browser's event stream, connected when this resolves. */
async function browser(path: string, projectId: string) {
  const controller = new AbortController();
  const response = await fetch(`${url}${path}`, {
    headers: {
      Accept: "text/event-stream",
      Origin: url,
      "X-Taskville-Session": session,
    },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const seen: StoredEnvelope[] = [];
  const done = (async () => {
    for await (const frame of readSse(response.body as ReadableStream<Uint8Array>)) {
      if (frame.event !== "event") continue;
      const envelope = JSON.parse(frame.data) as StoredEnvelope;
      if (envelope.projectId === projectId) seen.push(envelope);
    }
  })().catch(() => {});
  cleanup.push(() => {
    controller.abort();
    return done;
  });
  return {
    until: async (count: number): Promise<StoredEnvelope[]> => {
      await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(count));
      return seen;
    },
  };
}

/** `events follow` with the CLI token, running until the test ends. */
function follow(args: string[], target = url) {
  const controller = new AbortController();
  const out = { stdout: "", stderr: "" };
  const exited = run(["events", "follow", ...args, "--home", home.path, "--url", target], {
    stdout: (text) => {
      out.stdout += text;
    },
    stderr: (text) => {
      out.stderr += text;
    },
    env: {},
    cwd: home.path,
    signal: controller.signal,
  });
  cleanup.push(async () => {
    controller.abort();
    await exited;
  });
  return {
    out,
    /** The event lines printed for one project: JSON envelopes, or the text form of them. */
    until: async (projectId: string, count: number, json: boolean): Promise<string[]> => {
      const lines = () =>
        out.stdout.split("\n").filter((line) => {
          if (json) return line !== "" && JSON.parse(line).projectId === projectId;
          // `--all` names the project first; `--project` starts with the sequence.
          return args.includes("--all") ? line.startsWith(`${projectId} `) : /^\d+ /.test(line);
        });
      await vi.waitFor(() => expect(lines().length).toBeGreaterThanOrEqual(count));
      return lines();
    },
  };
}

/** What the CLI must print for the events a browser got: the same ones, less the two fields. */
function withoutLocal(events: StoredEnvelope[]): unknown[] {
  return events.map((event) => {
    const payload = { ...(event.payload as Record<string, unknown>) };
    if (event.type === "session.started") delete payload.title;
    if (event.type === "session.prompt_submitted") delete payload.promptLine;
    return { ...event, payload };
  });
}

function expectBrowserHasBoth(events: StoredEnvelope[]): void {
  const sent = JSON.stringify(events);
  expect(sent).toContain(TITLE);
  expect(sent).toContain(LINE);
}

const MODES = [
  ["--json", "cli first"],
  ["--json", "browser first"],
  ["text", "cli first"],
  ["text", "browser first"],
] as const;

describe("events follow --project", () => {
  it.each(MODES)("prints backlog and live events without them (%s, %s)", async (mode, order) => {
    const json = mode === "--json";
    const id = `one-${json ? "json" : "text"}-${order.split(" ")[0]}`;
    await addProject(id);
    await post(id, "started", "prompted"); // The backlog.

    const flags = ["--project", id, "--after", "0", ...(json ? ["--json"] : [])];
    const stream = `/v1/projects/${id}/events?after=0`;
    let command: ReturnType<typeof follow>;
    let paired: Awaited<ReturnType<typeof browser>>;
    if (order === "cli first") {
      command = follow(flags);
      paired = await browser(stream, id);
    } else {
      paired = await browser(stream, id);
      command = follow(flags);
    }
    await command.until(id, 3, json);
    await post(id, "prompted"); // Live.

    const events = await paired.until(4);
    const lines = await command.until(id, 4, json);
    expectBrowserHasBoth(events);
    expect(command.out.stdout + command.out.stderr).not.toMatch(LOCAL);
    if (json) expect(lines.map((line) => JSON.parse(line))).toEqual(withoutLocal(events));
  });
});

describe("events follow --all", () => {
  it.each(MODES)("prints live events without them (%s, %s)", async (mode, order) => {
    const json = mode === "--json";
    const id = `all-${json ? "json" : "text"}-${order.split(" ")[0]}`;
    await addProject(id);

    const flags = ["--all", ...(json ? ["--json"] : [])];
    const stream = "/v1/attention/events?view=city";
    let command: ReturnType<typeof follow>;
    let paired: Awaited<ReturnType<typeof browser>>;
    if (order === "cli first") {
      command = follow(flags);
      paired = await browser(stream, id);
    } else {
      paired = await browser(stream, id);
      command = follow(flags);
    }
    await vi.waitFor(() => expect(command.out.stderr).toContain("Following "));
    await post(id, "started", "prompted");

    const events = await paired.until(2);
    const lines = await command.until(id, 2, json);
    expectBrowserHasBoth(events);
    expect(command.out.stdout + command.out.stderr).not.toMatch(LOCAL);
    if (json) expect(lines.map((line) => JSON.parse(line))).toEqual(withoutLocal(events));
  });

  it("reads what it missed while disconnected without them", async () => {
    const id = "all-caught-up";
    await addProject(id);
    const relay = await relayTo(url);
    const record = readFileSync(join(home.path, "engine.json"), "utf8");
    recordEngine(home.path, relay.url);
    recorded = relay.url;
    cleanup.push(() => {
      // Put the engine's own record back for whatever follows.
      writeFileSync(join(home.path, "engine.json"), record);
      recorded = url;
    });

    const command = follow(["--all", "--json"], relay.url);
    await vi.waitFor(() => expect(command.out.stderr).toContain("Following "));
    relay.drop();
    await post(id, "started", "prompted");
    relay.release();

    const lines = await command.until(id, 2, true);
    expect(relay.requests.some((path) => path.startsWith("/v1/timelines/live"))).toBe(true);
    expect(command.out.stdout + command.out.stderr).not.toMatch(LOCAL);
    expect(lines.map((line) => JSON.parse(line).type)).toEqual([
      "session.started",
      "session.prompt_submitted",
    ]);
  });
});

describe("status and requests", () => {
  it("print neither field, as text or JSON", async () => {
    const id = "status";
    await addProject(id);
    await post(id, "started", "prompted");

    for (const args of [
      ["status", "--project", id],
      ["status", "--project", id, "--json"],
      ["requests", "--project", id],
      ["requests", "--project", id, "--json"],
      ["project", "list", "--json"],
    ]) {
      const result = await at(...args);
      expect(result.code, args.join(" ")).toBe(0);
      expect(result.stdout + result.stderr, args.join(" ")).not.toMatch(LOCAL);
    }
    expect(serve.output() + serve.errors()).not.toMatch(LOCAL);
  });
});

/**
 * A relay in front of the engine that can cut the city stream and hold the next one until told,
 * so that events posted meanwhile are read from the event pages.
 */
async function relayTo(target: string) {
  const engine = new URL(target);
  const requests: string[] = [];
  const streams = new Set<ServerResponse>();
  let gate: Promise<void> = Promise.resolve();
  let open: () => void = () => {};
  const server = createServer(
    proving((req, res) => {
      const path = req.url ?? "/";
      requests.push(path);
      const city = path.startsWith("/v1/attention/events");
      void (city ? gate : Promise.resolve()).then(() => {
        if (city) {
          streams.add(res);
          res.on("close", () => streams.delete(res));
        }
        const forwarded = request(
          {
            host: engine.hostname,
            port: engine.port,
            path,
            method: req.method,
            headers: { ...req.headers, host: engine.host },
          },
          (answer) => {
            res.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(res);
            res.on("close", () => answer.destroy());
          },
        );
        forwarded.on("error", () => res.destroy());
        req.pipe(forwarded);
      });
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => {
    open();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const address = server.address();
  return {
    url: `http://127.0.0.1:${typeof address === "object" ? address?.port : 0}`,
    requests,
    drop: () => {
      gate = new Promise((resolve) => {
        open = resolve;
      });
      for (const res of streams) res.destroy();
    },
    release: () => open(),
  };
}
