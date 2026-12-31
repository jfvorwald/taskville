// One folder that starts with no Node, no pnpm and no checkout, and its archive: the Electron
// download that is pinned and checked, under the name Taskville, with our files in it
// (docs/tasks/M13.08.md). Built for the system this runs on. Nothing is signed with an identity and
// nothing is sent anywhere.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  checkLockfile,
  copyTree,
  fingerprint,
  git,
  json,
  resolveTools,
  sha256,
  stagePackage,
} from "../../../../scripts/release/src/release.ts";
import { electronPath } from "../electron.ts";
import { bundleMain, nodeForHooks, pageFiles, toolDirs } from "./bundle.ts";
import { closeCompileCache } from "./compile-cache.ts";
import { type Fuse, readFuses, writeFuses } from "./fuses.ts";
import { ARTWORK, icns, ico, iconPng } from "./icon.ts";
import { layOut } from "./layout.ts";
import { notices, packageDirs } from "./licenses.ts";
import { closeModes, type Entry, listing, problemsOf } from "./listing.ts";
import { nodeRuntime } from "./node.ts";
import { replaceBuild } from "./publish.ts";
import { brandedWindows } from "./windows.ts";

/** What the finished binary no longer does, whatever it is started with. */
export const CLOSED: Partial<Record<Fuse, boolean>> = {
  runAsNode: false,
  nodeOptions: false,
  nodeCliInspect: false,
};

export interface Build {
  folder: string;
  archive: string;
  manifest: string;
  id: string;
}

export interface Manifest {
  format: 1;
  name: string;
  id: string;
  version: string;
  commit: string;
  dirty?: true;
  electron: string;
  node: string;
  files: Entry[];
}

const PACKAGED = "apps/desktop/packaged";

/** The unpacked download, around the program that `electron` names. */
function electronDist(): string {
  const program = electronPath();
  return program.slice(0, program.lastIndexOf(`${sep}dist${sep}`) + `${sep}dist`.length);
}

function archiveFolder(out: string, name: string, archive: string): void {
  if (process.platform === "linux") {
    // The same content gives the same archive: sorted, without owners or times.
    execFileSync("tar", [
      "--sort=name",
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "--mtime=@499162500",
      "--use-compress-program=gzip -n",
      "-cf",
      archive,
      "-C",
      out,
      name,
    ]);
  } else if (process.platform === "darwin") {
    execFileSync("ditto", ["-c", "-k", "--keepParent", join(out, name, "Taskville.app"), archive]);
  } else {
    // Windows' own tar writes a zip where the name asks for one. By its whole path: another `tar`
    // on PATH, such as the one of Git, takes `C:` for another computer. Only names go to it, so a
    // folder with any letters in it stays in the working folder, which Windows hands over whole.
    const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    execFileSync(tar, ["-a", "-cf", basename(archive), name], { cwd: out });
  }
}

export async function buildDesktop(root: string, outDir: string): Promise<Build> {
  const { platform, arch } = process;
  if (platform !== "linux" && platform !== "darwin" && platform !== "win32") {
    throw new Error(`There is no build for ${platform}`);
  }
  const name = `Taskville-${platform}-${arch}`;
  const archiveName = `${name}${platform === "linux" ? ".tar.gz" : ".zip"}`;
  mkdirSync(outDir, { recursive: true });
  const out = realpathSync(outDir);
  let id = "";
  await replaceBuild(out, name, archiveName, async (staging) => {
    id = await make(root, staging, out, platform, name, join(staging, archiveName));
  });
  return {
    folder: join(out, name),
    archive: join(out, archiveName),
    manifest: join(out, `${name}.manifest.json`),
    id,
  };
}

