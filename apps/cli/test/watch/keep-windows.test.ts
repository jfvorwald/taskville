// `taskville watch on --keep` on Windows (M13.12), against a real engine and a little relay, with a
// Task Scheduler and a PowerShell of the test's own: one task of this user, started by the real
// `watch run`, what is run judged by the Windows check, and `watch off` taking away only what it
// wrote. No program of Windows is ever run: the commands and the scripts go to the stand-ins, and
// every file lives in a temporary home.

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { acquireLock } from "../../src/commands/serve.ts";
import type { WatchIo } from "../../src/commands/watch.ts";
import { clearAside, planKeep } from "../../src/watch/keep/service.ts";
import { windowsShown } from "../../src/watch/keep/windows.ts";
import { RIG_KEY_FILE } from "../../src/watch/secrets.ts";
import { sharing } from "../../src/watch/state.ts";
import { spellings } from "./helpers.ts";
import { type Rig, rig, WAIT } from "./keep-rig.ts";

/** What was asked for by its path, whether or not it is there. */
const { looked, disk } = vi.hoisted(() => ({
  looked: [] as string[],
  /** The end of the names that another process keeps open: they are renamed, and not removed. */
  disk: {
    holds: undefined as string | undefined,
    /** While set, a folder can be written to and not be listed. */
    unlisted: false,
  },
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    existsSync: (path: string) => {
      looked.push(path);
      return fs.existsSync(path);
    },
    statSync: ((path: string, options?: never) => {
      looked.push(path);
      return fs.statSync(path, options);
    }) as typeof fs.statSync,
    readdirSync: ((path: string, options?: never) => {
      if (disk.unlisted) {
        throw Object.assign(new Error("EACCES: permission denied, scandir"), { code: "EACCES" });
      }
      return fs.readdirSync(path, options);
    }) as typeof fs.readdirSync,
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
      if (disk.holds !== undefined && String(args[0]).endsWith(disk.holds)) {
        throw Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
      }
      fs.rmSync(...args);
    },
  };
});

const ME = "S-1-5-21-1111111111-2222222222-3333333333-1001";
const EVERYONE = "S-1-1-0";
const SYSTEM_ROOT = "C:\\Windows";
const SCHTASKS = `${SYSTEM_ROOT}\\System32\\schtasks.exe`;

/** What an `off` that is no more left aside: no process has this number. */
const LEFT_ASIDE = "watch-keep.999999999.00000000-0000-4000-8000-000000000012.off";

/** A task as the scheduler holds it. */
interface Registered {
  path: string;
  arguments: string;
  folder: string;
  user: string;
  logon: string;
  level: string;
  enabled: boolean;
  atLogon: boolean;
  /** Whose logon the trigger waits for; empty is any account's. */
  logonUser: string;
  /** The trigger's first and last moment, as the scheduler words them; none where not said. */
  from?: string;
  until?: string;
  more: number;
}

const unxml = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

/** What `schtasks /Create /XML` takes from the file, which is UTF-16 with its mark. */
function register(file: string): Registered {
  const bytes = readFileSync(file);
  expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
  const text = bytes.subarray(2).toString("utf16le");
  const tag = (name: string, within = text) =>
    unxml(new RegExp(`<${name}>(.*?)</${name}>`, "s").exec(within)?.[1] ?? "");
  const principal = /<Principal id="Author">(.*?)<\/Principal>/s.exec(text)?.[1] ?? "";
  return {
    path: tag("Command"),
    arguments: tag("Arguments"),
    folder: "",
    user: tag("UserId", principal),
    logon: tag("LogonType", principal) === "InteractiveToken" ? "3" : "?",
    level: tag("RunLevel", principal) === "LeastPrivilege" ? "0" : "1",
    enabled: true,
    atLogon: text.includes("<LogonTrigger>"),
    logonUser: tag("UserId", tag("LogonTrigger")),
    more: 0,
  };
}

/** The words of a command line as this file writes them: each in quotes. */
const wordsOf = (line: string) =>
  [...line.matchAll(/"(.*?)"(?= |$)/g)].map((m) => (m[1] as string).replace(/\\\\$/, "\\"));

async function windows(options?: Parameters<typeof rig>[0]) {
  const at: Rig = await rig(options);
  /** Files and folders that everyone may write to. */
  const open = new Set<string>();
  /** Files whose own list lets everyone write, which goes with them where they are renamed. */
  const writable = new Set<string>();
  // By the file itself: a number that is freed is given out again.
  const self = (path: string) => {
    const { ino, birthtimeMs } = statSync(path);
    return `${ino} ${birthtimeMs}`;
  };
  const scheduler = {
    tasks: new Map<string, Registered>(),
    calls: [] as string[][],
    silent: false,
    refuses: (_: string[]): boolean => false,
    startsNothing: false,
    /** What it keeps instead of what the file says. */
    alters: (task: Registered) => task,
    /** The command lines it was asked to detach, and the publisher started by the last. */
    detached: [] as string[][],
    service: undefined as ReturnType<Rig["watch"]> | undefined,
    launcher: undefined as ReturnType<Rig["watch"]> | undefined,
  };

  /** The answer of the script that reads a task, field by field. */
  const report = (name: string) => {
    const task = scheduler.tasks.get(name);
    const say = (key: string, value: unknown) =>
      `${key}\t${Buffer.from(String(value)).toString("base64")}`;
    const lines =
      task === undefined
        ? []
        : [
            say("enabled", task.enabled ? "True" : "False"),
            say("user", task.user),
            say("logon", task.logon),
            say("level", task.level),
            ...Array.from({ length: 1 + task.more }, () => [
              say("action", "0"),
              say("path", task.path),
              say("arguments", task.arguments),
              say("folder", task.folder),
            ]).flat(),
            ...(task.atLogon
              ? [say("logonOf", [task.logonUser, task.from ?? "", task.until ?? ""].join("\n"))]
              : []),
          ];
    return [...lines, "end", ""].join("\n");
  };

  const check: WatchIo["checkWindows"] = (_script, env) => {
    if (env.TASKVILLE_TASK !== undefined) {
      return scheduler.silent ? undefined : report(env.TASKVILLE_TASK);
    }
    if (env.TASKVILLE_DRIVE !== undefined) return "Fixed";
    const target = env.TASKVILLE_CHECK_DIR as string;
    const list = (path: string) =>
      `A;2032127;3;${ME}${open.has(path) || writable.has(self(path)) ? `,A;2032127;0;${EVERYONE}` : ""}`;
    const above = (env.TASKVILLE_CHECK_ABOVE ?? "").split("\n").filter(Boolean);
    const lines = above.map((path) => `above\tplain\t${ME}\t${list(path)}\t${path}`);
    const kind = statSync(target).isDirectory() ? "folder" : "file";
    lines.push(`item\t${kind}\t${ME}\t${list(target)}\t`);
    // What is in a home is judged with it, each file by its own list.
    for (const name of kind === "folder" ? readdirSync(target) : []) {
      const path = join(target, name);
      try {
        const type = statSync(path).isDirectory() ? "folder" : "file";
        lines.push(`item\t${type}\t${ME}\t${list(path)}\t\\${name}`);
      } catch {
        // Gone since it was listed.
      }
    }
    return [`me\t${ME}`, "volume\tFixed\tNTFS", ...lines, `end\t${lines.length}`, ""].join("\n");
  };

  const win = (args: string[], io: Partial<WatchIo> = {}, home = at.engine.home) =>
    at.watch(
      args,
      {
        platform: "win32",
        env: { SystemRoot: SYSTEM_ROOT },
        checkWindows: check,
        services,
        ...io,
      } as Partial<WatchIo>,
      home,
    );

  const services = {
    node: at.node,
    script: at.script,
    uid: undefined,
    run: async (argv: string[]) => {
      scheduler.calls.push(argv);
      if (argv[0] !== SCHTASKS) return { ok: false, out: "not found\n" };
      if (scheduler.refuses(argv)) return { ok: false, out: "ERROR: synthetic\n" };
      const [, verb, , name = ""] = argv;
      const task = scheduler.tasks.get(name);
      if (verb === "/Create") {
        // Without /F, which the real one then answers with this.
        if (task !== undefined) return { ok: false, out: "ERROR: Cannot create a file\n" };
        scheduler.tasks.set(name, scheduler.alters(register(argv[5] as string)));
        return { ok: true, out: "SUCCESS\n" };
      }
      if (task === undefined) return { ok: false, out: "ERROR: cannot find the file\n" };
      if (verb === "/Run" && !scheduler.startsNothing) {
        const words = wordsOf(task.arguments);
        expect(words.slice(0, 2)).toEqual(["--max-semi-space-size=8", at.script]);
        expect(words.slice(-2)[0]).toBe("--home");
        // The task's own command line, as the real command takes it.
        scheduler.launcher = win(words.slice(3, -2), {}, words.at(-1) as string);
      }
      if (verb === "/Delete") scheduler.tasks.delete(name);
      return { ok: true, out: "SUCCESS\n" };
    },
    detach: async (argv: string[]) => {
      scheduler.detached.push(argv);
      scheduler.service = win(["run"], {}, argv.at(-1) as string);
    },
  };

  const keep = (io: Partial<WatchIo> = {}, more: string[] = []) =>
    win(["on", "--keep", "--relay", at.relay.url, ...more], {
      confirm: async () => true,
      stdoutIsTTY: true,
      ...io,
    });
  const record = (home = at.engine.home) => join(home, "watch-keep.json");
  const file = () => join(at.engine.home, "watch-task.xml");
  const name = () => [...scheduler.tasks.keys()][0] as string;
  const verbs = () => scheduler.calls.map((argv) => argv[1]);
  const nothingWritten = () => {
    expect(existsSync(record())).toBe(false);
    expect(existsSync(file())).toBe(false);
    expect(scheduler.calls).toEqual([]);
    expect(scheduler.service).toBeUndefined();
  };
  /** What an earlier `--keep` left, without one having run. */
  const left = (home = at.engine.home, node = at.node) => {
    const input = {
      platform: "win32",
      env: { SystemRoot: SYSTEM_ROOT },
      uid: undefined,
      node,
      script: at.script,
      home,
      user: ME,
    };
    const plan = planKeep(input);
    if (typeof plan === "string") throw new Error(plan);
    const kept = {
      home,
      relay: at.relay.url,
      file: plan.file,
      node,
      script: at.script,
      user: ME,
    };
    writeFileSync(record(home), JSON.stringify(kept), { mode: 0o600 });
    writeFileSync(plan.file, Buffer.from(`\u{FEFF}${plan.text}`, "utf16le"), { mode: 0o600 });
    scheduler.tasks.set(plan.name, register(plan.file));
    return plan.name;
  };
  const status = async () => {
    const command = win(["status"]);
    expect(await command.done, command.said.err).toBe(0);
    return command.said.out;
  };
  return {
    at,
    open,
    check,
    /** Gives this one file a list that lets everyone write. */
    openFile: (path: string) => writable.add(self(path)),
    scheduler,
    services,
    win,
    keep,
    record,
    file,
    name,
    verbs,
    nothingWritten,
    left,
    status,
  };
}

