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
import { closeAll, dropAll, HERE, onStop, ROOT, Stack, throwaway } from "./lib/proc.ts";

const { values, positionals } = parseArgs({
  // With `--check`: the names of the test files to run, where not all of them.
  allowPositionals: true,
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
 * Runs node on `args` in place of this process, which waits and gives its exit code. The child is
 * in a group of its own, so a signal comes here alone, from a terminal or sent to this process, and
 * goes on to the child's whole group, once.
 */
function instead(args: string[], env: NodeJS.ProcessEnv): void {
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
    env,
  });
  onStop((signal) => {
    try {
      process.kill(-(child.pid as number), signal);
    } catch {
      // It has ended.
    }
  });
  child.on("exit", (code) => {
    // Vitest gives a worker half a second to tidy up and then kills it.
    dropAll();
    process.exit(code ?? 130);
  });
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
  instead([import.meta.filename, ...process.argv.slice(2)], dropProxy({ ...process.env }));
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
      ...positionals,
    ],
    {
      ...process.env,
      ...browser,
      TMPDIR: "/var/tmp",
      // One folder around those of the checks, which this process removes after them.
      REHEARSAL_TMP: throwaway(new Stack()),
    },
  );
} else if (values.measure || values.memory) {
  const { measure } = await import("./measure.ts");
  if (values.measure) console.log("Counting one real minute of each moment. Ctrl-C ends it.");
  await run(130, () => measure(values.memory ? "memory" : "minutes"));
} else {
  const { demonstrate } = await import("./demo.ts");
  await run(0, () => demonstrate(values.page ?? join(HERE, "stand-in")));
}
