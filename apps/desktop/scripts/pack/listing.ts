// What is in a built folder: the list with sizes, hashes and modes, the modes it may have, and
// what may not be packed at all.
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

export interface Entry {
  path: string;
  /** Not for a link. */
  mode?: number;
  size?: number;
  sha256?: string;
  link?: string;
}

/** Everything in `folder`, itself included as ".", sorted by path. */
export function listing(folder: string): Entry[] {
  const entries: Entry[] = [];
  const walk = (path: string) => {
    const full = join(folder, path);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) entries.push({ path, link: readlinkSync(full) });
    else if (stat.isDirectory()) {
      entries.push({ path, mode: stat.mode & 0o7777 });
      for (const name of readdirSync(full)) walk(path === "." ? name : `${path}/${name}`);
    } else if (stat.isFile()) {
      const content = readFileSync(full);
      entries.push({
        path,
        mode: stat.mode & 0o7777,
        size: content.length,
        sha256: createHash("sha256").update(content).digest("hex"),
      });
    } else throw new Error(`Neither a file, a folder nor a link: ${path}`);
  };
  walk(".");
  return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Folders and programs 755, files 644, whatever the umask of the build or of the download: `init`
 * and the hooks refuse a program that group or others can change.
 */
export function closeModes(folder: string): void {
  for (const { path, mode } of listing(folder)) {
    if (mode === undefined) continue;
    const full = join(folder, path);
    chmodSync(full, lstatSync(full).isDirectory() || mode & 0o111 ? 0o755 : 0o644);
  }
}

/** Names of what belongs to developing and not to the app. */
const NOT_PACKED =
  /(^|\/)(tests?|__tests__|fixtures|e2e|docs|specs)\/|(^|\/)\.(env|git)|\.(test|spec)\.|\.(map|ts|tsx|md)$/;

/** Why files of ours may not be packed; `machine.paths` are folders no file may name. */
export function problemsOf(
  files: readonly { path: string; content: Buffer }[],
  machine: { paths: readonly string[] },
): string[] {
  const named = [...machine.paths, "sourceMappingURL="].filter((text) => text.length > 3);
  return files.flatMap(({ path, content }) => {
    if (NOT_PACKED.test(path)) return [`${path} does not belong in a build`];
    const found = named.find((text) => content.includes(text));
    return found === undefined ? [] : [`${path} holds ${JSON.stringify(found)}`];
  });
}
