import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { shellQuote } from "../src/commands/install-settings.ts";
import { cli, freePort, proving, recordEngine, startServe, tempDir } from "./helpers.ts";

// M7.10 (#382): `taskville doctor`. Red-phase tests.
//
// New command src/commands/doctor.ts, registered in main.ts:
//   taskville doctor [--json] [--home <dir>] [--url <base>]
// One output line per check, in this order, shaped `<status> <id>: <message>` where status is
// ok | warn | fail and id is one of: node, web, engine, hooks, shim, curl, project. A failing
// line is followed by its fix on its own line, indented six spaces: `      fix: <command>`. Exit 0 when no check failed
// (warn is fine), 1 when any failed. `--json` prints a JSON array of
// { id, status, message, fix? } (fix present on fail) instead of lines.
//
// Seam: an optional `io.doctor?: DoctorProbes` (field on Io in src/context.ts). main.ts fills
// the real probes; every probe the tests omit must fall back to the real one, so tests inject
// all of them. Probes:
//   nodeVersion: string                           e.g. "26.8.2"; checked against the repo
//                                                 package.json engines.node (">=26.8.2 <27")
//   webClientBuilt(): boolean
//   engineHealthy(url: string): Promise<boolean>  GET /health answered
//   onPath(command: string): boolean              "curl" lookup
//   listProjects(): Promise<{ id: string; name: string; roots: string[] }[]>
// Everything else is real but sandboxed: engine.json in a temp Taskville home plus
// `io.isAlive` (existing seam) for the engine URL (discovery), the shim is the real file that
// `taskville install claude-code` copies into the temp home, and hooks are read from real
// settings files in a temp HOME (user scope) and the temp project directory (project scope),
// written by the real install command. The cwd is the project directory.
// Check rules:
//   node:    ok when nodeVersion satisfies engines (fix names Node 26); fail otherwise
//   web:     fail -> fix mentions pnpm (pnpm bootstrap or the web build)
//   engine:  ok message contains the discovered URL; fail -> fix is `taskville start`
//   hooks:   ok when user OR project settings hold Taskville hooks whose command names this
//            Taskville home and the engine URL; fail when none do, or they name another home
//            or URL -> fix is `taskville install claude-code --scope user|project`
//   shim:    ok when <home>/hooks/taskville-claude-code-shim.sh exists and is executable
//   curl:    ok when onPath("curl"); fail -> fix mentions curl
//   project: ok when some project root equals or contains the cwd; fail -> fix `taskville init`

const dirs: { remove: () => void }[] = [];
afterAll(() => {
  for (const d of dirs) d.remove();
});

const URL_OK = "http://127.0.0.1:4999";

type Probes = {
  nodeVersion: string;
  webClientBuilt: () => boolean;
  engineHealthy: (url: string) => Promise<boolean>;
  onPath: (command: string) => boolean;
  listProjects: () => Promise<{ id: string; name: string; roots: string[] }[]>;
};

async function healthy(opts: { hooks?: "user" | "project" | "none" | "other-home" } = {}) {
  const dir = tempDir("taskville-doctor-");
  dirs.push(dir);
  const root = realpathSync(dir.path);
  const home = join(root, "home");
  const tv = join(home, ".taskville");
  const project = join(root, "project");
  for (const p of [home, tv, project]) mkdirSync(p, { recursive: true });
  writeFileSync(
    join(tv, "engine.json"),
    JSON.stringify({ url: URL_OK, pid: 4242, startedAt: "2026-11-04T10:00:00.000Z" }),
  );
  const hooks = opts.hooks ?? "user";
  if (hooks !== "none") {
    const scope = hooks === "project" ? "project" : "user";
    const installHome = hooks === "other-home" ? join(root, "elsewhere") : tv;
    const r = await cli(
      ["install", "claude-code", "--scope", scope, "--yes", "--home", installHome, "--url", URL_OK],
      { env: { HOME: home }, cwd: project },
    );
    if (r.code !== 0) throw new Error(`install failed: ${r.stderr}`);
  }
  const probes: Probes = {
    nodeVersion: "26.8.2",
    webClientBuilt: () => true,
    engineHealthy: async () => true,
    onPath: () => true,
    listProjects: async () => [{ id: "p1", name: "project", roots: [project] }],
  };
  const run = (extra: string[] = [], over: Partial<Probes> = {}, cwd = project) =>
    cli(["doctor", ...extra, "--home", tv], {
      env: { HOME: home },
      cwd,
      isAlive: (pid: number) => pid === 4242,
      doctor: { ...probes, ...over },
    } as Parameters<typeof cli>[1]);
  return { root, home, tv, project, run };
}

