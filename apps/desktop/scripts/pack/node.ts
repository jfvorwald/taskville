// The Node that goes into a build for the installed hooks: the one pinned in ../../node, which pnpm
// downloads from nodejs.org and checks against the hashes in that folder's lockfile.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pnpmStart } from "../../../engine/src/config/programs.ts";

const DIR = fileURLToPath(new URL("../../node/", import.meta.url));

export interface NodeRuntime {
  version: string;
  binary: string;
  license: string;
}

export function nodeRuntime(): NodeRuntime {
  const wanted = (
    JSON.parse(readFileSync(join(DIR, "package.json"), "utf8")) as {
      dependencies: { node: string };
    }
  ).dependencies.node.replace("runtime:", "");
  const installed = join(DIR, "node_modules", "node");
  const binary = process.platform === "win32" ? "node.exe" : join("bin", "node");
  const have = () => {
    try {
      const { version } = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
      return version === wanted && existsSync(join(installed, binary));
    } catch {
      return false;
    }
  };
  if (!have()) {
    const { command, args, shell } = pnpmStart([
      "install",
      "--frozen-lockfile",
      "--ignore-workspace",
    ]);
    const done = spawnSync(command, args, { cwd: DIR, stdio: "inherit", shell });
    if (done.status !== 0 || !have()) throw new Error(`Node ${wanted} could not be fetched`);
  }
  return {
    version: wanted,
    binary: realpathSync(join(installed, binary)),
    license: realpathSync(join(installed, "LICENSE")),
  };
}
