// M12.09: the frozen release of the hosted watch relay. The same bytes from the same commit, also
// in another folder; a manifest that says what is in it; the page built from the checkout; nothing
// from a tree with uncommitted changes. Slow (it builds the page), so it runs with
// `pnpm test:release` and not in `pnpm check`.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SLOW = 600_000;

const scratch = mkdtempSync(join(tmpdir(), "tv-watch-release-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

function filesUnder(dir: string, prefix = ""): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      return entry.isDirectory() ? filesUnder(dir, name) : [name];
    })
    .sort();
}

/** The installed packages, linked, so that the copy builds without an install. */
function mirrorModules(real: string, copy: string): void {
  mkdirSync(copy, { recursive: true });
  for (const entry of readdirSync(real, { withFileTypes: true })) {
    const from = join(real, entry.name);
    const to = join(copy, entry.name);
    if (entry.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else if (entry.name === ".pnpm") {
      mkdirSync(to);
      for (const name of readdirSync(from)) {
        if (name === "lock.yaml") copyFileSync(join(from, name), join(to, name));
        else symlinkSync(join(from, name), join(to, name));
      }
    } else if (entry.name.startsWith(".")) continue;
    else if (entry.isDirectory() && entry.name.startsWith("@")) mirrorModules(from, to);
    else if (entry.isDirectory()) symlinkSync(from, to);
  }
}

const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", ...args], {
    cwd: root,
    encoding: "utf8",
  }).trim();

/** A committed, clean copy of this checkout in a folder of its own. */
function copyOfCheckout(): string {
  const root = mkdtempSync(join(scratch, "copy-"));
  const listed = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 << 20,
  }).split("\0");
  for (const file of listed) {
    if (file === "" || !lstatSync(join(ROOT, file), { throwIfNoEntry: false })?.isFile()) continue;
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(root, file));
  }
  mirrorModules(join(ROOT, "node_modules"), join(root, "node_modules"));
  for (const group of ["apps", "packages", "deploy", "scripts"]) {
    for (const name of readdirSync(join(ROOT, group))) {
      const modules = join(ROOT, group, name, "node_modules");
      if (lstatSync(modules, { throwIfNoEntry: false })?.isDirectory()) {
        mirrorModules(modules, join(root, group, name, "node_modules"));
      }
    }
  }
  git(root, "init", "-q");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "copy");
  // A stale build of the page, which a release must not take.
  mkdirSync(join(root, "apps/web/dist-watch"), { recursive: true });
  writeFileSync(join(root, "apps/web/dist-watch/watch.html"), "<html>STALE</html>");
  return root;
}

/** The command itself, of the given checkout. Returns the folder it made. */
function release(root: string): string {
  const out = mkdtempSync(join(scratch, "out-"));
  execFileSync(process.execPath, [join(root, "scripts/release/src/watch-main.ts"), "--out", out], {
    cwd: root,
    encoding: "utf8",
    stdio: "pipe",
  });
  const [id] = readdirSync(out);
  return join(out, id as string);
}

let root: string;
let first: string;
let manifest: {
  commit: string;
  tools: Record<string, string>;
  files: { path: string; size: number; sha256: string }[];
};

beforeAll(() => {
  root = copyOfCheckout();
  first = release(root);
  manifest = JSON.parse(readFileSync(join(first, "manifest.json"), "utf8"));
}, SLOW);

const read = (path: string) => readFileSync(join(first, path), "utf8");

