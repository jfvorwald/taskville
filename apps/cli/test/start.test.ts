import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mode } from "../../engine/test/access.ts";
import { type Io, run } from "../src/main.ts";
import { freePort, tempDir } from "./helpers.ts";
import { reapAll, unreaped } from "./zombie.ts";

// M7.08 (#380): `taskville start`, a quiet terminal, and <home>/engine.json. Red-phase tests.
//
// Seams the implementation must provide (all optional fields on `Io` in src/context.ts, so the
// tests drive `run(argv, io)` in process; src/main.ts fills the real ones):
//   io.stdoutIsTTY?: boolean
//       Whether stdout is a terminal. main.ts passes process.stdout.isTTY. Absent means false.
//       Decides both "open the browser" and "quiet terminal".
//   io.openUrl?: (url: string) => Promise<void>
//       Opens a URL in the default browser (argv-based spawn of open / xdg-open / cmd /c start,
//       never a shell string). Rejects when it fails; `start` then prints the link as today.
//       Called once with the file:// URL (or path) of a redirect page under <home>/run/, never
//       with the pairing URL itself: the code must not reach any argv (process list).
//   io.scheduleCleanup?: (cleanup: () => void) => void
//       Called once after the opener succeeds with a function that deletes the redirect file.
//       main.ts passes a short setTimeout (unref'd); tests capture and call it. Shutdown also
//       deletes the file. Absent means start picks its own short timer.
//   io.sourceCheckout?: boolean
//       True when the CLI runs from a source checkout (build step possible). main.ts derives it.
//   io.buildWeb?: () => Promise<void>
//       Builds the web client once. Called only when the client is missing AND sourceCheckout is
//       true; a one-line notice mentioning "building" goes to stdout or stderr first.
// New command in src/commands/start.ts, registered in main.ts: `start [--port N] [--no-open]
// [--verbose]` plus the global --home. It runs the same engine as `serve --headless`.
// Terminal rules (start, and serve when io.stdoutIsTTY): stdout and stderr carry only a short
// banner (URL, home, pairing hint, "Ctrl-C" to stop) and plain-sentence warnings. Info JSON log
// lines go to <home>/logs/engine.log (file 0600, dir 0700); --verbose also prints them to
// stderr. serve without a TTY keeps writing JSON lines to stderr as before.
// Runtime file (start and serve): <home>/engine.json = {"url","pid","startedAt","keyListener"} (ISO string),
// mode 0600, written on listen, removed on clean shutdown. A live engine is one whose pid is
// alive and whose GET /health is refused as an engine refuses it (401 unauthorized; the file holds
// no token). See runtime-info.test.ts.

