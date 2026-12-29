import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { composeServe, writeRuntimeInfo } from "../../cli/src/commands/serve.ts";
import { startServer } from "../../engine/src/http/server.ts";
import { CODES_FILE } from "./codes.ts";

// The e2e engine: the same composition as `taskville serve --headless` (routes, auth, static
// hosting of apps/web/dist), on a fixed port with a throwaway home. The one-time pairing codes
// are issued in-process, exactly as `serve` does, and written to a file for the tests to read;
// the engine has no route that mints a code.
const port = Number(process.env.E2E_PORT ?? 4817);
const home = mkdtempSync(join(tmpdir(), "taskville-e2e-"));

const parts = composeServe(
  {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    env: {},
    cwd: home,
  },
  home,
  port,
);
mkdirSync(dirname(CODES_FILE), { recursive: true });
// One single-use code per name. `taskville serve` keeps at most five outstanding codes and drops
// the oldest, so the codes of the spec this run is for (E2E_SPEC, set by e2e/run.ts) are issued
// last and always survive; the smoke spec uses `paired` and `fresh`, every other spec its own name.
// The root web config (E2E_SPEC `web`) runs the miniature spec too, so both its codes survive.
// `miniature` is issued first, so that it pushes no other spec's code out of the default order.
const CODE_NAMES = [
  "miniature",
  "paired",
  "fresh",
  "interaction",
  "celebrations",
  "accessibility",
  "movement",
  "breaks",
  "lighting",
  "web",
];
const spec = process.env.E2E_SPEC ?? "";
const TOGETHER: Record<string, string[]> = {
  smoke: ["paired", "fresh"],
  web: ["miniature", "web"],
};
const mine = TOGETHER[spec] ?? (CODE_NAMES.includes(spec) ? [spec] : []);
const order = [...CODE_NAMES.filter((name) => !mine.includes(name)), ...mine];
const codes: Record<string, string> = {};
for (const name of order) codes[name] = parts.pairing.issueCode();
writeFileSync(
  CODES_FILE,
  // `home` lets a test run CLI producers (`taskville demo start --home`) against this engine.
  JSON.stringify({ ...codes, home }),
);
const server = await startServer({ app: parts.app, port });
// The CLI producers send this home's token only to the engine recorded in it.
writeRuntimeInfo(home, `http://127.0.0.1:${server.port}`, new Date(), false, parts.proof);
process.stdout.write(`e2e engine listening on http://127.0.0.1:${server.port}\n`);

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await parts.close();
  await server.close().catch(() => {});
  rmSync(home, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