const line = (stdout: string, id: string) => {
  const rows = stdout.split("\n");
  const at = rows.findIndex((l) => new RegExp(`^(ok|warn|fail)\\s+${id}\\b`).test(l));
  if (at < 0) return undefined;
  // The check line, plus its fix line when the next line is indented.
  return /^\s+\S/.test(rows[at + 1] ?? "") ? `${rows[at]}\n${rows[at + 1]}` : rows[at];
};

const WINDOWS = process.platform === "win32";
// A check that fails on this system: Windows needs no curl, so there it is the engine.
const BROKEN: Partial<Probes> = WINDOWS
  ? { engineHealthy: async () => false }
  : { onPath: () => false };
const BROKEN_ID = WINDOWS ? "engine" : "curl";

describe("taskville doctor", () => {
  it("prints one ok line per check in order and exits 0 when everything is fine", async () => {
    const sb = await healthy();
    const r = await sb.run();
    expect(r.code).toBe(0);
    const lines = r.stdout.trim().split("\n");
    expect(lines.map((l) => /^(ok|warn|fail)\s+(\w+)/.exec(l)?.[2])).toEqual([
      "node",
      "web",
      "engine",
      "hooks",
      "shim",
      "curl",
      "project",
    ]);
    for (const l of lines) expect(l).toMatch(/^ok /);
  });

  it("--json prints the checks as an array", async () => {
    const sb = await healthy();
    const r = await sb.run(["--json"]);
    expect(r.code).toBe(0);
    const checks = JSON.parse(r.stdout) as { id: string; status: string; message: string }[];
    expect(checks.map((c) => c.id)).toEqual([
      "node",
      "web",
      "engine",
      "hooks",
      "shim",
      "curl",
      "project",
    ]);
    expect(checks.every((c) => c.status === "ok" && typeof c.message === "string")).toBe(true);
  });

  it("--json includes the fix on a failing check and exits 1", async () => {
    const sb = await healthy();
    const r = await sb.run(["--json"], BROKEN);
    expect(r.code).toBe(1);
    const broken = (JSON.parse(r.stdout) as { id: string; status: string; fix?: string }[]).find(
      (c) => c.id === BROKEN_ID,
    );
    expect(broken?.status).toBe("fail");
    expect(broken?.fix).toMatch(WINDOWS ? /taskville start/ : /curl/);
  });

  it("node: fails outside the engines range, with the fix on the line", async () => {
    const sb = await healthy();
    for (const version of ["25.9.0", "26.8.1", "27.0.0"]) {
      const r = await sb.run([], { nodeVersion: version });
      expect(r.code).toBe(1);
      expect(line(r.stdout, "node")).toMatch(/^fail node/);
      expect(line(r.stdout, "node")).toMatch(/\n {6}fix:.*26/);
    }
    const ok = await sb.run([], { nodeVersion: "26.9.0" });
    expect(line(ok.stdout, "node")).toMatch(/^ok node/);
  });

  it("web: fails when the client is not built", async () => {
    const sb = await healthy();
    const r = await sb.run([], { webClientBuilt: () => false });
    expect(r.code).toBe(1);
    expect(line(r.stdout, "web")).toMatch(/^fail web[^\n]*\n {6}fix:.*pnpm/);
  });

  it("engine: ok names the discovered URL", async () => {
    const sb = await healthy();
    const r = await sb.run();
    expect(line(r.stdout, "engine")).toMatch(/^ok engine/);
    expect(line(r.stdout, "engine")).toContain(URL_OK);
  });

  it("engine: fails with `taskville start` when nothing is running or it does not answer", async () => {
    const sb = await healthy();
    const dead = await cli(["doctor", "--home", sb.tv], {
      env: { HOME: sb.home },
      cwd: sb.project,
      isAlive: () => false,
      doctor: {
        nodeVersion: "26.8.2",
        webClientBuilt: () => true,
        engineHealthy: async () => false,
        onPath: () => true,
        listProjects: async () => [],
      },
    } as Parameters<typeof cli>[1]);
    expect(dead.code).toBe(1);
    expect(line(dead.stdout, "engine")).toMatch(/^fail engine[^\n]*\n {6}fix:.*taskville start/);

    const silent = await sb.run([], { engineHealthy: async () => false });
    expect(silent.code).toBe(1);
    expect(line(silent.stdout, "engine")).toMatch(/^fail engine[^\n]*\n {6}fix:.*taskville start/);
  });

  it("hooks: ok from user scope and from project scope", async () => {
    for (const hooks of ["user", "project"] as const) {
      const sb = await healthy({ hooks });
      const r = await sb.run();
      expect(line(r.stdout, "hooks"), hooks).toMatch(/^ok hooks/);
    }
  });

  it("hooks: fails when none are installed, with the install command as the fix", async () => {
    const sb = await healthy({ hooks: "none" });
    const r = await sb.run();
    expect(r.code).toBe(1);
    expect(line(r.stdout, "hooks")).toMatch(
      /^fail hooks[^\n]*\n {6}fix:.*taskville install claude-code/,
    );
  });

  it("hooks: takes localhost and a last slash for the same engine, and another port not", async () => {
    const s = await healthy();
    for (const url of ["http://localhost:4999", `${URL_OK}/`]) {
      expect(line((await s.run(["--url", url])).stdout, "hooks"), url).toMatch(/^ok hooks/);
    }
    const other = await s.run(["--url", "http://localhost:4998"]);
    expect(line(other.stdout, "hooks")).toMatch(/^fail hooks/);
  });

  it.each([".claude", join(".claude", "settings.local.json")])(
    "hooks: reads no settings of a project through a linked %s, and says so",
    async (linked) => {
      const s = await healthy({ hooks: "project" });
      const at = join(s.project, linked);
      const moved = join(s.root, "moved");
      renameSync(at, moved);
      symlinkSync(moved, at);
      const hooks = line((await s.run()).stdout, "hooks");
      expect(hooks).toMatch(/^fail hooks/);
      expect(hooks).toContain(`${at} is a link, so it was not read`);
    },
  );

  it("hooks: fails when the context filter they run is not a file", async () => {
    const h = await healthy({ hooks: "project" });
    const filter = join(h.tv, "hooks", "context-filter.mjs");
    rmSync(filter);
    mkdirSync(filter);
    const r = await h.run();
    expect(r.code).toBe(1);
    expect(line(r.stdout, "hooks")).toContain(`${filter}, which is not a file`);
  });

  // A repository can hold one, and reading it as a file would wait for a writer for ever.
  it.skipIf(WINDOWS).each([
    ["project", "user"],
    ["user", "project"],
  ] as const)(
    "hooks: reads no FIFO in place of the %s settings, and goes on",
    async (at, hooks) => {
      const h = await healthy({ hooks });
      const folder = join(at === "user" ? h.home : h.project, ".claude");
      mkdirSync(folder, { recursive: true });
      const fifo = join(folder, at === "user" ? "settings.json" : "settings.local.json");
      rmSync(fifo, { force: true });
      expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
      // Lets a reader that waits go on after a while, so that such a fault fails and does not hang.
      const release = spawn("/bin/sh", ["-c", 'sleep 5; exec 3>"$1"', "sh", fifo]);
      try {
        const r = await h.run();

        expect(line(r.stdout, "hooks")).toMatch(/^ok hooks/);
        expect(line(r.stdout, "hooks")).toContain(`${fifo} is not a regular file`);
        expect(line(r.stdout, "project")).toMatch(/^ok project/);
      } finally {
        release.kill("SIGKILL");
      }
    },
  );

  it("hooks: fails when they point at another Taskville home", async () => {
    const sb = await healthy({ hooks: "other-home" });
    const r = await sb.run();
    expect(line(r.stdout, "hooks")).toMatch(
      /^fail hooks[^\n]*\n {6}fix:.*taskville install claude-code/,
    );
  });

  it("shim: fails when missing or not executable, ok otherwise", async () => {
    const sb = await healthy();
    const name = WINDOWS ? "taskville-hook.mjs" : "taskville-claude-code-shim.sh";
    const shim = join(sb.tv, "hooks", name);
    // Windows runs the program with Node, so there is no right to run it that could be missing.
    if (!WINDOWS) {
      chmodSync(shim, 0o644);
      const noexec = await sb.run();
      expect(noexec.code).toBe(1);
      expect(line(noexec.stdout, "shim")).toMatch(
        /^fail shim[^\n]*\n {6}fix:.*taskville install claude-code/,
      );
    }
    rmSync(shim);
    const missing = await sb.run();
    expect(line(missing.stdout, "shim")).toMatch(/^fail shim/);
    const fresh = await healthy();
    expect(line((await fresh.run()).stdout, "shim")).toMatch(/^ok shim/);
  });

  it("curl: fails when not on PATH", async () => {
    const sb = await healthy();
    const r = await sb.run([], { onPath: (c) => c !== "curl" });
    if (WINDOWS) {
      expect(r.code).toBe(0);
      expect(line(r.stdout, "curl")).toMatch(/^ok curl: curl is not needed on Windows/);
      return;
    }
    expect(r.code).toBe(1);
    expect(line(r.stdout, "curl")).toMatch(/^fail curl[^\n]*\n {6}fix:.*curl/);
  });

  it("project: ok in the project and in a subfolder, fail elsewhere with `taskville init`", async () => {
    const sb = await healthy();
    const sub = join(sb.project, "src");
    mkdirSync(sub);
    expect(line((await sb.run([], {}, sub)).stdout, "project")).toMatch(/^ok project/);
    const other = join(sb.root, "other");
    mkdirSync(other);
    const r = await sb.run([], {}, other);
    expect(r.code).toBe(1);
    expect(line(r.stdout, "project")).toMatch(/^fail project[^\n]*\n {6}fix:.*taskville init/);
  });

  it("a single fail makes the exit code 1 while the other checks still report ok", async () => {
    const sb = await healthy();
    const r = await sb.run([], BROKEN);
    expect(r.code).toBe(1);
    expect(r.stdout.split("\n").filter((l) => l.startsWith("ok ")).length).toBeGreaterThanOrEqual(
      6,
    );
  });
});

