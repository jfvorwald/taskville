// `pnpm rehearse:watch` (M12.07): the watch-only live view on this computer alone, with invented
// data.
//
//   pnpm rehearse:watch --check            the proofs, about a minute
//   pnpm rehearse:watch --measure          the figures of one minute each, and the latency
//   pnpm rehearse:watch --memory           the relay's memory over ten minutes of Busy
//   pnpm rehearse:watch [--page <folder>]  everything at once, with a link to the page

import { spawn } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { HERE, ROOT } from "./lib/proc.ts";

const { values } = parseArgs({
  options: {
    check: { type: "boolean" },
    measure: { type: "boolean" },
    memory: { type: "boolean" },
    page: { type: "string" },
  },
});

if (values.check) {
  const vitest = spawn(
    process.execPath,
    [
      join(ROOT, "node_modules", "vitest", "vitest.mjs"),
      "run",
      "--config",
      join(HERE, "vitest.config.ts"),
      "--disableConsoleIntercept",
    ],
    { cwd: ROOT, stdio: "inherit", env: { ...process.env, TMPDIR: "/var/tmp" } },
  );
  vitest.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
} else if (values.measure || values.memory) {
  const { measure } = await import("./measure.ts");
  await measure(values.memory ? "memory" : "minutes");
} else {
  const { demonstrate } = await import("./demo.ts");
  await demonstrate(values.page ?? join(HERE, "stand-in"));
}
