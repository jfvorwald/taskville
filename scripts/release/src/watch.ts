// The frozen release of the hosted watch relay (M12.09): the Worker as one file, the page's files,
// the example config and a manifest of them all. One commit and one set of tools give the same
// bytes, and the release ID is the hash of the manifest.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildWeb,
  checkLockfile,
  copyTree,
  filesIn,
  fingerprint,
  git,
  json,
  refuseSecrets,
  resolveTools,
  sha256,
} from "./release.ts";

export interface WatchBuildOptions {
  /** The repository to package. */
  root: string;
  /** Where `<releaseId>/` is written. */
  outDir: string;
  /** For tests alone, the command never sets it: build a tree with uncommitted changes. */
  allowDirty?: boolean;
  /** For tests alone: a prebuilt page in place of the build. */
  webDir?: string;
}

const WORKER = "apps/relay/src/worker/entry.ts";
const CONFIG = "apps/relay/src/worker/wrangler.example.jsonc";

interface Bundle {
  write(options: unknown): Promise<{ output: { imports?: string[]; dynamicImports?: string[] }[] }>;
}

/** The Worker as one ES module that imports nothing. */
async function bundleWorker(root: string, rolldownPath: string, file: string): Promise<void> {
  const { rolldown } = (await import(pathToFileURL(rolldownPath).href)) as {
    rolldown(options: unknown): Promise<Bundle>;
  };
  const bundle = await rolldown({
    input: join(root, WORKER),
    cwd: root,
    platform: "browser",
    resolve: { conditionNames: ["workerd", "worker", "browser", "import", "default"] },
    // Its comments would name where each module lies on the computer that built it.
    experimental: { attachDebugInfo: "none" },
    onLog: (level: string, log: { message: string }) => {
      // A module that was not found would be left as an import, and missing where it runs.
      if (level === "warn") throw new Error(`The Worker does not bundle cleanly: ${log.message}`);
    },
  });
  const { output } = await bundle.write({ file, format: "esm", sourcemap: false });
  const [chunk, ...more] = output;
  if (more.length > 0 || (chunk?.imports?.length ?? 0) + (chunk?.dynamicImports?.length ?? 0) > 0) {
    throw new Error("The Worker must be one file that imports nothing.");
  }
}

/** The page's files under `page`, with `index.html` for its own entry. `work` takes what the build
 * writes for itself, outside the release. */
function buildPage(
  root: string,
  vite: string,
  webDir: string | undefined,
  page: string,
  work: string,
): void {
  if (webDir !== undefined) copyTree(resolve(webDir), page);
  else {
    buildWeb(root, vite, page, work, "vite.watch.config.ts");
    renameSync(join(page, "watch.html"), join(page, "index.html"));
  }
  const files = filesIn(page);
  // The Worker serves these and no others.
  const other = files.find((file) => file !== "index.html" && !file.startsWith("assets/"));
  if (other !== undefined) throw new Error(`The Worker would not serve this page file: ${other}`);
  if (!files.includes("index.html")) throw new Error("The page has no index.html.");
  refuseSecrets(page);
}

function toolVersion(require: NodeJS.Require, name: string): string {
  const path = require.resolve(`${name}/package.json`);
  return (JSON.parse(readFileSync(path, "utf8")) as { version: string }).version;
}

/** Writes the folder, or finds it there already with the same bytes. Never changes one. */
function publish(stage: string, directory: string): void {
  if (existsSync(directory)) {
    const same =
      filesIn(directory).join("\n") === filesIn(stage).join("\n") &&
      filesIn(stage).every((file) =>
        readFileSync(join(directory, file)).equals(readFileSync(join(stage, file))),
      );
    if (!same) throw new Error(`${directory} exists and differs from this build; not overwriting.`);
    return;
  }
  copyTree(stage, directory);
}

export async function buildWatchRelease(
  options: WatchBuildOptions,
): Promise<{ id: string; directory: string }> {
  const { root, outDir, allowDirty = false } = options;
  const commit = git(root, "rev-parse", "HEAD");
  const dirty = git(root, "status", "--porcelain") !== "";
  if (dirty && !allowDirty) {
    throw new Error("The working tree has uncommitted changes; commit them first.");
  }
  const lockfile = checkLockfile(root);
  const tools = resolveTools(root);
  const fromWeb = createRequire(join(root, "apps/web/package.json"));
  const vitePackage = fromWeb.resolve("vite/package.json");

  const work = mkdtempSync(join(tmpdir(), "tv-watch-release-"));
  try {
    const stage = join(work, "release");
    mkdirSync(stage);
    await bundleWorker(root, tools.rolldown, join(stage, "worker.js"));
    buildPage(root, tools.vite, options.webDir, join(stage, "page"), work);
    copyFileSync(join(root, CONFIG), join(stage, "wrangler.example.jsonc"));

    const manifest = json({
      format: 1,
      commit,
      ...(dirty ? { dirty } : {}),
      lockfile: { sha256: lockfile },
      tools: {
        node: process.versions.node,
        vite: toolVersion(fromWeb, "vite"),
        rolldown: toolVersion(createRequire(vitePackage), "rolldown"),
      },
      files: fingerprint(stage),
    });
    const id = sha256(manifest).slice(0, 16);
    writeFileSync(join(stage, "manifest.json"), manifest);
    writeFileSync(join(stage, "release.json"), json({ id, commit, ...(dirty ? { dirty } : {}) }));

    // The tree must still be what was packaged.
    if (
      !allowDirty &&
      (git(root, "rev-parse", "HEAD") !== commit || git(root, "status", "--porcelain") !== "")
    ) {
      throw new Error("The repository changed during the build; run it again.");
    }
    const directory = join(resolve(outDir), id);
    publish(stage, directory);
    return { id, directory };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