describe("the frozen watch release", () => {
  it(
    "is the same bytes when built twice, also from a checkout in another folder",
    () => {
      for (const other of [release(root), release(copyOfCheckout())]) {
        expect(filesUnder(other)).toEqual(filesUnder(first));
        for (const file of filesUnder(first)) {
          if (file === "release.json" || file === "manifest.json") continue;
          const [there, here] = [other, first].map((dir) => sha256(readFileSync(join(dir, file))));
          expect(there, file).toBe(here);
        }
      }
      expect(readFileSync(join(release(root), "manifest.json"), "utf8")).toBe(
        read("manifest.json"),
      );
    },
    SLOW,
  );

  it("lists every file with its size and hash, and says its own ID", () => {
    const listed = filesUnder(first).filter((f) => f !== "manifest.json" && f !== "release.json");
    expect(manifest.files.map((f) => f.path)).toEqual(listed);
    for (const file of manifest.files) {
      const bytes = readFileSync(join(first, file.path));
      expect({ size: file.size, sha256: file.sha256 }, file.path).toEqual({
        size: bytes.length,
        sha256: sha256(bytes),
      });
    }
    expect(manifest.commit).toBe(git(root, "rev-parse", "HEAD"));
    expect(Object.keys(manifest.tools).sort()).toEqual(["node", "rolldown", "vite"]);
    const id = sha256(read("manifest.json")).slice(0, 16);
    expect(JSON.parse(read("release.json"))).toEqual({ id, commit: manifest.commit });
    expect(first.endsWith(id)).toBe(true);
  });

  it("holds the Worker in one file, the page and the example config", () => {
    const files = manifest.files.map((f) => f.path);
    expect(files.filter((f) => !f.startsWith("page/"))).toEqual([
      "worker.js",
      "wrangler.example.jsonc",
    ]);
    const worker = read("worker.js");
    expect(worker).toMatch(/export \{[^}]*WatchRelay/);
    expect(worker).not.toMatch(/(?:from|import)\s*\(?\s*["'](?:node:|cloudflare:|\.)/);
  });

  it("holds the page as it is built now, under the name the Worker serves", () => {
    const page = manifest.files.map((f) => f.path).filter((f) => f.startsWith("page/"));
    expect(page).toContain("page/index.html");
    expect(page.filter((f) => f !== "page/index.html" && !f.startsWith("page/assets/"))).toEqual(
      [],
    );
    const index = read("page/index.html");
    expect(index).toContain('<html lang="en">');
    expect(index).not.toContain("STALE");
    // Every script is a file of its own: the policy lets no inline one run.
    expect(index).not.toMatch(/<script(?![^>]*\ssrc=)/);
    expect(index).not.toMatch(/(?:src|href)="(?:https?:)?\/\//);
  });

  it("names nothing of the computer that built it", () => {
    for (const file of filesUnder(first)) {
      const text = read(file);
      for (const own of [homedir(), scratch, ROOT.replace(/\/$/, ""), tmpdir()]) {
        expect(text.includes(own), `${file} holds ${own === homedir() ? "a home" : "a path"}`).toBe(
          false,
        );
      }
    }
  });

  it("ships a config that opens no other way in, with nothing filled in", () => {
    const config = JSON.parse(read("wrangler.example.jsonc").replace(/^\s*\/\/.*$/gm, ""));
    expect(config).toMatchObject({
      main: "worker.js",
      no_bundle: true,
      workers_dev: false,
      preview_urls: false,
      compatibility_flags: ["enable_request_signal"],
      assets: { directory: "./page", binding: "ASSETS", run_worker_first: true },
      migrations: [{ new_sqlite_classes: ["WatchRelay"] }],
      vars: { RELAY_HOST: "", RELAY_STAGE: "", RELEASE_ID: "" },
    });
    for (const key of ["account_id", "routes", "route", "zone_id"]) {
      expect(config).not.toHaveProperty(key);
    }
  });

  for (const [name, change] of [
    ["a changed file", (at: string) => writeFileSync(join(at, "apps/relay/src/limits.ts"), "\n")],
    ["a new file", (at: string) => writeFileSync(join(at, "apps/relay/src/new.ts"), "\n")],
  ] as const) {
    it(
      `is refused from a checkout with ${name}`,
      () => {
        const dirty = copyOfCheckout();
        change(dirty);
        expect(() => release(dirty)).toThrow(/uncommitted/);
      },
      SLOW,
    );
  }
});