describe("taskville doctor output shape", () => {
  it("puts the fix on its own indented line under a failing check", async () => {
    const sb = await healthy();
    const r = await sb.run([], { engineHealthy: async () => false, onPath: () => false });
    const rows = r.stdout.split("\n");
    const engineAt = rows.findIndex((l) => l.startsWith("fail engine:"));
    expect(engineAt).toBeGreaterThanOrEqual(0);
    expect(rows[engineAt]).not.toContain("fix:");
    expect(rows[engineAt + 1]).toBe("      fix: taskville start");
    if (!WINDOWS) {
      const curlAt = rows.findIndex((l) => l.startsWith("fail curl:"));
      expect(rows[curlAt]).not.toContain("fix:");
      expect(rows[curlAt + 1]).toMatch(/^ {6}fix: .*curl/);
    }
    // Passing checks have no fix line.
    const okAt = rows.findIndex((l) => l.startsWith("ok node:"));
    expect(rows[okAt + 1]).toMatch(/^(ok|warn|fail) /);
  });
});

// The real engine probe: /health needs the CLI token, so the probe must send the home's token.
// Every probe except engineHealthy is injected; --url and --home name the engine explicitly.
describe("taskville doctor real engine probe", () => {
  const engineHome = tempDir("taskville-doctor-engine-");
  dirs.push(engineHome);
  const other = { nodeVersion: "26.8.2", webClientBuilt: () => true, onPath: () => true };

  const doctorOn = (home: string, url: string) =>
    cli(["doctor", "--home", home, "--url", url], {
      env: { HOME: home },
      cwd: home,
      isAlive: () => true,
      doctor: { ...other, listProjects: async () => [] },
    } as Parameters<typeof cli>[1]);

  it("reports a running engine as ok, naming the URL, using the home's token", async () => {
    const serve = await startServe(engineHome.path, await freePort(), () => new Date());
    try {
      const r = await doctorOn(engineHome.path, serve.url);
      expect(line(r.stdout, "engine")).toMatch(/^ok engine/);
      expect(line(r.stdout, "engine")).toContain(serve.url);
    } finally {
      await serve.stop();
    }
  });

  it("an engine that rejects the home's token is a fail about the token, not `no answer`", async () => {
    const serve = await startServe(engineHome.path, await freePort(), () => new Date());
    try {
      const wrong = tempDir("taskville-doctor-wrongtoken-");
      dirs.push(wrong);
      writeFileSync(join(wrong.path, "token"), "not-the-token\n", { mode: 0o600 });
      // The running engine's own record, so that it is asked and refuses the token.
      copyFileSync(join(engineHome.path, "engine.json"), join(wrong.path, "engine.json"));
      const r = await doctorOn(wrong.path, serve.url);
      const engine = line(r.stdout, "engine") ?? "";
      expect(r.code).toBe(1);
      expect(engine).toMatch(/^fail engine/);
      // The engine's own refusal: the folder's name has "token" in it too.
      expect(engine).toContain("rejected the token in");
      expect(engine).not.toMatch(/no answer/i);
      expect(engine).toMatch(/\n {6}fix: .*(taskville start|pair)/);
    } finally {
      await serve.stop();
    }
  });

  it.each([401, 403])("a server that answers %i is also a token failure", async (status) => {
    const stub = createServer(
      proving((_req, res) => {
        res.statusCode = status;
        res.end("{}");
      }),
    );
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
    try {
      const port = (stub.address() as { port: number }).port;
      const home = tempDir("taskville-doctor-stub-");
      dirs.push(home);
      writeFileSync(join(home.path, "token"), "t\n", { mode: 0o600 });
      recordEngine(home.path, `http://127.0.0.1:${port}`);
      const r = await doctorOn(home.path, `http://127.0.0.1:${port}`);
      const engine = line(r.stdout, "engine") ?? "";
      expect(engine).toMatch(/^fail engine/);
      expect(engine).toMatch(/token/i);
      expect(engine).not.toMatch(/no answer/i);
    } finally {
      await new Promise((done) => stub.close(done));
    }
  });

  it.each([
    ["is not there", undefined, "No token at", "stop the running engine, then taskville start"],
    ["is empty", "", "is empty", "delete that file, stop the running engine, then taskville start"],
  ])("says of a token file that %s what is wrong with it", async (_name, content, why, fix) => {
    const stub = createServer(proving((_req, res) => res.end("{}")));
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
      const home = tempDir("taskville-doctor-nofile-");
      dirs.push(home);
      if (content !== undefined) writeFileSync(join(home.path, "token"), content, { mode: 0o600 });
      recordEngine(home.path, url);
      const r = await doctorOn(home.path, url);
      const engine = line(r.stdout, "engine") ?? "";
      expect(r.code).toBe(1);
      expect(engine).toContain(why);
      expect(engine).toContain(join(home.path, "token"));
      // Nothing was sent, so nothing was rejected.
      expect(engine).not.toContain("rejected");
      expect(engine).toContain(`fix: ${fix}`);
    } finally {
      await new Promise((resolve) => stub.close(resolve));
    }
  });

  it("an engine that proves itself and cannot answer well is `no answer`", async () => {
    const stub = createServer(
      proving((_req, res) => {
        res.writeHead(503).end("{}");
      }),
    );
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
      const home = tempDir("taskville-doctor-unwell-");
      dirs.push(home);
      writeFileSync(join(home.path, "token"), "t\n", { mode: 0o600 });
      recordEngine(home.path, url);
      const r = await doctorOn(home.path, url);
      expect(line(r.stdout, "engine")).toContain(`fail engine: no answer from ${url}`);
    } finally {
      stub.closeAllConnections();
      await new Promise((done) => stub.close(done));
    }
  });

  it("says why nothing was sent to an unreachable URL, with `taskville start`", async () => {
    const home = tempDir("taskville-doctor-dead-");
    dirs.push(home);
    writeFileSync(join(home.path, "token"), "t\n", { mode: 0o600 });
    const url = `http://127.0.0.1:${await freePort()}`;
    const r = await doctorOn(home.path, url);
    const engine = line(r.stdout, "engine") ?? "";
    expect(engine).toMatch(/^fail engine: No running engine is recorded in /);
    expect(engine).toMatch(/\n {6}fix: taskville start/);
  });
});

