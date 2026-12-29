// Keeping the sharing across a restart (M12.10): what is written and which commands are run for
// each system, how all of it is taken away again, and why it would not come back. User level only:
// a systemd user unit, a launchd agent, a task of this user in the Windows scheduler.
//
// `<home>/watch-keep.json` is the yes: `watch run`, which the service starts, shares only while it
// is there. So taking it away ends the sharing for good, whatever the service manager does. What
// runs unattended is held to more than what a person starts: a relay over TLS only, a program that
// no other account can replace, and no file taken for this home's that is not.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { replaceFile } from "@taskville/engine/src/config/replace-file.ts";
import {
  ownGroup,
  type ParentView,
  parentDirProblem,
  privateDirProblem,
  programProblem,
} from "../../commands/install-files.ts";
import { relayAddress } from "../address.ts";
import { keyOfAnotherRelay } from "../secrets.ts";
import { readPlain } from "../state.ts";
import { plistText, shellWord, taskText, unitText } from "./format.ts";

export const KEEP_FILE = "watch-keep.json";
/** Held while what keeps the sharing is written or taken away. */
export const KEEP_LOCK_FILE = "watch-keep.lock";
/** How long the service manager gets for one command before it counts as not answering. */
const COMMAND_MS = 15_000;

/** What keeping needs of the process: given by `main`, so that nothing else reaches the system. */
export interface Services {
  /** The Node and the Taskville that run now, which the service is to start. */
  node: string;
  script: string;
  uid: number | undefined;
  /** What the folder rule reads, in tests only: no command reaches it. */
  view?: ParentView | undefined;
  /** Runs a program of the system without a shell. Never throws; `ok` is exit 0. */
  run(argv: string[]): Promise<{ ok: boolean; out: string }>;
}

export const runSystem: Services["run"] = (argv) =>
  new Promise((resolve) => {
    const [program = "", ...args] = argv;
    const options = { timeout: COMMAND_MS, killSignal: "SIGKILL" } as const;
    execFile(program, args, options, (error, stdout, stderr) => {
      resolve({ ok: error === null, out: `${stderr}${stdout}` || (error?.message ?? "") });
    });
  });

export interface Kept {
  home: string;
  relay: string;
  /** The file the system starts the publisher from. */
  file: string;
  node: string;
  script: string;
  /** The relay refused the key: it is not tried again. */
  ended?: "bad_key";
}

/** The record as written, which is also how it is shown. */
export const keptText = (kept: Kept): string => `${JSON.stringify(kept, null, 2)}\n`;

export function readKept(home: string): Kept | undefined {
  const file = readPlain(join(home, KEEP_FILE), 64 * 1024);
  if (file === undefined) return undefined;
  try {
    const value = JSON.parse(file.text) as Record<string, unknown>;
    const { relay, ended } = value;
    const paths = ["home", "file", "node", "script"].map((field) => value[field]);
    if (!paths.every((path) => typeof path === "string" && isAbsolute(path))) return undefined;
    // Never a relay on this computer, which whoever takes its port would be.
    if (typeof relay !== "string" || relayAddress(relay)?.tls !== true) return undefined;
    if (ended !== undefined && ended !== "bad_key") return undefined;
    return value as unknown as Kept;
  } catch {
    return undefined;
  }
}

function put(path: string, content: string | Buffer, mode: number): void {
  const temp = `${path}.${process.pid}.tmp`;
  rmSync(temp, { force: true });
  writeFileSync(temp, content, { mode, flag: "wx" });
  // The mode as said, whatever the umask took.
  chmodSync(temp, mode);
  replaceFile(temp, path);
}

export const writeKept = (home: string, kept: Kept): void =>
  put(join(home, KEEP_FILE), keptText(kept), 0o600);

export interface Plan {
  kind: "systemd" | "launchd" | "schtasks";
  /** The unit, the agent or the task. */
  name: string;
  file: string;
  mode: number;
  text: string;
  /** What enabling adds beside the file. */
  link: string | undefined;
  /** Succeeds while the service manager answers, and while it still runs or holds this one. */
  check: string[];
  loaded: string[];
  start: string[][];
  stop: string[][];
  /** After the file is gone. `quiet` ones may fail where there is nothing to do. */
  forget: string[][];
  quiet: string[][];
  /** How to see why it did not run. */
  why: string;
}

export interface PlanInput {
  platform: string;
  env: Record<string, string | undefined>;
  uid: number | undefined;
  node: string;
  script: string;
  home: string;
}