/** Kept, and the relay has heard from it. */
async function keeping() {
  const on = await windows();
  const command = on.keep();
  expect(await command.done, command.said.err).toBe(0);
  await vi.waitFor(() => expect(on.at.relay.states().length).toBeGreaterThan(0), WAIT);
  return on;
}

describe("watch on --keep on Windows", { timeout: 60_000 }, () => {
  it("shows the task, the record and the commands, and writes nothing without a yes", async () => {
    const on = await windows();
    const command = on.keep({ confirm: async () => false });

    expect(await command.done).toBe(1);

    const said = command.said.out;
    expect(said).toContain("<LogonType>InteractiveToken</LogonType>");
    expect(said).toContain("<RunLevel>LeastPrivilege</RunLevel>");
    expect(said).toContain(`<UserId>${ME}</UserId>`);
    expect(said).toContain("starts the publisher without a console window and ends");
    expect(said).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
    expect(said).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>");
    expect(said).toMatch(
      new RegExp(
        `\n {2}${SCHTASKS.replaceAll("\\", "\\\\")} /Create /TN taskville-watch-\\S+ /XML `,
      ),
    );
    expect(said).not.toMatch(/\/F\b|\(mode|systemctl|\brm /);
    on.nothingWritten();
    expect(on.at.relay.received).toEqual([]);
  });

  it("writes exactly what it showed, runs those commands, and shares", async () => {
    const on = await windows();
    const command = on.keep({ confirm: undefined }, ["--yes"]);

    expect(await command.done, command.said.err).toBe(0);

    const task = readFileSync(on.file()).subarray(2).toString("utf16le");
    const record = readFileSync(on.record(), "utf8");
    expect(command.said.out).toContain(`${on.file()}:\n${task}`);
    expect(command.said.out).toContain(`${on.record()}:\n${record}`);
    expect(JSON.parse(record)).toMatchObject({ user: ME, file: on.file(), node: on.at.node });
    const name = on.name();
    expect(on.scheduler.calls).toEqual([
      [SCHTASKS, "/Create", "/TN", name, "/XML", on.file()],
      [SCHTASKS, "/Run", "/TN", name],
    ]);
    expect(on.scheduler.tasks.get(name)).toMatchObject({
      path: on.at.node,
      arguments: `"--max-semi-space-size=8" "${on.at.script}" "watch" "run" "--detach" "--home" "${on.at.engine.home}"`,
      user: ME,
      logon: "3",
      level: "0",
      atLogon: true,
    });
    // The task's own process ends at once and leaves the publisher, without a console window.
    expect(await on.scheduler.launcher?.done).toBe(0);
    expect(on.scheduler.detached).toEqual([
      [
        on.at.node,
        "--max-semi-space-size=8",
        on.at.script,
        "watch",
        "run",
        "--home",
        on.at.engine.home,
      ],
    ]);
    expect(sharing(on.at.engine.home)?.kept).toBe(true);
    await vi.waitFor(() => expect(on.at.relay.states().length).toBeGreaterThan(0), WAIT);
    expect(command.said.out.split("\n")).toContain(on.at.relay.states()[0]);
    expect(command.said.out).toMatch(/comes back by itself/);
    expect(await on.status()).toMatch(
      /It comes back by itself when you log in[\s\S]*Task Scheduler/,
    );
  });

  it("takes Node by its real path, where it is reached through a link", async () => {
    const on = await windows();
    // As a version manager has it: a folder that is a link to the version in use.
    const linked = join(on.at.user.path, "current");
    symlinkSync(join(on.at.user.path, "node"), linked, "junction");
    const services = { ...on.services, node: join(linked, "bin", "node") };

    const command = on.keep({ services });

    expect(await command.done, command.said.err).toBe(0);
    expect(on.scheduler.tasks.get(on.name())?.path).toBe(on.at.node);
    const status = on.win(["status"], { services });
    expect(await status.done).toBe(0);
    expect(status.said.out).not.toContain("not the ones this command runs on");
  });

  it("puts the rig key into no argument, no file of the task and no output", async () => {
    const on = await windows({ key: false });
    const command = on.keep({ readSecret: async () => on.at.key });

    expect(await command.done, command.said.err).toBe(0);

    const all = [
      command.said.out,
      command.said.err,
      JSON.stringify(on.scheduler.calls),
      JSON.stringify(on.scheduler.detached),
      JSON.stringify([...on.scheduler.tasks.values()]),
      readFileSync(on.file()).toString("utf16le"),
      readFileSync(on.record(), "utf8"),
    ].join("\n");
    for (const spelling of spellings(on.at.key)) expect(all).not.toContain(spelling);
  });

  it.each([
    [
      "the record",
      (on: Awaited<ReturnType<typeof windows>>) => writeFileSync(on.record(), "mine\n"),
      /kept already[\s\S]*watch off/,
    ],
    [
      "the file",
      (on: Awaited<ReturnType<typeof windows>>) => writeFileSync(on.file(), "mine\n"),
      /del "?.*watch-task\.xml/,
    ],
    [
      "a task of its name",
      (on: Awaited<ReturnType<typeof windows>>) => {
        const name = on.left();
        rmSync(on.record());
        rmSync(on.file());
        expect([...on.scheduler.tasks.keys()]).toEqual([name]);
      },
      /schtasks\.exe \/Delete \/TN taskville-watch-\S+ \/F/,
    ],
  ])("refuses where %s is there already", async (_, put, said) => {
    const on = await windows();
    put(on);
    const before = [...on.scheduler.tasks];
    const files = readdirSync(on.at.engine.home).filter((n) => /^watch-(keep|task)/.test(n));

    const command = on.keep();

    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(said);
    expect(on.scheduler.calls).toEqual([]);
    expect([...on.scheduler.tasks]).toEqual(before);
    expect(readdirSync(on.at.engine.home).filter((n) => /^watch-(keep|task)/.test(n))).toEqual(
      files,
    );
  });

  it.each([
    ["Node's folder", (on: Awaited<ReturnType<typeof windows>>) => dirname(on.at.node)],
    ["Taskville's folder", (on: Awaited<ReturnType<typeof windows>>) => dirname(on.at.script)],
    [
      "the home, where the task's file goes",
      (on: Awaited<ReturnType<typeof windows>>) => on.at.engine.home,
    ],
  ])("refuses by name where another account may write to %s", async (_, of) => {
    const on = await windows();
    on.open.add(of(on));

    const command = on.keep();

    expect(await command.done).not.toBe(0);
    expect(command.said.err).toContain(of(on));
    expect(command.said.err).toContain(EVERYONE);
    expect(command.said.err).not.toContain("hooks cannot");
    expect(command.said.err).not.toContain("used for hooks:");
    on.nothingWritten();
  });

  it.each([
    ["Node's folder", (on: Awaited<ReturnType<typeof windows>>) => dirname(on.at.node)],
    ["the home", (on: Awaited<ReturnType<typeof windows>>) => on.at.engine.home],
  ])("looks again after the yes, and writes nothing where %s was opened", async (_, of) => {
    const on = await windows();
    const command = on.keep({
      confirm: async () => {
        on.open.add(of(on));
        return true;
      },
    });

    expect(await command.done).not.toBe(0);
    expect(command.said.err).toContain(of(on));
    expect(command.said.err).toMatch(/\.\n$/);
    on.nothingWritten();
  });

  it("writes nothing where the Task Scheduler does not answer", async () => {
    const on = await windows();
    on.scheduler.silent = true;

    const command = on.keep();

    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/Task Scheduler.*does not answer.*nothing was written/);
    on.nothingWritten();
  });

  it.each<[string, (on: Awaited<ReturnType<typeof windows>>) => Partial<WatchIo>]>([
    [
      "at the question",
      (on) => ({
        confirm: async () => {
          on.scheduler.silent = true;
          return true;
        },
        readSecret: async () => on.at.key,
      }),
    ],
    [
      "while the key is pasted",
      (on) => ({
        readSecret: async () => {
          on.scheduler.silent = true;
          return on.at.key;
        },
      }),
    ],
  ])("stores no key and writes nothing where the scheduler stops answering %s", async (_, io) => {
    const on = await windows({ key: false });

    const command = on.keep(io(on));

    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/Task Scheduler.*does not answer.*nothing was written/);
    expect(existsSync(join(on.at.engine.home, RIG_KEY_FILE))).toBe(false);
    on.nothingWritten();
  });

  it("writes nothing where SystemRoot is not there to find schtasks.exe by", async () => {
    const on = await windows();
    const command = on.keep({ env: {} });

    expect(await command.done).toBe(1);
    expect(command.said.err).toContain("SystemRoot");
    on.nothingWritten();
  });

  it.each([
    [
      "does not create the task",
      (on: Awaited<ReturnType<typeof windows>>) => {
        on.scheduler.refuses = (argv) => argv[1] === "/Create";
      },
    ],
    [
      "does not start it",
      (on: Awaited<ReturnType<typeof windows>>) => {
        on.scheduler.refuses = (argv) => argv[1] === "/Run";
      },
    ],
    [
      "starts nothing that shares",
      (on: Awaited<ReturnType<typeof windows>>) => {
        on.scheduler.startsNothing = true;
      },
    ],
  ])("takes it all back where the scheduler %s", async (_, broken) => {
    const on = await windows();
    broken(on);

    const command = on.keep();

    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/nothing is kept/);
    expect(command.said.err).not.toMatch(/by hand/);
    expect(existsSync(on.record())).toBe(false);
    expect(existsSync(on.file())).toBe(false);
    expect(on.scheduler.tasks.size).toBe(0);
    expect(sharing(on.at.engine.home)).toBeUndefined();
  });

  it("leaves a task that came between the last look and its own, and names it", async () => {
    const on = await windows();
    // The same task, by another's hand: the scheduler then refuses this one.
    on.scheduler.refuses = (argv) => {
      if (argv[1] !== "/Create") return false;
      on.scheduler.tasks.set(argv[3] as string, register(argv[5] as string));
      return true;
    };

    const command = on.keep();

    expect(await command.done).toBe(1);
    expect(on.verbs()).toEqual(["/Create"]);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(command.said.err).toMatch(/nothing is kept/);
    expect(command.said.err).toContain("See that it is yours");
    expect(command.said.err).toContain(`/Delete /TN ${on.name()} /F`);
    expect(existsSync(on.record())).toBe(false);
    expect(existsSync(on.file())).toBe(false);
  });

  it("leaves a task that is not what it wrote, and names it", async () => {
    const on = await windows();
    on.scheduler.alters = (task) => ({ ...task, arguments: '"-e" "1"' });

    const command = on.keep();

    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(/nothing is kept/);
    expect(command.said.err).toContain(`/Delete /TN ${on.name()} /F`);
    expect(on.verbs()).toEqual(["/Create"]);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(existsSync(on.record())).toBe(false);
  });

  it.each<[string, Partial<Registered>, RegExp]>([
    ["is disabled", { enabled: false }, /is disabled in the Task Scheduler/],
    ["has no logon trigger", { atLogon: false }, /does not start when you log on/],
    [
      "waits for another account's logon",
      { logonUser: "S-1-5-21-9-9-9-1002" },
      /does not start when you log on/,
    ],
  ])("starts nothing and takes it all back where the task %s", async (_, change, why) => {
    const on = await windows();
    on.scheduler.alters = (task) => ({ ...task, ...change });

    const command = on.keep();

    expect(await command.done).toBe(1);
    expect(command.said.err).toMatch(why);
    expect(command.said.err).toMatch(/nothing is kept/);
    expect(on.verbs()).toEqual(["/Create", "/Delete"]);
    expect(on.scheduler.tasks.size).toBe(0);
    expect(existsSync(on.record())).toBe(false);
    expect(existsSync(on.file())).toBe(false);
  });
});

