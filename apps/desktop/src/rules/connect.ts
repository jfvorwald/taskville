// What the window that connects a project says of what `taskville init` printed (M13.05). The
// command writes; the app only shows what it said and answers its question.
import { realpathSync } from "node:fs";
import nodePath from "node:path";
import { UNSORTED_PROJECT_ID } from "@taskville/engine/src/config/config.ts";

/** Where a path leads, or undefined where it leads nowhere. */
function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/**
 * `env` with a `PATH` of whole paths that do not lie in `folder`, also by way of a link, for
 * programs started there by name: its files are not the person's own. Undefined where nothing is
 * left, since an empty `PATH` searches the working folder.
 */
export function searchedEnv(
  env: NodeJS.ProcessEnv,
  folder: string,
  paths: typeof nodePath = nodePath,
  real: (path: string) => string | undefined = realPath,
): NodeJS.ProcessEnv | undefined {
  const inside = real(folder) ?? folder;
  // Windows calls it `Path`, and only `process.env` itself looks past the case of a name.
  const names = Object.keys(env).filter((name) => name.toUpperCase() === "PATH");
  const used = names.includes("PATH") ? "PATH" : (names[0] ?? "PATH");
  const left = (env[used] ?? "")
    .split(paths.delimiter)
    .flatMap((entry) => {
      const at = paths.isAbsolute(entry) ? real(entry) : undefined;
      if (at === undefined) return [];
      const away = paths.relative(inside, at);
      // Where it leads now, not the link: one such as /proc/self/cwd leads elsewhere for the child.
      return paths.isAbsolute(away) || away.split(paths.sep)[0] === ".." ? [at] : [];
    })
    .join(paths.delimiter);
  if (left === "") return undefined;
  const one = { ...env };
  for (const name of names) delete one[name];
  one[used] = left;
  return one;
}

/** Longer than a preview takes. Past it, its run is ended. A write has no limit. */
export const RUN_LIMIT_MS = 30_000;

export const START =
  "Choose a project's folder. You see everything that will be written before anything is.";
export const PREVIEW = "Nothing is written yet. This is everything that will change.";
export const CHANGED =
  "Something changed while you read, so the hooks were not written. This is the change as it is now.";
export const DONE = "Claude Code sessions started in that folder from now on show up in Taskville.";
export const THERE =
  "That folder is connected already: Claude Code sessions started in it show up in Taskville.";
/** Comes after either of the two, above the line itself. */
export const TO_ANSWER = "To answer their requests here, start Claude Code there with this line:";
export const BY_LINK =
  "This app knows that engine by its link alone. Connect its projects where it runs, with taskville init in the project's folder.";
export const NO_CITY = "Open Taskville's city first, then connect a project.";
export const NOT_PROVEN =
  "The engine of this Taskville home stopped or changed, so nothing was sent to it. Start it again, then choose the folder once more.";

/**
 * `text` as it is read: what a terminal or the page would act on instead of showing (controls,
 * direction marks, what takes no room) is shown as its number, so that no name in it can make it
 * read as something else. U+FE0F after a sign that can be a picture stays: it only draws it so.
 */
export const visible = (text: string): string =>
  text
    .replace(/\r\n/g, "\n")
    .replace(
      /(?![\n\t]|(?<=\p{Extended_Pictographic})\uFE0F)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{DI}]/gu,
      (mark) =>
        `[U+${(mark.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}]`,
    );

/**
 * `say`, and `start` below it if `init` printed it. The line is this app's own, never one read out
 * of what was printed: that holds names from a folder that may come from anybody.
 */
export const toStart = (say: string, printed: string, start: string) =>
  printed.includes(start) && visible(start) === start && !start.includes("\n")
    ? { say: `${say} ${TO_ANSWER}`, start }
    : { say };

/** The command's own sentence, if it failed with one: a fault of the program prints its trace. */
function said(stderr: string): string | undefined {
  const line = stderr.split("\n").find((one) => one.startsWith("taskville: "));
  const message = line?.slice("taskville: ".length);
  return message === undefined || /^\w*Error:/.test(message) ? undefined : message;
}

/** Whether to show the change again: what it was made from is not there as it was. */
export const changedMeanwhile = (code: number | undefined, stderr: string): boolean =>
  (code === 1 && / changed while waiting; /.test(said(stderr) ?? "")) ||
  (code === 2 && / already exists$/.test(said(stderr) ?? ""));

/** What `init` says first on Windows, before its reason (`apps/cli/src/commands/init.ts`). */
const TRIED_FIRST = "Taskville cannot install the hooks here, so nothing was added. ";

/** One sentence on why the folder was not connected, with what to do. `code` none: it was ended. */
export function whyNot(code: number | undefined, stderr: string): string {
  if (code === undefined) {
    return "That took too long and was stopped. Try again, or run taskville init in the folder in a terminal.";
  }
  const message = said(stderr);
  if (message === undefined) {
    return "Connecting did not work. Run taskville init in the project's folder in a terminal to see why.";
  }
  if (message.startsWith("This folder is not inside a Git repository")) {
    return "That folder is not inside a Git repository. Choose your project's folder, or run git init in it first.";
  }
  const reason = message.startsWith(TRIED_FIRST) ? message.slice(TRIED_FIRST.length) : message;
  // The reason in brackets quotes the file, and a settings file may hold a secret: it is kept out
  // also where some other sentence stands before this one.
  const broken = /(?:^|\. )settings file (.+?) is not valid JSON \(/.exec(reason)?.[1];
  if (broken !== undefined) {
    return visible(
      `The settings file ${broken} is not valid JSON. Fix it first; nothing was written.`,
    );
  }
  const link = /^(.+?) is a symlink; refusing/.exec(reason)?.[1];
  if (link !== undefined) {
    return visible(
      `${link} is a symlink, so nothing was written. Put a real file or folder there, then try again.`,
    );
  }
  if (code === 3) {
    return "Taskville's engine is not answering. Start it again, then choose the folder once more.";
  }
  return visible(message.replace(/#pair=[^\s'"]+/g, "#pair=..."));
}

/** Whether `taskville project list --json` names a project that was added. */
export function hasOwnProject(list: string): boolean {
  try {
    const { projects } = JSON.parse(list) as { projects: { id: string }[] };
    return projects.some((project) => project.id !== UNSORTED_PROJECT_ID);
  } catch {
    // Nothing is offered to a home that could not be read.
    return true;
  }
}
