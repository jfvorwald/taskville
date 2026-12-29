// A throwaway engine, a little relay and a proxy between the publisher and the engine, for the
// publisher's tests (M12.03). Everything is invented and lives in a temporary home.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  createServer,
  type IncomingHttpHeaders,
  request,
  type Server,
  type ServerResponse,
} from "node:http";
import { join } from "node:path";
import { REDUCER_VERSION, replay } from "@taskville/domain/reducer";
import type { StoredEnvelope } from "@taskville/protocol";
import { loadMoment } from "../../../../fixtures/moments/index.ts";
import { freePort, proving, recordEngine, startServe, tempDir } from "../helpers.ts";

export const rigKey = (): string => `tvw_${randomBytes(32).toString("base64url")}`;

/**
 * The spellings a secret could take in debug output: as it is, in hex with and without spaces,
 * and in base64 where it starts at any of the three places a group of characters can.
 */
export function spellings(secret: string): string[] {
  const middle = secret.slice(4, 24);
  const hex = Buffer.from(middle).toString("hex");
  const base64 = [0, 1, 2].map((at) => Buffer.from(middle.slice(at, at + 12)).toString("base64"));
  return [middle, hex, (hex.match(/../g) as string[]).join(" "), ...base64];
}

/** A pass for machines as the edge in front of a hosted relay gives one, invented. */
export function machinePass() {
  const id = `${randomBytes(16).toString("hex")}.access`;
  return { id, secret: randomBytes(32).toString("hex") };
}

/** The key file, with the relay it was given for where that is said. */
export function putKey(home: string, key: string, address?: string): void {
  const lines = address === undefined ? key : `${key}\n${address}`;
  writeFileSync(join(home, "watch-key"), `${lines}\n`, { mode: 0o600 });
}

/** `serve` on a free port, taking another where something else got there first. */
async function serve(home: string) {
  for (let tries = 1; ; tries++) {
    const port = await freePort();
    try {
      return { port, served: await startServe(home, port, () => new Date()) };
    } catch (error) {
      if (tries === 3 || !(error as Error).message.includes("already in use")) throw error;
    }
  }
}

/** `serve` in a temporary home, as `taskville start` runs it. */
export async function testEngine() {
  const dir = tempDir("tv-watch-");
  const home = join(dir.path, "home");
  let { port, served } = await serve(home);
  const url = () => served.url;
  const read = (file: string) => readFileSync(join(home, file), "utf8").trim();

  async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${url()}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${read("token")}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
    return (await response.json()) as T;
  }

  return {
    home,
    /** The port it listens on now. */
    get port() {
      return port;
    },
    url,
    api,
    output: () => served.output() + served.errors(),
    /** Registers a project with an invented root of its own. */
    async project(id: string, name: string): Promise<string> {
      const root = join(dir.path, "roots", id);
      mkdirSync(root, { recursive: true });
      await api("POST", "/v1/projects", { id, name, roots: [root] });
      return root;
    },
    /** The raw PermissionRequest hook on the bridge route; resolves when the hook gets its answer. */
    permission(payload: Record<string, unknown>): Promise<Response> {
      return fetch(`${url()}/v1/bridge/claude-code/permission`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${read("bridge-token")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    },
    /** Pairs as a browser window does and returns the session. */
    async pair(): Promise<string> {
      const code = /#pair=([^&\s]+)/.exec(served.output())?.[1] ?? "";
      const response = await fetch(`${url()}/v1/pairing`, {
        method: "POST",
        headers: { Origin: url(), "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const { session } = (await response.json()) as { session?: string };
      // Without one, a test that pairs would quietly test the CLI token again.
      if (session === undefined) throw new Error(`pairing failed: ${response.status}`);
      return session;
    },
    stop: async () => {
      await served.stop();
    },
    /** The same home again: a new process to everyone who was connected, at a new address. */
    async restart(): Promise<void> {
      ({ port, served } = await serve(home));
    },
    async remove(): Promise<void> {
      await served.stop();
      dir.remove();
    },
  };
}
export type TestEngine = Awaited<ReturnType<typeof testEngine>>;

export const permissionHook = (cwd: string, more: Record<string, unknown> = {}) => ({
  session_id: "c0ffee00-0000-4000-8000-000000000001",
  transcript_path: "/synthetic/transcripts/one.jsonl",
  cwd,
  prompt_id: "prompt-one",
  permission_mode: "default",
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "touch synthetic-marker.txt", description: "Make a marker" },
  permission_suggestions: [],
  ...more,
});

export interface Received {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
  at: number;
}

export interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

async function listen(server: Server, port: number, host: string): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
}

const shut = async (server: Server): Promise<void> => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
};

/** A relay that keeps what it is sent. `answer` decides each reply; without one, 204. */
export async function testRelay(options: { port?: number; host?: "127.0.0.1" | "::1" } = {}) {
  const host = options.host ?? "127.0.0.1";
  const received: Received[] = [];
  let answer: (request: Received) => Reply | undefined = () => ({ status: 204 });
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const entry: Received = {
        method: req.method ?? "",
        path: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
        at: performance.now(),
      };
      received.push(entry);
      const reply = answer(entry);
      // No reply at all: the publisher must give up on its own.
      if (reply !== undefined) res.writeHead(reply.status, reply.headers).end(reply.body);
    });
  });
  const port = await listen(server, options.port ?? 0, host);
  return {
    port,
    url: `http://${host === "::1" ? "[::1]" : host}:${port}`,
    received,
    states: () => received.filter((entry) => entry.method === "PUT").map((entry) => entry.body),
    reply(with_: typeof answer): void {
      answer = with_;
    },
    close: () => shut(server),
  };
}
export type TestRelay = Awaited<ReturnType<typeof testRelay>>;