describe("watch off on Windows", { timeout: 60_000 }, () => {
  it("ends it, and removes the task and the file", async () => {
    const on = await keeping();
    const name = on.name();
    on.scheduler.calls.length = 0;

    const off = on.win(["off"]);

    expect(await off.done, off.said.err).toBe(0);
    expect(off.said.out).toContain("Sharing is off.\n");
    expect(off.said.out).toContain(`removed the task ${name} and ${on.file()}`);
    expect(off.said.out).not.toMatch(/by hand/);
    // No `/End`: the task's own process has ended long since, and the record ends the publisher.
    expect(on.scheduler.calls).toEqual([[SCHTASKS, "/Delete", "/TN", name, "/F"]]);
    expect(on.scheduler.tasks.size).toBe(0);
    expect(existsSync(on.file())).toBe(false);
    expect(existsSync(on.record())).toBe(false);
    expect(sharing(on.at.engine.home)).toBeUndefined();
    expect(await on.scheduler.service?.done).toBe(0);
    const after = on.win(["off"]);
    expect(await after.done).toBe(0);
    expect(after.said.out).toBe("Sharing is already off.\n");
  });

  it.each<[string, Partial<Registered>]>([
    ["runs something else", { arguments: '"-e" "1"' }],
    ["runs another program", { path: "C:\\other.exe" }],
    ["has a second action", { more: 1 }],
    ["asks for the highest rights", { level: "1" }],
    ["is another account's", { user: "S-1-5-21-9-9-9-1002" }],
    ["keeps a password", { logon: "1" }],
  ])("leaves a task that %s, and names the commands", async (_, change) => {
    const on = await keeping();
    const name = on.name();
    on.scheduler.tasks.set(name, { ...(on.scheduler.tasks.get(name) as Registered), ...change });
    on.scheduler.calls.length = 0;

    const off = on.win(["off"]);

    expect(await off.done, off.said.err).toBe(0);
    expect(off.said.out).toContain(`The task ${name} is left alone`);
    expect(off.said.out).toContain(`${SCHTASKS} /Delete /TN ${name} /F\n`);
    expect(on.scheduler.calls).toEqual([]);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(existsSync(on.record())).toBe(false);
    expect(await on.scheduler.service?.done).toBe(0);
  });

  it("removes a task of its own that was disabled", async () => {
    const on = await keeping();
    const name = on.name();
    on.scheduler.tasks.set(name, {
      ...(on.scheduler.tasks.get(name) as Registered),
      enabled: false,
    });

    const off = on.win(["off"]);

    expect(await off.done, off.said.err).toBe(0);
    expect(on.scheduler.tasks.size).toBe(0);
  });

  it("names what it cannot take away where the scheduler does not answer", async () => {
    const on = await keeping();
    const name = on.name();
    on.scheduler.silent = true;

    const off = on.win(["off"]);

    expect(await off.done).toBe(1);
    const byHand = [`${SCHTASKS} /Delete /TN ${name} /F\n`, on.file()];
    for (const each of byHand) expect(off.said.out).toContain(each);
    expect(off.said.out).toMatch(/sends nothing more/i);
    expect(existsSync(on.record())).toBe(false);
    expect(await on.scheduler.service?.done).toBe(0);
    // It tells of the task, also to the next one.
    expect(existsSync(on.file())).toBe(true);
    const again = on.win(["off"]);
    expect(await again.done, again.said.err).toBe(0);
    for (const each of byHand) expect(again.said.out).toContain(each);
  });

  it("names the command where the task cannot be removed", async () => {
    const on = await keeping();
    const name = on.name();
    on.scheduler.refuses = (argv) => argv[1] === "/Delete";

    const off = on.win(["off"]);

    expect(await off.done).toBe(1);
    expect(off.said.out).toContain(`${SCHTASKS} /Delete /TN ${name} /F\n`);
    expect(off.said.out).toContain(on.file());
    expect(on.scheduler.tasks.size).toBe(1);
    expect(existsSync(on.file())).toBe(true);
  });

  it("removes nothing by a record that names another file, and names the commands", async () => {
    const on = await windows();
    const name = on.left();
    const record = JSON.parse(readFileSync(on.record(), "utf8"));
    const file = join(on.at.user.path, "watch-task.xml");
    writeFileSync(on.record(), JSON.stringify({ ...record, file }), { mode: 0o600 });

    const off = on.win(["off"]);

    expect(await off.done).toBe(1);
    expect(off.said.out).toContain("Nothing of the system's was removed.");
    expect(off.said.out).toContain(`${SCHTASKS} /Delete /TN ${name} /F\n`);
    expect(on.scheduler.calls).toEqual([]);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(existsSync(on.file())).toBe(true);
  });

  it("reads the record of a home that fails the check, and names the task", async () => {
    const on = await windows();
    // A home that no engine serves: on Windows the engine's own check of it would be remembered.
    const home = join(on.at.user.path, "kept-home");
    mkdirSync(home, { mode: 0o700 });
    const name = on.left(home);
    on.open.add(home);

    const off = on.win(["off"], {}, home);

    expect(await off.done, off.said.err).toBe(0);
    expect(off.said.out).toContain("Sharing is off.\n");
    expect(off.said.out).toContain(`${SCHTASKS} /Delete /TN ${name} /F\n`);
    expect(off.said.err).toContain(EVERYONE);
    expect(on.scheduler.calls).toEqual([]);
    expect(existsSync(on.record(home))).toBe(false);
  });
});

