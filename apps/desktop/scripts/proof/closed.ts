// The build as it is: how it starts, and what its surroundings cannot make it do. Every "it does
// not" is paired with a copy that has one thing switched back on and does.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { basename, join } from "node:path";
import { readFuses } from "../pack/fuses.ts";
import {
  argsFor,
  end,
  freePort,
  inside,
  type Layout,
  layoutOf,
  linkTo,
  listening,
  locks,
  ok,
  type Person,
  pairings,
  part,
  person,
  processes,
  programOf,
  quitAsked,
  record,
  type Started,
  say,
  sleep,
  start,
  system32,
  until,
  variant,
  WINDOWS,
} from "./kit.ts";

/** Node opens its debugger here when it is asked to from outside. */
const SIGNAL_PORT = 9229;

/** The engine of this home answers, with the home's token. */
async function health(who: Person): Promise<Response> {
  const engine = record(who.home) as { url: string };
  const token = readFileSync(join(who.home, "token"), "utf8").trim();
  return fetch(`${engine.url}/health`, { headers: { authorization: `Bearer ${token}` } });
}

/**
 * Linux: the processes that show the app's pages, and whether each is in Chromium's sandbox.
 * Undefined where there is none, so that nothing is said about pages nobody looked at.
 */
function pages(work: string, app: Started): { sandboxed: boolean }[] | undefined {
  const found = processes(work, app.child.pid).flatMap((pid) => {
    try {
      // Chromium writes it anew for these, with spaces.
      const words = readFileSync(`/proc/${pid}/cmdline`, "utf8").split(/[\0 ]/);
      if (!words.includes("--type=renderer")) return [];
      // 2 is a filter on what it may ask of the system.
      const filtered = /^Seccomp:\t2$/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
      return [{ sandboxed: filtered && !words.includes("--no-sandbox") }];
    } catch {
      return []; // It has ended.
    }
  });
  return found.length > 0 ? found : undefined;
}

const lastWords = (app: Started) => app.said().trim().split("\n").at(-1);

/** Asks the app to quit, and sees that nothing of it stays. */
async function quitAndLook(app: Started, who: Person, work: string): Promise<void> {
  quitAsked(app);
  await until("the app to leave", () => app.code() !== undefined);
  await until("no process of the app", () => processes(work, app.child.pid).length === 0, 30_000);
  const asked = WINDOWS
    ? "asked to quit as `pnpm desktop` asks, on a channel only its starter holds"
    : "asked to end";
  ok(`${asked}, it leaves no process, record or lock`, locks(who).length === 0);
}

export async function startAndQuit(build: Layout, work: string): Promise<void> {
  part("The build as it is: started as a person starts it, without a driver");
  const who = person(join(work, "final-person"));
  const port = await freePort();
  const linked = layoutOf(linkTo(build.root, join(work, "a link to it \u00fc")));
  say("    started by a way that is a link to its folder");
  const at = Date.now();
  const app = start(linked.start, argsFor(who, port), who.env);
  try {
    await until(
      "an engine that was paired with",
      () => {
        // Said as the reason, with its last words: such as on a computer without a screen.
        if (app.code() !== undefined) throw new Error(`it ended: ${lastWords(app)}`);
        return record(who.home) && pairings(who.home);
      },
      60_000,
    );
    say(`    from start to the paired window: ${((Date.now() - at) / 1000).toFixed(1)} s`);
    const engine = record(who.home) as { url: string; pid: number };
    const answered = await health(who);
    ok(`the engine answers /health (${answered.status}, with the home's token)`, answered.ok);
    ok("it runs under the build's own program", inside(programOf(engine.pid), build.root));
    ok("and was paired with once", pairings(who.home) === 1);
    // Else "no process is left" below would say nothing: they are found by the program they run.
    const running = processes(work, app.child.pid).length;
    ok(`the app and its engine are seen running (${running} processes)`, running >= 2);

    // By the folder itself, while the one started by the link runs.
    const again = start(build.start, argsFor(who, port), who.env);
    await until("the second start to end", () => again.code() !== undefined, 60_000);
    ok(
      `a second start ends by itself (${again.code()}) and says that Taskville runs already`,
      again.code() === 0 && again.said().includes("Taskville is running already"),
    );
    ok(
      "the first keeps its engine and its one pairing",
      record(who.home)?.pid === engine.pid && pairings(who.home) === 1,
    );
    await quitAndLook(app, who, work);
  } finally {
    await end(app, work);
  }
  if (WINDOWS) await logOff(build, work);
}

