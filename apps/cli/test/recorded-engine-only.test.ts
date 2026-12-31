// M13.10 (#738, decision #612): every command sends its token only to the live engine recorded in
// the Taskville home, and only after that engine has proven that it holds the record's key. It goes
// straight to 127.0.0.1, past any proxy, and follows no redirect. One table of commands, and at
// each address a listener that keeps what it is sent. Everything is invented.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  createServer,
  type IncomingHttpHeaders,
  type RequestListener,
  type Server,
} from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EngineClient } from "../src/client.ts";
import { run } from "../src/main.ts";
import { liveEngine } from "../src/runtime-info.ts";
import { followEngine } from "../src/watch/reader.ts";
import { cli, freePort, proving, recordEngine, startServe, tempDir } from "./helpers.ts";
import { putKey, rigKey, testRelay } from "./watch/helpers.ts";

const TOKEN = "t".repeat(43);
const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

// A short name: a long one that ends in random letters looks like a secret in a project root (#754).
const files = tempDir("tv-rec-");
const repository = join(files.path, "repository");
const events = join(files.path, "events.jsonl");
beforeAll(() => {
  execFileSync("git", ["init", "-q", repository]);
  execFileSync("git", [
    "-C",
    repository,
    "-c",
    "user.name=Invented",
    "-c",
    "user.email=invented@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "invented",
  ]);
  writeFileSync(
    events,
    `${JSON.stringify({
      schemaVersion: 1,
      projectId: "unsorted",
      sourceId: "adapter:generic",
      sourceEventId: "invented-1",
      occurredAt: "2026-10-30T09:00:04Z",
      type: "agent.connected",
      agentId: "agent-a",
      payload: {},
      provenance: "live",
    })}\n`,
  );
});
afterAll(() => files.remove());

let added = 0;
/** Every command that reads the token, as it is typed. */
const COMMANDS: [name: string, args: () => string[]][] = [
  // A new name each time: a real engine takes a project once.
  ["project add", () => ["project", "add", "--name", `Invented ${++added}`, "--root", repository]],
  ["project list", () => ["project", "list"]],
  ["status", () => ["status", "--project", "unsorted"]],
  ["events ingest", () => ["events", "ingest", "--file", events]],
  ["events follow", () => ["events", "follow", "--project", "unsorted"]],
  ["events follow --all", () => ["events", "follow", "--all"]],
  ["requests", () => ["requests"]],
  ["requests of a project", () => ["requests", "--project", "unsorted"]],
  ["import git", () => ["import", "git", "--project", "repo", "--root", repository]],
  ["import transcripts", () => ["import", "transcripts"]],
  ["unpair", () => ["unpair"]],
  ["init", () => ["init", "--yes", "--no-hooks"]],
  ["demo start", () => ["demo", "start", "--duration", "1m", "--speed", "600"]],
  ["doctor", () => ["doctor"]],
  ["watch on", () => ["watch", "on"]],
  ["watch name", () => ["watch", "name"]],
];
/** `watch` goes to the recorded engine alone, and takes no address. */
const takesUrl = (name: string) => !name.startsWith("watch");

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