/** Every path that was resolved while `during` ran. */
async function resolved(during: () => Promise<unknown>): Promise<string[]> {
  const spy = vi.spyOn(realpathSync, "native");
  try {
    await during();
    return spy.mock.calls.map(([path]) => String(path));
  } finally {
    spy.mockRestore();
  }
}

/** A record whose `home` and `file` name another place than the folder it lies in. */
function names(on: Awaited<ReturnType<typeof windows>>, home: string, other: string) {
  const record = JSON.parse(readFileSync(on.record(home), "utf8"));
  const file = join(other, "watch-task.xml");
  writeFileSync(on.record(home), JSON.stringify({ ...record, home: other, file }));
}

describe("a record that names another place, on Windows", { timeout: 60_000 }, () => {
  /** A home that no engine serves, with what `--keep` left, and another folder with a task file. */
  async function two() {
    const on = await windows();
    const home = join(on.at.user.path, "kept-home");
    const other = join(on.at.user.path, "elsewhere");
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(other, { mode: 0o700 });
    writeFileSync(join(other, "watch-task.xml"), "another's\n");
    const name = on.left(home);
    names(on, home, other);
    return { on, home, other, name };
  }

  it("takes nothing from the record of a home that fails its check", async () => {
    const { on, home, name } = await two();
    on.open.add(home);

    const off = on.win(["off"], {}, home);
    const looked = await resolved(() => off.done);

    expect(await off.done, off.said.err).toBe(0);
    expect(looked.filter((path) => path.includes("elsewhere"))).toEqual([]);
    expect(off.said.out + off.said.err).not.toContain("elsewhere");
    // By this home's own name and file, and for the person to judge.
    expect(off.said.out).toContain(`${SCHTASKS} /Delete /TN ${name} /F\n`);
    expect(off.said.out).toContain(`del ${windowsShown(join(home, "watch-task.xml"))}\n`);
    expect(off.said.out).toContain("look at the task yourself");
    expect(on.scheduler.calls).toEqual([]);
  });

  it("names no file outside this home where it was copied from another", async () => {
    const { on, home, other } = await two();

    const off = on.win(["off"], {}, home);

    expect(await off.done, off.said.err).toBe(0);
    expect(off.said.out).toContain("is left alone");
    expect(off.said.out).toContain(`del ${windowsShown(join(home, "watch-task.xml"))}\n`);
    expect(off.said.out).not.toContain(`del ${windowsShown(join(other, "watch-task.xml"))}`);
    expect(existsSync(join(other, "watch-task.xml"))).toBe(true);
  });

  it.each<[string, (on: Awaited<ReturnType<typeof windows>>) => string]>([
    ["is on a share", () => "//other.invalid/share/home"],
    [
      "leads to a share",
      (on) => {
        const link = join(on.at.user.path, "link");
        symlinkSync("//other.invalid/share", link, "dir");
        return link;
      },
    ],
  ])("does not look where the recorded home %s", async (_, of) => {
    const { on, home } = await two();
    const away = of(on);
    names(on, home, away);

    for (const args of [["status"], ["off"]]) {
      const command = on.win(args, {}, home);
      const looked = await resolved(() => command.done);

      expect(await command.done, command.said.err).toBe(0);
      expect(looked).not.toContain(away);
    }
  });

  it("prints a path with brackets so that PowerShell takes it as written", async () => {
    const on = await windows();
    const home = join(on.at.user.path, "kept [1]");
    mkdirSync(home, { mode: 0o700 });
    on.left(home);
    on.open.add(home);

    const off = on.win(["off"], {}, home);

    expect(await off.done, off.said.err).toBe(0);
    expect(off.said.out).toContain(`Remove-Item -LiteralPath "${join(home, "watch-task.xml")}"\n`);
    expect(off.said.out).not.toMatch(/ del /);
  });
});

