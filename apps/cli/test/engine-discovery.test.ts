// M7.09: the CLI finds the running engine from <home>/engine.json (written by M7.08) and
// `taskville demo` works with no flags. Seam: `Io.isAlive?: (pid: number) => boolean` decides
// whether engine.json's pid is alive; tests inject it so nothing depends on real processes.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_URL } from "../src/client.ts";
import { discoverUrl, type Io } from "../src/context.ts";
import { cli, freePorts, proving, RECORD_KEY, recordEngine, tempDir } from "./helpers.ts";

/** A fault of the disk, for the one call a test names: the record is read from an open file. */
const disk = vi.hoisted(() => ({ fails: undefined as "lstat" | "read" | undefined }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const fault = (call: typeof disk.fails) => {
    if (disk.fails === call) throw Object.assign(new Error("EIO"), { code: "EIO" });
  };
  const call = (real: unknown, args: unknown[]) =>
    (real as (...all: unknown[]) => unknown)(...args);
  return {
    ...fs,
    lstatSync: (...args: unknown[]) => {
      fault("lstat");
      return call(fs.lstatSync, args);
    },
    readFileSync: (...args: unknown[]) => {
      if (typeof args[0] === "number") fault("read");
      return call(fs.readFileSync, args);
    },
  };
});

const homes: { remove: () => void }[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) home.remove();
});

function homeWith(engine?: unknown | string): string {
  const dir = tempDir("taskville-discovery-");
  homes.push(dir);
  mkdirSync(dir.path, { recursive: true });
  writeFileSync(join(dir.path, "token"), "test-token\n", { mode: 0o600 });
  if (engine !== undefined) {
    const text = typeof engine === "string" ? engine : JSON.stringify(engine);
    writeFileSync(join(dir.path, "engine.json"), text, { mode: 0o600 });
  }
  return dir.path;
}

const record = (url: string, pid = 4242) => ({
  url,
  pid,
  startedAt: "2026-11-04T10:00:00.000Z",
  proof: RECORD_KEY,
});
const alive = (pid: number) => pid === 4242;
const dead = () => false;

/** Runs `project list` (any engine command works) and returns what it said. */
async function listAt(
  home: string,
  opts: {
    args?: string[];
    env?: Record<string, string>;
    isAlive?: (pid: number) => boolean;
  } = {},
) {
  return cli(["project", "list", "--home", home, ...(opts.args ?? [])], {
    cwd: home,
    env: opts.env ?? {},
    isAlive: opts.isAlive ?? alive,
  } as Parameters<typeof cli>[1]);
}

/** The pure resolver under test (exported from src/context.ts). */
function resolve(home: string, isAlive?: (pid: number) => boolean): string | undefined {
  const io: Io = {
    stdout: () => {},
    stderr: () => {},
    env: {},
    cwd: home,
    ...(isAlive === undefined ? {} : { isAlive }),
  };
  return discoverUrl(io, home);
}

