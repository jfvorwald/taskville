// The notices that go with a build: every package whose code is in one of the bundles, with the
// license texts it ships. Which packages those are is taken from the modules the bundlers took, so
// nothing is listed by hand and nothing bundled is left out.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

/** A license, notice or copyright file, by its usual names. */
const TEXT = /^(licen[sc]e|copying|copyright|notice|unlicense)([-._].*)?$/i;

export interface Tools {
  vite: string;
  rolldown: string;
}

/** The folder of each package that gave a module to a bundle. */
export function packageDirs(moduleIds: Iterable<string>, tools: Tools): string[] {
  const dirs = new Set<string>();
  for (const id of moduleIds) {
    const path = id.replace(/^\0/, "").split("?")[0]?.split("\\").join("/") as string;
    const inPackage = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1];
    if (inPackage !== undefined) dirs.add(inPackage);
    else if (!id.startsWith("\0")) continue;
    // Code the tools put in themselves.
    else if (/^(vite\/|commonjs)/.test(path)) dirs.add(tools.vite);
    else if (/^rolldown[/:]/.test(path)) dirs.add(tools.rolldown);
    else throw new Error(`A bundle holds a module of unknown origin: ${path}`);
  }
  return [...dirs].sort();
}

/**
 * `extra` holds `<name>@<version>.txt` for a package that ships no text of its own: the text of
 * that version's repository. Another version is another file, so an update is looked at again.
 */
export function notices(dirs: readonly string[], extra?: string): string {
  const found = new Map<string, string>();
  for (const dir of dirs) {
    const real = existsSync(dir) ? realpathSync(dir) : dir;
    const { name, version, license } = JSON.parse(
      readFileSync(join(real, "package.json"), "utf8"),
    ) as { name: string; version: string; license?: string };
    const texts = readdirSync(real, { withFileTypes: true })
      .filter((entry) => entry.isFile() && TEXT.test(entry.name))
      .map((entry) => join(real, entry.name))
      .sort();
    const ours = extra === undefined ? "" : join(extra, `${name.replace("/", "+")}@${version}.txt`);
    if (texts.length === 0 && ours !== "" && existsSync(ours)) texts.push(ours);
    if (texts.length === 0) {
      throw new Error(`${name} ${version} has no license text; nothing may be built with it`);
    }
    const body = texts.map((file) => readFileSync(file, "utf8").replace(/\r\n?/g, "\n").trim());
    found.set(
      `${name} ${version}`,
      `${"=".repeat(78)}\n${name} ${version} (${license ?? "see below"})\n${"=".repeat(78)}\n\n${body.join("\n\n")}\n`,
    );
  }
  const list = [...found.keys()].sort();
  return (
    "Taskville includes these packages. Their licenses follow.\n" +
    "Electron, Chromium and Node.js have their own files beside this one.\n\n" +
    `${list.map((key) => found.get(key)).join("\n")}`
  );
}