const nameFor = (home: string): string => {
  const slug = basename(home)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32)
    .replace(/^-+|-+$/g, "");
  const hash = createHash("sha256").update(home).digest("hex").slice(0, 8);
  const own = slug === "" || slug === "taskville" ? "" : `${slug}-`;
  return `taskville-watch-${own}${hash}`;
};

/** Why what the service starts could be replaced by another account, or undefined. */
export function startsProblem(
  node: string,
  script: string,
  view: ParentView | undefined,
): string | undefined {
  const own = ownGroup(view);
  return programProblem(node, { view, own }) ?? programProblem(script, { view, own, run: false });
}

/** Why the service may not be given this home: its own rule, and the folders above it. */
export function homeProblem(home: string, view?: ParentView): string | undefined {
  try {
    const uid = process.getuid?.();
    return (
      privateDirProblem(home, lstatSync(home), uid, view) ??
      parentDirProblem(home, view, uid, true, { own: ownGroup(view) })
    );
  } catch (error) {
    // No home yet: there is no engine either, which is said next.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Why another account could put something else where the system reads what was written. */
export function foldersProblem(plan: Plan, view?: ParentView): string | undefined {
  for (const path of [plan.file, plan.link]) {
    if (path === undefined) continue;
    try {
      const uid = process.getuid?.();
      const problem = parentDirProblem(path, view, uid, false, { own: ownGroup(view) });
      if (problem !== undefined) return problem;
    } catch {
      return `${path} cannot be checked`;
    }
  }
  return undefined;
}

const EXTENSION = { systemd: ".service", launchd: ".plist", schtasks: ".xml" } as const;

/**
 * What keeping this home would write and run, or why it cannot be said. `recorded` is what an
 * earlier `--keep` wrote down: its file is not always the one this home would get now.
 */
export function planKeep(
  input: PlanInput,
  recorded?: { file: string; home: string },
): Plan | string {
  const { platform, env, uid, node, script, home } = input;
  const kind =
    platform === "linux"
      ? "systemd"
      : platform === "darwin"
        ? "launchd"
        : platform === "win32"
          ? "schtasks"
          : undefined;
  if (kind === undefined) return "Sharing cannot be kept on this system: use `watch on` alone.";
  const user = env.HOME;
  const extension = EXTENSION[kind];
  const earlier = recorded?.file;
  // Only the file written for the recorded home is taken for ours, whose name carries its hash,
  // and no other is put in place of the one a record names.
  if (recorded !== undefined) {
    const written =
      kind === "schtasks" ? "watch-task.xml" : `${nameFor(recorded.home)}${extension}`;
    if (basename(recorded.file) !== written) {
      return `The record names ${recorded.file}, which is not a file that \`--keep\` writes.`;
    }
  }
  // A file that is there already needs no HOME to be found.
  if (kind !== "schtasks" && earlier === undefined && !(user && isAbsolute(user))) {
    return "HOME is not set, so there is nowhere to write what keeps the sharing.";
  }
  const words = [node, "--max-semi-space-size=8", script, "watch", "run", "--home", home];
  const name =
    earlier !== undefined && kind !== "schtasks" ? basename(earlier, extension) : nameFor(home);

  if (kind === "systemd") {
    const config = env.XDG_CONFIG_HOME;
    const units =
      earlier !== undefined
        ? dirname(earlier)
        : join(
            config !== undefined && isAbsolute(config) ? config : join(user as string, ".config"),
            "systemd",
            "user",
          );
    const unit = `${name}.service`;
    const ctl = (...args: string[]) => ["systemctl", "--user", ...args];
    return {
      kind,
      name: unit,
      file: join(units, unit),
      mode: 0o600,
      text: unitText(words),
      link: join(units, "default.target.wants", unit),
      check: ctl("show-environment"),
      loaded: ctl("is-active", "--quiet", unit),
      start: [ctl("daemon-reload"), ctl("enable", unit), ctl("restart", unit)],
      stop: [ctl("disable", "--now", unit)],
      forget: [ctl("daemon-reload")],
      quiet: [ctl("reset-failed", unit)],
      why: `journalctl --user -u ${unit}`,
    };
  }
  if (kind === "launchd") {
    const file = earlier ?? join(user as string, "Library", "LaunchAgents", `${name}.plist`);
    const domain = `gui/${uid}`;
    const target = `${domain}/${name}`;
    return {
      kind,
      name,
      file,
      mode: 0o644,
      text: plistText(name, words),
      link: undefined,
      check: ["launchctl", "print", domain],
      loaded: ["launchctl", "print", target],
      start: [["launchctl", "bootstrap", domain, file]],
      stop: [["launchctl", "bootout", target]],
      forget: [],
      quiet: [],
      why: `launchctl print ${target}`,
    };
  }
  const { USERDOMAIN, USERNAME } = env;
  if (USERNAME === undefined || USERNAME === "") {
    return "USERNAME is not set, so the task cannot be given to your account.";
  }
  const account = USERDOMAIN ? `${USERDOMAIN}\\${USERNAME}` : USERNAME;
  const file = earlier ?? join(home, "watch-task.xml");
  return {
    kind,
    name,
    file,
    mode: 0o600,
    text: taskText(words, account),
    link: undefined,
    check: ["schtasks", "/Query"],
    loaded: ["schtasks", "/Query", "/TN", name],
    start: [
      ["schtasks", "/Create", "/TN", name, "/XML", file, "/F"],
      ["schtasks", "/Run", "/TN", name],
    ],
    stop: [
      ["schtasks", "/End", "/TN", name],
      ["schtasks", "/Delete", "/TN", name, "/F"],
    ],
    forget: [],
    quiet: [],
    why: "the history of the task in Task Scheduler",
  };
}

/** A command as it can be pasted. */
export const shownCommand = (plan: Plan, argv: string[]): string =>
  argv
    .map((word) =>
      plan.kind === "schtasks" ? (/[\s&^]/.test(word) ? `"${word}"` : word) : shellWord(word),
    )
    .join(" ");

/** The file's bytes as written. Task Scheduler reads UTF-16. */
const content = (plan: Plan): Buffer =>
  plan.kind === "schtasks"
    ? Buffer.from(`\u{FEFF}${plan.text}`, "utf16le")
    : Buffer.from(plan.text);

/** Writes a file only where there is none: EEXIST leaves what is there as it is. */
function create(path: string, data: string | Buffer, mode: number): void {
  try {
    writeFileSync(path, data, { mode, flag: "wx" });
    // The mode as said, whatever the umask took.
    chmodSync(path, mode);
  } catch (error) {
    // Half written is ours to remove.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") rmSync(path, { force: true });
    throw error;
  }
}

/** The record first, then the file the system reads; neither replaces one, and both or none stay. */
export function writeFiles(home: string, plan: Plan, kept: Kept): void {
  const record = join(home, KEEP_FILE);
  create(record, keptText(kept), 0o600);
  try {
    mkdirSync(dirname(plan.file), { recursive: true, mode: 0o700 });
    create(plan.file, content(plan), plan.mode);
  } catch (error) {
    rmSync(record, { force: true });
    throw error;
  }
}

export const thereIs = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** What is where the plan writes. `ours` is a plain file holding exactly the plan's bytes. */
export function fileState(plan: Plan): "gone" | "ours" | "other" {
  if (!thereIs(plan.file)) return "gone";
  try {
    const same = lstatSync(plan.file).isFile() && readFileSync(plan.file).equals(content(plan));
    return same ? "ours" : "other";
  } catch {
    return "other";
  }
}

/** Ends the job and leaves its files. */
const halt = (plan: Plan): string[][] =>
  plan.kind === "systemd" ? [["systemctl", "--user", "stop", plan.name]] : plan.stop;

const leadsTo = (link: string, file: string): boolean => {
  try {
    return realpathSync(link) === realpathSync(file);
  } catch {
    return false;
  }
};

/** Whether what lies where the link goes is not ours: no link to our file, and none to nothing. */
const linkIsAnothers = ({ link, file }: Plan): boolean =>
  link !== undefined &&
  thereIs(link) &&
  !(lstatSync(link).isSymbolicLink() && (!existsSync(link) || leadsTo(link, file)));

/** What ends it. Beside another's link only a stop: `disable` takes a link wherever it points. */
const ending = (plan: Plan): string[][] => (linkIsAnothers(plan) ? halt(plan) : plan.stop);

/** The line that removes the link by hand. None for another's: that would take its start. */
const unlinking = (plan: Plan, link: string): string =>
  lstatSync(link).isSymbolicLink() && linkIsAnothers(plan)
    ? `# ${link.replace(/\p{Cc}/gu, "\u{FFFD}")} leads elsewhere: look at it yourself`
    : `rm ${shellWord(link)}`;

/**
 * The commands that remove by hand what is there under the plan's name: the file, and what enables
 * it; without a file, a job the manager holds and a link. None where nothing is there.
 */
export function removal(plan: Plan, held = false): string[] {
  const shown = (argv: string[]) => shownCommand(plan, argv);
  if (thereIs(plan.file)) return [...ending(plan).map(shown), `rm ${shellWord(plan.file)}`];
  return [
    ...(held ? halt(plan).map(shown) : []),
    ...(plan.link !== undefined && thereIs(plan.link) ? [unlinking(plan, plan.link)] : []),
  ];
}

/**
 * Has the service manager let go and removes the files, going on past whatever fails. What is
 * left is returned as the commands that finish it by hand.
 */
export async function takeAway(
  home: string,
  plan: Plan,
  services: Services | undefined,
): Promise<string[]> {
  const byHand: string[] = [];
  const remove = (path: string) => {
    try {
      rmSync(path, { force: true });
    } catch {
      byHand.push(`rm ${shellWord(path)}`);
    }
  };
  const run = async (argv: string[]) => (await services?.run(argv))?.ok === true;
  remove(join(home, KEEP_FILE));
  // Looked at right before the stop, and again before the removal: a changed one is not ours.
  if (fileState(plan) === "other") return [...byHand, ...removal(plan)];
  // Looked at before the manager is asked, which would remove it.
  const anothers = linkIsAnothers(plan);
  for (const argv of ending(plan)) await run(argv);
  // By what it says now, not by how the commands ended: there may have been nothing to stop.
  if (!(await run(plan.check)) || (await run(plan.loaded))) {
    // Without `--now`'s second half there is nothing left to do but stop it.
    for (const argv of halt(plan)) byHand.push(shownCommand(plan, argv));
  }
  if (plan.link !== undefined && thereIs(plan.link)) {
    // Looked at again: the asking takes a while, and it may have been put there since.
    if (anothers || linkIsAnothers(plan)) byHand.push(unlinking(plan, plan.link));
    else remove(plan.link);
  }
  if (fileState(plan) === "other") byHand.push(`rm ${shellWord(plan.file)}`);
  else remove(plan.file);
  for (const argv of plan.forget) {
    if (!(await run(argv))) byHand.push(shownCommand(plan, argv));
  }
  for (const argv of plan.quiet) await run(argv);
  return byHand;
}

/**
 * Why `watch run` would not share from what is kept, from files alone. Asked by it and by
 * `status`, so that the two cannot disagree. `auth`: it is about the rig's key.
 */
export function keptProblems(
  home: string,
  kept: Kept,
  {
    platform,
    node,
    script,
    view,
  }: { platform: string; node: string; script: string; view?: ParentView | undefined },
): { why: string[]; auth: boolean } {
  // The service that would start it is not ready there.
  if (platform === "win32") return { why: ["`--keep` is not ready on Windows yet."], auth: false };
  const why: string[] = [];
  let auth = false;
  const open = homeProblem(home, view);
  if (open !== undefined) why.push(`${open}.`);
  if (kept.home !== home) {
    why.push(`This home was moved or copied from ${kept.home}, which the service still names.`);
  }
  if (kept.ended === "bad_key") {
    why.push("The relay refused this computer's key.");
    auth = true;
  }
  const gone = [
    ["Node", node],
    ["Taskville", script],
  ].filter(([, path]) => !existsSync(path as string));
  for (const [what, path] of gone)
    why.push(`The ${what} it starts, ${path}, is not there any more.`);
  const starts = gone.length === 0 ? startsProblem(node, script, view) : undefined;
  if (starts !== undefined) why.push(`${starts}.`);
  const relay = relayAddress(kept.relay);
  if (relay !== undefined) {
    let key: string | undefined;
    try {
      const other = keyOfAnotherRelay(home, relay, platform);
      if (other !== undefined) key = `The stored rig key ${other}.`;
    } catch (error) {
      key = `${(error as Error).message}.`;
    }
    if (key !== undefined) {
      why.push(key);
      auth = true;
    }
  }
  return { why, auth };
}

/** Why the system would not start it: its file, what enables it, and the folders they are in. */
export function startProblems(expected: Plan, view?: ParentView): string[] {
  const { file, link } = expected;
  const why: string[] = [];
  const state = fileState(expected);
  if (state === "gone") why.push(`${file} is gone.`);
  else if (state === "other") {
    why.push(`${file} is not what \`--keep\` writes: it was changed since.`);
  }
  if (link !== undefined && !leadsTo(link, file)) {
    why.push(`It is not enabled: ${link} does not lead to ${file}.`);
  }
  const open = foldersProblem(expected, view);
  if (open !== undefined) why.push(`${open}.`);
  return why;
}