describe("URL resolution (M7.09)", () => {
  it("uses --url before everything else", async () => {
    const [a, b, c] = await freePorts(3);
    const home = homeWith(record(`http://127.0.0.1:${c}`));
    const result = await listAt(home, {
      args: ["--url", `http://127.0.0.1:${a}`],
      env: { TASKVILLE_URL: `http://127.0.0.1:${b}` },
    });
    expect(result.code).toBe(3);
    expect(result.stderr).toContain(`127.0.0.1:${a}`);
  });

  it("uses $TASKVILLE_URL before engine.json", async () => {
    const [b, c] = await freePorts(2);
    const home = homeWith(record(`http://127.0.0.1:${c}`));
    const result = await listAt(home, { env: { TASKVILLE_URL: `http://127.0.0.1:${b}` } });
    expect(result.code).toBe(3);
    expect(result.stderr).toContain(`127.0.0.1:${b}`);
  });

  it.each(["127.0.0.1", "localhost"])("uses engine.json for %s with a live pid", async (host) => {
    const [port] = await freePorts(1);
    const seen: number[] = [];
    const home = homeWith(record(`http://${host}:${port}`));
    const result = await listAt(home, {
      isAlive: (pid) => {
        seen.push(pid);
        return alive(pid);
      },
    });
    expect(result.code).toBe(3);
    // Asked at 127.0.0.1, whichever way the record writes it.
    expect(result.stderr).toContain(`Engine unreachable at http://127.0.0.1:${port}`);
    expect(seen).toContain(4242);
  });

  it("resolves nothing with no engine.json, so the default applies", () => {
    expect(resolve(homeWith(), alive)).toBeUndefined();
    expect(DEFAULT_URL).toBe("http://127.0.0.1:4807");
  });

  it("sends nothing to the default URL where no engine is recorded", async () => {
    // Only meaningful when 4807 is free; otherwise the answer depends on the machine.
    const probe = createTcpServer();
    const free = await new Promise<boolean>((done) => {
      probe.once("error", () => done(false));
      probe.listen(4807, "127.0.0.1", () => probe.close(() => done(true)));
    });
    if (!free) return;
    let asked = 0;
    const server = createServer((_, response) => {
      asked++;
      response.end();
    });
    await new Promise<void>((done) => server.listen(4807, "127.0.0.1", done));
    try {
      const result = await listAt(homeWith());
      expect(result.code).toBe(3);
      expect(result.stderr).toContain("No running engine is recorded");
      expect(asked).toBe(0);
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  });

  it("ignores engine.json when its pid is stale", async () => {
    const [port] = await freePorts(1);
    expect(resolve(homeWith(record(`http://127.0.0.1:${port}`)), dead)).toBeUndefined();
  });

  it("returns the url of a live loopback engine", async () => {
    const [port] = await freePorts(1);
    expect(resolve(homeWith(record(`http://127.0.0.1:${port}`)), alive)).toBe(
      `http://127.0.0.1:${port}`,
    );
  });

  it.each([
    "http://evil.example:4807",
    "http://127.0.0.1.evil.example:4807",
    "http://localhost.evil.example:4807",
    "https://127.0.0.1:4807",
    "http://user:pass@127.0.0.1:4807",
    "http://user@127.0.0.1:4807",
    "http://:pw@127.0.0.1:4807",
    "http://127.0.0.1@evil.example:4807",
    "http://evil.example:4807@127.0.0.1:4807",
    "http://0.0.0.0:4807",
    "http://127.0.0.1",
    "ftp://127.0.0.1:4807",
    "not a url",
    "",
  ])("ignores engine.json with the url %j", (url) => {
    expect(resolve(homeWith(record(url)), () => true)).toBeUndefined();
  });

  it.each([
    ["truncated JSON", '{"url": "http://127.0.0.1:5001", "pid": 42'],
    ["not JSON", "hello"],
    ["an array", "[]"],
    ["null", "null"],
    ["a missing pid", JSON.stringify({ url: "http://127.0.0.1:5001" })],
    ["a string pid", JSON.stringify({ url: "http://127.0.0.1:5001", pid: "4242" })],
    ["a missing url", JSON.stringify({ pid: 4242 })],
    ["a numeric url", JSON.stringify({ url: 5001, pid: 4242 })],
  ])("ignores engine.json that is %s", (_name, text) => {
    expect(resolve(homeWith(text), () => true)).toBeUndefined();
  });

  // The pid must be a positive int32: kill(0) and kill(-1) signal whole process groups.
  it.each([0, -1, 1.5, 2 ** 31, 2 ** 53])(
    "ignores engine.json with pid %s even if 'alive'",
    (pid) => {
      expect(resolve(homeWith(record("http://127.0.0.1:5001", pid)), () => true)).toBeUndefined();
    },
  );

  it("accepts the largest int32 pid", () => {
    expect(resolve(homeWith(record("http://127.0.0.1:5001", 2 ** 31 - 1)), () => true)).toBe(
      "http://127.0.0.1:5001",
    );
  });

  it.each([
    ["a path", "/x"],
    ["a query", "?a=b"],
    ["a fragment", "#f"],
    ["a path, query and fragment", "/x/y?a=b#f"],
  ])("uses the origin only when engine.json has %s", (_name, suffix) => {
    expect(resolve(homeWith(record(`http://127.0.0.1:4807${suffix}`)), alive)).toBe(
      "http://127.0.0.1:4807",
    );
  });

  it("does not send requests under an engine.json path", async () => {
    const [port] = await freePorts(1);
    const home = homeWith(record(`http://127.0.0.1:${port}/x`));
    const result = await listAt(home);
    // `serve` writes no path: such a file is no record of an engine.
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("No running engine is recorded");
    expect(result.stderr).not.toContain(`${port}/x`);
  });
});

describe("real liveness check (M7.09, no injected isAlive)", () => {
  it("treats this very process as alive", async () => {
    const [port] = await freePorts(1);
    const home = homeWith(record(`http://127.0.0.1:${port}`, process.pid));
    expect(resolve(home)).toBe(`http://127.0.0.1:${port}`);
  });

  it("treats a child that has exited as dead", async () => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    const pid = child.pid as number;
    await new Promise((done) => child.once("close", done));
    const [port] = await freePorts(1);
    expect(resolve(homeWith(record(`http://127.0.0.1:${port}`, pid)))).toBeUndefined();
  });

  // pid 1 exists but belongs to root, so kill(1, 0) fails with EPERM: still alive.
  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "treats a live process owned by another user (EPERM) as alive",
    async () => {
      const [port] = await freePorts(1);
      expect(resolve(homeWith(record(`http://127.0.0.1:${port}`, 1)))).toBe(
        `http://127.0.0.1:${port}`,
      );
    },
  );
});

