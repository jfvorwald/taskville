// A throwaway engine, a little relay and a proxy between the publisher and the engine, for the
// publisher's tests (M12.03). Everything is invented and lives in a temporary home.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import { join } from "node:path";
import { freePort, startServe, tempDir } from "../helpers.ts";

export const rigKey = (): string => `tvw_${randomBytes(32).toString("base64url")}`;

export function putKey(home: string, key: string): void {
  writeFileSync(join(home, "watch-key"), `${key}\n`, { mode: 0o600 });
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
  const dir = tempDir("taskville-watch-");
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
export async function between(
  engine: TestEngine,
  change: { session?: string; dropObserver?: boolean } = {},
) {
  const asked: { method: string; path: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((req, res) => {
    asked.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers });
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
        res.writeHead(incoming.statusCode ?? 502, incoming.headers);
        res.flushHeaders();
        incoming.pipe(res);
      },
    );
    forward.on("error", () => res.destroy());
    res.on("close", () => forward.destroy());
    forward.end();
  });
  const port = await listen(server, 0, "127.0.0.1");
  writeFileSync(
    join(engine.home, "engine.json"),
    JSON.stringify({ url: `http://127.0.0.1:${port}`, pid: process.pid }),
  );
  return { asked, close: () => shut(server) };
}