/**
 * Stands between the publisher and the engine, by taking the engine's place in `engine.json`. It
 * can change what the publisher asks: a paired session instead of the CLI token, and no
 * `observer=true`. Together those make a window that can answer, which the publisher must never be.
 */
export interface Change {
  session?: string;
  dropObserver?: boolean;
  /** Answers in the engine's place where it returns a reply, and never where it says "never". */
  answer?: ((path: string) => Reply | "never" | undefined) | undefined;
  /** The status `/health` is answered with, over the engine's own body. */
  healthStatus?: number;
}

export async function between(engine: TestEngine, change: Change = {}) {
  const asked: { method: string; path: string; headers: IncomingHttpHeaders }[] = [];
  /** Answers the publisher still holds on to, of which the stream stays open. */
  const held = new Set<ServerResponse>();
  // It proves itself as the engine whose place it takes; what it notes is what came after.
  const server = createServer(
    proving((req, res) => {
      asked.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers });
      held.add(res);
      const instead = change.answer?.(req.url ?? "");
      if (instead === "never") return;
      if (instead !== undefined) {
        res.writeHead(instead.status, instead.headers).end(instead.body);
        return;
      }
      const headers: Record<string, string> = {
        ...(req.headers as Record<string, string>),
        host: `127.0.0.1:${engine.port}`,
      };
      if (change.session !== undefined) {
        delete headers.authorization;
        headers["x-taskville-session"] = change.session;
      }
      const path = change.dropObserver ? (req.url ?? "").replace("&observer=true", "") : req.url;
      const forward = request(
        { host: "127.0.0.1", port: engine.port, method: req.method, path, headers },
        (incoming) => {
          const forced = req.url === "/health" ? change.healthStatus : undefined;
          res.writeHead(forced ?? incoming.statusCode ?? 502, incoming.headers);
          res.flushHeaders();
          incoming.pipe(res);
        },
      );
      forward.on("error", () => res.destroy());
      res.on("close", () => {
        held.delete(res);
        forward.destroy();
      });
      forward.end();
    }),
  );
  const port = await listen(server, 0, "127.0.0.1");
  recordEngine(engine.home, `http://127.0.0.1:${port}`);
  return {
    asked,
    url: `http://127.0.0.1:${port}`,
    open: () => held.size,
    /** Changed by the test while the publisher runs. */
    change,
    /** Cuts the city streams, as an engine that ends does. */
    drop(): void {
      for (const res of held) if (res.req.url?.startsWith("/v1/attention/")) res.destroy();
    },
    close: () => shut(server),
  };
}

