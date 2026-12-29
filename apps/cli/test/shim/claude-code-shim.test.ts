// M2.01: the Claude Code telemetry hook shim (apps/cli/hooks/claude-code-shim.sh).
// Every test spawns the real script under a POSIX shell.

import { execFile, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deadUrl,
  type Home,
  hookPayload,
  makeHome,
  runShim,
  SHELLS,
  SHIM,
  liveShimEnv as shimEnv,
  spoolFiles,
  spoolLines,
  startServer,
  TOKEN,
  UTC_SECONDS,
  UUID,
} from "./harness.ts";

/** The shim's payload cap: the endpoint's 5 MiB body limit less 1 KiB for the wrapper. */
const CAP = 5 * 1024 * 1024 - 1024;
const exec = promisify(execFile);
/**
 * Longer than the shim's 20 naps of 50 ms at a lock that is never let go. A virtual Mac draws
 * short naps out: on GitHub's runners the 20 take 2 to 3 s instead of 1.
 */
const LOCK_WAIT_MS = process.platform === "darwin" ? 9000 : 3000;

describe.each(SHELLS)("claude-code-shim.sh under %s", (shell) => {
  let home: Home;
  let server: Awaited<ReturnType<typeof startServer>>;

  beforeEach(async () => {
    home = makeHome();
    server = await startServer();
  });
  afterEach(async () => {
    await server.close();
    home.remove();
  });

  it("posts { payload, sourceEventId } with the CLI token and writes no spool", async () => {
    const payload = hookPayload(1);
    const run = await runShim({
      shell,
      input: JSON.stringify(payload),
      env: shimEnv(home, server.url),
    });

    expect(run).toMatchObject({ code: 0, stdout: "" });
    expect(server.received).toHaveLength(1);
    const [req] = server.received;
    expect(req?.method).toBe("POST");
    expect(req?.url).toBe("/v1/sources/claude-code/hooks");
    expect(req?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(req?.headers["content-type"]).toBe("application/json");
    expect(req?.headers.host).toBe(`127.0.0.1:${server.port}`);
    // A bearer POST needs no Origin (http-api.md check 3); a non-browser client sends none.
    expect(req?.headers.origin).toBeUndefined();
    const body = JSON.parse(req?.body ?? "") as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(["payload", "sourceEventId"]);
    expect(body.payload).toEqual(payload);
    expect(body.sourceEventId).toMatch(UUID);
    expect(spoolFiles(home).size).toBe(0);
  });

  it("joins a pretty-printed payload onto one line without changing its value", async () => {
    const payload = hookPayload(2);
    const input = JSON.stringify(payload, null, 2).replace(/\n/g, "\r\n");
    await runShim({ shell, input, env: shimEnv(home, server.url) });
    const body = JSON.parse(server.received[0]?.body ?? "") as { payload: unknown };
    expect(body.payload).toEqual(payload);
  });

  it("gives every invocation a fresh UUID v4", async () => {
    for (let i = 0; i < 3; i++) {
      await runShim({
        shell,
        input: JSON.stringify(hookPayload(i)),
        env: shimEnv(home, server.url),
      });
    }
    const ids = server.received.map(
      (r) => (JSON.parse(r.body) as { sourceEventId: string }).sourceEventId,
    );
    for (const id of ids) expect(id).toMatch(UUID);
    expect(new Set(ids).size).toBe(3);
  });

  it("falls back to /dev/urandom when uuidgen fails", async () => {
    const stubs = join(home.root, "stubs");
    mkdirSync(stubs);
    writeFileSync(join(stubs, "uuidgen"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const env = shimEnv(home, server.url, {
      PATH: `${stubs}:${process.env.PATH ?? "/usr/bin:/bin"}`,
    });
    await runShim({ shell, input: JSON.stringify(hookPayload(3)), env });
    const body = JSON.parse(server.received[0]?.body ?? "") as { sourceEventId: string };
    expect(body.sourceEventId).toMatch(UUID);
  });

  it("appends one line to the spool when the engine is down", async () => {
    const payload = hookPayload(4);
    const run = await runShim({
      shell,
      input: JSON.stringify(payload),
      env: shimEnv(home, await deadUrl()),
    });

    expect(run).toMatchObject({ code: 0, stdout: "" });
    const lines = spoolLines(home);
    expect([...spoolFiles(home).keys()]).toEqual(["claude-code.jsonl"]);
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(Object.keys(line ?? {})).toEqual(["payload", "sourceEventId", "spooledAt"]);
    expect(line?.payload).toEqual(payload);
    expect(line?.sourceEventId).toMatch(UUID);
    expect(line?.spooledAt).toMatch(UTC_SECONDS);
    expect(Math.abs(Date.parse(line?.spooledAt ?? "") - Date.now())).toBeLessThan(60_000);
  });

  it("creates the spool file 0600 in a 0700 spool directory", async () => {
    rmSync(home.spoolDir, { recursive: true });
    await runShim({
      shell,
      input: JSON.stringify(hookPayload(5)),
      env: shimEnv(home, await deadUrl()),
    });
    expect(statSync(home.spoolDir).mode & 0o777).toBe(0o700);
    expect(statSync(home.spoolFile).mode & 0o777).toBe(0o600);
  });

  it("tightens an existing spool file to 0600 before appending", async () => {
    writeFileSync(home.spoolFile, "", { mode: 0o644 });
    chmodSync(home.spoolFile, 0o644);
    await runShim({
      shell,
      input: JSON.stringify(hookPayload(23)),
      env: shimEnv(home, await deadUrl()),
    });
    expect(statSync(home.spoolFile).mode & 0o777).toBe(0o600);
    expect(spoolLines(home)).toHaveLength(1);
  });

  it("handles a relative home that starts with a hyphen", async () => {
    const env = shimEnv(home, await deadUrl(), { TASKVILLE_HOME: "-data" });
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(24)),
      env,
      cwd: home.root,
    });
    expect(run.code).toBe(0);
    expect(existsSync(join(home.root, "-data", "spool", "claude-code.jsonl"))).toBe(true);
  });

  it("spools on a non-2xx answer", async () => {
    for (const status of [401, 403, 500, 302]) {
      server.setMode({ kind: "status", status });
      await runShim({
        shell,
        input: JSON.stringify(hookPayload(status)),
        env: shimEnv(home, server.url),
      });
    }
    expect(server.received).toHaveLength(4);
    const lines = spoolLines(home);
    expect(lines.map((l) => (l.payload as { tool_use_id: string }).tool_use_id)).toEqual([
      "toolu_401",
      "toolu_403",
      "toolu_500",
      "toolu_302",
    ]);
    // The spooled ID is the one that was posted, so a replay deduplicates.
    const posted = server.received.map(
      (r) => (JSON.parse(r.body) as { sourceEventId: string }).sourceEventId,
    );
    expect(lines.map((l) => l.sourceEventId)).toEqual(posted);
  });

  it("stays bounded and spools when the engine hangs", async () => {
    server.setMode({ kind: "hang" });
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(6)),
      env: shimEnv(home, server.url),
    });
    expect(run.code).toBe(0);
    expect(run.ms).toBeLessThan(3000);
    expect(spoolLines(home)).toHaveLength(1);
  });

  it("spools without posting when there is no token yet", async () => {
    rmSync(join(home.home, "token"));
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(7)),
      env: shimEnv(home, server.url),
    });
    expect(run.code).toBe(0);
    expect(server.received).toHaveLength(0);
    expect(spoolLines(home)).toHaveLength(1);
  });

  it("never sends the token to a URL that is not the loopback engine root", async () => {
    for (const url of [
      `${server.url}/elsewhere`,
      `https://127.0.0.1:${server.port}`,
      `http://user@127.0.0.1:${server.port}`,
    ]) {
      await runShim({ shell, input: JSON.stringify(hookPayload(8)), env: shimEnv(home, url) });
    }
    expect(server.received).toHaveLength(0);
    expect(spoolLines(home)).toHaveLength(3);
  });

  it("ignores proxy settings so the token stays on loopback", async () => {
    const proxy = await startServer();
    try {
      const env = shimEnv(home, server.url, {
        http_proxy: proxy.url,
        HTTP_PROXY: proxy.url,
        ALL_PROXY: proxy.url,
        all_proxy: proxy.url,
      });
      await runShim({ shell, input: JSON.stringify(hookPayload(9)), env });
      expect(proxy.received).toHaveLength(0);
      // Requests from other local processes (port probes) are kept apart; none may carry the token.
      expect(proxy.foreign.filter((r) => JSON.stringify(r).includes(TOKEN))).toEqual([]);
      // Nor may any foreign request be the shim's own POST or aim at the events endpoint.
      expect(proxy.foreign.filter((r) => r.method === "POST" || r.url.includes("/v1/"))).toEqual(
        [],
      );
      expect(server.received).toHaveLength(1);
    } finally {
      await proxy.close();
    }
  });

  it("does not read the user's .curlrc", async () => {
    // A .curlrc that would print to stdout and send a second header.
    writeFileSync(
      join(home.root, ".curlrc"),
      'verbose\nheader = "X-From-Curlrc: 1"\nwrite-out = "CURLRC"\n',
    );
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(10)),
      env: shimEnv(home, server.url),
    });
    expect(run.stdout).toBe("");
    expect(server.received).toHaveLength(1);
    expect(server.received[0]?.headers["x-from-curlrc"]).toBeUndefined();
  });

  it("keeps the token out of the process list", async () => {
    server.setMode({ kind: "hang" });
    const running = runShim({
      shell,
      input: JSON.stringify(hookPayload(11)),
      env: shimEnv(home, server.url),
    });
    // Wait until the request is in flight, so curl is running.
    for (let i = 0; i < 100 && server.received.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(server.received).toHaveLength(1);
    const { stdout } = await exec("ps", ["-ww", "-A", "-o", "args="]);
    // curl may be a grandchild (command substitution), so match it by its URL.
    const curl = stdout.split("\n").filter((row) => row.includes(`127.0.0.1:${server.port}/v1/`));
    expect(curl.some((row) => row.includes("curl"))).toBe(true);
    expect(stdout).not.toContain(TOKEN);
    await running;
  });

  it("does nothing for empty input", async () => {
    const run = await runShim({ shell, input: " \n", env: shimEnv(home, await deadUrl()) });
    expect(run).toMatchObject({ code: 0, stdout: "" });
    expect(spoolFiles(home).size).toBe(0);
  });

  it("spools an oversized payload as a marker without posting it", async () => {
    const big = JSON.stringify({ ...hookPayload(12), tool_response: { stdout: "y".repeat(CAP) } });
    const run = await runShim({ shell, input: big, env: shimEnv(home, server.url) });
    expect(run).toMatchObject({ code: 0, stdout: "" });
    // The endpoint takes only an object payload, so the marker is never posted.
    expect(server.received).toHaveLength(0);
    const [line] = spoolLines(home);
    expect(Object.keys(line ?? {})).toEqual([
      "payload",
      "payloadBytesAtLeast",
      "sourceEventId",
      "spooledAt",
    ]);
    expect(line?.payload).toBeNull();
    expect(line?.payloadBytesAtLeast).toBe(CAP + 1);
    expect(line?.sourceEventId).toMatch(UUID);
    expect(statSync(home.spoolFile).size).toBeLessThan(1024);
  });

  it("returns promptly on an oversized payload whose stdin stays open", async () => {
    const child = spawn(shell, [SHIM, "--tool"], {
      env: shimEnv(home, server.url),
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.stdin.on("error", () => {});
    const started = performance.now();
    const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
    child.stdin.write(Buffer.alloc(CAP + 4096, "a"));
    // Keep writing and never close stdin until the shim has exited.
    const feeder = setInterval(() => child.stdin.write(Buffer.alloc(65536, "a")), 20);
    try {
      const code = await exited;
      expect(code).toBe(0);
      expect(performance.now() - started).toBeLessThan(2500);
    } finally {
      clearInterval(feeder);
      child.stdin.end();
    }
    const [line] = spoolLines(home);
    expect(line?.payload).toBeNull();
    expect(line?.payloadBytesAtLeast).toBe(CAP + 1);
  });

  it("keeps a payload of exactly the cap, and its body fits the endpoint's 5 MiB limit", async () => {
    const base = JSON.stringify({ ...hookPayload(13), tool_response: { stdout: "" } });
    const exact = base.replace('"stdout":""', `"stdout":"${"z".repeat(CAP - base.length)}"`);
    expect(Buffer.byteLength(exact)).toBe(CAP);
    await runShim({ shell, input: exact, env: shimEnv(home, server.url) });
    const posted = server.received[0]?.body ?? "";
    expect(Buffer.byteLength(posted)).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(JSON.stringify((JSON.parse(posted) as { payload: unknown }).payload)).toBe(exact);

    await runShim({ shell, input: exact, env: shimEnv(home, await deadUrl()) });
    const [line] = spoolLines(home);
    expect(JSON.stringify(line?.payload)).toBe(exact);
  });

  it("refuses to follow a symlinked spool file and keeps the event in its own file", async () => {
    const target = join(home.root, "elsewhere.txt");
    writeFileSync(target, "untouched\n");
    symlinkSync(target, home.spoolFile);
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(14)),
      env: shimEnv(home, await deadUrl()),
    });
    expect(run.code).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("untouched\n");
    expect(lstatSync(home.spoolFile).isSymbolicLink()).toBe(true);
    const own = readdirSync(home.spoolDir).filter((n) =>
      /^claude-code\.[0-9a-f-]{36}\.jsonl$/.test(n),
    );
    expect(own).toHaveLength(1);
  });

  it("writes nothing when the spool directory is a symlink", async () => {
    const target = join(home.root, "other-dir");
    mkdirSync(target);
    rmSync(home.spoolDir, { recursive: true });
    symlinkSync(target, home.spoolDir);
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(15)),
      env: shimEnv(home, await deadUrl()),
    });
    expect(run.code).toBe(0);
    expect(readdirSync(target)).toEqual([]);
  });

  describe.each([
    ["the home", (h: Home) => h.home],
    ["the spool directory", (h: Home) => h.spoolDir],
  ])("when %s is writable by group or other (M2.23)", (_name, pick) => {
    it.each([0o770, 0o707, 0o777])("does not spool, post or print (mode %o)", async (dirMode) => {
      chmodSync(pick(home), dirMode);
      const run = await runShim({
        shell,
        input: JSON.stringify(hookPayload(30)),
        env: shimEnv(home, server.url),
      });
      chmodSync(pick(home), 0o700);
      expect(run.code).toBe(0);
      expect(run.stdout).toBe("");
      expect(run.stderr).toBe("");
      expect(server.received).toHaveLength(0);
      expect(spoolFiles(home).size).toBe(0);
      expect(readdirSync(home.spoolDir)).toEqual([]);
    });
  });

  it("still spools into a home that others can read but not write", async () => {
    chmodSync(home.home, 0o755);
    chmodSync(home.spoolDir, 0o755);
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(31)),
      env: shimEnv(home, await deadUrl()),
    });
    expect(run.code).toBe(0);
    expect(spoolLines(home)).toHaveLength(1);
  });

  it("starts a fresh line after a torn last line", async () => {
    writeFileSync(home.spoolFile, '{"payload":{"torn', { mode: 0o600 });
    await runShim({
      shell,
      input: JSON.stringify(hookPayload(16)),
      env: shimEnv(home, await deadUrl()),
    });
    const text = readFileSync(home.spoolFile, "utf8");
    const rows = text.split("\n");
    expect(rows[0]).toBe('{"payload":{"torn');
    expect(
      (JSON.parse(rows[1] ?? "") as { payload: { tool_use_id: string } }).payload.tool_use_id,
    ).toBe("toolu_16");
  });

  it("breaks a lock left by a dead process", async () => {
    const lock = join(home.spoolDir, "claude-code.lock");
    mkdirSync(lock, { mode: 0o700 });
    // A PID that is not running: a child that has already exited.
    const dead = (await exec("sh", ["-c", "sh -c 'echo $$'"])).stdout.trim();
    writeFileSync(join(lock, "pid"), `${dead}\n`);
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(17)),
      env: shimEnv(home, await deadUrl()),
    });
    expect(run.code).toBe(0);
    expect(run.ms).toBeLessThan(LOCK_WAIT_MS);
    expect([...spoolFiles(home).keys()]).toEqual(["claude-code.jsonl"]);
    expect(spoolLines(home)).toHaveLength(1);
    expect(existsSync(lock)).toBe(false);
  });

  it("never waits long on a live lock: the event goes to its own file", async () => {
    const lock = join(home.spoolDir, "claude-code.lock");
    mkdirSync(lock, { mode: 0o700 });
    writeFileSync(join(lock, "pid"), `${process.pid}\n`);
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(18)),
      env: shimEnv(home, await deadUrl()),
    });
    expect(run.code).toBe(0);
    expect(run.ms).toBeLessThan(LOCK_WAIT_MS);
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(home.spoolFile)).toBe(false);
    const lines = spoolLines(home);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.payload).toMatchObject({ tool_use_id: "toolu_18" });
  });

  it("exits 0 even when the home cannot be written", async () => {
    rmSync(home.spoolDir, { recursive: true, force: true });
    chmodSync(home.home, 0o500);
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(19)),
      env: shimEnv(home, await deadUrl()),
    });
    chmodSync(home.home, 0o700);
    expect(run).toMatchObject({ code: 0, stdout: "" });
  });

  it("exits 0 with no HOME and no TASKVILLE_HOME", async () => {
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(20)),
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    expect(run).toMatchObject({ code: 0, stdout: "" });
  });

  it("uses ~/.taskville when TASKVILLE_HOME is unset, and expands a leading ~", async () => {
    const env = shimEnv(home, await deadUrl());
    const { TASKVILLE_HOME: _unset, ...withoutHome } = env;
    await runShim({ shell, input: JSON.stringify(hookPayload(21)), env: withoutHome });
    expect(existsSync(join(home.root, ".taskville", "spool", "claude-code.jsonl"))).toBe(true);
    await runShim({
      shell,
      input: JSON.stringify(hookPayload(22)),
      env: { ...env, TASKVILLE_HOME: "~/tilde-home" },
    });
    expect(existsSync(join(home.root, "tilde-home", "spool", "claude-code.jsonl"))).toBe(true);
  });

  it("loses nothing when concurrent hooks create the spool directory together", async () => {
    rmSync(home.home, { recursive: true });
    const url = await deadUrl();
    const payloads = Array.from({ length: 12 }, (_, i) => hookPayload(200 + i));
    await Promise.all(
      payloads.map((payload) =>
        runShim({ shell, input: JSON.stringify(payload), env: shimEnv(home, url) }),
      ),
    );
    expect(spoolLines(home)).toHaveLength(payloads.length);
    expect(statSync(home.home).mode & 0o777).toBe(0o700);
  }, 30_000);

  it("recovers a dead lock once when many hooks wait on it together", async () => {
    const lock = join(home.spoolDir, "claude-code.lock");
    mkdirSync(lock, { mode: 0o700 });
    const dead = (await exec("sh", ["-c", "sh -c 'echo $$'"])).stdout.trim();
    writeFileSync(join(lock, "pid"), `${dead}\n`);
    const url = await deadUrl();
    const payloads = Array.from({ length: 16 }, (_, i) => hookPayload(300 + i, 900_000));
    await Promise.all(
      payloads.map((payload) =>
        runShim({ shell, input: JSON.stringify(payload), env: shimEnv(home, url) }),
      ),
    );
    const lines = spoolLines(home);
    expect(lines).toHaveLength(payloads.length);
    const ids = new Set(lines.map((l) => (l.payload as { tool_use_id: string }).tool_use_id));
    expect(ids.size).toBe(payloads.length);
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(`${lock}.break`)).toBe(false);
  }, 30_000);

  it("falls back to its own file while a stale lock cannot be broken", async () => {
    const lock = join(home.spoolDir, "claude-code.lock");
    mkdirSync(lock, { mode: 0o700 });
    const dead = (await exec("sh", ["-c", "sh -c 'echo $$'"])).stdout.trim();
    writeFileSync(join(lock, "pid"), `${dead}\n`);
    // A break lock left by a shim killed while breaking.
    mkdirSync(`${lock}.break`, { mode: 0o700 });
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(400)),
      env: shimEnv(home, await deadUrl()),
    });
    expect(run.code).toBe(0);
    expect(run.ms).toBeLessThan(LOCK_WAIT_MS);
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(home.spoolFile)).toBe(false);
    expect(spoolLines(home)).toHaveLength(1);
  });

  it("never breaks a live lock that replaced the one it judged stale", async () => {
    // M5.27: holder A releases and exits, and live shim C takes a new lock, between a
    // waiter reading A's PID and checking it. That window is microseconds wide (two CI
    // failures of the concurrency case below), so a copy of the real shim pauses in it.
    const source = readFileSync(SHIM, "utf8");
    const read = '  owner=$(lock_owner "$lock")\n';
    expect(source.split(read)).toHaveLength(2);
    const paused = join(home.root, "paused-shim.sh");
    writeFileSync(
      paused,
      source.replace(
        read,
        `${read}  : >"$spool/read-done"; while [ ! -e "$spool/go" ]; do sleep 0.01; done\n`,
      ),
    );
    const lock = join(home.spoolDir, "claude-code.lock");
    const holderA = spawn("sleep", ["30"]);
    const aExited = new Promise((resolve) => holderA.on("exit", resolve));
    mkdirSync(lock, { mode: 0o700 });
    writeFileSync(join(lock, "pid"), `${holderA.pid}\n`);
    const child = spawn(shell, [paused, "--tool"], {
      env: shimEnv(home, await deadUrl()),
      stdio: ["pipe", "ignore", "ignore"],
    });
    const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
    child.stdin.end(JSON.stringify(hookPayload(500)));
    const readDone = join(home.spoolDir, "read-done");
    while (!existsSync(readDone)) await new Promise((r) => setTimeout(r, 10));
    // A releases and exits; C (this live process) takes the lock.
    rmSync(lock, { recursive: true });
    holderA.kill();
    await aExited;
    mkdirSync(lock, { mode: 0o700 });
    writeFileSync(join(lock, "pid"), `${process.pid}\n`);
    writeFileSync(join(home.spoolDir, "go"), "");
    expect(await exited).toBe(0);
    // C still holds its lock, and the waiter never wrote the main file under it.
    expect(existsSync(join(lock, "pid"))).toBe(true);
    expect(readFileSync(join(lock, "pid"), "utf8")).toBe(`${process.pid}\n`);
    expect(existsSync(home.spoolFile)).toBe(false);
    expect(spoolLines(home)).toHaveLength(1);
  }, 15_000);

  /**
   * A PATH whose mkdir acts like uutils coreutils 0.8.0, the Ubuntu 26.04 default (uutils
   * issue 13970, fixed in 0.11.0): when mkdir(2) fails on a path that is a directory, it
   * exits 0. With `race`, it keeps 0.8.0's exists() precheck, so it lies only when the
   * directory appears between the check and the call; without, that outcome every time.
   */
  async function uutilsMkdirPath(race: boolean): Promise<string> {
    const real = (await exec("sh", ["-c", "command -v mkdir"])).stdout.trim();
    const bin = join(home.root, "uutils-bin");
    mkdirSync(bin);
    const script = [
      "#!/bin/sh",
      "for d; do :; done",
      ...(race ? ['[ -e "$d" ] && exit 1'] : []),
      `'${real}' "$@" 2>/dev/null || [ -d "$d" ]`,
      "",
    ];
    writeFileSync(join(bin, "mkdir"), script.join("\n"));
    chmodSync(join(bin, "mkdir"), 0o755);
    return `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`;
  }

  it("never shares a live lock when mkdir reports success for an existing directory", async () => {
    // M7.32: the CI concurrency failures. Under uutils mkdir 0.8.0 two shims both took
    // the lock and appended at once; one's torn-line repair left an empty line.
    const PATH = await uutilsMkdirPath(false);
    const lock = join(home.spoolDir, "claude-code.lock");
    mkdirSync(lock, { mode: 0o700 });
    writeFileSync(join(lock, "pid"), `${process.pid}\n`);
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(600)),
      env: shimEnv(home, await deadUrl(), { PATH }),
    });
    expect(run.code).toBe(0);
    expect(readFileSync(join(lock, "pid"), "utf8")).toBe(`${process.pid}\n`);
    expect(existsSync(home.spoolFile)).toBe(false);
    expect(spoolLines(home)).toHaveLength(1);
  });

  it("never breaks a lock while a live shim holds the break lock, whatever mkdir reports", async () => {
    const PATH = await uutilsMkdirPath(false);
    const lock = join(home.spoolDir, "claude-code.lock");
    mkdirSync(lock, { mode: 0o700 });
    const dead = (await exec("sh", ["-c", "sh -c 'echo $$'"])).stdout.trim();
    writeFileSync(join(lock, "pid"), `${dead}\n`);
    // A live shim in the middle of breaking it (a breaker records its PID, M7.32).
    const breaker = `${lock}.break`;
    mkdirSync(breaker, { mode: 0o700 });
    writeFileSync(join(breaker, "pid"), `${process.pid}\n`);
    const run = await runShim({
      shell,
      input: JSON.stringify(hookPayload(601)),
      env: shimEnv(home, await deadUrl(), { PATH }),
    });
    expect(run.code).toBe(0);
    expect(readFileSync(join(lock, "pid"), "utf8")).toBe(`${dead}\n`);
    expect(readFileSync(join(breaker, "pid"), "utf8")).toBe(`${process.pid}\n`);
    expect(existsSync(home.spoolFile)).toBe(false);
    expect(spoolLines(home)).toHaveLength(1);
  });

  it("does not corrupt the spool under concurrent invocations", async () => {
    await expectConcurrentSpoolIntact({});
  }, 30_000);

  it("does not corrupt the spool under concurrent invocations with uutils mkdir 0.8.0", async () => {
    // Without the M7.32 fix this failed 17 of 20 rounds on macOS (empty and interleaved lines).
    await expectConcurrentSpoolIntact({ PATH: await uutilsMkdirPath(true) });
  }, 30_000);

  async function expectConcurrentSpoolIntact(extra: Record<string, string>): Promise<void> {
    const url = await deadUrl();
    const count = 24;
    // 900 KB each: larger than one cat(1) write, so unlocked appends interleave (seen with the lock removed).
    const payloads = Array.from({ length: count }, (_, i) => hookPayload(100 + i, 900_000));
    const runs = await Promise.all(
      payloads.map((payload) =>
        runShim({ shell, input: JSON.stringify(payload), env: shimEnv(home, url, extra) }),
      ),
    );
    for (const run of runs) expect(run).toMatchObject({ code: 0, stdout: "" });
    const lines = spoolLines(home);
    expect(lines).toHaveLength(count);
    const byId = new Map(
      lines.map((l) => [(l.payload as { tool_use_id: string }).tool_use_id, l.payload]),
    );
    for (const payload of payloads)
      expect(byId.get(payload.tool_use_id as string)).toEqual(payload);
    expect(new Set(lines.map((l) => l.sourceEventId)).size).toBe(count);
    // No lock or temporary file is left behind.
    expect(readdirSync(home.spoolDir).filter((n) => !n.endsWith(".jsonl"))).toEqual([]);
  }
});