describe("the record that `off` reads on Windows", { timeout: 60_000 }, () => {
  /**
   * A home that no engine serves, with a task that the person has changed to another Node, and a
   * record and a file that were made to match it.
   */
  async function matched() {
    const on = await windows();
    const home = join(on.at.user.path, "kept-home");
    mkdirSync(home, { mode: 0o700 });
    const name = on.left(home, join(on.at.user.path, "other-node.exe"));
    // What an `off` left that is no more: no process has this number.
    const aside = join(home, LEFT_ASIDE);
    return { on, home, name, aside };
  }

  async function off(on: Awaited<ReturnType<typeof windows>>, home: string, io?: Partial<WatchIo>) {
    const command = on.win(["off"], io, home);
    return { code: await command.done, ...command.said };
  }

  function expectLeftToThePerson(
    said: { code: number; out: string; err: string },
    { on, home, name }: Awaited<ReturnType<typeof matched>>,
  ) {
    expect(said.code, said.err).toBe(0);
    expect(said.out).toContain("Sharing is off.\n");
    expect(said.out).toContain(`${SCHTASKS} /Delete /TN ${name} /F\n`);
    expect(said.out).toContain("look at the task yourself");
    expect(said.err).toContain(EVERYONE);
    expect(on.scheduler.calls).toEqual([]);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(existsSync(on.record(home))).toBe(false);
    expect(asides(home)).toEqual([]);
  }

  /** The records that are set aside in the home just now. */
  const asides = (home: string) => readdirSync(home).filter((name) => name.endsWith(".off"));

  it("is believed where the home and the file pass", async () => {
    const { on, home } = await matched();

    const said = await off(on, home);

    expect(said.code, said.out + said.err).toBe(0);
    expect(on.scheduler.tasks.size).toBe(0);
    expect(existsSync(on.record(home))).toBe(false);
    expect(asides(home)).toEqual([]);
  });

  it("counts for nothing where another account may write to it, in a private home", async () => {
    const kept = await matched();
    kept.on.openFile(kept.on.record(kept.home));

    expectLeftToThePerson(await off(kept.on, kept.home), kept);
  });

  it("is judged anew, whatever this process found for the home before", async () => {
    const kept = await matched();
    const before = kept.on.win(["status"], {}, kept.home);
    expect(await before.done, before.said.err).toBe(0);
    kept.on.openFile(kept.on.record(kept.home));

    expectLeftToThePerson(await off(kept.on, kept.home), kept);
  });

  it("is under no name that a publisher reads while the home is checked", async () => {
    const { on, home } = await matched();
    const during: { record: boolean; lock: boolean; aside: number }[] = [];
    writeFileSync(join(home, "watch.lock"), "999999999\n", { mode: 0o600 });

    await off(on, home, {
      checkWindows: (script, env) => {
        if (env.TASKVILLE_CHECK_DIR === home) {
          during.push({
            record: existsSync(on.record(home)),
            lock: existsSync(join(home, "watch.lock")),
            aside: asides(home).length,
          });
        }
        return (on.check as NonNullable<WatchIo["checkWindows"]>)(script, env);
      },
    });

    expect(during[0]).toEqual({ record: false, lock: false, aside: 1 });
  });

  it("is not read from what an `off` that was stopped left, which is cleared away", async () => {
    const { on, home, aside } = await matched();
    // With a list that would fail the home if it were still there when the home is judged.
    renameSync(on.record(home), aside);
    on.openFile(aside);

    const said = await off(on, home);

    expect(said.code, said.err).toBe(0);
    expect(said.out).toContain("Nothing is kept for this home");
    expect(on.scheduler.calls).toEqual([]);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(existsSync(aside)).toBe(false);
  });

  it("removes a link of that name, and not what it leads to", async () => {
    const { on, home, aside } = await matched();
    const other = join(on.at.user.path, "another's");
    writeFileSync(other, "another's\n");
    symlinkSync(other, aside, "file");

    const said = await off(on, home);

    expect(said.code, said.err).toBe(0);
    expect(on.scheduler.tasks.size).toBe(0);
    expect(() => lstatSync(aside)).toThrow(/ENOENT/);
    expect(readFileSync(other, "utf8")).toBe("another's\n");
  });

  it.each<[string, (on: Awaited<ReturnType<typeof windows>>, home: string) => void]>([
    ["`off`", (on, home) => void on.win(["off"], {}, home)],
    ["`--keep`", (on, home) => void on.win(["on", "--keep", "--relay", on.at.relay.url], {}, home)],
  ])("stays where another %s starts while the home is checked", async (_, start) => {
    const { on, home } = await matched();
    let started = false;

    const said = await off(on, home, {
      checkWindows: (script, env) => {
        if (env.TASKVILLE_CHECK_DIR === home && !started) {
          started = true;
          expect(asides(home)).toHaveLength(1);
          start(on, home);
          expect(asides(home)).toHaveLength(1);
        }
        return (on.check as NonNullable<WatchIo["checkWindows"]>)(script, env);
      },
    });

    expect(started).toBe(true);
    expect(said.code, said.out + said.err).toBe(0);
    expect(on.scheduler.tasks.size).toBe(0);
    expect(asides(home)).toEqual([]);
  });

  it.each([
    ["counts for nothing where another account may write to it", true],
    ["is believed where the home passes with it", false],
  ])("written while `off` waits for the other command, %s", async (_, open) => {
    const kept = await matched();
    const { on, home, name } = kept;
    // Nothing is kept yet, and another command is at work.
    for (const file of ["watch-keep.json", "watch-task.xml"]) rmSync(join(home, file));
    on.scheduler.tasks.clear();
    const release = await acquireLock(home, { file: "watch-keep.lock" });

    const command = on.win(["off"], {}, home);
    await vi.waitFor(() => expect(looked).toContain(home), WAIT);
    await sleep(300);
    expect(command.code()).toBeUndefined();
    on.left(home, join(on.at.user.path, "other-node.exe"));
    if (open) on.openFile(on.record(home));
    release();

    const said = { code: await command.done, ...command.said };
    if (open) return expectLeftToThePerson(said, kept);
    expect(said.code, said.out + said.err).toBe(0);
    expect(said.out).toContain(`removed the task ${name}`);
    expect(on.scheduler.tasks.size).toBe(0);
    expect(asides(home)).toEqual([]);
  });

  it.each([
    ["with a new record", true],
    ["with none", false],
  ])(
    "does not say that sharing is off where the way to the home fails as it is looked at anew, %s",
    async (_, anew) => {
      const { on, home } = await matched();
      const release = await acquireLock(home, { file: "watch-keep.lock" });
      const command = on.win(["off"], {}, home);
      await vi.waitFor(() => expect(existsSync(on.record(home))).toBe(false), WAIT);
      await sleep(300);
      expect(command.code()).toBeUndefined();
      if (anew) {
        on.scheduler.tasks.clear();
        on.left(home);
      }
      // Another account may put another folder where the home is: that lock then proves nothing.
      on.open.add(on.at.user.path);
      release();

      expect(await command.done).toBe(5);
      expect(command.said.out).not.toContain("Sharing is off");
      expect(command.said.err).toContain("Taskville cannot confirm that sharing stopped");
      expect(on.scheduler.tasks.size).toBe(1);
      expect(asides(home)).toEqual([]);
    },
  );

  it.each([
    ["renamed into its place", (other: string, home: string) => renameSync(other, home)],
    [
      "that a link in its place leads to",
      (other: string, home: string) => symlinkSync(other, home, "junction"),
    ],
  ])("touches nothing of another home %s while `off` waits", async (_, put) => {
    const { on, home } = await matched();
    const release = await acquireLock(home, { file: "watch-keep.lock" });
    const command = on.win(["off"], {}, home);
    await vi.waitFor(() => expect(existsSync(on.record(home))).toBe(false), WAIT);
    await sleep(300);
    expect(command.code()).toBeUndefined();

    // The other one is kept too, and is sharing.
    const other = join(on.at.user.path, "other-home");
    mkdirSync(other, { mode: 0o700 });
    on.left(other);
    writeFileSync(join(other, "watch.lock"), `${process.pid}`, { mode: 0o600 });
    const files = () =>
      readdirSync(home)
        .sort()
        .map((name) => [name, readFileSync(join(home, name), "hex")]);
    const before = readdirSync(other)
      .sort()
      .map((name) => [name, readFileSync(join(other, name), "hex")]);
    expect(before.map(([name]) => name)).toEqual([
      "watch-keep.json",
      "watch-task.xml",
      "watch.lock",
    ]);
    const tasks = on.scheduler.tasks.size;
    renameSync(home, join(on.at.user.path, "moved-home"));
    put(other, home);
    release();

    expect(await command.done).toBe(5);
    expect(command.said.out).not.toContain("Sharing is off");
    expect(command.said.err).toContain("Taskville cannot confirm that sharing stopped");
    expect(command.said.err).toContain("another folder");
    expect(files()).toEqual(before);
    expect(on.scheduler.tasks.size).toBe(tasks);
  });

  it.each([
    ["cannot be read", false],
    ["is another home's", true],
  ])("has the task named where the lock cannot go and the record %s", async (_, others) => {
    const { on, home, name } = await matched();
    if (others) {
      const kept = JSON.parse(readFileSync(on.record(home), "utf8"));
      const from = join(on.at.user.path, "elsewhere");
      writeFileSync(on.record(home), JSON.stringify({ ...kept, home: from }));
    } else {
      writeFileSync(on.record(home), "{ not a record", { mode: 0o600 });
      rmSync(join(home, "watch-task.xml"));
    }
    mkdirSync(join(home, "watch.lock", "full"), { recursive: true });

    const said = await off(on, home);

    expect(said.code).toBe(5);
    expect(said.err).toContain("watch.lock cannot be removed");
    expect(said.err).toContain("To remove it yourself:");
    expect(said.err.split("To remove it yourself:")[1]).toContain(`/Delete /TN ${name} /F`);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(asides(home)).toEqual([]);
  });

  it.each([
    ["with the file that --keep wrote", true],
    ["without it", false],
  ])("has the task named where the record names another file, %s", async (_, there) => {
    const { on, home, name } = await matched();
    const kept = JSON.parse(readFileSync(on.record(home), "utf8"));
    const file = join(home, "watch-task.xml");
    const other = join(on.at.user.path, "other.xml");
    writeFileSync(on.record(home), JSON.stringify({ ...kept, file: other }));
    if (!there) rmSync(file);

    const said = await off(on, home);

    expect(said.code).toBe(1);
    expect(said.out).toContain("Nothing of the system's was removed.");
    const byHand = said.out.split("To remove it yourself:")[1] ?? "";
    expect(byHand).toContain(`${SCHTASKS} /Delete /TN ${name} /F`);
    expect(byHand.includes(file)).toBe(there);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(existsSync(file)).toBe(there);

    // With no such task there is nothing to name.
    on.scheduler.tasks.clear();
    rmSync(file, { force: true });
    writeFileSync(on.record(home), JSON.stringify({ ...kept, file: other }));
    expect((await off(on, home)).out).not.toContain("To remove it yourself:");
  });

  it("leaves the file too where the task is changed between the two looks at it", async () => {
    const { on, home, name } = await matched();
    const file = join(home, "watch-task.xml");
    let looks = 0;

    const said = await off(on, home, {
      checkWindows: (script, env) => {
        if (env.TASKVILLE_TASK === name && ++looks === 2) {
          const task = on.scheduler.tasks.get(name) as Registered;
          on.scheduler.tasks.set(name, { ...task, arguments: '"-e" "1"' });
        }
        return (on.check as NonNullable<WatchIo["checkWindows"]>)(script, env);
      },
    });

    expect(looks).toBeGreaterThan(1);
    expect(said.code).toBe(1);
    expect(said.out).toContain(`/Delete /TN ${name} /F`);
    expect(said.out).toContain(file);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(existsSync(file)).toBe(true);
  });

  it("has the task named, unread, where the lock cannot go and the home does not pass", async () => {
    const { on, home, name } = await matched();
    on.openFile(on.record(home));
    rmSync(join(home, "watch-task.xml"));
    mkdirSync(join(home, "watch.lock", "full"), { recursive: true });

    const said = await off(on, home);

    expect(said.code).toBe(5);
    expect(said.err).toContain("watch.lock cannot be removed");
    expect(said.err).toContain(EVERYONE);
    expect(said.err).toContain("look at the task yourself");
    expect(said.err).toContain(`${SCHTASKS} /Delete /TN ${name} /F`);
    expect(said.out).not.toContain("Sharing is off");
    expect(on.scheduler.calls).toEqual([]);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(asides(home)).toEqual([]);
  });

  it.each([
    ["passes", false],
    ["does not pass", true],
  ])("is not said to be gone where it stays, and the home %s", async (_, open) => {
    const { on, home, name } = await matched();
    if (open) on.openFile(on.record(home));
    disk.holds = ".off";
    const said = await off(on, home).finally(() => {
      disk.holds = undefined;
    });

    expect(said.code).toBe(1);
    expect(said.out).toContain("Sharing is ");
    const [left] = asides(home);
    expect(left).toBeDefined();
    expect(said.out).toContain(`${join(home, left as string)} cannot be removed (EBUSY)`);
    expect(said.err).not.toContain("is removed now");
    expect(on.scheduler.tasks.has(name)).toBe(open);
  });

  it.each([
    ["goes", undefined, undefined],
    ["is said to stay where it is held", ".off", "EBUSY"],
  ])("%s also in a home that cannot be listed", async (_, holds, stays) => {
    const { home } = await matched();
    const own = "watch-keep.1.2.off";
    writeFileSync(join(home, own), "mine\n");
    Object.assign(disk, { unlisted: true, holds });
    try {
      expect(clearAside(home, own)).toBe(stays);
    } finally {
      Object.assign(disk, { unlisted: false, holds: undefined });
    }
    expect(existsSync(join(home, own))).toBe(stays !== undefined);
  });

  it("touches nothing of a folder that takes the home's place while the task is removed", async () => {
    const { on, home } = await matched();
    const task = readFileSync(join(home, "watch-task.xml"));
    on.scheduler.refuses = ([, verb]) => {
      if (verb === "/Delete") {
        renameSync(home, join(on.at.user.path, "moved-home"));
        mkdirSync(home, { mode: 0o700 });
        // The same, byte for byte: what it holds does not make it this home's.
        writeFileSync(join(home, "watch-task.xml"), task, { mode: 0o600 });
      }
      return false;
    };

    const said = await off(on, home);

    expect(said.code).toBe(5);
    expect(said.err).toContain("another folder");
    expect(readdirSync(home)).toEqual(["watch-task.xml"]);
  });

  it.each([
    ["the task was changed", false],
    ["the record cannot be read", true],
  ])(
    "says nothing of a folder that takes the home's place while the scheduler is asked, where %s",
    async (_, unread) => {
      const { on, home, name } = await matched();
      if (unread) writeFileSync(on.record(home), "{ not a record", { mode: 0o600 });
      else {
        const task = on.scheduler.tasks.get(name) as Registered;
        on.scheduler.tasks.set(name, { ...task, arguments: '"-e" "1"' });
      }
      let files: string[] = [];
      const swapping: WatchIo["checkWindows"] = (script, env) => {
        const answer = on.check?.(script, env);
        if (env.TASKVILLE_TASK !== undefined && files.length === 0) {
          renameSync(home, join(on.at.user.path, "moved-home"));
          mkdirSync(home, { mode: 0o700 });
          // Another one that shares.
          for (const each of ["watch-task.xml", "watch.lock"]) {
            writeFileSync(join(home, each), "another's\n", { mode: 0o600 });
          }
          files = readdirSync(home);
        }
        return answer;
      };

      const command = on.win(["off"], { checkWindows: swapping }, home);

      expect(await command.done).toBe(5);
      expect(files).toHaveLength(2);
      expect(command.said.err).toContain("Taskville cannot confirm that sharing stopped");
      expect(readdirSync(home)).toEqual(files);
    },
  );

  it("has the task named where it cannot be read and the file is gone", async () => {
    const { on, home, name } = await matched();
    writeFileSync(on.record(home), "{ not a record", { mode: 0o600 });
    rmSync(join(home, "watch-task.xml"));

    const said = await off(on, home);

    expect(said.code, said.err).toBe(0);
    expect(said.out).toContain("see that it is yours");
    expect(said.out).toContain(`${SCHTASKS} /Delete /TN ${name} /F`);
    expect(on.scheduler.tasks.size).toBe(1);

    // With no record at all the scheduler is not asked: it takes seconds.
    on.scheduler.silent = true;
    expect((await off(on, home)).out).toBe("Sharing is already off.\n");
  });

  it.each([
    ["leaves a changed task and its file", true],
    ["removes the task that was written and its file", false],
  ])("%s where only the lock cannot go", async (_, changed) => {
    const { on, home, name } = await matched();
    if (changed) {
      const task = on.scheduler.tasks.get(name) as Registered;
      on.scheduler.tasks.set(name, { ...task, arguments: '"-e" "1"' });
    }
    // A folder of its name is no lock, and is not removed.
    mkdirSync(join(home, "watch.lock", "full"), { recursive: true });
    const file = join(home, "watch-task.xml");

    const said = await off(on, home);

    expect(said.code).toBe(5);
    expect(said.err).toContain("watch.lock cannot be removed");
    expect(on.scheduler.tasks.size).toBe(changed ? 1 : 0);
    expect(existsSync(file)).toBe(changed);
    const byHand = [`/Delete /TN ${name} /F`, file];
    for (const each of byHand) {
      if (changed) expect(said.err.split("To remove it yourself:")[1]).toContain(each);
      else expect(said.err).not.toContain(each);
    }
  });

  it("counts for nothing where the one written while `off` waits cannot be read", async () => {
    const { on, home, name } = await matched();
    const release = await acquireLock(home, { file: "watch-keep.lock" });

    const command = on.win(["off"], {}, home);
    // The first is read and gone by then.
    await vi.waitFor(() => expect(existsSync(on.record(home))).toBe(false), WAIT);
    await sleep(300);
    expect(command.code()).toBeUndefined();
    writeFileSync(on.record(home), "{ not a record", { mode: 0o600 });
    release();

    expect(await command.done, command.said.err).toBe(0);
    expect(command.said.out).toContain("see that it is yours");
    expect(command.said.out).toContain(`${SCHTASKS} /Delete /TN ${name} /F`);
    expect(on.scheduler.calls).toEqual([]);
    expect(on.scheduler.tasks.size).toBe(1);
    expect(existsSync(on.record(home))).toBe(false);
    expect(asides(home)).toEqual([]);
  });

  it("is not taken for what a file of another kind with a like name is", async () => {
    const { on, home } = await matched();
    const mine = ["watch-keep.off", "watch-keep.999999999.backup.off", `my-${LEFT_ASIDE}`];
    for (const name of [...mine, LEFT_ASIDE]) writeFileSync(join(home, name), "mine\n");

    expect((await off(on, home)).code).toBe(0);

    expect(asides(home).sort()).toEqual([...mine].sort());
  });

  it("is named by its own name where it is what fails the check, and said to be gone", async () => {
    const { on, home } = await matched();
    on.openFile(on.record(home));

    const said = await off(on, home);

    expect(said.err).toContain("watch-keep.json may be opened by another account");
    expect(said.err).toContain("is removed now");
    expect(said.err).not.toContain(".off");
  });

  it("is said to be there still where it cannot be renamed", async () => {
    const { on, home } = await matched();
    // A folder of its name is no record, and is not removed.
    rmSync(on.record(home));
    mkdirSync(join(on.record(home), "full"), { recursive: true });
    writeFileSync(join(home, "watch.lock"), "999999999\n", { mode: 0o600 });

    const said = await off(on, home);

    expect(said.code).not.toBe(0);
    expect(said.err).toContain(`${on.record(home)} cannot be removed`);
    expect(said.out).not.toContain("Sharing is off");
    expect(existsSync(join(home, "watch.lock"))).toBe(false);
  });

  it("is cleared away, unread, by --keep too", async () => {
    const on = await windows();
    const aside = join(on.at.engine.home, LEFT_ASIDE);
    // With a list that would fail the home for as long as it is there.
    writeFileSync(aside, "not a record\n");
    on.openFile(aside);

    const command = on.keep();

    expect(await command.done, command.said.err).toBe(0);
    expect(existsSync(aside)).toBe(false);
  });
});

