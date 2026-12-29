// A build is made in a folder of its own inside `--out`, and takes the place of the last one only
// once it is whole. It gets there by renaming, which replaces a link and never follows it.
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { basename, join, relative } from "node:path";

const found = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** Whether `manifest` is a plain file that says a build of this name wrote what is beside it. */
function ours(manifest: string, name: string): boolean {
  if (found(manifest)?.isFile() !== true) return false;
  try {
    const read = JSON.parse(readFileSync(manifest, "utf8")) as { format?: unknown; name?: unknown };
    return read.format === 1 && read.name === name;
  } catch {
    return false;
  }
}

/** The result is the same wherever it is made, so nothing in it may say where that was. */
function checkNamesNo(staging: string, name: string, manifest: string): void {
  const files = readdirSync(join(staging, name), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  for (const file of [...files, join(staging, manifest)]) {
    if (readFileSync(file).includes(basename(staging))) {
      throw new Error(`${relative(staging, file)} names the folder it was made in`);
    }
  }
}

/**
 * Has `make` write the folder `name`, the archive and the manifest into a new folder, and puts
 * them into `out` in the place of the last ones. Where anything fails, those stay as they were.
 */
export async function replaceBuild(
  out: string,
  name: string,
  archive: string,
  make: (staging: string) => Promise<void>,
): Promise<void> {
  const manifest = `${name}.manifest.json`;
  // The manifest last: until then the old one stands, and what fails before is put back.
  const names = [name, archive, manifest];
  const taken = names.some((one) => found(join(out, one))?.isSymbolicLink() === false);
  if (taken && !ours(join(out, manifest), name)) {
    throw new Error(
      `${out} holds a ${name} that no build of ours wrote; remove it or choose another --out`,
    );
  }
  // Only this account can reach into it, and it is on the file system of where it ends up.
  const staging = mkdtempSync(join(out, ".building-"));
  try {
    await make(staging);
    checkNamesNo(staging, name, manifest);
    // Moved away first: a folder cannot be renamed onto one that holds anything.
    const aside = mkdtempSync(join(out, ".replaced-"));
    const last = [name, archive].filter((one) => found(join(out, one)));
    const placed: string[] = [];
    try {
      for (const one of last) renameSync(join(out, one), join(aside, one));
      for (const one of names) {
        renameSync(join(staging, one), join(out, one));
        placed.push(one);
      }
    } catch (error) {
      for (const one of placed) rmSync(join(out, one), { recursive: true, force: true });
      for (const one of last) {
        if (found(join(aside, one))) renameSync(join(aside, one), join(out, one));
      }
      rmdirSync(aside);
      throw error;
    }
    rmSync(aside, { recursive: true, force: true });
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
