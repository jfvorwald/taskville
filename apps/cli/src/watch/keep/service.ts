// Keeping the sharing across a restart (M12.10): what is written and which commands are run for
// each system, how all of it is taken away again, and why it would not come back. User level only:
// a systemd user unit, a launchd agent, a task of this user in the Windows scheduler (M13.12,
// `windows.ts`), where the task and not the file is what brings it back.
//
// `<home>/watch-keep.json` is the yes: `watch run`, which the service starts, shares only while it
// is there. So taking it away ends the sharing for good, whatever the service manager does. What
// runs unattended is held to more than what a person starts: a relay over TLS only, a program that
// no other account can replace, and no file taken for this home's that is not.

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  onLocalDrive,
  presentHomeProblem,
  type RunPowerShell,
} from "@taskville/engine/src/config/private-files.ts";
import { replaceFile, whileHeld } from "@taskville/engine/src/config/replace-file.ts";
import {
  ownGroup,
  type ParentView,
  parentDirProblem,
  privateDirProblem,
  programProblem,
} from "../../commands/install-files.ts";
import { relayAddress } from "../address.ts";
import { keyOfAnotherRelay } from "../secrets.ts";
import { ownProcessAlive, readPlain } from "../state.ts";
import { plistText, shellWord, taskText, unitText, windowsArguments } from "./format.ts";
import {
  isWritten,
  programsCheck,
  readTask,
  schtasksPath,
  type Task,
  type Written,
  windowsShown,
} from "./windows.ts";

export const KEEP_FILE = "watch-keep.json";
/**
 * Where an `off` on Windows has the record until the home is checked. Nothing starts from it. Each
 * has a name of its own with its process in it, as two may run at once.
 */
export const asideFile = (): string => `watch-keep.${process.pid}.${randomUUID()}.off`;
export const ASIDE_FILE =
  /watch-keep\.([1-9]\d*)\.[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}\.off/;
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
  /** How the task's process starts the publisher without a console; a test's own starter. */
  detach?: ((argv: string[]) => Promise<void>) | undefined;
  /** Runs a program of the system without a shell. Never throws; `ok` is exit 0. */
  run(argv: string[]): Promise<{ ok: boolean; out: string }>;
}

export const runSystem: Services["run"] = (argv) =>
  new Promise((resolve) => {
    const [program = "", ...args] = argv;
    const options = { timeout: COMMAND_MS, killSignal: "SIGKILL", windowsHide: true } as const;
    const child = execFile(program, args, options, (error, stdout, stderr) => {
      resolve({ ok: error === null, out: `${stderr}${stdout}` || (error?.message ?? "") });
    });
    // Nothing is answered: `schtasks` would otherwise wait at a question of its own.
    child.stdin?.end();
  });

export interface Kept {
  home: string;
  relay: string;
  /** The file the system starts the publisher from. */
  file: string;
  node: string;
  script: string;
  /** On Windows the account's SID, which the task is given to. */
  user?: string;
  /** The relay refused the key: it is not tried again. */
  ended?: "bad_key";
}

/** The record as written, which is also how it is shown. */
export const keptText = (kept: Kept): string => `${JSON.stringify(kept, null, 2)}\n`;

