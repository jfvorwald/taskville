// `pnpm desktop:prove <folder>`: shows on a built folder that it starts with nothing installed,
// does what the app is for, and keeps its switches closed (docs/tasks/M13.08.md). Everything it
// sends is made up, and it works on copies in a folder of its own.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Page } from "playwright";
import { privateHomeProblem } from "../../engine/src/config/private-files.ts";
import type { Manifest } from "./pack/build.ts";
import { listing } from "./pack/listing.ts";
import { decodePng, encodePng, resize } from "./pack/png.ts";
import { archiveOf, ownCopy } from "./proof/archive.ts";
import { closed, startAndQuit } from "./proof/closed.ts";
import { driven, fromOpenFolder, homes } from "./proof/driven.ts";
import { guideCommands } from "./proof/guide.ts";
import {
  groups,
  helperForEveryCopy,
  kill,
  layoutOf,
  MAC,
  ok,
  part,
  processes,
  say,
  system32,
  variant,
  WINDOWS,
} from "./proof/kit.ts";
import { accountsThatMayOpen, openedToNobody } from "./proof/open-folder.ts";

const USAGE =
  "pnpm desktop:prove <folder> [--pictures <dir>] [--print-pictures] [--sandbox-helper-with-sudo] [--keep]";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    pictures: { type: "string" },
    "print-pictures": { type: "boolean" },
    "sandbox-helper-with-sudo": { type: "boolean" },
    keep: { type: "boolean" },
  },
});

/** Unpacks the archive as a person would, and compares it with what the build said it packed. */
function unpack(folder: string, into: string): string {
  const manifest = JSON.parse(readFileSync(`${folder}.manifest.json`, "utf8")) as Manifest;
  const archive = archiveOf(folder);
  part(`Build ${manifest.id}: ${manifest.name}, commit ${manifest.commit.slice(0, 8)}`);
  if (manifest.dirty) say("    built from a tree with changes that are not committed");
  const bytes = manifest.files.reduce((sum, file) => sum + (file.size ?? 0), 0);
  const megabytes = (size: number) => `${(size / 1e6).toFixed(1)} MB`;
  say(
    `    Electron ${manifest.electron}, Node ${manifest.node}; folder ${megabytes(bytes)}, archive ${megabytes(statSync(archive).size)}`,
  );
  mkdirSync(into, { mode: 0o755 });
  // The least careful umask there is: what keeps others out has to come with the archive.
  const before = process.umask(0);
  try {
    if (MAC) execFileSync("ditto", ["-x", "-k", archive, into]);
    else if (WINDOWS) {
      // Only names go to Windows' `tar`: the folder it works in may have any letters in it.
      copyFileSync(archive, join(into, "build.zip"));
      execFileSync(system32("tar.exe"), ["-xf", "build.zip"], { cwd: into });
      rmSync(join(into, "build.zip"));
    } else execFileSync("tar", ["-xzf", archive, "-C", into]);
  } finally {
    process.umask(before);
  }
  const root = MAC ? into : join(into, manifest.name);
  if (MAC) chmodSync(into, 0o755);
  const found = listing(root);
  const how = WINDOWS ? "with Windows' tar" : "with umask 000";
  // Windows has no modes, and the listing of the folder itself is not in a zip.
  const compared = WINDOWS ? "byte for byte" : "byte for byte and mode for mode";
  ok(
    `unpacked ${how}, the archive holds the ${manifest.files.length} entries of the manifest, ${compared}`,
    JSON.stringify(found) === JSON.stringify(manifest.files),
  );
  return root;
}

/** Who may change what was unpacked into a folder of one's own. */
function keptFromOthers(root: string): void {
  if (!WINDOWS) {
    ok(
      "nothing inside can be changed by group or others",
      listing(root).every((entry) => entry.mode === undefined || (entry.mode & 0o022) === 0),
    );
    return;
  }
  const problem = privateHomeProblem(root, { fresh: true });
  if (problem !== undefined) say(`    ${problem}`);
  ok(
    "only this account, the system and administrators may open it: it has the access list of the folder it was unpacked into, one of one's own",
    problem === undefined,
  );
}

/** Since Ubuntu 23.10 the sandbox needs the helper to belong to root. */
const SETTING = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const needsHelper = !WINDOWS && existsSync(SETTING) && readFileSync(SETTING, "utf8").trim() === "1";

function sandbox(root: string): void {
  if (!needsHelper) return;
  part("This system lets no ordinary program make a sandbox");
  // With no display and no message bus there is no dialog for it to wait at.
  const quiet = { ...process.env };
  for (const name of [
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "DBUS_SESSION_BUS_ADDRESS",
    "XDG_RUNTIME_DIR",
  ]) {
    delete quiet[name];
  }
  const unhelped = (folder: string) =>
    spawnSync(join(folder, "Taskville"), [], { encoding: "utf8", timeout: 20_000, env: quiet });
  // Chromium takes the helper's path apart at each space, so there the two commands would not help.
  const spaced = `${root} with spaces`;
  renameSync(root, spaced);
  const moved = unhelped(spaced);
  renameSync(spaced, root);
  say(`    started from a folder with a space in its path, Taskville says: ${moved.stderr.trim()}`);
  ok(
    "and does not start there, naming no command but where to move it",
    moved.status === 1 && /without a space/.test(moved.stderr) && !/sudo/.test(moved.stderr),
  );
  const refused = unhelped(root);
  say(`    started as unpacked, Taskville says: ${refused.stderr.trim()}`);
  ok(
    "and does not start, naming the commands to run once",
    refused.status === 1 && refused.stderr.includes("run once in a terminal: sudo chown root:root"),
  );
  if (values["sandbox-helper-with-sudo"] !== true) {
    throw new Error("Run those two commands on the helper, or pass --sandbox-helper-with-sudo");
  }
  const give = (of: string) => {
    const helper = join(of, "chrome-sandbox");
    execFileSync("sudo", ["-n", "chown", "root:root", helper]);
    execFileSync("sudo", ["-n", "chmod", "4755", helper]);
  };
  give(root);
  const { mode, uid } = statSync(join(root, "chrome-sandbox"));
  ok("the two commands give root's helper, mode 4755", uid === 0 && (mode & 0o7777) === 0o4755);
  ok("which group and others still cannot change", (mode & 0o022) === 0);
  helperForEveryCopy(give);
}

