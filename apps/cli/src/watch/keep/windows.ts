// What `--keep` needs of Windows (M13.12): `schtasks.exe` by its full path to change the one task,
// and the scheduler's own object, through Windows PowerShell, to read it back, as
// `schtasks /Query /XML` loses letters outside the console's code page. What the task runs is
// judged by the Windows check of the engine.

import { spawn } from "node:child_process";
import { win32 } from "node:path";
import {
  programCheck,
  type RunPowerShell,
  runPowerShell,
} from "@taskville/engine/src/config/private-files.ts";

/** The `schtasks.exe` of the system folder, never one found on PATH or in the current folder. */
export function schtasksPath(env: Record<string, string | undefined>): string | undefined {
  const root = env.SystemRoot;
  if (root === undefined || !/^[A-Za-z]:\\/.test(root)) return undefined;
  return win32.join(root, "System32", "schtasks.exe");
}

/** This account's SID, or why another one could put something else where Node or Taskville is. */
export function programsCheck(
  node: string,
  script: string,
  run: RunPowerShell | undefined,
): { me: string } | { problem: string } {
  let me = "";
  for (const path of [node, script]) {
    const found = programCheck(path, { platform: "win32", run });
    if ("problem" in found) {
      // The check words it for the hooks, which it was made for.
      const why = found.problem.replace(" cannot be used for hooks: ", " cannot be used: ");
      return { problem: why.replace(/\.$/, "") };
    }
    me = found.me;
  }
  return { me };
}

/** What the task has to run, and whose it has to be. */
export interface Written {
  path: string;
  arguments: string;
  /** The account's SID. */
  user: string;
}

/** A task as the scheduler holds it, in the parts that are looked at. */
export interface Task {
  enabled: boolean;
  /**
   * Whose logon each logon trigger waits for that is enabled, has begun and has no end: a SID, or
   * empty for any account's.
   */
  logons: string[];
  user: string;
  logon: string;
  level: string;
  actions: { type: string; path: string; arguments: string; folder: string }[];
}

/**
 * Lists the task of `TASKVILLE_TASK` in the scheduler's root folder, a line a field, the value in
 * base64, and `end`. It only reads. .NET and COM calls only, as in the check of the home.
 */
const READ_TASK = `
$ErrorActionPreference = 'Stop'
$service = [Activator]::CreateInstance([Type]::GetTypeFromProgID('Schedule.Service'))
$service.Connect()
$out = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$say = { param($name, $value) $out.WriteLine($name + [char]9 + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$value))) }
$sid = {
  param($account)
  $account = [string]$account
  if ($account -and $account -notlike 'S-1-*') {
    try { $account = [Security.Principal.NTAccount]::new($account).Translate([Security.Principal.SecurityIdentifier]).Value } catch { }
  }
  $account
}
foreach ($task in $service.GetFolder('\\').GetTasks(1)) {
  if ($task.Name -ne $env:TASKVILLE_TASK) { continue }
  $definition = $task.Definition
  & $say 'enabled' $task.Enabled
  $principal = $definition.Principal
  & $say 'user' (& $sid $principal.UserId)
  & $say 'logon' $principal.LogonType
  & $say 'level' $principal.RunLevel
  foreach ($action in $definition.Actions) {
    & $say 'action' $action.Type
    & $say 'path' $action.Path
    & $say 'arguments' $action.Arguments
    & $say 'folder' $action.WorkingDirectory
  }
  foreach ($trigger in $definition.Triggers) {
    if ($trigger.Type -ne 9 -or -not $trigger.Enabled) { continue }
    & $say 'logonOf' ([string]::Join([char]10, @((& $sid $trigger.UserId), [string]$trigger.StartBoundary, [string]$trigger.EndBoundary)))
  }
}
$out.WriteLine('end')
$out.Flush()
`;

/** A moment as the scheduler writes one, with no zone for the computer's own. */
const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)?$/;

/** Whether a trigger's start has come. One that cannot be read has not. */
const begun = (from: string): boolean => MOMENT.test(from) && Date.parse(from) <= Date.now();

/** The task of this name, `none` where there is none, undefined where that cannot be told. */
export function readTask(
  name: string,
  run: RunPowerShell = runPowerShell,
): Task | "none" | undefined {
  const lines = run(READ_TASK, { TASKVILLE_TASK: name })?.split(/\r?\n/);
  if (lines?.pop() !== "" || lines.pop() !== "end") return undefined;
  if (lines.length === 0) return "none";
  const task: Task = {
    enabled: false,
    logons: [],
    user: "",
    logon: "",
    level: "",
    actions: [],
  };
  for (const line of lines) {
    const [key, encoded = ""] = line.split("\t");
    const value = Buffer.from(encoded, "base64").toString();
    const action = task.actions.at(-1);
    if (key === "enabled") task.enabled = value === "True";
    else if (key === "user" || key === "logon" || key === "level") task[key] = value;
    else if (key === "action") {
      task.actions.push({ type: value, path: "", arguments: "", folder: "" });
    } else if (action && (key === "path" || key === "arguments" || key === "folder")) {
      action[key] = value;
    } else if (key === "logonOf") {
      const [of = "", from = "", until = ""] = value.split("\n");
      if (until === "" && (from === "" || begun(from))) task.logons.push(of);
    } else return undefined;
  }
  return task;
}

/**
 * Whether the task is the one that was written: this account's, at its logon session, with no
 * raised rights, running that one command and nothing else. Whether it is turned on is not asked.
 */
export function isWritten(task: Task, written: Written): boolean {
  const [action, ...more] = task.actions;
  return (
    action !== undefined &&
    more.length === 0 &&
    // 0: a program. 3: in the user's own logon session. 0: with no more than the user's rights.
    action.type === "0" &&
    action.path === written.path &&
    action.arguments === written.arguments &&
    action.folder === "" &&
    task.user === written.user &&
    task.logon === "3" &&
    task.level === "0"
  );
}

/**
 * Starts a program that goes on without a console, and without its starter: what the task does, so
 * that no window stays open at logon.
 */
export const startDetached = ([program = "", ...args]: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    const options = { detached: true, stdio: "ignore", windowsHide: true } as const;
    const child = spawn(program, args, options);
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });

/** A word of a command as it can be pasted into PowerShell, and, without `$`, into cmd too. */
export const windowsShown = (word: string): string => {
  if (/^[A-Za-z0-9\\/:._-]+$/.test(word)) return word;
  return /[$`]/.test(word) ? `'${word.replaceAll("'", "''")}'` : `"${word}"`;
};
