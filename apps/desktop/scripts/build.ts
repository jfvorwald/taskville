// `pnpm desktop:build [--out <dir>]`: a test build of the desktop app for this system.
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildDesktop } from "./pack/build.ts";
import { othersMayChange } from "./proof/archive.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
// pnpm runs scripts from the checkout: a relative folder is meant from where the person is.
const from = process.env.INIT_CWD ?? process.cwd();
const { values } = parseArgs({ options: { out: { type: "string" } } });
const out = values.out === undefined ? join(root, ".releases/desktop") : resolve(from, values.out);

buildDesktop(root, out).then(
  ({ folder, archive, manifest, id }) => {
    const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
    console.log(`Build ${id}: unsigned, for testing.`);
    console.log(`Folder:   ${folder}`);
    console.log(`Archive:  ${archive} (${mb(statSync(archive).size)})`);
    console.log(`Manifest: ${manifest}`);
    const why = othersMayChange(join(folder, "Taskville.exe"));
    if (why === undefined) return;
    console.warn(
      `Note: do not start the app from this folder: ${why}\n  The archive can be changed there as well. Build it again in your own user folder, with pnpm desktop:build --out <folder>.`,
    );
  },
  (error: Error) => {
    console.error(`desktop:build: ${error.message}`);
    process.exitCode = 1;
  },
);