// Windows does not rename a folder that an engine has files open in.
it.skipIf(process.platform === "win32").each(["/Create", "/Run"])(
  "`--keep` starts nothing in, and takes nothing back from, a folder that took the home's place at %s",
  { timeout: 60_000 },
  async (at) => {
    const on = await windows();
    const { home } = on.at.engine;
    const aside = join(on.at.user.path, "moved-home");
    let files: string[] = [];
    on.scheduler.refuses = ([, verb]) => {
      if (verb !== at) return false;
      renameSync(home, aside);
      mkdirSync(home, { mode: 0o700 });
      for (const name of ["watch-keep.json", "watch-task.xml"]) {
        writeFileSync(join(home, name), readFileSync(join(aside, name)), { mode: 0o600 });
      }
      files = readdirSync(home);
      return at === "/Run";
    };
    try {
      const command = on.keep();
      expect(await command.done).not.toBe(0);
      expect(command.said.err).toContain("another folder");
      expect(readdirSync(home)).toEqual(files);
      expect(on.verbs().includes("/Run")).toBe(at === "/Run");
      expect(on.scheduler.detached).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      renameSync(aside, home);
    }
  },
);

// The same: an engine has files open in the home.
it.skipIf(process.platform === "win32")(
  "`--keep` writes nothing to a folder that took the home's place while the scheduler was asked after the yes",
  { timeout: 60_000 },
  async () => {
    const on = await windows();
    const { home } = on.at.engine;
    const aside = join(on.at.user.path, "moved-home");
    let answered = false;
    const swapping: WatchIo["checkWindows"] = (script, env) => {
      const answer = on.check?.(script, env);
      if (answered && env.TASKVILLE_TASK !== undefined && !existsSync(aside)) {
        renameSync(home, aside);
        mkdirSync(home, { mode: 0o700 });
        // With the same key, so that nothing has to be asked for.
        writeFileSync(join(home, RIG_KEY_FILE), readFileSync(join(aside, RIG_KEY_FILE)), {
          mode: 0o600,
        });
      }
      return answer;
    };
    try {
      const command = on.keep({
        checkWindows: swapping,
        confirm: async () => {
          answered = true;
          return true;
        },
      });
      expect(await command.done).toBe(130);
      expect(existsSync(aside)).toBe(true);
      expect(command.said.err).toContain(`${home} is not the folder it was.`);
      expect(command.said.err).toContain("Nothing is shared.");
      expect(readdirSync(home)).toEqual([RIG_KEY_FILE]);
      expect(on.scheduler.calls).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      renameSync(aside, home);
    }
  },
);

