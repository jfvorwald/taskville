// `pnpm desktop:build [--out <dir>]`: a test build of the desktop app for this system.
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { programCheck } from "../../engine/src/config/private-files.ts";
import { buildDesktop } from "./pack/build.ts";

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
    // Windows has no modes: a build takes the access list of the folder it is made in. Whether
    // another account can change it there is asked as the installer of the hooks asks it.
    if (process.platform !== "win32") return;
    const found = programCheck(join(folder, "Taskville.exe"));
    if (!("problem" in found)) return;
    // The sentence begins with the installer's subject, the program's hooks: only the reason is ours.
    const why = found.problem.slice(found.problem.indexOf(": ") + 2);
    console.warn(
      `Note: do not start the app from this folder: ${why}\n  Unpack the archive in your own user folder.`,
    );
  },
  (error: Error) => {
    console.error(`desktop:build: ${error.message}`);
    process.exitCode = 1;
  },
);
