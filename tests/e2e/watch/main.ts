// `pnpm rehearse:watch` (M12.07): the watch-only live view on this computer alone, with invented
// data.
//
//   pnpm rehearse:watch --check            the proofs, about a minute
//   pnpm rehearse:watch --browser --page <folder> [--pictures <folder>]
//                                          the built page in a browser, about two minutes
//   pnpm rehearse:watch --measure          the figures of one minute each, and the latency
//   pnpm rehearse:watch --memory           the relay's memory over ten minutes of Busy
//   pnpm rehearse:watch [--page <folder>]  everything at once, with a link to the page

import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { dropProxy, proxied } from "./lib/direct.ts";
import { closeAll, HERE, onStop, ROOT } from "./lib/proc.ts";

const { values } = parseArgs({
  options: {
    check: { type: "boolean" },
    measure: { type: "boolean" },
    memory: { type: "boolean" },
    browser: { type: "boolean" },
    page: { type: "string" },
    pictures: { type: "string" },
  },
});

/**
 * Runs node on `args` in place of this process, which waits and gives its exit code. A terminal's
 * Ctrl-C reaches both; `passed` are the signals sent on besides, for one sent to this process alone.
 */
function instead(args: string[], env: NodeJS.ProcessEnv, passed: NodeJS.Signals[]): void {
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: "inherit", env });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => void (passed.includes(signal) && child.kill(signal)));
  }
  child.on("exit", (code) => process.exit(code ?? 1));
}

/** Runs `work` here. Ctrl-C closes everything it started, in the middle of whatever it does. */
async function run(stoppedCode: number, work: () => Promise<void>): Promise<void> {
  let stopped = false;
  onStop(() => {
    stopped = true;
    console.log("\nEnding.");
    void closeAll().then(() => process.exit(stoppedCode));
  });
  try {
    await work();
  } catch (error) {
    // What fails because it is being taken away is no news.
    if (stopped) return;
    console.error(error);
    await closeAll();
    process.exit(1);
  }
}

if (values.memory && process.platform !== "linux") {
  console.log("`--memory` reads /proc for the relay's memory: Linux only.");
  process.exitCode = 1;
} else if (proxied(process.env, process.execArgv)) {
  // Node takes a proxy up as it starts, so this goes on in a process that was told of none.
  // It takes a second Ctrl-C for the first one's echo, so all of them may be sent on.
  instead([import.meta.filename, ...process.argv.slice(2)], dropProxy({ ...process.env }), [
    "SIGINT",
    "SIGTERM",
    "SIGHUP",
  ]);
} else if (values.browser && values.page === undefined) {
  console.log("`--browser` needs the built watch page: name its folder with `--page`.");
  process.exitCode = 1;
} else if (values.check || values.browser) {
  const browser: NodeJS.ProcessEnv = values.browser
    ? {
        REHEARSAL_BROWSER: "1",
        REHEARSAL_PAGE: resolve(values.page as string),
        ...(values.pictures === undefined ? {} : { REHEARSAL_PICTURES: resolve(values.pictures) }),
      }
    : {};
  instead(
    [
      join(ROOT, "node_modules", "vitest", "vitest.mjs"),
      "run",
      "--config",
      join(HERE, "vitest.config.ts"),
      "--disableConsoleIntercept",
    ],
    { ...process.env, ...browser, TMPDIR: "/var/tmp" },
    // Vitest quits without cleaning up at a second Ctrl-C.
    ["SIGTERM"],
  );
} else if (values.measure || values.memory) {
  const { measure } = await import("./measure.ts");
  if (values.measure) console.log("Counting one real minute of each moment. Ctrl-C ends it.");
  await run(130, () => measure(values.memory ? "memory" : "minutes"));
} else {
  const { demonstrate } = await import("./demo.ts");
  await run(0, () => demonstrate(values.page ?? join(HERE, "stand-in")));
}