describe("hermetic helper (M7.09)", () => {
  it("never reads the real ~/.taskville when a test names no home", async () => {
    const result = await cli(["project", "list"]);
    expect(result.stderr).toContain("No running engine is recorded in");
    expect(result.stderr).not.toContain(join(homedir(), ".taskville"));
  });
});

describe("unreachable error (M7.09)", () => {
  it("a home with nothing in it says `taskville start`, never `taskville serve`", async () => {
    const empty = tempDir("taskville-notoken-");
    homes.push(empty);
    const result = await cli(["project", "list", "--home", empty.path]);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("taskville start");
    expect(result.stderr).not.toContain("taskville serve");
  });

  it("tells the user to run `taskville start`", async () => {
    const [port] = await freePorts(1);
    const result = await listAt(homeWith(), { args: ["--url", `http://127.0.0.1:${port}`] });
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("nothing was sent");
    expect(result.stderr).toContain("`taskville start`");
  });
});

describe("demo defaults (M7.09)", () => {
  /** An engine stub that records posted batches and says every project is unknown. */
  async function stub() {
    const batches: { events: { projectId: string; sourceId?: string }[] }[] = [];
    const server: Server = createServer(
      proving((req, res) => {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          if (req.method === "POST" && req.url === "/v1/events/batch") {
            batches.push(JSON.parse(body));
          }
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "unknown_project", message: "unknown" } }));
        });
      }),
    );
    const [port] = await freePorts(1);
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    return {
      url: `http://127.0.0.1:${port}`,
      batches,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  const demoArgs = ["--speed", "600", "--duration", "1m"];

  it("bare `taskville demo` runs demo start into unsorted", async () => {
    const engine = await stub();
    try {
      const home = homeWith();
      recordEngine(home, engine.url);
      const controller = new AbortController();
      let out = "";
      const result = await cli(["demo"], {
        cwd: home,
        env: { TASKVILLE_HOME: home, TASKVILLE_URL: engine.url },
        signal: controller.signal,
        stdout: (s) => {
          out += s;
          if (out.includes("Ctrl+C")) setTimeout(() => controller.abort(), 200);
        },
      });
      expect(result.stderr).not.toMatch(/Unknown demo command/);
      expect(out).toMatch(/Demo seed -?\d+ \(calm\) into unsorted at 1x/);
    } finally {
      await engine.close();
    }
  });

  it("`demo` with no subcommand behaves as `demo start`, project unsorted", async () => {
    const engine = await stub();
    try {
      const home = homeWith();
      recordEngine(home, engine.url);
      const result = await cli(["demo", ...demoArgs, "--home", home, "--url", engine.url], {
        cwd: home,
      });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("unsorted");
      expect(result.stdout).toMatch(/Demo seed -?\d+/);
      expect(engine.batches.length).toBeGreaterThan(0);
      expect(engine.batches[0]?.events.every((e) => e.projectId === "unsorted")).toBe(true);
    } finally {
      await engine.close();
    }
  });

  it("`demo start` defaults --project to unsorted", async () => {
    const engine = await stub();
    try {
      const home = homeWith();
      recordEngine(home, engine.url);
      const result = await cli(
        ["demo", "start", "--seed", "3", ...demoArgs, "--home", home, "--url", engine.url],
        { cwd: home },
      );
      expect(result.stderr).toContain("unsorted");
      expect(engine.batches[0]?.events.every((e) => e.projectId === "unsorted")).toBe(true);
    } finally {
      await engine.close();
    }
  });

  it("an explicit --project and --seed still win", async () => {
    const engine = await stub();
    try {
      const home = homeWith();
      recordEngine(home, engine.url);
      const result = await cli(
        [
          "demo",
          "start",
          "--project",
          "other",
          "--seed",
          "7",
          ...demoArgs,
          "--home",
          home,
          "--url",
          engine.url,
        ],
        { cwd: home },
      );
      expect(result.stdout).toContain("Demo seed 7");
      expect(engine.batches[0]?.events.every((e) => e.projectId === "other")).toBe(true);
    } finally {
      await engine.close();
    }
  });

  it("picks a random seed, prints it, and the printed seed reproduces the run", async () => {
    const engine = await stub();
    try {
      const home = homeWith();
      recordEngine(home, engine.url);
      const args = ["--home", home, "--url", engine.url];
      const seeds = new Set<string>();
      for (let i = 0; i < 3; i++) {
        const result = await cli(["demo", "start", ...demoArgs, ...args], { cwd: home });
        const seed = /Demo seed (-?\d+)/.exec(result.stdout)?.[1];
        expect(seed).toBeDefined();
        seeds.add(seed as string);
      }
      expect(seeds.size).toBeGreaterThan(1);

      const [printed] = [...seeds];
      const before = engine.batches.length;
      const again = await cli(
        ["demo", "start", "--seed", printed as string, ...demoArgs, ...args],
        {
          cwd: home,
        },
      );
      expect(again.stdout).toContain(`Demo seed ${printed}`);
      expect(engine.batches[before]?.events[0]?.sourceId).toBe(`demo:${printed}`);
    } finally {
      await engine.close();
    }
  });

  it("the random seed is a whole number that --seed accepts", async () => {
    const engine = await stub();
    try {
      const home = homeWith();
      recordEngine(home, engine.url);
      const result = await cli(["demo", ...demoArgs, "--home", home, "--url", engine.url], {
        cwd: home,
      });
      const seed = Number(/Demo seed (-?\d+)/.exec(result.stdout)?.[1]);
      expect(Number.isSafeInteger(seed)).toBe(true);
    } finally {
      await engine.close();
    }
  });
});