/** What Windows sends every window when its user logs off or shuts down, to one program's alone. */
const END_SESSION = `using System;
using System.Runtime.InteropServices;
public class Session {
  public delegate bool Each(IntPtr window, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")]
  static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, IntPtr l, uint how, uint ms, out IntPtr result);
  public static string End(uint owner) {
    var told = "";
    EnumWindows((window, more) => {
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (pid == owner) {
        IntPtr result;
        SendMessageTimeout(window, 0x11, IntPtr.Zero, IntPtr.Zero, 2, 5000, out result);
        SendMessageTimeout(window, 0x16, (IntPtr)1, IntPtr.Zero, 2, 5000, out result);
        told += "w";
      }
      return true;
    }, IntPtr.Zero);
    return told;
  }
}`;

/** The number of windows that were told. */
function endSession(pid: number): number {
  // The code goes by the environment: a command line would be read once more on the way.
  const result = spawnSync(
    system32("WindowsPowerShell\\v1.0\\powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Add-Type -TypeDefinition $env:TASKVILLE_PROOF_CODE; [Session]::End(${pid})`,
    ],
    { encoding: "utf8", env: { ...process.env, TASKVILLE_PROOF_CODE: END_SESSION } },
  );
  if (result.status !== 0) throw new Error(`PowerShell did not tell the windows: ${result.stderr}`);
  return result.stdout.trim().length;
}

async function logOff(build: Layout, work: string): Promise<void> {
  part("A log-off or shut-down: the messages for it, sent to the app's windows alone");
  const who = person(join(work, "log-off-person"));
  const port = await freePort();
  const app = start(build.start, argsFor(who, port), who.env);
  let first: number;
  try {
    await until("an engine", () => record(who.home) && pairings(who.home), 60_000);
    first = record(who.home)?.pid as number;
    await sleep(2000);
    const told = endSession(app.child.pid as number);
    ok(`its windows were told (${told})`, told > 0);
    await until("the app to leave", () => app.code() !== undefined);
    await until("no process of the app", () => processes(work, app.child.pid).length === 0, 30_000);
    say(
      `    the app ended (${app.code()}); what it left: ${
        locks(who)
          .map((path) => basename(path))
          .join(", ") || "nothing"
      }`,
    );
  } finally {
    await end(app, work);
  }
  const next = start(build.start, argsFor(who, port), who.env);
  try {
    await until(
      "an engine anew",
      () => ![undefined, first].includes(record(who.home)?.pid),
      90_000,
    );
    await until("its answer", async () => (await health(who)).ok, 60_000);
    ok("the next start takes over, with an engine of its own that answers", true);
    await quitAndLook(next, who, work);
  } finally {
    await end(next, work);
  }
}