interface Seen {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A program on a port that keeps what it is sent. */
async function listener(answer: RequestListener = (_, response) => response.end("{}"), port = 0) {
  const seen: Seen[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      seen.push({
        method: request.method ?? "",
        path: request.url ?? "",
        headers: request.headers,
        body,
      });
      answer(request, response);
    });
  });
  // A proxy is asked to tunnel rather than for a path: kept as well.
  server.on("connect", (request, socket) => {
    seen.push({ method: "CONNECT", path: request.url ?? "", headers: request.headers, body: "" });
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const close = () => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  const address = server.address();
  const bound = typeof address === "object" && address !== null ? address.port : 0;
  return { port: bound, url: `http://127.0.0.1:${bound}`, seen, server, close };
}

/** Nothing that was asked carried the token, or anything else of what was to be sent. */
function expectNothingSent(seen: Seen[]): void {
  for (const request of seen) {
    expect(request.headers.authorization, `${request.method} ${request.path}`).toBeUndefined();
    expect(request.body, `${request.method} ${request.path}`).toBe("");
    expect(JSON.stringify(request)).not.toContain(TOKEN);
  }
}

/** A home with the token, and no record. */
function home(): string {
  const dir = tempDir("tv-recorded-");
  cleanups.push(dir.remove);
  writeFileSync(join(dir.path, "token"), `${TOKEN}\n`, { mode: 0o600 });
  return dir.path;
}

/** Runs one command of the table. One that would go on forever is stopped. */
function command(args: string[], at: string, url?: string, env: Record<string, string> = {}) {
  return cli([...args, "--home", at, ...(url === undefined ? [] : ["--url", url])], {
    cwd: repository,
    env: { HOME: at, ...env },
    // `watch on` asks again and again for 15 s before it gives up: a few questions are enough.
    signal: AbortSignal.timeout(args[0] === "watch" ? 3_000 : 15_000),
    // `doctor` otherwise looks at this computer.
    doctor: { nodeVersion: "26.15.1", webClientBuilt: () => true, onPath: () => true },
  });
}

/** Exit 3 and why, or for `doctor` a failed engine check: its exit code stays. */
function expectRefused(name: string, result: Awaited<ReturnType<typeof cli>>, why: RegExp): void {
  if (name === "doctor") {
    expect(result.code).toBe(1);
    expect(result.stdout).toMatch(/fail engine: /);
    return;
  }
  if (name === "watch on") {
    expect(result.code).not.toBe(0);
    return;
  }
  expect(result.stderr).toMatch(why);
  expect(result.code).toBe(3);
}

/** What was said of the engine: the whole of stderr, or `doctor`'s line and its fix. */
const ofEngine = (name: string, result: Awaited<ReturnType<typeof cli>>): string =>
  name === "doctor" ? (/fail engine: .*\n.*fix: .*/.exec(result.stdout)?.[0] ?? "") : result.stderr;

/**
 * A record that nothing can be proven by. Its engine may be an older one; it is ended only if the
 * number is still its own.
 */
const UNUSABLE =
  /holds no usable proof.*may be from an older Taskville.*if process \d+ is Taskville's engine, end it.*`taskville start`/s;

/** A process that has ended. */
const goneProcess = (): number => spawnSync(process.execPath, ["-e", ""]).pid as number;

/** What a program answers that would pass for Taskville, without its record's key. */
const posing: RequestListener = (_, response) => {
  response
    .writeHead(401, { "Content-Type": "application/json", "Taskville-Proof": "p".repeat(43) })
    .end('{"error":{"code":"unauthorized","message":"Credentials required"}}');
};

describe.each(COMMANDS)("`taskville %s` sends nothing", (name, args) => {
  it.skipIf(!takesUrl(name))("to a program that took the port of a stopped engine", async () => {
    const squatter = await listener();
    // A clean stop removes the record; the address is still the one the command is given.
    const result = await command(args(), home(), squatter.url);
    expectRefused(name, result, /No running engine is recorded/);
    expect(squatter.seen).toEqual([]);
  });

  it("where the record is left by a process that is gone", async () => {
    const squatter = await listener();
    const at = home();
    recordEngine(at, squatter.url, { pid: goneProcess() });
    const result = await command(args(), at, takesUrl(name) ? squatter.url : undefined);
    expect(squatter.seen).toEqual([]);
    expect(result.code).not.toBe(0);
  }, 20_000);

  it("where another program has the recorded number and port", async () => {
    const squatter = await listener(posing);
    const at = home();
    recordEngine(at, squatter.url);
    const result = await command(args(), at);
    expectRefused(name, result, /nreachable/);
    expectNothingSent(squatter.seen);
    // An engine that is only starting, or gone for a moment, is asked again.
    if (name === "watch on") expect(squatter.seen.length).toBeGreaterThan(1);
  }, 20_000);

  it("on where the proof's question is redirected", async () => {
    const target = await listener();
    const redirects = await listener((_, response) => {
      response.writeHead(307, { Location: `${target.url}/health` }).end();
    });
    const at = home();
    recordEngine(at, redirects.url);
    const result = await command(args(), at);
    expectRefused(name, result, /nreachable/);
    expect(target.seen).toEqual([]);
    expectNothingSent(redirects.seen);
  }, 20_000);

  it("on where the engine redirects", async () => {
    const target = await listener();
    const engine = await listener(
      proving((request, response) => {
        response.writeHead(307, { Location: `${target.url}${request.url}` }).end();
      }),
    );
    const at = home();
    recordEngine(at, engine.url);
    const result = await command(args(), at);
    expect(result.code).not.toBe(0);
    expect(target.seen).toEqual([]);
  }, 20_000);

  it.skipIf(!takesUrl(name))("to another loopback port than the recorded one", async () => {
    const engine = await listener(proving((_, response) => response.end("{}")));
    const other = await listener(proving((_, response) => response.end("{}")));
    const at = home();
    recordEngine(at, engine.url);
    const result = await command(args(), at, other.url);
    // The sentence names the address that is recorded.
    expectRefused(name, result, new RegExp(`at ${engine.url}`));
    // `start` would only say that it runs: what helps is said instead.
    const said = ofEngine(name, result);
    expect(said).toContain("leave out `--url`");
    expect(said).not.toContain("taskville start");
    if (name === "doctor") expect(said).toContain("fix: leave out --url");
    expect(other.seen).toEqual([]);
    expect(engine.seen).toEqual([]);
  });

  it("to an engine whose record has no key", async () => {
    const older = await listener(posing);
    const at = home();
    recordEngine(at, older.url, { proof: undefined });
    const result = await command(args(), at);
    expectRefused(name, result, UNUSABLE);
    // Said at once: nothing that is asked again would change it.
    if (name === "watch on") {
      expect(result.stderr).toMatch(UNUSABLE);
      expect(result.code).toBe(3);
    }
    expect(older.seen).toEqual([]);
  });

  it("to whoever answers next, where the proof's connection ends before the request", async () => {
    // It proves itself and hangs up: what follows would be a new connection, to anybody.
    const engine = await listener(proving((_, response) => response.end("{}")));
    engine.server.prependListener("request", (_, response) => {
      response.shouldKeepAlive = false;
    });
    const at = home();
    recordEngine(at, engine.url);
    const result = await command(args(), at);
    expect(result.code).not.toBe(0);
    expectNothingSent(engine.seen);
  }, 20_000);
});

/** A home with no record and no token. */
function bare(): string {
  const dir = tempDir("tv-recorded-");
  cleanups.push(dir.remove);
  return dir.path;
}

it.each(COMMANDS)(
  "`taskville %s` says why nothing was sent, though the home has no token either",
  async (name, args) => {
    const older = await listener(posing);
    const at = bare();
    recordEngine(at, older.url, { proof: undefined });
    const result = await command(args(), at);
    expect(ofEngine(name, result)).toMatch(UNUSABLE);
    expect(result.code).toBe(name === "doctor" ? 1 : 3);
    expect(older.seen).toEqual([]);
  },
);

it.each(COMMANDS.filter(([name]) => name === "project list" || name === "doctor"))(
  "`taskville %s` does not say of a record with a malformed proof that its engine is older",
  async (name, args) => {
    const engine = await listener(posing);
    const at = home();
    recordEngine(at, engine.url, { proof: "short" });
    const said = ofEngine(name, await command(args(), at));
    expect(said).toMatch(UNUSABLE);
    expect(said).not.toContain("was started by");
    expect(engine.seen).toEqual([]);
  },
);

it.each(COMMANDS.filter(([name]) => ["project list", "watch name", "watch on"].includes(name)))(
  "`taskville %s` exits 5 where the recorded engine proves itself and the home has no token",
  async (_name, args) => {
    const engine = await listener(proving((_, response) => response.end("{}")));
    const at = bare();
    recordEngine(at, engine.url);
    // `watch on` is given 3 s here: asking the engine again would not bring the file back.
    const result = await command(args(), at);
    expect(result.stderr).toContain("No token at");
    expect(result.code).toBe(5);
    expectNothingSent(engine.seen);
  },
);

it.each(COMMANDS.filter(([name]) => name === "project list" || name === "doctor"))(
  "`taskville %s` says to unset TASKVILLE_URL where that named another address",
  async (name, args) => {
    const engine = await listener(proving((_, response) => response.end("{}")));
    const other = await listener(proving((_, response) => response.end("{}")));
    const at = home();
    recordEngine(at, engine.url);
    const result = await command(args(), at, undefined, { TASKVILLE_URL: other.url });
    const said = ofEngine(name, result);
    expect(said).toContain("unset `TASKVILLE_URL`");
    expect(said).not.toContain("taskville start");
    if (name === "doctor") expect(said).toContain("fix: unset TASKVILLE_URL");
    expect([...engine.seen, ...other.seen]).toEqual([]);
  },
);

describe("a connection that nobody needs is closed", () => {
  /** A listener that never closes a connection itself. */
  async function patient(answer: RequestListener) {
    const it = await listener(answer);
    it.server.keepAliveTimeout = 60_000;
    const open = () =>
      new Promise<number>((resolve) => it.server.getConnections((_, count) => resolve(count)));
    const closed = (timeout = 1_000) =>
      vi.waitFor(async () => expect(await open()).toBe(0), { timeout });
    return { ...it, open, closed };
  }

  /** A home whose record names `url`. */
  function recorded(url: string, record: Parameters<typeof recordEngine>[2] = {}): string {
    const at = home();
    recordEngine(at, url, record);
    return at;
  }

  const empty: RequestListener = proving((_, response) => response.end("{}"));

  it("by the client, after each proof that is wrong", async () => {
    const wrong = await patient(posing);
    const client = new EngineClient({ url: wrong.url, home: recorded(wrong.url) });
    for (let asked = 0; asked < 5; asked++) {
      await expect(client.json("GET", "/v1/projects")).rejects.toThrow(/nreachable/);
    }
    expect(wrong.seen).toHaveLength(5);
    await wrong.closed();
  });

  it("by the follower of `watch`, after each proof that is wrong", async () => {
    const wrong = await patient(posing);
    const stop = new AbortController();
    cleanups.push(() => stop.abort());
    followEngine({
      home: recorded(wrong.url),
      signal: stop.signal,
      changed: () => {},
      problem: () => {},
    });
    await vi.waitFor(() => expect(wrong.seen.length).toBeGreaterThanOrEqual(3), {
      timeout: 15_000,
    });
    await wrong.closed();
  }, 20_000);

  it.each([
    ["a proof that is wrong", posing, {}],
    ["a proof that is right", empty, {}],
    ["the one question to an engine without a key", posing, { proof: undefined }],
  ])("by `liveEngine`, after %s", async (_name, answer, record) => {
    const engine = await patient(answer);
    const at = recorded(engine.url, record);
    for (let asked = 0; asked < 3; asked++) await liveEngine(at);
    expect(engine.seen).toHaveLength(3);
    await engine.closed();
  });

  it("by the client, where the token is not there to send", async () => {
    const engine = await patient(empty);
    const at = bare();
    recordEngine(at, engine.url);
    const client = new EngineClient({ url: engine.url, home: at });
    await expect(client.json("GET", "/v1/projects")).rejects.toThrow(/No token/);
    await engine.closed();
  });

  it("by the client, once it has kept a proven one and asked for nothing more", async () => {
    const engine = await patient(empty);
    const client = new EngineClient({ url: engine.url, home: recorded(engine.url) });
    await client.json("GET", "/v1/projects");
    await engine.closed(4_000);
  });
});

describe("a command that sends several requests", () => {
  /** A scripted engine with one project, whose import ends at once. */
  const scripted = (paths: string[]): RequestListener =>
    proving((request, response) => {
      paths.push(`${request.method} ${request.url}`);
      const body =
        request.url === "/v1/projects"
          ? { projects: [{ id: "one", name: "One", roots: [repository], head: 0 }] }
          : request.method === "POST"
            ? { importId: "imp-1", archiveId: "imp-1", status: "running" }
            : {
                status: paths.length < 8 ? "running" : "done",
                counts: { read: 1, imported: 1, skipped: 0, malformed: 0 },
              };
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    });

  it("asks for one proof, and sends everything over that connection", async () => {
    const paths: string[] = [];
    const engine = await listener(scripted(paths));
    const at = home();
    recordEngine(at, engine.url);
    let connections = 0;
    engine.server.on("connection", () => connections++);
    const result = await cli(["import", "git", "--home", at], {
      cwd: repository,
      // Over the proof's 2 s in all: its time limit does not stay on the connection.
      importPollMs: 500,
    });
    expect(result.code).toBe(0);
    expect(paths.length).toBeGreaterThan(5);
    expect(engine.seen.filter((s) => s.path === "/health")).toHaveLength(1);
    expect(connections).toBe(1);
  });

  it("asks for a new proof where the engine closed the kept connection, and goes on", async () => {
    const paths: string[] = [];
    const answer = scripted(paths);
    const engine = await listener((request, response) => {
      // The proof's answer leaves the connection open; every other one closes it.
      response.shouldKeepAlive = request.headers["taskville-challenge"] !== undefined;
      answer(request, response);
    });
    const at = home();
    recordEngine(at, engine.url);
    const result = await cli(["import", "git", "--home", at], {
      cwd: repository,
      importPollMs: 1,
    });
    expect(result.code).toBe(0);
    const proofs = engine.seen.filter((s) => s.path === "/health");
    expect(proofs).toHaveLength(paths.length);
  });

  it("sends nothing more once the engine has ended and another has its port", async () => {
    let ended = false;
    const list = proving((_, response) => {
      // Answers the list of projects, and ends; its record stays, as after a crash.
      ended = true;
      response.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      const projects = [{ id: "one", name: "One", roots: [repository], head: 0 }];
      response.end(JSON.stringify({ projects }));
    });
    // What the next connection finds at the port is another program.
    const port = await listener((request, response) => (ended ? posing : list)(request, response));
    const at = home();
    recordEngine(at, port.url);
    const result = await cli(["import", "git", "--home", at], {
      cwd: repository,
      importPollMs: 1,
    });
    expect(result.code).toBe(3);
    const after = port.seen.slice(port.seen.findIndex((s) => s.path === "/v1/projects") + 1);
    expectNothingSent(after);
  });
});

describe("with a real engine", () => {
  const dir = tempDir("tv-real-");
  const at = join(dir.path, "home");
  let serve: Awaited<ReturnType<typeof startServe>>;
  beforeAll(async () => {
    mkdirSync(at, { mode: 0o700 });
    serve = await startServe(at, await freePort(), () => new Date("2026-10-30T09:05:00Z"));
    const repo = await cli([
      "project",
      "add",
      "--name",
      "Repo",
      "--home",
      at,
      "--root",
      repository,
    ]);
    expect(repo).toMatchObject({ code: 0, stderr: "" });
  });
  afterAll(async () => {
    await serve.stop();
    dir.remove();
  });

  /** A command that goes on until it is stopped, and what of its output says that it is there. */
  const GOES_ON: Record<string, RegExp> = {
    "events follow": /Following unsorted/,
    "events follow --all": /Following \d+ projects/,
  };
  /** What a command ends with where it reached the engine. */
  const ENDS: Record<string, number> = {
    // Its other checks fail here: no hooks, and this folder is no project.
    doctor: 1,
    // Not a terminal: it shows what it would send, which it has read, and asks nobody.
    "watch on": 1,
    // No root of a project holds the folder.
    "import transcripts": 1,
  };
  const SAYS: Record<string, RegExp> = {
    doctor: /ok engine: /,
    "watch on": /not a terminal/,
    "import transcripts": /No project root contains/,
  };

  it.each(COMMANDS)(
    "`taskville %s` reaches it",
    async (name, args) => {
      let out = "";
      const stop = new AbortController();
      const say = (text: string) => {
        out += text;
        if (GOES_ON[name]?.test(out)) setTimeout(() => stop.abort(), 100);
      };
      const code = await run([...args(), "--home", at], {
        stdout: say,
        stderr: say,
        env: { HOME: dir.path },
        cwd: name === "import transcripts" ? files.path : repository,
        signal: stop.signal,
        doctor: { nodeVersion: "26.15.1", webClientBuilt: () => true, onPath: () => true },
      });
      expect({ code, out }).toMatchObject({ code: ENDS[name] ?? 0 });
      if (SAYS[name] !== undefined) expect(out).toMatch(SAYS[name]);
      expect(out).not.toMatch(/unreachable|no running engine/i);
    },
    30_000,
  );

  /** The command in a process of its own, as a person's is, told to use a proxy. */
  async function behindProxy(name: string, args: string[], proxy: string, more = "") {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: dir.path,
      USERPROFILE: dir.path,
      NODE_USE_ENV_PROXY: "1",
      HTTP_PROXY: proxy,
      http_proxy: proxy,
      NO_PROXY: "",
      no_proxy: "",
    };
    delete env.TASKVILLE_URL;
    delete env.CLAUDE_CONFIG_DIR;
    const child = spawn(process.execPath, [MAIN, ...args, "--home", at], {
      cwd: name === "import transcripts" ? files.path : repository,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const goesOn = more === "" ? GOES_ON[name] : new RegExp(more);
    const say = (chunk: Buffer) => {
      out += chunk;
      // Ended as hard as Windows ends any process: the exit code then says nothing.
      if (goesOn?.test(out)) child.kill("SIGKILL");
    };
    child.stdout.on("data", say);
    child.stderr.on("data", say);
    const limit = setTimeout(() => child.kill("SIGKILL"), 20_000);
    const code = await new Promise<number | null>((done) => child.on("close", done));
    clearTimeout(limit);
    return { code, out, wentOn: goesOn?.test(out) === true };
  }

  it.each(COMMANDS)(
    "`taskville %s` passes a proxy of the environment by",
    async (name, args) => {
      const proxy = await listener((_, response) => response.writeHead(502).end());
      const result = await behindProxy(name, args(), proxy.url);
      expect(proxy.seen, result.out).toEqual([]);
      if (GOES_ON[name] !== undefined) expect(result.wentOn, result.out).toBe(true);
      else expect(result.code, result.out).toBe(ENDS[name] ?? 0);
    },
    30_000,
  );

  it("`taskville serve` passes it by as it looks for a running engine", async () => {
    const proxy = await listener((_, response) => response.writeHead(502).end());
    const port = String(await freePort());
    const result = await behindProxy("serve", ["serve", "--headless", "--port", port], proxy.url);
    expect(proxy.seen, result.out).toEqual([]);
    expect(result.out).toContain(serve.url);
    expect(result.code).toBe(0);
  }, 30_000);

  it("`taskville watch on --yes` passes it by for all it asks while it shares", async () => {
    const relay = await testRelay();
    cleanups.push(relay.close);
    putKey(at, rigKey(), relay.url);
    const proxy = await listener((_, response) => response.writeHead(502).end());
    const args = ["watch", "on", "--yes", "--relay", relay.url];
    const result = await behindProxy("watch on", args, proxy.url, "Sharing is on since");
    expect(proxy.seen, result.out).toEqual([]);
    expect(result.wentOn, result.out).toBe(true);
  }, 30_000);
});