export function readKept(home: string, name = KEEP_FILE): Kept | undefined {
  const file = readPlain(join(home, name), 64 * 1024);
  if (file === undefined) return undefined;
  try {
    const value = JSON.parse(file.text) as Record<string, unknown>;
    const { relay, ended, user } = value;
    const paths = ["home", "file", "node", "script"].map((field) => value[field]);
    if (!paths.every((path) => typeof path === "string" && isAbsolute(path))) return undefined;
    // Never a relay on this computer, which whoever takes its port would be.
    if (typeof relay !== "string" || relayAddress(relay)?.tls !== true) return undefined;
    if (user !== undefined && !(typeof user === "string" && /^S-1-\d+(-\d+)*$/.test(user))) {
      return undefined;
    }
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

/**
 * Removes what an `off` set aside and left as it was stopped, unread, and `own`. That of one
 * which is still at work is left to it. A link goes, not its target. The answer is why `own` is
 * still there, or undefined.
 */
export function clearAside(home: string, own?: string): string | undefined {
  let stays: string | undefined;
  // By its name, whether or not the home can be listed.
  if (own !== undefined) {
    try {
      whileHeld(() => rmSync(join(home, own), { force: true }));
    } catch (error) {
      stays = (error as NodeJS.ErrnoException).code ?? "unknown";
    }
  }
  let names: string[];
  try {
    names = readdirSync(home);
  } catch {
    return stays;
  }
  for (const name of names) {
    const [whole, pid] = ASIDE_FILE.exec(name) ?? [];
    if (whole !== name || name === own || ownProcessAlive(Number(pid))) continue;
    try {
      rmSync(join(home, name), { force: true });
    } catch {
      // A folder of that name, or a file that cannot go: it is never read.
    }
  }
  return stays;
}

/**
 * Renames the record to `aside`, which ends what it allows as removing it would, and keeps its
 * access list for the check of the home to see. False where there is none.
 */
export function setRecordAside(home: string, aside: string): boolean {
  const record = join(home, KEEP_FILE);
  const found = lstatSync(record, { throwIfNoEntry: false });
  if (found === undefined) return false;
  // A folder is no record: removing it fails, which is said.
  if (found.isDirectory()) rmSync(record, { force: true });
  else replaceFile(record, join(home, aside));
  return true;
}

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
  /** On Windows, what the task runs and whose it is. */
  task?: Written;
}

export interface PlanInput {
  platform: string;
  env: Record<string, string | undefined>;
  uid: number | undefined;
  node: string;
  script: string;
  home: string;
  /** On Windows the account's SID. */
  user?: string | undefined;
}

/** What the service starts, after Node itself. `detach`: the task's, which leaves no window. */
export const publisherWords = (script: string, home: string, detach = false): string[] => [
  "--max-semi-space-size=8",
  script,
  "watch",
  "run",
  ...(detach ? ["--detach"] : []),
  "--home",
  home,
];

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

/** The same on Windows, where the home's access list says it, looked at anew. */
export const windowsHomeProblem = (home: string, run: RunPowerShell | undefined) =>
  presentHomeProblem(home, { platform: "win32", run, fresh: true })?.replace(/\.$/, "");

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
  recorded?: { file: string; home: string; user?: string },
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
    const written = `${nameFor(recorded.home)}${extension}`;
    const matches =
      kind === "schtasks"
        ? recorded.file === join(recorded.home, "watch-task.xml")
        : basename(recorded.file) === written;
    if (!matches) {
      return `The record names ${recorded.file}, which is not a file that \`--keep\` writes.`;
    }
  }
  // A file that is there already needs no HOME to be found.
  if (kind !== "schtasks" && earlier === undefined && !(user && isAbsolute(user))) {
    return "HOME is not set, so there is nowhere to write what keeps the sharing.";
  }
  const words = [node, ...publisherWords(script, home, kind === "schtasks")];
  // A task's name is the recorded home's, also after that home was moved.
  const name =
    earlier !== undefined && kind !== "schtasks"
      ? basename(earlier, extension)
      : nameFor(recorded?.home ?? home);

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
  const schtasks = schtasksPath(env);
  if (schtasks === undefined) {
    return "SystemRoot is not set, so the `schtasks.exe` of Windows cannot be found.";
  }
  const account = recorded?.user ?? input.user ?? "";
  // This home's own, whatever a record names: no other file is deleted or said to be deleted.
  const file = join(home, "watch-task.xml");
  return {
    kind,
    name,
    file,
    mode: 0o600,
    text: taskText(words, account),
    link: undefined,
    // The scheduler is asked through `readTask`, which tells a task from no answer.
    check: [],
    loaded: [],
    // No `/F`: a task of this name that is there by now is not replaced.
    start: [
      [schtasks, "/Create", "/TN", name, "/XML", file],
      [schtasks, "/Run", "/TN", name],
    ],
    // Nothing to end first: the task's process has left the publisher, which `/End` does not
    // reach, and which ends by itself once its record is gone.
    stop: [[schtasks, "/Delete", "/TN", name, "/F"]],
    forget: [],
    quiet: [],
    why: "`taskville watch on` without --keep says what stops a sharing",
    task: { path: node, arguments: windowsArguments(words.slice(1)), user: account },
  };
}

/** A command as it can be pasted. */
export const shownCommand = (plan: Plan, argv: string[]): string =>
  argv.map(plan.kind === "schtasks" ? windowsShown : shellWord).join(" ");

