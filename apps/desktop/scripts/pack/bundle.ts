// The app's main process and its guard as plain JavaScript, and what differs from a checkout.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { codedModules } from "../../../../scripts/release/src/release.ts";

const CLI = '"../../../cli/src/main.ts"';
/** `<app>/apps/desktop/src/shell/main.js` to the packed command line. */
const PACKED_CLI = '"../../../../engine/bin/taskville.js"';
/** Relative to the module, and packed at the same place beside it. */
const STAYS = /new URL\("\.\/page\/[^"]*", import\.meta\.url\)/g;

/**
 * A module of the app as it goes into the bundle. The bundle is one file in the place of
 * `shell/main.ts`, so a module that finds a file from its own place has to be one we know.
 */
export function desktopSource(file: string, code: string): string {
  const next = code.replaceAll(CLI, PACKED_CLI);
  const rest = next.replace(STAYS, "").replaceAll(`new URL(${PACKED_CLI}, import.meta.url)`, "");
  if (/import\.meta\b/.test(rest)) {
    throw new Error(`${file} finds something from its own place, which the build does not know`);
  }
  return next;
}

/**
 * The installer writes the Node it runs in into the hooks. In the build it runs in Electron, which
 * is no Node here (its fuse is closed), so the hooks get the Node that is packed with the app.
 */
export function nodeForHooks(platform: NodeJS.Platform) {
  const beside = platform === "win32" ? "../../../node/node.exe" : "../../../node/bin/node";
  const node = `process.getBuiltinModule("node:url").fileURLToPath(new URL("${beside}", import.meta.url))`;
  const reached = new Set<string>();
  return {
    name: "taskville-node-for-hooks",
    transform(code: string, id: string): { code: string; map: null } | null {
      const path = id.split("\\").join("/");
      if (!path.includes("/apps/cli/src/") || !code.includes("process.execPath")) return null;
      reached.add(posix.basename(path));
      return { code: code.replaceAll("process.execPath", node), map: null };
    },
    check(): void {
      // The last writes the hooks on Windows.
      for (const file of ["install.ts", "install-settings.ts", "install-windows.ts"]) {
        if (!reached.has(file)) throw new Error(`No Node path was found to replace in ${file}`);
      }
    },
  };
}

/** The tracked files of the app's own page, and what their HTML loads from elsewhere. */
export function pageFiles(root: string): string[] {
  const tracked = execFileSync("git", ["ls-files", "--", "apps/desktop/src/shell/page"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  const files = new Set(tracked);
  for (const html of tracked.filter((file) => file.endsWith(".html"))) {
    for (const [, named] of readFileSync(join(root, html), "utf8").matchAll(
      /(?:href|src)="([^"]*)"/g,
    )) {
      const file = posix.join(posix.dirname(html), named as string);
      if (file.startsWith("..")) throw new Error(`${html} loads a file outside the repository`);
      readFileSync(join(root, file));
      files.add(file);
    }
  }
  return [...files].sort();
}

interface RolldownApi {
  rolldown(options: unknown): Promise<{
    write(options: unknown): Promise<{ output: Parameters<typeof codedModules>[0] }>;
    close(): Promise<void>;
  }>;
}

/** Bundles one entry for Electron's main process. Returns the modules that went in. */
export async function bundleMain(
  root: string,
  rolldownPath: string,
  entry: string,
  file: string,
): Promise<string[]> {
  const { rolldown } = (await import(pathToFileURL(rolldownPath).href)) as RolldownApi;
  const bundle = await rolldown({
    input: join(root, entry),
    cwd: root,
    platform: "node",
    external: [/^node:/, "electron"],
    resolve: { modules: [join(root, "apps/desktop/node_modules"), "node_modules"] },
    plugins: [
      {
        name: "taskville-desktop-paths",
        transform(code: string, id: string) {
          // Code the bundler makes itself is no file of ours.
          if (id.startsWith("\0")) return null;
          const path = relative(root, id).split("\\").join("/");
          if (path.startsWith("apps/desktop/"))
            return { code: desktopSource(path, code), map: null };
          if (!path.includes("node_modules/") && /import\.meta\b/.test(code)) {
            throw new Error(`${path} finds something from its own place, which the app cannot`);
          }
          return null;
        },
      },
    ],
    logLevel: "warn",
  });
  try {
    const { output } = await bundle.write({ file, format: "esm", sourcemap: false });
    return codedModules(output);
  } finally {
    await bundle.close();
  }
}

/** Where `vite` and `rolldown` are installed, for the notices of the code they put in. */
export function toolDirs(root: string): { vite: string; rolldown: string } {
  const fromWeb = createRequire(join(root, "apps/web/package.json"));
  const vite = fromWeb.resolve("vite/package.json");
  const rolldown = createRequire(vite).resolve("rolldown");
  const at = rolldown.lastIndexOf(join("node_modules", "rolldown"));
  return {
    vite: join(vite, ".."),
    rolldown: rolldown.slice(0, at + join("node_modules", "rolldown").length),
  };
}