// roborev 7058: project hooks are found from a subfolder, and a missing token does not hide an
// unreachable engine.
describe("roborev 7058", () => {
  it("finds project-scope hooks when run from a subfolder of the project", async () => {
    const s = await healthy({ hooks: "project" });
    const sub = join(s.project, "src", "deep");
    mkdirSync(sub, { recursive: true });
    const r = await s.run([], {}, sub);
    expect(line(r.stdout, "hooks")).toMatch(/^ok hooks/);
  });

  it("an engine that is not there, with no token file, is not told as a token problem", async () => {
    const home = tempDir("taskville-doctor-fresh-");
    dirs.push(home);
    const r = await cli(
      ["doctor", "--home", home.path, "--url", `http://127.0.0.1:${await freePort()}`],
      {
        env: { HOME: home.path },
        cwd: home.path,
        isAlive: () => true,
        doctor: {
          nodeVersion: "26.8.2",
          webClientBuilt: () => true,
          onPath: () => true,
          listProjects: async () => [],
        },
      } as Parameters<typeof cli>[1],
    );
    const engine = line(r.stdout, "engine") ?? "";
    expect(engine).toMatch(/^fail engine: No running engine is recorded/);
    expect(engine).not.toMatch(/token/i);
  });
});

// #604: doctor checks the Node and filter paths named by installed context hook commands.
describe("doctor context hook paths", () => {
  const quote = shellQuote;

  async function hookFixture(
    commandFor: (paths: { home: string; slashHome: string; root: string }) => string,
  ) {
    const dir = tempDir("taskville-doctor-context-");
    dirs.push(dir);
    const root = realpathSync(dir.path);
    const home = join(root, "home");
    const tv = join(home, ".taskville");
    const project = join(root, "project");
    for (const path of [home, tv, project, join(home, ".claude")])
      mkdirSync(path, { recursive: true });
    writeFileSync(
      join(tv, "engine.json"),
      JSON.stringify({ url: URL_OK, pid: 4242, startedAt: "2026-11-04T10:00:00.000Z" }),
    );
    const command = commandFor({ home: tv, slashHome: tv.replaceAll("\\", "/"), root });
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command, async: true }] }],
          UserPromptSubmit: [{ hooks: [{ type: "command", command, async: true }] }],
        },
      }),
    );
    const run = () =>
      cli(["doctor", "--json", "--home", tv], {
        env: { HOME: home },
        cwd: project,
        isAlive: (pid: number) => pid === 4242,
        doctor: {
          nodeVersion: "26.8.2",
          webClientBuilt: () => true,
          engineHealthy: async () => true,
          onPath: () => true,
          listProjects: async () => [{ id: "p1", name: "project", roots: [project] }],
        },
      } as Parameters<typeof cli>[1]);
    return { tv, home, project, run };
  }

  const hooksCheck = (stdout: string) =>
    (JSON.parse(stdout) as { id: string; status: string; message: string; fix?: string }[]).find(
      (check) => check.id === "hooks",
    );

  it.skipIf(process.platform === "win32")("fails with a reinstall hint when an installed context hook's Node is gone", async () => {
    const sb = await hookFixture(
      ({ home, slashHome }) =>
        `TASKVILLE_HOME=${quote(home)} TASKVILLE_URL=${quote(URL_OK)} ${quote(`${slashHome}/hooks/taskville-claude-code-context.sh`)} --context SessionStart '/missing/taskville-node' '/missing/hooks/context-filter.mjs'`,
    );
    const r = await sb.run();
    const hooks = hooksCheck(r.stdout);
    expect(hooks?.status).toBe("fail");
    expect(hooks?.message).toMatch(/Node/i);
    expect(hooks?.message).toMatch(/missing/i);
    expect(hooks?.fix).toMatch(/taskville install claude-code/);
  });

  it.skipIf(process.platform === "win32")("keeps older installations without context paths readable", async () => {
    const sb = await hookFixture(
      ({ home, slashHome }) =>
        `TASKVILLE_HOME=${quote(home)} TASKVILLE_URL=${quote(URL_OK)} ${quote(`${slashHome}/hooks/taskville-claude-code-shim.sh`)}`,
    );
    const r = await sb.run();
    expect(hooksCheck(r.stdout)?.status).toBe("ok");
  });

  it.runIf(process.platform !== "win32")(
    "fails with a reinstall hint when the context filter is gone",
    async () => {
      const sb = await hookFixture(
        ({ home, slashHome }) =>
          `TASKVILLE_HOME=${quote(home)} TASKVILLE_URL=${quote(URL_OK)} ${quote(`${slashHome}/hooks/taskville-claude-code-context.sh`)} --context SessionStart ${quote(process.execPath)} '/missing/hooks/context-filter.mjs'`,
      );
      const r = await sb.run();
      const hooks = hooksCheck(r.stdout);
      expect(hooks?.status).toBe("fail");
      expect(hooks?.message).toMatch(/filter/i);
      expect(hooks?.message).toMatch(/missing/i);
      expect(hooks?.fix).toMatch(/taskville install claude-code/);
    },
  );

  it.runIf(process.platform !== "win32")(
    "fails when the folder holding a context hook path is writable by others",
    async () => {
      const sb = await hookFixture(({ home, slashHome, root }) => {
        const open = join(root, "open");
        mkdirSync(join(open, "hooks"), { recursive: true });
        const filter = join(open, "hooks", "context-filter.mjs");
        writeFileSync(filter, "// filter\n");
        chmodSync(join(open), 0o777);
        return `TASKVILLE_HOME=${quote(home)} TASKVILLE_URL=${quote(URL_OK)} ${quote(`${slashHome}/hooks/taskville-claude-code-context.sh`)} --context SessionStart ${quote(process.execPath)} ${quote(filter)}`;
      });
      const r = await sb.run();
      const hooks = hooksCheck(r.stdout);
      expect(hooks?.status).toBe("fail");
      expect(hooks?.message).toMatch(/writable|unsafe/i);
      expect(hooks?.fix).toMatch(/taskville install claude-code/);
    },
  );
});