/** The command that removes a file by hand. */
const deletion = (plan: Plan, path: string): string => {
  if (plan.kind !== "schtasks") return `rm ${shellWord(path)}`;
  // PowerShell's `del` reads brackets and a backtick in a path as a pattern.
  const remove = /[[\]`]/.test(path) ? "Remove-Item -LiteralPath" : "del";
  return `${remove} ${windowsShown(path)}`;
};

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
  if (plan.task !== undefined) {
    return [
      ...(held ? plan.stop.map(shown) : []),
      ...(thereIs(plan.file) ? [deletion(plan, plan.file)] : []),
    ];
  }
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
  /** Reads the task on Windows. */
  check?: RunPowerShell,
  /** False where the scheduler did not take the task: one of its name is then another's. */
  made = true,
  /** On Windows: throws once the home is another folder, in which nothing is looked up or removed. */
  still: () => void = () => {},
): Promise<string[]> {
  const byHand: string[] = [];
  const remove = (path: string) => {
    try {
      rmSync(path, { force: true });
    } catch {
      byHand.push(deletion(plan, path));
    }
  };
  const run = async (argv: string[]) => (await services?.run(argv))?.ok === true;
  if (plan.task !== undefined) still();
  remove(join(home, KEEP_FILE));
  if (plan.task !== undefined) {
    let task = readTask(plan.name, check);
    // Only the task that was written is ended and removed, not one that was changed since.
    if (made && task !== undefined && task !== "none" && isWritten(task, plan.task)) {
      for (const argv of plan.stop) await run(argv);
      task = readTask(plan.name, check);
    }
    // The scheduler takes a while.
    still();
    if (task !== "none") {
      // It is there, or may be. The file it goes by stays with it, and tells the next `off` of it.
      if (made) return [...byHand, ...removal(plan, true)];
      byHand.push(...plan.stop.map((argv) => shownCommand(plan, argv)));
    }
    if (fileState(plan) === "other") byHand.push(deletion(plan, plan.file));
    else remove(plan.file);
    return byHand;
  }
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
    check,
  }: {
    platform: string;
    node: string;
    script: string;
    view?: ParentView | undefined;
    check?: RunPowerShell | undefined;
  },
): { why: string[]; auth: boolean } {
  const windows = platform === "win32";
  const why: string[] = [];
  let auth = false;
  const open = windows ? windowsHomeProblem(home, check) : homeProblem(home, view);
  if (open !== undefined) why.push(`${open}.`);
  if (kept.home !== home) {
    why.push(`This home was moved or copied from ${kept.home}, which the service still names.`);
  }
  if (kept.ended === "bad_key") {
    why.push("The relay refused this computer's key.");
    auth = true;
  }
  let there = true;
  for (const [what, path] of [
    ["Node", node],
    ["Taskville", script],
  ] as const) {
    // A record can name anything: looking on a share would sign in to the server it names.
    const away = windows && !onLocalDrive(path, check);
    if (!away && existsSync(path)) continue;
    there = false;
    why.push(
      `The ${what} it starts, ${path}, ${away ? "is not on a local drive, so it was not looked up" : "is not there any more"}.`,
    );
  }
  if (there) {
    const found = windows ? programsCheck(node, script, check) : undefined;
    const starts = windows
      ? found && "problem" in found
        ? found.problem
        : undefined
      : startsProblem(node, script, view);
    if (starts !== undefined) why.push(`${starts}.`);
    // The task is still that account's, whatever else is well: a home can be put back under a new one.
    if (found && "me" in found && kept.user !== found.me) {
      why.push(
        kept.user === undefined
          ? "The record does not say for which account it was kept."
          : `It was kept for another account of this computer (${kept.user}), not for yours.`,
      );
    }
  }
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

/** Why the task would not bring it back at the next logon. */
export function taskProblems({ name, task: written }: Plan, task: Task | "none"): string[] {
  if (task === "none") return [`There is no task ${name} in the Task Scheduler.`];
  if (written === undefined || !isWritten(task, written)) {
    return [`The task ${name} is not what \`--keep\` writes: it was changed since.`];
  }
  if (!task.enabled) return [`The task ${name} is disabled in the Task Scheduler.`];
  return task.logons.some((of) => of === "" || of === written.user)
    ? []
    : [`The task ${name} does not start when you log on.`];
}
