// The build as it is: how it starts, and what its surroundings cannot make it do. Every "it does
// not" is paired with a copy that has one thing switched back on and does.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { readFuses } from "../pack/fuses.ts";
import {
  argsFor,
  end,
  freePort,
  type Layout,
  listening,
  locks,
  ok,
  type Person,
  pairings,
  part,
  person,
  processes,
  programOf,
  record,
  type Started,
  say,
  sleep,
  start,
  until,
  variant,
} from "./kit.ts";

/** Node opens its debugger here when a signal asks for it. */
const SIGNAL_PORT = 9229;

export async function startAndQuit(build: Layout, work: string): Promise<void> {
  part("The build as it is: started as a person starts it, without a driver");
  const who = person(join(work, "final-person"));
  const port = await freePort();
  const at = Date.now();
  const app = start(build.start, argsFor(who, port), who.env);
  try {
    await until(
      "an engine that was paired with",
      () => record(who.home) && pairings(who.home),
      60_000,
    );
    say(`    from start to the paired window: ${((Date.now() - at) / 1000).toFixed(1)} s`);
    const engine = record(who.home) as { url: string; pid: number };
    const token = readFileSync(join(who.home, "token"), "utf8").trim();
    const health = await fetch(`${engine.url}/health`, {
      headers: { authorization: `Bearer ${token}` },
    });
    ok(`the engine answers /health (${health.status}, with the home's token)`, health.ok);
    ok("it runs under the build's own program", programOf(engine.pid).startsWith(build.root));
    ok("and was paired with once", pairings(who.home) === 1);
    // Else "no process is left" below would say nothing: they are found by the program they run.
    const running = processes(build.root).length;
    ok(`the app and its engine are seen running (${running} processes)`, running >= 2);
    // What a session end or a shutdown sends.
    app.child.kill("SIGTERM");
    await until("the app to leave", () => app.code() !== undefined);
    await until(
      "no process of the app",
      () => processes(build.root, app.child.pid).length === 0,
      20_000,
    );
    ok(`asked to end, it leaves no process, record or lock`, locks(who).length === 0);
  } finally {
    await end(app, build.root);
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
  // of the app, and no fuse covers it. Only the start script, which Linux alone has, comes first.
  if (build.program !== build.start) {
    for (const [on, made] of [
      [build, false],
      [past(build), true],
    ] as const) {
      const cache = join(work, `compile-cache-${cases}`);
      await inCase(on, [], { NODE_COMPILE_CACHE: cache }, async (app, who) => {
        await running(app, who);
        ok(
          made
            ? "  started past the script, the program's Node writes into that folder"
            : "NODE_COMPILE_CACHE: through the start script nothing reads or makes that folder",
          existsSync(cache) === made,
        );
      });
    }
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
  await inCase(unguarded, [`--remote-debugging-port=${debugPort}`], {}, async () => {
    await until("DevTools", () => listening(debugPort));
    ok("  without the refusal it listens: Electron has no fuse for this one", true);
  });

  // The signal that opens Node's inspector. With the fuse off it has its usual meaning: end.
  if (await listening(SIGNAL_PORT)) {
    say(`--  port ${SIGNAL_PORT} is in use on this computer: the SIGUSR1 test is left out`);
  } else {
    for (const which of ["the app", "its engine"] as const) {
      const signal = async (on: Layout, opens: boolean) =>
        inCase(on, [], {}, async (app, who) => {
          await running(app, who);
          await sleep(1000);
          process.kill(
            which === "the app" ? (app.child.pid as number) : (record(who.home)?.pid as number),
            "SIGUSR1",
          );
          await sleep(2000);
          const open = await listening(SIGNAL_PORT);
          ok(
            opens
              ? "  with the --inspect fuse on, it opens one"
              : `SIGUSR1 to ${which} opens no inspector`,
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
