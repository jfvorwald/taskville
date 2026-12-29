// The archive that the proof unpacks and then starts. Its manifest lies beside it, so whoever can
// change one can change both: they are taken only from where nobody else can, and only once.
import { copyFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { programCheck } from "../../../engine/src/config/private-files.ts";

/** The archive of the build in `folder`. */
export const archiveOf = (folder: string): string =>
  `${folder}${process.platform === "linux" ? ".tar.gz" : ".zip"}`;

/**
 * On Windows, why another account may change this file, or undefined. A build has no modes there: it
 * takes the access list of the folder it is made in. Asked as the installer of the hooks asks it.
 */
export function othersMayChange(file: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  const found = programCheck(file);
  // The sentence begins with the installer's subject, the program's hooks: only the reason is ours.
  return "problem" in found ? found.problem.slice(found.problem.indexOf(": ") + 2) : undefined;
}

/** Copies the archive and the manifest of `folder` into the new folder `into`, for good. */
export function ownCopy(folder: string, into: string): string {
  const files = [archiveOf(folder), `${folder}.manifest.json`];
  for (const file of files) {
    const why = othersMayChange(file);
    if (why === undefined) continue;
    throw new Error(
      `Nothing is started from ${file}: ${why}\n  Build it again in your own user folder, with pnpm desktop:build --out <folder>.`,
    );
  }
  mkdirSync(into, { mode: 0o700 });
  for (const file of files) copyFileSync(file, join(into, basename(file)));
  return join(into, basename(folder));
}