/** Writes the folder, its archive and its manifest into `staging`; returns the build's id. */
async function make(
  root: string,
  staging: string,
  out: string,
  platform: "linux" | "darwin" | "win32",
  name: string,
  archive: string,
): Promise<string> {
  const folder = join(staging, name);
  const lockfile = checkLockfile(root);
  const commit = git(root, "rev-parse", "HEAD");
  const dirty = git(root, "status", "--porcelain") !== "";
  const { version } = JSON.parse(readFileSync(join(root, "apps/cli/package.json"), "utf8")) as {
    version: string;
  };
  const dist = electronDist();
  const electron = readFileSync(join(dist, "version"), "utf8").trim();
  const node = nodeRuntime();
  const tools = resolveTools(root);
  const artwork = readFileSync(join(root, ARTWORK.file));

  const work = mkdtempSync(join(tmpdir(), "tv-desktop-build-"));
  try {
    // The engine, the command line, the web client and the hooks: the release's own package.
    const stage = join(work, "engine");
    mkdirSync(stage);
    const hooks = nodeForHooks(platform);
    const modules = await stagePackage({ root, stage, work, tools, version, plugin: hooks });
    hooks.check();
    const environment = "development";
    const files = fingerprint(stage);
    const id = sha256(
      JSON.stringify({ format: 1, version, environment, commit, dirty, lockfile, files }),
    ).slice(0, 16);
    writeFileSync(
      join(stage, "release.json"),
      json({ id, version, commit, environment, ...(dirty ? { dirty } : {}) }),
    );

    const at = layOut({ platform, dist, folder, version });

    mkdirSync(at.app);
    writeFileSync(
      join(at.app, "package.json"),
      json({
        name: "taskville",
        productName: "Taskville",
        version,
        private: true,
        license: "MIT",
        type: "module",
        main: "entry.js",
      }),
    );
    copyFileSync(join(root, PACKAGED, "entry.js"), join(at.app, "entry.js"));
    for (const [entry, file] of [
      [`${PACKAGED}/guard.ts`, "guard.js"],
      [`${PACKAGED}/environment.ts`, "environment.js"],
      ["apps/desktop/src/shell/main.ts", "apps/desktop/src/shell/main.js"],
    ] as const) {
      mkdirSync(dirname(join(at.app, file)), { recursive: true });
      modules.push(...(await bundleMain(root, tools.rolldown, entry, join(at.app, file))));
    }
    for (const file of pageFiles(root)) {
      mkdirSync(dirname(join(at.app, file)), { recursive: true });
      copyFileSync(join(root, file), join(at.app, file));
    }
    copyTree(stage, join(at.app, "engine"));
    writeFileSync(join(at.app, "icon.png"), iconPng(artwork, 512));

    const runtime = join(at.node, platform === "win32" ? "node.exe" : "bin/node");
    mkdirSync(dirname(runtime), { recursive: true });
    copyFileSync(node.binary, runtime);
    chmodSync(runtime, 0o755);
    copyFileSync(node.license, join(at.node, "LICENSE"));

    mkdirSync(at.licenses, { recursive: true });
    copyFileSync(join(root, "LICENSE"), join(at.licenses, "Taskville.txt"));
    writeFileSync(
      join(at.licenses, "NOTICES.txt"),
      notices(packageDirs(modules, toolDirs(root)), join(root, PACKAGED, "licenses")),
    );

    if (platform === "linux") {
      copyFileSync(join(root, PACKAGED, "Taskville.sh"), join(folder, "Taskville"));
      chmodSync(join(folder, "Taskville"), 0o755);
    } else if (platform === "darwin") {
      writeFileSync(join(folder, "Taskville.app/Contents/Resources/taskville.icns"), icns(artwork));
    }

    /** What the build does to the program: on every system the fuses, on Windows two things more. */
    const rewritten = async (program: Buffer) => {
      const bytes =
        platform === "win32" ? await brandedWindows(program, ico(artwork), version) : program;
      writeFuses(bytes, CLOSED);
      // Elsewhere the start script takes the variable away, or there is none to do it (macOS).
      if (platform === "win32") closeCompileCache(bytes);
      return bytes;
    };
    writeFileSync(at.binary, await rewritten(readFileSync(at.binary)));
    closeModes(folder);

    const source = at.from.get(relative(folder, at.binary).split(sep).join("/")) as string;
    checkContents(folder, at, dist, {
      runtime,
      runtimeSource: node.binary,
      program: sha256(await rewritten(readFileSync(join(dist, source)))),
      // A temporary folder may be named in a short form, as on Windows: both names are looked for.
      paths: [root, homedir(), work, out].flatMap((path) => [path, realpathSync.native(path)]),
    });

    if (platform === "darwin") {
      const app = join(folder, "Taskville.app");
      // An ad-hoc signature, no identity: Apple silicon starts nothing whose signature is broken,
      // and the fuses and names above broke the one the download had.
      execFileSync("codesign", ["--force", "--deep", "--sign", "-", app]);
      execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
    }

    const manifest: Manifest = {
      format: 1,
      name,
      id,
      version,
      commit,
      ...(dirty ? { dirty } : {}),
      electron,
      node: node.version,
      files: listing(folder),
    };
    writeFileSync(join(staging, `${name}.manifest.json`), json(manifest));
    archiveFolder(staging, name, archive);
    return id;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Every file is either the download's, unchanged (the program as the build rewrites it), or one of
 * ours that may be there and names no folder of this computer.
 */
function checkContents(
  folder: string,
  at: ReturnType<typeof layOut>,
  dist: string,
  checks: { runtime: string; runtimeSource: string; program: string; paths: string[] },
): void {
  const problems: string[] = [];
  const ours: { path: string; content: Buffer }[] = [];
  const binary = relative(folder, at.binary).split(sep).join("/");
  const runtime = relative(folder, checks.runtime).split(sep).join("/");
  const closed = readFuses(readFileSync(at.binary));
  for (const fuse of Object.keys(CLOSED) as Fuse[]) {
    if (closed[fuse] !== CLOSED[fuse]) problems.push(`the ${fuse} fuse is not closed`);
  }
  for (const { path, sha256: hash } of listing(folder)) {
    if (hash === undefined) continue;
    const source = at.from.get(path);
    if (path === runtime) {
      if (hash !== sha256(readFileSync(checks.runtimeSource))) {
        problems.push(`${path} is not the pinned Node`);
      }
    } else if (source === undefined) {
      ours.push({ path, content: readFileSync(join(folder, path)) });
    } else if (path === binary) {
      if (hash !== checks.program) {
        problems.push(`${path} differs from the download by more than the build rewrites`);
      }
    } else if (hash !== sha256(readFileSync(join(dist, source)))) {
      problems.push(`${path} differs from the download`);
    }
  }
  const forbidden = checks.paths.flatMap((path) => {
    const real = resolve(path);
    return [real, real.split("\\").join("/"), real.split("\\").join("\\\\")];
  });
  problems.push(...problemsOf(ours, { paths: [...new Set(forbidden)] }));
  if (problems.length > 0) throw new Error(`The build may not be used:\n${problems.join("\n")}`);
}