/** `/health` as an engine from before M12.05 gives it: nothing about sharing. */
export const olderHealth = (path: string): Reply | undefined =>
  path === "/health" ? { status: 200, body: '{"status":"ok","db":"ok"}' } : undefined;

const everyday = loadMoment("everyday");
/** The Everyday fixture's events of one project, the scripted engine's log. */
export const eventsOf = (id: string) =>
  everyday.events.map((event) => event.stored).filter((event) => event.projectId === id);

/**
 * An engine that says what the test tells it to: events can go missing, streams can drop, and a
 * snapshot can be slow, never come, or hold no state.
 */
export async function scriptedEngine(heads: Record<string, number>) {
  const script = {
    heads: { ...heads },
    builtin: new Set<string>(),
    version: REDUCER_VERSION,
    /** Snapshots are not answered until `release`: those of these projects, or every one. */
    hold: false as boolean | Set<string>,
    /** How long each snapshot takes. */
    delayMs: 0,
    /** Snapshots carry `null` in place of a state. */
    nullState: false,
    asked: [] as string[],
  };
  const held: (() => void)[] = [];
  const streams = new Set<ServerResponse>();
  const frame = (res: ServerResponse, event: string, data: unknown) =>
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const server = createServer(
    proving((req, res) => {
      const path = req.url ?? "";
      script.asked.push(path);
      if (path.startsWith("/v1/attention/events")) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const projects = Object.entries(script.heads).map(([id, head]) => ({
          id,
          name: id,
          builtin: script.builtin.has(id),
          head,
        }));
        frame(res, "registry", { projects, computedAt: "2026-01-15T12:00:00.000Z" });
        streams.add(res);
        res.on("close", () => streams.delete(res));
        return;
      }
      const id = /^\/v1\/projects\/([a-z-]+)\/snapshot$/.exec(path)?.[1] ?? "";
      const answer = () => {
        const head = script.heads[id] ?? 0;
        const state = {
          ...replay(id, eventsOf(id).slice(0, head)),
          reducerVersion: script.version,
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            projectId: id,
            cursor: head,
            reducerVersion: script.version,
            stateHash: "x",
            state: script.nullState ? null : state,
            attention: [],
            computedAt: "2026-01-15T12:00:00.000Z",
          }),
        );
      };
      if (script.hold === true || (script.hold !== false && script.hold.has(id))) held.push(answer);
      else if (script.delayMs > 0) setTimeout(answer, script.delayMs);
      else answer();
    }),
  );
  const port = await listen(server, 0, "127.0.0.1");
  return {
    script,
    url: `http://127.0.0.1:${port}`,
    streams: () => streams.size,
    /** How many city streams were opened. */
    opened: () => script.asked.filter((path) => path.startsWith("/v1/attention/")).length,
    snapshots: () => script.asked.filter((path) => path.endsWith("/snapshot")),
    /** Answers the held snapshots and holds no more. */
    release(): void {
      script.hold = false;
      for (const answer of held.splice(0)) answer();
    },
    send(event: string, data: unknown): void {
      for (const res of streams) frame(res, event, data);
    },
    event(projectId: string, sequence: number, more: Partial<StoredEnvelope> = {}): void {
      script.heads[projectId] = Math.max(script.heads[projectId] ?? 0, sequence);
      this.send("event", { ...eventsOf(projectId)[sequence - 1], ...more });
    },
    drop(): void {
      for (const res of streams) res.destroy();
    },
    close: () => shut(server),
  };
}
export type ScriptedEngine = Awaited<ReturnType<typeof scriptedEngine>>;
