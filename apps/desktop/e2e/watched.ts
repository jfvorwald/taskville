// Electron's main file for one test (app.test.ts): the real app, with every look at a file and
// every program it starts that names `TV_WATCH` written into `TV_LOOKED`.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const { TV_WATCH: name = "", TV_LOOKED: log = "" } = process.env;
const write = fs.appendFileSync;

type Call = (...args: unknown[]) => unknown;

/** What a call names: its paths, and what it sets for a program in its folder or environment. */
function named([first, second, third]: unknown[]): string {
  const options = third as { cwd?: string; env?: Record<string, string> } | undefined;
  const set = Object.entries(options?.env ?? {}).filter(
    ([key, value]) => process.env[key] !== value,
  );
  return JSON.stringify([first, second, options?.cwd, set]);
}

function watch(of: object, calls: string[]): void {
  const at = of as Record<string, Call>;
  for (const call of calls) {
    const real = at[call] as Call;
    const watched = function (this: unknown, ...args: unknown[]) {
      if (named(args).includes(name)) write(log, `${call} ${JSON.stringify(args[0])}\n`);
      return real.apply(this, args);
    };
    // What hangs on the function itself, such as `realpathSync.native`, stays.
    at[call] = Object.assign(watched, real);
  }
}

watch(fs.realpathSync, ["native"]);
watch(fs, ["accessSync", "existsSync", "lstatSync", "mkdirSync", "openSync", "readdirSync"]);
watch(fs, ["readFileSync", "readlinkSync", "realpathSync", "statSync", "writeFileSync"]);
watch(fs.promises, ["access", "lstat", "mkdir", "open", "readdir", "readFile", "readlink"]);
watch(fs.promises, ["realpath", "stat", "writeFile"]);
watch(childProcess, ["execFile", "execFileSync", "spawn", "spawnSync"]);
syncBuiltinESMExports();
await import("../src/shell/main.ts");