interface Run {
  home: string;
  out: () => string;
  err: () => string;
  opened: string[];
  stop: () => Promise<number>;
  exited: Promise<number>;
}

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function until(check: () => boolean, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

function launch(
  argv: string[],
  home: string,
  io: Partial<Io> & { openUrl?: Io["openUrl"] } = {},
): Run {
  const controller = new AbortController();
  let out = "";
  let err = "";
  const opened: string[] = [];
  const exited = run(argv, {
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
    env: { TASKVILLE_WEB_DIR: join(home, "no-web") },
    cwd: home,
    signal: controller.signal,
    now: () => new Date("2026-11-04T12:00:00Z"),
    sourceCheckout: false,
    openUrl: async (url: string) => {
      opened.push(url);
    },
    ...io,
  } as Io);
  const handle: Run = {
    home,
    out: () => out,
    err: () => err,
    opened,
    exited,
    stop: async () => {
      controller.abort();
      return exited;
    },
  };
  cleanups.push(async () => {
    controller.abort();
    await exited.catch(() => {});
  });
  return handle;
}

const engineJson = (home: string) => join(home, "engine.json");
const readEngine = (home: string) => JSON.parse(readFileSync(engineJson(home), "utf8"));

/** A temp home with a built-client stand-in, so tests not about the client are not warned. */
function setup() {
  const home = tempDir();
  const web = tempDir("taskville-web-");
  writeFileSync(join(web.path, "index.html"), "<!doctype html><title>Taskville</title>");
  cleanups.push(
    () => home.remove(),
    () => web.remove(),
  );
  return { home: home.path, web: web.path, env: { TASKVILLE_WEB_DIR: web.path } };
}

async function startOn(
  command: string[],
  s: ReturnType<typeof setup>,
  io: Partial<Io> = {},
  extra: string[] = [],
): Promise<{ r: Run; port: number }> {
  const port = await freePort();
  const r = launch(
    [
      ...command,
      "--home",
      s.home,
      "--port",
      String(port),
      ...extra.filter((a) => command[0] === "start" || a !== "--no-open"),
    ],
    s.home,
    {
      env: s.env,
      ...io,
    },
  );
  let done: number | undefined;
  void r.exited.then((code) => {
    done = code;
  });
  await until(() => existsSync(engineJson(s.home)) || done !== undefined, "engine.json");
  if (done !== undefined) {
    throw new Error(`${command.join(" ")} exited ${done} before engine.json: ${r.err().trim()}`);
  }
  return { r, port };
}

const jsonLines = (text: string) =>
  text
    .split("\n")
    .filter((l) => l.trim().startsWith("{"))
    .filter((l) => {
      try {
        JSON.parse(l);
        return true;
      } catch {
        return false;
      }
    });

describe("start opens the pairing link", () => {
  it("skips the opener with --no-open and prints the link instead", async () => {
    const s = setup();
    const { r } = await startOn(["start"], s, { stdoutIsTTY: true }, ["--no-open"]);
    await until(() => r.out().includes("#pair="), "printed link");
    expect(r.opened).toEqual([]);
    await r.stop();
    expect(r.opened).toEqual([]);
  });

  it("skips the opener when stdout is not a terminal", async () => {
    const s = setup();
    const { r } = await startOn(["start"], s, { stdoutIsTTY: false });
    await until(() => r.out().includes("#pair="), "printed link");
    expect(r.opened).toEqual([]);
    await r.stop();
    expect(r.opened).toEqual([]);
  });

  it("prints the link when the opener fails", async () => {
    const s = setup();
    const { r } = await startOn(["start"], s, {
      stdoutIsTTY: true,
      openUrl: async () => {
        throw new Error("no browser");
      },
    });
    await until(() => r.out().includes("#pair="), "printed link");
    expect(r.out()).toMatch(/http:\/\/127\.0\.0\.1:\d+\/#pair=[A-Za-z0-9_-]+/);
    expect(await r.stop()).toBe(0);
  });
});

describe("a quiet terminal", () => {
  for (const command of [["start"], ["serve", "--headless"]]) {
    it(`${command[0]} on a terminal prints a banner and no JSON log lines; the log file gets them`, async () => {
      const s = setup();
      const { r, port } = await startOn(command, s, { stdoutIsTTY: true }, ["--no-open"]);
      await fetch(`http://127.0.0.1:${port}/health`).catch(() => {});
      const log = join(s.home, "logs", "engine.log");
      await until(() => existsSync(log) && readFileSync(log, "utf8").includes("{"), "log lines");
      expect(await r.stop()).toBe(0);
      expect(jsonLines(r.out())).toEqual([]);
      expect(jsonLines(r.err())).toEqual([]);
      expect(r.out()).toContain(`http://127.0.0.1:${port}`);
      expect(r.out()).toContain(s.home);
      expect(r.out()).toContain("Ctrl-C");
      const lines = jsonLines(readFileSync(log, "utf8"));
      expect(lines.length).toBeGreaterThan(0);
      expect(mode(log)).toBe(0o600);
      expect(mode(join(s.home, "logs"))).toBe(0o700);
    });
  }

  it("--verbose also prints the JSON lines, and the file still gets them", async () => {
    const s = setup();
    const { r, port } = await startOn(["start"], s, { stdoutIsTTY: true }, [
      "--no-open",
      "--verbose",
    ]);
    await fetch(`http://127.0.0.1:${port}/health`).catch(() => {});
    await until(() => jsonLines(r.out() + r.err()).length > 0, "printed JSON lines");
    await r.stop();
    expect(
      jsonLines(readFileSync(join(s.home, "logs", "engine.log"), "utf8")).length,
    ).toBeGreaterThan(0);
  });

  it("serve without a terminal keeps JSON lines on stderr", async () => {
    const s = setup();
    const { r, port } = await startOn(["serve", "--headless"], s, { stdoutIsTTY: false });
    await fetch(`http://127.0.0.1:${port}/health`).catch(() => {});
    await until(() => jsonLines(r.err()).length > 0, "JSON lines on stderr");
    await r.stop();
    expect(jsonLines(r.out())).toEqual([]);
  });
});

describe("<home>/engine.json", () => {
  for (const command of [["start"], ["serve", "--headless"]]) {
    it(`${command[0]} writes it 0600 on listen and removes it on clean shutdown`, async () => {
      const s = setup();
      const { r, port } = await startOn(command, s, { stdoutIsTTY: false }, ["--no-open"]);
      await until(() => {
        try {
          readEngine(s.home);
          return true;
        } catch {
          return false;
        }
      }, "complete engine.json");
      const info = readEngine(s.home);
      // The proof last: the shell shims read url and pid from this one line.
      expect(Object.keys(info)).toEqual(["url", "pid", "startedAt", "keyListener", "proof"]);
      expect(info.proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(readFileSync(engineJson(s.home), "utf8").trimEnd()).not.toContain("\n");
      expect(info.url).toBe(`http://127.0.0.1:${port}`);
      expect(info.pid).toBe(process.pid);
      expect(Number.isNaN(Date.parse(info.startedAt))).toBe(false);
      expect(mode(engineJson(s.home))).toBe(0o600);
      expect(await r.stop()).toBe(0);
      expect(existsSync(engineJson(s.home))).toBe(false);
    });
  }
});

describe("the key in engine.json", () => {
  it("is another one at each start, and is printed and logged by nobody", async () => {
    const s = setup();
    const keys: string[] = [];
    for (let i = 0; i < 2; i++) {
      const { r, port } = await startOn(["start"], s, { stdoutIsTTY: true }, [
        "--no-open",
        "--verbose",
      ]);
      await until(() => r.out().includes("#pair="), "the banner");
      const info = readEngine(s.home);
      keys.push(info.proof);
      // A second start, and the doctor, with the record there.
      const second = launch(["start", "--home", s.home], s.home, { env: s.env });
      expect(await second.exited).toBe(0);
      const doctor = launch(
        ["doctor", "--home", s.home, "--url", `http://127.0.0.1:${port}`],
        s.home,
        {
          env: s.env,
        },
      );
      await doctor.exited;
      expect(await r.stop()).toBe(0);
      const said = [r, second, doctor].map((run) => run.out() + run.err()).join("");
      const logged = readFileSync(join(s.home, "logs", "engine.log"), "utf8");
      expect(info.proof).toBeDefined();
      expect(said).not.toContain(info.proof);
      expect(logged).not.toContain(info.proof);
    }
    expect(keys[0]).not.toBe(keys[1]);
  });
});

describe("an engine already running", () => {
  let health: ReturnType<typeof createHttpServer> | undefined;
  afterEach(() => {
    health?.close();
    health = undefined;
  });

  async function fakeEngine(home: string, pid: number) {
    health = createHttpServer((_req, res) => {
      // Answers as an engine does a caller with no credential.
      res.writeHead(401, { "content-type": "application/json" });
      res.end('{"error":{"code":"unauthorized"}}');
    });
    const server = health;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const livePort = typeof address === "object" && address !== null ? address.port : 0;
    const info = {
      url: `http://127.0.0.1:${livePort}`,
      pid,
      startedAt: "2026-11-04T11:00:00.000Z",
    };
    mkdirSync(home, { recursive: true });
    writeFileSync(engineJson(home), JSON.stringify(info), { mode: 0o600 });
    return info;
  }

  it("a second start prints the live URL and the p hint, exits 0, and binds nothing", async () => {
    const s = setup();
    const info = await fakeEngine(s.home, process.pid);
    const spare = await freePort();
    const r = launch(["start", "--home", s.home, "--port", String(spare)], s.home, {
      env: s.env,
      stdoutIsTTY: true,
    });
    expect(await r.exited).toBe(0);
    expect(r.out()).toContain(info.url);
    expect(r.out().toLowerCase()).toContain("press p");
    expect(r.opened).toEqual([]);
    expect(readEngine(s.home)).toEqual(info);
    await expect(fetch(`http://127.0.0.1:${spare}/health`)).rejects.toThrow();
  });

  it("an engine.json whose startedAt cannot be a string is no record: a new engine starts", async () => {
    const s = setup();
    const old = await fakeEngine(s.home, process.pid);
    writeFileSync(engineJson(s.home), JSON.stringify({ ...old, startedAt: { toString: null } }));
    const { r, port } = await startOn(["start"], s, { stdoutIsTTY: false }, ["--no-open"]);
    await until(() => readEngine(s.home).url === `http://127.0.0.1:${port}`, "new engine.json");
    expect(await r.stop()).toBe(0);
  });

  async function replaces(pid: number, spoil: (path: string) => void = () => {}) {
    const s = setup();
    await fakeEngine(s.home, pid);
    spoil(engineJson(s.home));
    const { r, port } = await startOn(["start"], s, { stdoutIsTTY: false }, ["--no-open"]);
    await until(() => readEngine(s.home).url === `http://127.0.0.1:${port}`, "new engine.json");
    expect(await r.stop()).toBe(0);
  }

  it.skipIf(process.platform !== "linux")(
    "an engine that died and was not reaped does not block a new start",
    async () => {
      await replaces(await unreaped());
      reapAll();
    },
  );

  it.skipIf(process.platform === "win32").each([
    [
      "an engine.json another account can write",
      (home: string) => chmodSync(engineJson(home), 0o620),
    ],
    ["a home another account can write", (home: string) => chmodSync(home, 0o775)],
    [
      "a home that is a link",
      (home: string) => {
        renameSync(home, `${home}-moved`);
        symlinkSync(`${home}-moved`, home);
        cleanups.push(() => rmSync(`${home}-moved`, { recursive: true, force: true }));
      },
    ],
  ])("%s is refused, said, and no second engine starts", async (_what, spoil) => {
    const s = setup();
    const info = await fakeEngine(s.home, process.pid);
    spoil(s.home);
    const spare = await freePort();
    const r = launch(["start", "--home", s.home, "--port", String(spare)], s.home, { env: s.env });
    expect(await r.exited).toBe(1);
    expect(r.err()).toMatch(/writable|symlink/);
    expect(r.out()).not.toContain(info.url);
    expect(readEngine(s.home)).toEqual(info);
    await expect(fetch(`http://127.0.0.1:${spare}/health`)).rejects.toThrow();
  });

  it.each([["start"], ["serve", "--headless"]])(
    "%s starts no second engine where the recorded one gives no answer",
    async (...command) => {
      const s = setup();
      const info = await fakeEngine(s.home, process.pid);
      health?.removeAllListeners("request");
      health?.on("request", () => {});
      const spare = await freePort();
      const r = launch([...command, "--home", s.home, "--port", String(spare)], s.home, {
        env: s.env,
      });
      expect(await r.exited).toBe(1);
      expect(r.err()).toContain(`${engineJson(s.home)} does not answer`);
      expect(r.err()).toContain(`process ${process.pid} is Taskville's engine`);
      expect(readEngine(s.home)).toEqual(info);
      await expect(fetch(`http://127.0.0.1:${spare}/health`)).rejects.toThrow();
      health?.closeAllConnections();
    },
  );

  it("starts in a home that is not there yet", async () => {
    const s = setup();
    s.home = join(s.home, "new");
    const { r } = await startOn(["start"], s, { stdoutIsTTY: false }, ["--no-open"]);
    expect(await r.stop()).toBe(0);
  });

  // A home made by `mkdir` under umask 002, new or used before: tightened, as ever.
  it.skipIf(process.platform === "win32")(
    "a home the group can write, with no engine.json, is tightened and used",
    async () => {
      const s = setup();
      chmodSync(s.home, 0o775);
      const { r } = await startOn(["start"], s, { stdoutIsTTY: false }, ["--no-open"]);
      expect(mode(s.home)).toBe(0o700);
      expect(await r.stop()).toBe(0);
    },
  );

  it("an engine that cannot prove it is the recorded one does not block a new start", async () => {
    const s = setup();
    const old = await fakeEngine(s.home, process.pid);
    const withKey = { ...old, proof: "A".repeat(43) };
    writeFileSync(engineJson(s.home), JSON.stringify(withKey), { mode: 0o600 });
    const { r, port } = await startOn(["start"], s, { stdoutIsTTY: false }, ["--no-open"]);
    await until(() => readEngine(s.home).url === `http://127.0.0.1:${port}`, "new engine.json");
    expect(await r.stop()).toBe(0);
  });

  it("a stale engine.json (dead pid) does not block a new start, which replaces it", async () => {
    const s = setup();
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
    const old = await fakeEngine(s.home, dead);
    const { r, port } = await startOn(["start"], s, { stdoutIsTTY: false }, ["--no-open"]);
    await until(() => readEngine(s.home).url === `http://127.0.0.1:${port}`, "new engine.json");
    expect(readEngine(s.home).url).not.toBe(old.url);
    expect(await r.stop()).toBe(0);
  });
});

describe("the web client", () => {
  it("builds it once, with a one-line notice, when missing in a source checkout", async () => {
    const s = setup();
    const missing = join(s.home, "web-dist");
    let builds = 0;
    const port = await freePort();
    const r = launch(["start", "--home", s.home, "--port", String(port), "--no-open"], s.home, {
      env: { TASKVILLE_WEB_DIR: missing },
      stdoutIsTTY: true,
      sourceCheckout: true,
      buildWeb: async () => {
        builds += 1;
        mkdirSync(missing, { recursive: true });
        writeFileSync(join(missing, "index.html"), "<title>Built</title>");
      },
    });
    await until(() => existsSync(engineJson(s.home)), "engine.json");
    expect(builds).toBe(1);
    const notice = (r.out() + r.err()).split("\n").filter((l) => /building/i.test(l));
    expect(notice).toHaveLength(1);
    const page = await fetch(`http://127.0.0.1:${port}/`);
    expect(await page.text()).toContain("Built");
    await r.stop();
  });

  // The desktop app quits while its engine builds (M13.07).
  it.each([
    ["that fails for it", true],
    ["that has just come to its end", false],
  ])("stops cleanly when asked during a build %s", async (_name, fails) => {
    const s = setup();
    let asked: AbortSignal | undefined;
    const port = await freePort();
    const r = launch(["start", "--home", s.home, "--port", String(port), "--no-open"], s.home, {
      env: { TASKVILLE_WEB_DIR: join(s.home, "web-dist") },
      stdoutIsTTY: true,
      sourceCheckout: true,
      buildWeb: (signal) =>
        new Promise((resolve, reject) => {
          asked = signal;
          signal?.addEventListener("abort", () =>
            fails ? reject(new Error("pnpm build exited with code null")) : resolve(),
          );
        }),
    });
    await until(() => asked !== undefined, "the build");
    expect(existsSync(join(s.home, "engine.lock"))).toBe(true);
    expect(await r.stop()).toBe(0);
    expect(r.out()).toContain("Taskville engine stopped\n");
    expect(r.out()).not.toContain("listening");
    expect(r.err()).toBe("");
    expect(existsSync(engineJson(s.home))).toBe(false);
    expect(existsSync(join(s.home, "engine.lock"))).toBe(false);
  });

  it("does not build when the client is already there", async () => {
    const s = setup();
    let builds = 0;
    const { r } = await startOn(
      ["start"],
      s,
      {
        stdoutIsTTY: true,
        sourceCheckout: true,
        buildWeb: async () => {
          builds += 1;
        },
      },
      ["--no-open"],
    );
    await r.stop();
    expect(builds).toBe(0);
  });

  it("outside a checkout fails with one sentence and does not build or listen", async () => {
    const s = setup();
    let builds = 0;
    const port = await freePort();
    const r = launch(["start", "--home", s.home, "--port", String(port), "--no-open"], s.home, {
      env: { TASKVILLE_WEB_DIR: join(s.home, "missing") },
      stdoutIsTTY: true,
      sourceCheckout: false,
      buildWeb: async () => {
        builds += 1;
      },
    });
    expect(await r.exited).not.toBe(0);
    expect(builds).toBe(0);
    const sentences = r.err().trim().split("\n");
    expect(sentences).toHaveLength(1);
    expect(sentences[0]).toMatch(/web client/i);
    expect(existsSync(engineJson(s.home))).toBe(false);
  });
});

describe("a port taken by something else", () => {
  it("fails with one sentence naming the port and --port", async () => {
    const s = setup();
    const taken = await new Promise<{ server: Server; port: number }>((resolve) => {
      const server = createServer();
      server.listen(0, "127.0.0.1", () => {
        const a = server.address();
        resolve({ server, port: typeof a === "object" && a !== null ? a.port : 0 });
      });
    });
    cleanups.push(() => new Promise<void>((resolve) => taken.server.close(() => resolve())));
    const r = launch(
      ["start", "--home", s.home, "--port", String(taken.port), "--no-open"],
      s.home,
      {
        env: s.env,
        stdoutIsTTY: true,
      },
    );
    expect(await r.exited).not.toBe(0);
    const lines = r.err().trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(String(taken.port));
    expect(lines[0]).toContain("--port");
    expect(existsSync(engineJson(s.home))).toBe(false);
  });
});