/**
 * The build where its folder's list lets one more account change it (Windows). That account is
 * one of no computer (open-folder.ts): what is started here lies where nobody else can write.
 */
async function openFolder(
  folder: string,
  work: string,
  picture: (page: Page, name: string) => Promise<void>,
): Promise<void> {
  part("Unpacked into a folder whose list lets one more account change it, one of no computer");
  const open = join(work, "open to others");
  mkdirSync(open);
  await openedToNobody(open, async () => {
    const there = layoutOf(unpack(folder, join(open, "unpacked")));
    // Before anything in it is started.
    const real = accountsThatMayOpen(open);
    ok(
      `no account that this computer knows may open it but one's own, the system and the administrators (${real.join(", ") || "none"})`,
      real.length === 0,
    );
    await fromOpenFolder(there, work, join(open, "driven"), picture);
  });
  ok(
    "the grant is taken back: only this account, the system and administrators may open the folder",
    privateHomeProblem(open, { fresh: true }) === undefined,
  );
}

async function main(): Promise<void> {
  const [given] = positionals;
  if (given === undefined || positionals.length > 1) throw new Error(USAGE);
  const from = process.env.INIT_CWD ?? process.cwd();
  const folder = resolve(from, given);
  const pictureDir = resolve(from, values.pictures ?? `${folder}.proof`);
  mkdirSync(pictureDir, { recursive: true });
  // A folder of one's own all the way up: `init` refuses a program that others can reach and change.
  mkdirSync(join(homedir(), ".cache"), { recursive: true, mode: 0o700 });
  // Named by the process and not at random: the hook that reports a session's start drops it
  // where a folder's name looks like a secret, as random letters can. With a space and letters
  // outside ASCII, as a person's own folder may have; and short, because Chromium's socket in the
  // temporary folder below it has a limit of 108 bytes on Linux. No space where root's helper is
  // needed: nothing starts from there, see `sandbox`.
  const words = ["tv", "\u00fc", "\u00e9", process.pid];
  const work = join(homedir(), ".cache", words.join(needsHelper ? "-" : " "));
  mkdirSync(work, { mode: 0o700 });
  const picture = async (page: Page, name: string) => {
    const png = await page.screenshot();
    writeFileSync(join(pictureDir, `${name}.png`), png);
    say(`    picture: ${join(basename(pictureDir), `${name}.png`)} (${png.length} bytes)`);
    if (values["print-pictures"] === true) {
      const whole = decodePng(png);
      const width = 480;
      const small = encodePng(
        resize(whole, width, Math.round((whole.height * width) / whole.width)),
      );
      say(`PICTURE ${name} BEGIN`);
      for (const line of small.toString("base64").match(/.{1,4000}/g) ?? []) say(line);
      say(`PICTURE ${name} END`);
    }
  };
  say(
    "Made up in this proof: the project, both sessions, their tool calls and their requests. The\n" +
      "Claude Code and Codex programs are not run; what they would call is run.",
  );
  try {
    const taken = ownCopy(folder, join(work, "archive"));
    const root = unpack(taken, join(work, "unpacked"));
    keptFromOthers(root);
    sandbox(root);
    const build = layoutOf(root);
    await startAndQuit(build, work);
    guideCommands(build, work);
    part("A copy that a driver can attach to");
    const open = variant(build, join(work, "driven"), {
      fuses: { runAsNode: true, nodeOptions: true, nodeCliInspect: true },
      guard: false,
    });
    const hashes = new Map(listing(build.root).map((entry) => [entry.path, entry.sha256]));
    const changed = listing(open.root)
      .filter((entry) => entry.sha256 !== hashes.get(entry.path))
      .map((entry) => entry.path);
    say(`    differs from the build in: ${changed.join(", ")}`);
    say("    (the three fuses back on, and the file that refuses switches empty)");
    const who = await driven(open, work, picture);
    await homes(open, work, who);
    await closed(build, work);
    if (WINDOWS) await openFolder(taken, work, picture);
    part("Done");
  } finally {
    // What runs out of the folder, and what a step that failed left in a group of ours.
    for (const group of [undefined, ...groups.keys()]) {
      for (const pid of processes(work, group)) kill(pid);
    }
    if (values.keep === true) say(`kept: ${work}`);
    // Windows lets go of an ended program's files a moment late.
    else rmSync(work, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 });
  }
}

await main();