// The record is read before every command, `start` and `serve` among them: by the one safe read,
// which does not wait on what is no file, reads no more than a record is, and takes no address
// from what another account could have written.
describe("how engine.json is read (M13.04)", () => {
  const url = "http://127.0.0.1:5001";
  const posix = process.platform !== "win32";

  it.skipIf(!posix).each([
    ["start", "--no-open"],
    ["serve", "--headless"],
  ])("%s says of a pipe in its place that it is none, and ends", (...command) => {
    const home = homeWith();
    execFileSync("mkfifo", [join(home, "engine.json")]);
    const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
    // A read that waits for the pipe's writer would hold this process too: it gets one of its own.
    const result = spawnSync(process.execPath, [main, ...command, "--home", home, "--port", "1"], {
      encoding: "utf8",
      timeout: 20_000,
      killSignal: "SIGKILL",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not a plain file");
  });

  it("is no record beyond the size of one", () => {
    const home = homeWith({ ...record(url), pad: " ".repeat(70_000) });
    expect(resolve(home, alive)).toBeUndefined();
  });

  it.skipIf(!posix)("is no address where the group can write it", () => {
    const home = homeWith(record(url));
    chmodSync(join(home, "engine.json"), 0o620);
    expect(resolve(home, alive)).toBeUndefined();
    rmSync(join(home, "engine.json"));
  });
});

// Refused is not absent. The default port may be anyone's, and the home's token is not for it: a
// command that sends it says why the record is not read, and sends nothing.
describe.skipIf(process.platform === "win32")("a record that is refused (M13.04)", () => {
  /** A home reached by a link, whose record names a live engine elsewhere. */
  function linked(): string {
    const home = homeWith(record("http://127.0.0.1:5001", process.pid));
    const link = `${home}-link`;
    symlinkSync(home, link);
    homes.push({ remove: () => rmSync(link, { force: true }) });
    return link;
  }

  /** What a listener on `port` was asked while `step` ran; undefined where the port is taken. */
  async function askedOf(port: number, step: () => Promise<void>): Promise<string[] | undefined> {
    const asked: string[] = [];
    const server = createServer((request, response) => {
      asked.push(`${request.method} ${request.url}`);
      response.writeHead(401).end();
    });
    const free = await new Promise<boolean>((done) => {
      server.once("error", () => done(false));
      server.listen(port, "127.0.0.1", () => done(true));
    });
    if (!free) return undefined;
    try {
      await step();
    } finally {
      server.closeAllConnections();
      server.close();
    }
    return asked;
  }

  /** `init` asks for a Git folder before it asks the engine. */
  function repository(): string {
    const dir = tempDir("taskville-repository-");
    homes.push(dir);
    execFileSync("git", ["init", "-q", dir.path]);
    return dir.path;
  }

  const run = (command: string, home: string, more: Partial<Io> = {}) =>
    cli([...command.split(" "), "--home", home], {
      cwd: repository(),
      env: { PATH: process.env.PATH },
      // `events follow` goes on trying: it is not waited for without end.
      signal: AbortSignal.timeout(5000),
      ...more,
    });

  it.each(["project list", "unpair", "init --yes --no-hooks", "events follow --all", "watch name"])(
    "stops `%s` with the reason, and the default port hears nothing",
    async (command) => {
      const home = linked();
      // Another's where it is taken: nothing is run against it.
      const asked = await askedOf(Number(new URL(DEFAULT_URL).port), async () => {
        const result = await run(command, home);
        expect(result.stderr).toContain("is a symlink");
        expect(result.code).toBe(1);
      });
      expect(asked ?? []).toEqual([]);
    },
  );

  it("is the doctor's answer for the engine, and the default port hears nothing", async () => {
    const home = linked();
    const asked = await askedOf(Number(new URL(DEFAULT_URL).port), async () => {
      const result = await run("doctor", home);
      expect(result.stdout).toContain("is a symlink");
    });
    expect(asked ?? []).toEqual([]);
  });

  it.each(["--url", "TASKVILLE_URL"])("stops an address given by %s as well", async (by) => {
    const home = linked();
    const [port] = await freePorts(1);
    const url = `http://127.0.0.1:${port}`;
    const asked = await askedOf(port as number, async () => {
      const result = await (by === "--url"
        ? run(`project list --url ${url}`, home)
        : run("project list", home, { env: { TASKVILLE_URL: url } }));
      expect(result.stderr).toContain("is a symlink");
      expect(result.code).toBe(1);
    });
    expect(asked).toEqual([]);
  });

  it.each(["lstat", "read"] as const)(
    "stops as well where %s of it fails: only what is not there is absent",
    async (call) => {
      const home = homeWith(record("http://127.0.0.1:5001", process.pid));
      const asked = await askedOf(Number(new URL(DEFAULT_URL).port), async () => {
        disk.fails = call;
        const result = await run("project list", home).finally(() => {
          disk.fails = undefined;
        });
        expect(result.stderr).toContain(`cannot read ${join(home, "engine.json")} (EIO)`);
        expect(result.code).toBe(1);
      });
      expect(asked ?? []).toEqual([]);
    },
  );

  it("does not stop a command that sends nothing", async () => {
    const result = await run("watch status", linked());
    expect(result.code).toBe(0);
  });
});