describe("watch status on Windows", { timeout: 60_000 }, () => {
  it.each<[string, (on: Awaited<ReturnType<typeof windows>>, name: string) => void, RegExp]>([
    ["the task is gone", (on) => on.scheduler.tasks.clear(), /There is no task taskville-watch-/],
    [
      "the task is disabled",
      (on, name) => {
        const task = on.scheduler.tasks.get(name) as Registered;
        on.scheduler.tasks.set(name, { ...task, enabled: false });
      },
      /is disabled in the Task Scheduler/,
    ],
    [
      "the task no longer starts at logon",
      (on, name) => {
        const task = on.scheduler.tasks.get(name) as Registered;
        on.scheduler.tasks.set(name, { ...task, atLogon: false });
      },
      /does not start when you log on/,
    ],
    [
      "the task starts at another account's logon",
      (on, name) => {
        const task = on.scheduler.tasks.get(name) as Registered;
        on.scheduler.tasks.set(name, { ...task, logonUser: "S-1-5-21-9-9-9-1002" });
      },
      /does not start when you log on/,
    ],
    ...(
      [
        ["the trigger has expired", { until: "2020-01-01T00:00:00" }],
        ["the trigger begins later", { from: "2999-01-01T00:00:00+02:00" }],
        ["the trigger has an end to come", { until: "2999-01-01T00:00:00Z" }],
        ["the trigger's start cannot be read", { from: "1" }],
      ] as const
    ).map(
      ([what, boundary]) =>
        [
          what,
          (on: Awaited<ReturnType<typeof windows>>, name: string) => {
            const task = on.scheduler.tasks.get(name) as Registered;
            on.scheduler.tasks.set(name, { ...task, ...boundary });
          },
          /does not start when you log on/,
        ] as [string, (on: Awaited<ReturnType<typeof windows>>, name: string) => void, RegExp],
    ),
    [
      "the task was changed",
      (on, name) => {
        const task = on.scheduler.tasks.get(name) as Registered;
        on.scheduler.tasks.set(name, { ...task, arguments: '"-e" "1"' });
      },
      /is not what `--keep` writes/,
    ],
    ["Node's folder is open", (on) => on.open.add(dirname(on.at.node)), /another account/],
    ["Taskville is gone", (on) => rmSync(on.at.script), /is not there any more/],
  ])("says that it will not come back where %s", async (_, change, why) => {
    const on = await windows();
    const name = on.left();
    change(on, name);

    const said = await on.status();

    expect(said).toContain("It will not come back by itself:");
    expect(said).toMatch(why);
    expect(on.scheduler.calls).toEqual([]);
  });

  it.each<[string, "node" | "script", (on: Awaited<ReturnType<typeof windows>>) => string]>([
    ["Node is on a share", "node", () => "//other.invalid/share/node.exe"],
    ["Taskville is on a share", "script", () => "//other.invalid/share/taskville.js"],
    [
      "a folder on the way to Node leads to a share",
      "node",
      (on) => {
        const link = join(on.at.user.path, "programs");
        symlinkSync("//other.invalid/share", link, "dir");
        return join(link, "node.exe");
      },
    ],
  ])("looks up nothing there where %s, and says that it will not come back", async (_, key, of) => {
    const on = await windows();
    on.left();
    const away = of(on);
    const record = JSON.parse(readFileSync(on.record(), "utf8"));
    writeFileSync(on.record(), JSON.stringify({ ...record, [key]: away }));
    looked.length = 0;

    const said = await on.status();

    expect(looked).toContain(key === "node" ? on.at.script : on.at.node);
    expect(looked.filter((path) => path.startsWith(away))).toEqual([]);
    expect(said).toContain("It will not come back by itself:");
    expect(said).toContain(`${away}, is not on a local drive, so it was not looked up.`);
  });

  it("says that it comes back, and by which task", async () => {
    const on = await windows();
    const name = on.left();

    expect(await on.status()).toContain(
      `It comes back by itself when you log in after a restart, by the task ${name} in the Task Scheduler.`,
    );
  });

  it.each(["2020-01-01T00:00:00", "2020-01-01T00:00:00.5-05:00"])(
    "says that it comes back where the trigger began at %s",
    async (from) => {
      const on = await windows();
      const name = on.left();
      const task = on.scheduler.tasks.get(name) as Registered;
      on.scheduler.tasks.set(name, { ...task, from });

      expect(await on.status()).toContain("It comes back by itself");
    },
  );

  it("says that it comes back where the trigger is for any account", async () => {
    const on = await windows();
    const name = on.left();
    const task = on.scheduler.tasks.get(name) as Registered;
    on.scheduler.tasks.set(name, { ...task, logonUser: "" });

    expect(await on.status()).toContain("It comes back by itself");
  });

  // As a home put back at its path under a new account, with the old account's task still there.
  it.each(["S-1-5-21-9-9-9-1002", ""])(
    "says that it will not come back where it was kept for another account (trigger for %j)",
    async (logonUser) => {
      const on = await windows();
      const name = on.left();
      const other = "S-1-5-21-9-9-9-1002";
      const record = JSON.parse(readFileSync(on.record(), "utf8"));
      writeFileSync(on.record(), JSON.stringify({ ...record, user: other }));
      const task = on.scheduler.tasks.get(name) as Registered;
      on.scheduler.tasks.set(name, { ...task, user: other, logonUser });

      const said = await on.status();

      expect(said).toContain("It will not come back by itself:");
      expect(said).toContain(`It was kept for another account of this computer (${other})`);
      const run = on.win(["run"]);
      expect(await run.done).not.toBe(0);
      expect(run.said.err).toContain("It was kept for another account");
      expect(on.at.relay.states()).toEqual([]);
    },
  );

  it("says that it will not come back where the record names no account, and shares nothing", async () => {
    const on = await windows();
    on.left();
    const { user: _, ...record } = JSON.parse(readFileSync(on.record(), "utf8"));
    writeFileSync(on.record(), JSON.stringify(record));

    expect(await on.status()).toContain("The record does not say for which account it was kept.");
    const run = on.win(["run"]);
    expect(await run.done).not.toBe(0);
    expect(run.said.err).toContain("does not say for which account");
    expect(on.at.relay.states()).toEqual([]);
  });

  it("does not guess where the scheduler does not answer", async () => {
    const on = await windows();
    on.left();
    on.scheduler.silent = true;

    const said = await on.status();

    expect(said).toContain("cannot tell whether it comes back");
    expect(said).not.toContain("It comes back by itself");
    expect(said).not.toContain("It will not come back");
  });
});