export async function closed(build: Layout, work: string): Promise<void> {
  part("The switches that are closed");
  const fuses = readFuses(readFileSync(build.fused));
  ok(
    "the program's fuses RunAsNode, NODE_OPTIONS and --inspect are off",
    !fuses.runAsNode && !fuses.nodeOptions && !fuses.nodeCliInspect,
  );
  say("    Copies with one thing switched back on, to show that each test can fail:");
  const copy = (name: string, change: Parameters<typeof variant>[2]) =>
    variant(build, join(work, `copy-${name}`), change);
  const runsAsNode = copy("run-as-node", { fuses: { runAsNode: true } });
  // The app also drops NODE_OPTIONS from what it passes on, so that goes too.
  const takesOptions = copy("node-options", { fuses: { nodeOptions: true }, environment: false });
  const keepsAll = copy("environment", { environment: false });
  const unguarded = copy("no-guard", { guard: false });
  const inspects = copy("inspect", { fuses: { nodeCliInspect: true }, guard: false });
  const caches = WINDOWS ? copy("compile-cache", { compileCache: true }) : undefined;

  const marker = join(work, "it-ran");
  const script = join(work, "other-code.cjs");
  writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);

  let cases = 0;
  async function inCase(
    on: Layout,
    args: string[],
    env: Record<string, string>,
    look: (app: Started, who: Person) => Promise<void>,
  ): Promise<void> {
    const who = person(join(work, `case-${++cases}`));
    const app = start(on.start, [...args, ...argsFor(who, await freePort())], {
      ...who.env,
      ...env,
    });
    try {
      await look(app, who);
    } finally {
      await end(app, work);
    }
  }
  const running = (app: Started, who: Person) =>
    until("the app to run", () => app.code() === undefined && record(who.home), 60_000);

  // Running it as plain Node.
  const asNode = { ELECTRON_RUN_AS_NODE: "1" };
  await inCase(build, [script], asNode, async (app, who) => {
    await running(app, who);
    ok("ELECTRON_RUN_AS_NODE: it starts as the app and runs no script", !existsSync(marker));
  });
  await inCase(runsAsNode, [script], asNode, async () => {
    await until("the script to run", () => existsSync(marker));
    ok("  with the RunAsNode fuse on, the script runs", true);
  });

  // Past the start script, which takes some variables away before the program starts.
  const past = (on: Layout): Layout => ({ ...on, start: on.program });

  // NODE_OPTIONS: a packaged Electron takes few of them in any case; this is one it takes.
  const bigHeader = { NODE_OPTIONS: "--max-http-header-size=200000" };
  const status = (url: string) =>
    new Promise<number>((done, fail) => {
      const asked = request(`${url}/health`, { headers: { "x-big": "a".repeat(40_000) } });
      asked.on("response", (response) => {
        response.resume();
        done(response.statusCode ?? 0);
      });
      asked.on("error", fail);
      asked.end();
    });
  await inCase(past(build), [], bigHeader, async (app, who) => {
    await running(app, who);
    const got = await status(record(who.home)?.url as string);
    ok(`NODE_OPTIONS does not reach the engine (a 40 KB header: ${got})`, got === 431);
  });
  await inCase(past(takesOptions), [], bigHeader, async (app, who) => {
    await running(app, who);
    const got = await status(record(who.home)?.url as string);
    ok(`  with the NODE_OPTIONS fuse on, it does (${got})`, got !== 431);
  });
  await inCase(past(keepsAll), [], bigHeader, async (app, who) => {
    await running(app, who);
    const got = await status(record(who.home)?.url as string);
    ok(`  and without the app's own removal, the fuse alone keeps it out (${got})`, got === 431);
  });

  // Electron's own Node reads NODE_COMPILE_CACHE, a folder of compiled code, before the first line
  // of the app, and no fuse covers it. On Linux the start script comes first; on Windows the build
  // takes the name out of the program. macOS has neither.
  const compiled: [Layout, boolean, string][] =
    build.program !== build.start
      ? [
          [build, false, "NODE_COMPILE_CACHE: through the start script nothing reads or makes it"],
          [past(build), true, "  started past the script, the program's Node makes that folder"],
        ]
      : caches === undefined
        ? []
        : [
            [build, false, "NODE_COMPILE_CACHE: nothing reads or makes that folder"],
            [caches, true, "  with the name put back into the program, its Node makes the folder"],
          ];
  for (const [on, made, what] of compiled) {
    const cache = join(work, `compile-cache-${cases}`);
    await inCase(on, [], { NODE_COMPILE_CACHE: cache }, async (app, who) => {
      await running(app, who);
      ok(what, existsSync(cache) === made);
    });
  }

  // --inspect and --remote-debugging-port on the command line.
  const refusedAndSilent = async (flag: string, port: number) => {
    await inCase(
      build,
      [`${flag}=127.0.0.1:${port}`.replace(/(port=)127\.0\.0\.1:/, "$1")],
      {},
      async (app) => {
        await until("the app to refuse", () => app.code() !== undefined);
        const said = app.said().includes(`does not take ${flag}`);
        ok(`${flag}: refused by name, and nothing listens`, said && !(await listening(port)));
      },
    );
  };
  const inspectPort = await freePort();
  await refusedAndSilent("--inspect", inspectPort);
  await inCase(unguarded, [`--inspect=127.0.0.1:${inspectPort}`], {}, async (app, who) => {
    await running(app, who);
    ok("  without the refusal, the fuse alone keeps it shut", !(await listening(inspectPort)));
  });
  await inCase(inspects, [`--inspect=127.0.0.1:${inspectPort}`], {}, async (app, who) => {
    await running(app, who);
    await until("the inspector", () => listening(inspectPort));
    ok("  with the --inspect fuse on, it listens", true);
  });
  const debugPort = await freePort();
  await refusedAndSilent("--remote-debugging-port", debugPort);
  // Chromium on Windows takes a slash for the two dashes.
  if (WINDOWS) await refusedAndSilent("/remote-debugging-port", debugPort);
  await inCase(unguarded, [`--remote-debugging-port=${debugPort}`], {}, async () => {
    await until("DevTools", () => listening(debugPort));
    ok("  without the refusal it listens: Electron has no fuse for this one", true);
  });

  // Chromium takes white space off an argument before it reads it.
  await inCase(build, [" --no-sandbox"], {}, async (app) => {
    await until("the app to refuse", () => app.code() !== undefined);
    ok(
      "--no-sandbox behind a space: refused by name",
      app.said().includes("does not take --no-sandbox"),
    );
  });

  // Electron switches its sandbox off for a variable too, before the app's first line.
  const unsafe = { ELECTRON_DISABLE_SANDBOX: "1" };
  if (build.program !== build.start) {
    await inCase(build, [], unsafe, async (app, who) => {
      await running(app, who);
      const seen = await until("the window's process", () => pages(work, app));
      ok(
        "ELECTRON_DISABLE_SANDBOX: through the start script the app starts, and its pages are in the sandbox",
        seen.every((page) => page.sandboxed),
      );
    });
  }
  await inCase(past(build), [], unsafe, async (app, who) => {
    // Where it is said in a box, the app stays until somebody closes that.
    await until("the app to refuse", () => app.said().includes("ELECTRON_DISABLE_SANDBOX"));
    await sleep(2000);
    ok(
      "ELECTRON_DISABLE_SANDBOX: the program itself says why it does not start, and starts nothing",
      record(who.home) === undefined,
    );
  });
  await inCase(past(unguarded), [], unsafe, async (app, who) => {
    // The copy without the guard keeps the app's own environment, which is set too late for this.
    await running(app, who);
    if (process.platform === "linux") {
      const seen = await until("the window's process", () => pages(work, app));
      ok(
        "  without the refusal, its pages run outside the sandbox",
        seen.every((page) => !page.sandboxed),
      );
    } else {
      ok("  without the refusal it starts", true);
    }
  });

  // What opens the inspector of a running Node from outside: a signal, on Windows a call of Node's
  // own. With the fuse off the signal has its usual meaning, end, and the call finds no door.
  const way = WINDOWS ? "Node's call to open a running program's inspector" : "SIGUSR1";
  const askFor = (pid: number) => {
    if (!WINDOWS) return void process.kill(pid, "SIGUSR1");
    try {
      (process as unknown as { _debugProcess(pid: number): void })._debugProcess(pid);
    } catch (error) {
      say(`    the call failed: ${(error as Error).message}`);
    }
  };
  if (await listening(SIGNAL_PORT)) {
    say(`--  port ${SIGNAL_PORT} is in use on this computer: the test of ${way} is left out`);
  } else {
    for (const which of ["the app", "its engine"] as const) {
      const signal = async (on: Layout, opens: boolean) =>
        inCase(on, [], {}, async (app, who) => {
          await running(app, who);
          await sleep(1000);
          askFor(
            which === "the app" ? (app.child.pid as number) : (record(who.home)?.pid as number),
          );
          await sleep(2000);
          const open = await listening(SIGNAL_PORT);
          ok(
            opens
              ? "  with the --inspect fuse on, it opens one"
              : `${way}, for ${which}, opens no inspector`,
            open === opens,
          );
        });
      await signal(build, false);
      await signal(inspects, true);
    }
  }

  // The one variable that would swap the page the engine serves.
  const other = join(work, "other-page");
  mkdirSync(other);
  writeFileSync(join(other, "index.html"), "<!doctype html><p>OTHER PAGE</p>");
  await inCase(build, [], { TASKVILLE_WEB_DIR: other }, async (app, who) => {
    await running(app, who);
    const page = await (await fetch(`${record(who.home)?.url}/`)).text();
    ok("TASKVILLE_WEB_DIR does not swap the page", !page.includes("OTHER PAGE"));
  });
}
