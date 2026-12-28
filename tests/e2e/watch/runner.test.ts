// M12.07: `pnpm rehearse:watch` as a person runs it: it uses no proxy, ends quietly on Ctrl-C and
// leaves nothing behind, also in the middle of a measurement.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HERE, onDrop, ROOT, Stack, throwaway, until } from "./lib/proc.ts";

const MAIN = join(HERE, "main.ts");
const stack = new Stack();
afterAll(() => stack.close());

/** The runner, in a process group of its own, with its throwaway folders in one of its own. */
function run(args: string[], env: Record<string, string> = {}, before: string[] = []) {
  const tmp = throwaway(stack);
  const child: ChildProcess = spawn(process.execPath, [...before, MAIN, ...args], {
    cwd: ROOT,
    detached: true,
    // Not the marks of the Vitest this runs in: a run may start one of its own.
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST")),
      ),
      ...env,
      REHEARSAL_TMP: tmp,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout?.on("data", (chunk) => (out += chunk));
  child.stderr?.on("data", (chunk) => (out += chunk));
  let code: number | null | undefined;
  child.once("close", (value) => (code = value));
  // Its group is its own, so a Ctrl-C on the tests does not reach it. Where the tests are gone,
  // this one's input ends and it presses Ctrl-C for them.
  spawn("sh", ["-c", `cat >/dev/null; kill -INT -- -${child.pid} 2>/dev/null`], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  }).unref();
  /** The key press of a terminal: the whole group gets it. */
  const signal = (name: NodeJS.Signals) => process.kill(-(child.pid as number), name);
  // Ctrl-C and no harder: the runner passes it to what it runs in a group of its own.
  const kill = () => {
    try {
      signal("SIGINT");
    } catch {
      // Gone already.
    }
  };
  // Before its folder goes, which is registered first and so run after.
  stack.add(async () => {
    if (code !== undefined) return;
    kill();
    await until("it gone", () => code !== undefined, 15_000).catch(() => signal("SIGKILL"));
  });
  onDrop(kill);
  return {
    tmp,
    signal,
    /** A signal to the runner's own process and no other. */
    alone: (name: NodeJS.Signals) => process.kill(child.pid as number, name),
    out: () => out,
    ended: () => until("the runner ended", () => code !== undefined && { code }, 30_000),
    said: (text: string) =>
      until(
        `"${text}" in:\n${out}`,
        () => {
          if (code !== undefined) throw new Error(`It ended with ${code}:\n${out}`);
          return out.includes(text);
        },
        60_000,
      ),
  };
}

/** Command lines of processes that name `folder`. */
const processes = (folder: string): string[] =>
  execFileSync("ps", ["-eo", "args"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.includes(folder));

const nothingLeft = async (tmp: string) => {
  await until("no process left", () => processes(tmp).length === 0, 10_000);
  expect(readdirSync(tmp)).toEqual([]);
};

describe("with a proxy set for this computer's programs", () => {
  it("starts, serves and ends without asking the proxy for anything", async () => {
    const asked: string[] = [];
    const proxy = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      res.writeHead(502).end();
    });
    proxy.on("connect", (req, socket) => {
      asked.push(`CONNECT ${req.url}`);
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    stack.add(() => {
      proxy.closeAllConnections();
      proxy.close();
    });
    const url = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
    const demo = run([], {
      NODE_USE_ENV_PROXY: "1",
      HTTP_PROXY: url,
      HTTPS_PROXY: url,
      http_proxy: url,
      https_proxy: url,
      NO_PROXY: "",
      no_proxy: "",
    });
    await demo.said("Ctrl-C ends it all.");
    const link = /http:\/\/127\.0\.0\.1:\d+\//.exec(demo.out())?.[0] as string;
    expect((await fetch(link)).status).toBe(200);
    demo.signal("SIGINT");
    expect(await demo.ended()).toEqual({ code: 0 });
    expect(asked).toEqual([]);
    expect(demo.out()).toContain("Ending.");
    await nothingLeft(demo.tmp);
  }, 90_000);
});

describe("Ctrl-C", () => {
  it("while the demonstration starts leaves nothing and ends quietly", async () => {
    const demo = run([]);
    await until("an engine", () => processes(demo.tmp).length > 0, 30_000, 5);
    demo.signal("SIGINT");
    // Twice, as through `pnpm`, which passes on what the terminal already sent.
    demo.signal("SIGINT");
    expect(await demo.ended()).toEqual({ code: 0 });
    await nothingLeft(demo.tmp);
  }, 90_000);

  it.each(process.platform === "linux" ? ["--measure", "--memory"] : ["--measure"])(
    "in the middle of %s stops the playing and leaves nothing",
    async (what) => {
      const measuring = run([what]);
      const publishers = what === "--measure" ? 3 : 1;
      await until(
        "the publishers",
        () => processes(measuring.tmp).filter((l) => l.includes("watch on")).length >= publishers,
        60_000,
      );
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      measuring.signal("SIGINT");
      measuring.signal("SIGINT");
      expect(await measuring.ended()).toEqual({ code: 130 });
      expect(measuring.out()).not.toMatch(/Error|at async/);
      await nothingLeft(measuring.tmp);
    },
    120_000,
  );
});

describe("Ctrl-C on the checks", () => {
  it.each(["the terminal's whole group", "the runner's process alone"])(
    "sent to %s ends them and leaves nothing",
    async (to) => {
      const check = run(["--check", "off.test"]);
      await until(
        "a publisher",
        () => processes(check.tmp).some((line) => line.includes("watch on")),
        60_000,
      );
      if (to === "the runner's process alone") check.alone("SIGINT");
      else check.signal("SIGINT");
      expect(await check.ended()).toEqual({ code: 130 });
      await nothingLeft(check.tmp);
    },
    90_000,
  );
});

describe("--memory on another system than Linux", () => {
  it("says so and starts nothing", async () => {
    const elsewhere =
      'data:text/javascript,Object.defineProperty(process,"platform",{value:"darwin"})';
    const memory = run(["--memory"], {}, ["--import", elsewhere]);
    expect(await memory.ended()).toEqual({ code: 1 });
    expect(memory.out()).toContain("Linux only");
    expect(readdirSync(memory.tmp)).toEqual([]);
    expect(processes(memory.tmp)).toEqual([]);
  }, 30_000);
});
