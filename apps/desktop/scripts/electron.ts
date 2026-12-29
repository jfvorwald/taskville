// Electron is not part of `pnpm install`: it is pinned in ../electron, which is not a workspace
// member, and fetched by the first `pnpm desktop` or `pnpm test:desktop`.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pnpmStart } from "../../engine/src/config/programs.ts";

export const APP_DIR = fileURLToPath(new URL("../", import.meta.url));
const PIN = join(APP_DIR, "electron", "package.json");

/** The Electron executable, fetched first if it is not there. */
export function electronPath(): string {
  const wanted = (JSON.parse(readFileSync(PIN, "utf8")) as { dependencies: { electron: string } })
    .dependencies.electron;
  const require = createRequire(PIN);
  let have: string | undefined;
  try {
    have = (require("electron/package.json") as { version: string }).version;
  } catch {
    have = undefined;
  }
  if (have !== wanted) {
    console.log(`Fetching Electron ${wanted} (first time only)...`);
    const { command, args, shell } = pnpmStart([
      "install",
      "--frozen-lockfile",
      "--ignore-workspace",
    ]);
    const done = spawnSync(command, args, {
      cwd: join(APP_DIR, "electron"),
      stdio: "inherit",
      shell,
    });
    if (done.status !== 0) throw new Error("Electron could not be installed");
  }
  // The download is checked against the checksums in the package, never against remote ones.
  delete process.env.electron_use_remote_checksums;
  delete process.env.npm_config_electron_use_remote_checksums;
  return require("electron") as string;
}
