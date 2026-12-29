// M11.57 (#788): a Taskville folder that cannot be made or used. The commands that make it or write
// in it say which path and why in one sentence with what to do, and print no stack. Each remedy is
// carried out here. Everything lives in a temporary folder.

import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WatchIo } from "../src/commands/watch.ts";
import { run as main } from "../src/main.ts";
import { cli, freePort, realTempDir, startServe } from "./helpers.ts";

/** While set, the names file cannot be written: the disk is full. */
const disk = vi.hoisted(() => ({
  full: false,
  forLocks: false,
  forTokens: false,
  shut: false,
  /** The name of a file that opens and cannot be read, and the number it was opened as. */
  bad: undefined as string | undefined,
  badFd: undefined as number | undefined,
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    // As an access list on Windows can: the file is seen and asked about, and cannot be read.
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      if (disk.shut && String(args[0]).endsWith("watch.lock")) {
        throw Object.assign(new Error("EACCES: permission denied, open"), {
          code: "EACCES",
          path: String(args[0]),
        });
      }
      const fd = fs.openSync(...args);
      if (disk.bad !== undefined && String(args[0]).endsWith(disk.bad)) disk.badFd = fd;
      return fd;
    },
    closeSync: (fd: number) => {
      if (disk.badFd === fd) disk.badFd = undefined;
      fs.closeSync(fd);
    },
    // As a failing disk or a share that went away does: with a code, and no path.
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      if (typeof args[0] === "number" && args[0] === disk.badFd) {
        throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO", syscall: "read" });
      }
      return fs.readFileSync(...args);
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      // As a full disk fails a write to an open file: with a code, and no path.
      const lock = typeof args[0] === "number" && args[1] === `${process.pid}`;
      const token = typeof args[0] === "number" && /^[\w-]{43}\n$/.test(String(args[1]));
      if (
        (disk.full && String(args[0]).includes("watch-names.json")) ||
        (disk.forLocks && lock) ||
        (disk.forTokens && token)
      ) {
        throw Object.assign(new Error("ENOSPC: no space left on device, write"), {
          code: "ENOSPC",
          syscall: "write",
        });
      }
      fs.writeFileSync(...args);
    },
  };
});

// Windows gives the folder an access list instead, and root may write anywhere.
const skip = process.platform === "win32" || process.getuid?.() === 0;

let dir: ReturnType<typeof realTempDir>;
let web: string;
const closed: string[] = [];
beforeEach(() => {
  dir = realTempDir("tv-unusable-");
  web = join(dir.path, "web");
  mkdirSync(web);
  writeFileSync(join(web, "index.html"), "<!doctype html>");
});
afterEach(() => {
  for (const path of closed.splice(0)) if (existsSync(path)) chmodSync(path, 0o700);
  dir.remove();
});

function folder(name: string, mode: number): string {
  const path = join(dir.path, name);
  mkdirSync(path, { recursive: true });
  chmodSync(path, mode);
  closed.push(path);
  return path;
}

function file(name: string): string {
  const path = join(dir.path, name);
  writeFileSync(path, "synthetic\n");
  return path;
}

/** `start` or `serve`, until it listens (then stopped) or gives up. */
async function engine(command: string, home: string) {
  const controller = new AbortController();
  let stderr = "";
  let listened = false;
  const flags = command === "start" ? ["--no-open"] : ["--headless"];
  const code = await main([command, ...flags, "--home", home, "--port", String(await freePort())], {
    cwd: dir.path,
    env: { TASKVILLE_WEB_DIR: web },
    sourceCheckout: false,
    signal: controller.signal,
    stdout: (s) => {
      if (s.includes("#pair=")) {
        listened = true;
        controller.abort();
      }
    },
    stderr: (s) => {
      stderr += s;
    },
  });
  return { code, stderr, listened };
}

/** What makes a home unusable, the reason said of it, and what a person then does. */
const CASES: [string, () => { home: string; why: string; mend: () => void }][] = [
  [
    "is a file",
    () => {
      const home = file("home");
      return { home, why: "a file is where a folder has to be", mend: () => rmSync(home) };
    },
  ],
  [
    "lies under a file",
    () => {
      const above = file("above");
      const home = join(above, "home");
      return { home, why: "a file is where a folder has to be", mend: () => rmSync(above) };
    },
  ],
  [
    "cannot be made",
    () => {
      const above = folder("readonly", 0o500);
      return {
        home: join(above, "home"),
        why: "permission denied",
        mend: () => chmodSync(above, 0o700),
      };
    },
  ],
  [
    "cannot be written",
    () => {
      const home = folder("home", 0o500);
      return { home, why: "permission denied", mend: () => chmodSync(home, 0o700) };
    },
  ],
  [
    "cannot be opened",
    () => {
      const home = folder("home", 0o000);
      return { home, why: "permission denied", mend: () => chmodSync(home, 0o700) };
    },
  ],
];

const oneSentence = (stderr: string) => {
  expect(stderr.trimEnd().split("\n")).toHaveLength(1);
  expect(stderr).not.toContain("    at ");
};

describe.skipIf(skip)("a Taskville folder that cannot be used", () => {
  describe.each(CASES)("because it %s", (_, make) => {
    it.each(["start", "serve"])("%s says so, and starts once it is put right", async (command) => {
      const { home, why, mend } = make();
      const refused = await engine(command, home);
      expect(refused.code).toBe(1);
      oneSentence(refused.stderr);
      expect(refused.stderr).toContain(
        `Cannot start the engine: cannot use the Taskville folder ${home} (${why})`,
      );
      expect(refused.stderr).toContain("or name another with --home or TASKVILLE_HOME");
      // One remedy that it names: another folder. The other: this one, put right.
      expect(await engine(command, join(dir.path, "other"))).toMatchObject({ listened: true });
      mend();
      expect(await engine(command, home)).toMatchObject({ listened: true });
    });

    it("watch name says so", async () => {
      const { home, why } = make();
      const result = await cli(["watch", "name", "--sessions", "--name", "Abc", "--home", home], {
        cwd: dir.path,
      });
      expect(result.code).toBe(1);
      oneSentence(result.stderr);
      expect(result.stderr).toContain(`cannot use the Taskville folder ${home} (${why})`);
    });
  });

  it("says which path in it is in the way, where the folder itself is well", async () => {
    const home = folder("home", 0o700);
    writeFileSync(join(home, "spool"), "synthetic\n");
    const refused = await engine("start", home);
    expect(refused.code).toBe(1);
    oneSentence(refused.stderr);
    expect(refused.stderr).toContain(
      `${join(home, "spool")}, in the Taskville folder (a file is where a folder has to be)`,
    );
    rmSync(join(home, "spool"));
    expect(await engine("start", home)).toMatchObject({ listened: true });
  });

  it("is not said by `watch status` to be sharing nothing, where its lock cannot be read", async () => {
    const home = folder("home", 0o700);
    const lock = join(home, "watch.lock");
    writeFileSync(lock, `${process.pid}`, { mode: 0o000 });
    const result = await cli(["watch", "status", "--home", home], { cwd: dir.path });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    oneSentence(result.stderr);
    expect(result.stderr).toContain(lock);
    expect(result.stderr).toContain("Cannot tell whether this computer is shared");
    expect(result.stderr).toContain("permission denied");
  });

  it("is not said by `watch status` to be sharing nothing, where only the reading is refused", async () => {
    const home = folder("home", 0o700);
    const lock = join(home, "watch.lock");
    writeFileSync(lock, `${process.pid}`, { mode: 0o600 });
    disk.shut = true;
    const result = await cli(["watch", "status", "--home", home], { cwd: dir.path }).finally(() => {
      disk.shut = false;
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Cannot tell whether this computer is shared");
    expect(result.stderr).toContain(lock);
  });

  it.each([
    ["watch.lock", "its lock"],
    ["watch-state.json", "the state of a live publisher"],
  ])(
    "is not said by `watch status` to be sharing nothing, where %s opens and cannot be read (%s)",
    async (bad) => {
      const home = folder("home", 0o700);
      writeFileSync(join(home, "watch.lock"), `${process.pid}`, { mode: 0o600 });
      writeFileSync(join(home, "watch-state.json"), "{}", { mode: 0o600 });
      for (const more of [[], ["--json"]]) {
        disk.bad = bad;
        const result = await cli(["watch", "status", "--home", home, ...more], {
          cwd: dir.path,
        }).finally(() => {
          disk.bad = undefined;
        });
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("Cannot tell whether this computer is shared");
        expect(result.stderr).toContain(join(home, bad));
        expect(result.stderr).toContain("EIO");
      }
    },
  );

  it("is said by `watch status` to be sharing nothing without a lock, whatever its last state", async () => {
    const home = folder("home", 0o700);
    writeFileSync(join(home, "watch-state.json"), "{}", { mode: 0o600 });
    disk.bad = "watch-state.json";
    const result = await cli(["watch", "status", "--home", home], { cwd: dir.path }).finally(() => {
      disk.bad = undefined;
    });
    expect(result).toMatchObject({ code: 0, stdout: "Sharing is off.\n" });
  });

  // On Windows a link may name a share, and a look at what it leads to signs in there.
  it("has `watch status` look at no more than the link, where its lock is one", async () => {
    const home = folder("home", 0o700);
    const shut = folder("elsewhere", 0o000);
    symlinkSync(join(shut, "target"), join(home, "watch.lock"));
    const result = await cli(["watch", "status", "--home", home], { cwd: dir.path });
    // Had it been followed, the shut folder would have refused the look.
    expect(result.stderr).not.toContain("permission denied");
    expect(result.code).toBe(0);
  });

  it("is not said by `watch status` to be sharing nothing, where it cannot be opened", async () => {
    const home = folder("home", 0o000);
    const result = await cli(["watch", "status", "--home", home], { cwd: dir.path });
    expect(result.code).toBe(1);
    oneSentence(result.stderr);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      `Cannot tell whether this computer is shared: cannot use the Taskville folder ${home}`,
    );
  });

  // A line break in the path would put a line of its own, as a command, into the message.
  it.each([
    ["start", ["start", "--no-open"]],
    ["watch name", ["watch", "name", "--sessions", "--name", "Abc"]],
    ["watch status", ["watch", "status"]],
  ])("is named by `%s` on one line, whatever its path holds", async (_, argv) => {
    const home = file("odd\n  taskville unpair\u2028");
    const result = await cli([...argv, "--home", home], {
      cwd: dir.path,
      sourceCheckout: false,
      env: { TASKVILLE_WEB_DIR: web },
    });
    expect(result.code).toBe(1);
    oneSentence(result.stderr);
    expect(result.stderr).toContain(join(dir.path, "odd\ufffd  taskville unpair\ufffd"));
  });

  // Only a lock that is not there says that there is none.
  it.each([
    ["is a file", () => file("home"), "a file is where a folder has to be"],
    ["lies under a file", () => join(file("above"), "home"), "a file is where a folder has to be"],
    [
      "is a link to itself",
      () => {
        const home = join(dir.path, "loop");
        symlinkSync(home, home);
        return home;
      },
      "its links go round in a circle",
    ],
  ])("has `watch status` say that it cannot tell, where it %s", async (_, make, why) => {
    const home = make();
    const result = await cli(["watch", "status", "--home", home], { cwd: dir.path });
    expect(result.code).toBe(1);
    oneSentence(result.stderr);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Cannot tell whether this computer is shared: ");
    expect(result.stderr).toContain(why);
  });

  it("has `watch name` say that the disk is full, and leaves no lock", async () => {
    const home = folder("home", 0o700);
    const name = () =>
      cli(["watch", "name", "--sessions", "--name", "Abc", "--home", home], { cwd: dir.path });
    disk.full = true;
    const result = await name().finally(() => {
      disk.full = false;
    });
    expect(result.code).toBe(1);
    oneSentence(result.stderr);
    expect(result.stderr).toContain(join(home, "watch-names.json"));
    expect(result.stderr).toContain("the disk is full");
    expect(existsSync(join(home, "watch-names.lock"))).toBe(false);
    expect((await name()).code).toBe(0);
  });

  it.each(["start", "serve"])("has `%s` name the token it cannot write", async (command) => {
    const home = folder("home", 0o700);
    disk.forTokens = true;
    const result = await engine(command, home).finally(() => {
      disk.forTokens = false;
    });
    expect(result.code).toBe(1);
    oneSentence(result.stderr);
    expect(result.stderr).toMatch(/[\w-]*token, in the Taskville folder \(the disk is full\)/);
    expect((await engine(command, home)).listened).toBe(true);
  });

  it.each([
    ["start", "engine.lock"],
    ["watch name", "watch-names.lock"],
  ])("has `%s` leave no half-made %s behind on a full disk", async (command, lock) => {
    const home = folder("home", 0o700);
    const go = async () =>
      command === "start"
        ? engine("start", home)
        : cli(["watch", "name", "--sessions", "--name", "Abc", "--home", home], { cwd: dir.path });
    disk.forLocks = true;
    const result = await go().finally(() => {
      disk.forLocks = false;
    });
    expect(result.code).toBe(1);
    oneSentence(result.stderr);
    expect(result.stderr).toContain(join(home, lock));
    expect(result.stderr).toContain("the disk is full");
    expect(existsSync(join(home, lock))).toBe(false);
    // At once, with nothing to wait out.
    expect((await go()).code).toBe(0);
  });

  it.each([
    ["is a file", () => file("home"), "a file is where a folder has to be"],
    ["lies under a file", () => join(file("above"), "home"), "a file is where a folder has to be"],
    ["may not be looked into", () => folder("home", 0o000), "permission denied"],
    ["lies in one that may not", () => join(folder("shut", 0o000), "home"), "permission denied"],
  ])("has `watch on` say so of a folder that %s", async (_, make, why) => {
    const home = make();
    const result = await cli(["watch", "on", "--home", home], { cwd: dir.path });
    expect(result.code).toBe(1);
    oneSentence(result.stderr);
    expect(result.stderr).toContain(`cannot use the Taskville folder ${home} (${why})`);
  });

  it("`watch name` says so of a names file in a folder that cannot be opened", async () => {
    const home = folder("home", 0o000);
    const result = await cli(["watch", "name", "--home", home], { cwd: dir.path });
    expect(result.code).toBe(1);
    oneSentence(result.stderr);
    expect(result.stderr).toContain(`cannot use the Taskville folder ${home} (permission denied)`);
  });

  it("`watch on` says so where the folder stopped being writable under a running engine", async () => {
    const home = join(dir.path, "home");
    const running = await startServe(home, await freePort(), () => new Date());
    try {
      chmodSync(home, 0o500);
      closed.push(home);
      const result = await cli(
        ["watch", "on", "--relay", "http://127.0.0.1:9", "--yes", "--home", home],
        { cwd: dir.path },
      );
      expect(result.code).toBe(1);
      oneSentence(result.stderr);
      expect(result.stderr).toContain(
        `cannot use the Taskville folder ${home} (permission denied)`,
      );
    } finally {
      chmodSync(home, 0o700);
      await running.stop();
    }
  });

  it("`watch on` says so of a rig key on a disk that fails", async () => {
    const home = join(dir.path, "home");
    const running = await startServe(home, await freePort(), () => new Date());
    const key = join(home, "watch-key");
    try {
      writeFileSync(key, "synthetic\n", { mode: 0o600 });
      disk.bad = "watch-key";
      const argv = ["watch", "on", "--relay", "http://127.0.0.1:9", "--yes", "--home", home];
      const result = await cli(argv, { cwd: dir.path });
      // As for every rig key that cannot be used.
      expect(result.code).toBe(5);
      oneSentence(result.stderr);
      expect(result.stderr).toContain(`${key} cannot be read (EIO): try again, or move that file`);
    } finally {
      disk.bad = undefined;
      await running.stop();
    }
  });

  it.each([[[]], [["--yes"]]])(
    "`watch on` says so of a rig key that cannot be read %j",
    async (more) => {
      const home = join(dir.path, "home");
      const running = await startServe(home, await freePort(), () => new Date());
      const key = join(home, "watch-key");
      try {
        writeFileSync(key, "synthetic\n", { mode: 0o000 });
        let asked = 0;
        const io: Partial<WatchIo> = {
          cwd: dir.path,
          readSecret: async () => {
            asked++;
            return "";
          },
        };
        const argv = ["watch", "on", "--relay", "http://127.0.0.1:9", ...more, "--home", home];
        const result = await cli(argv, io);
        expect(result.code).toBe(5);
        oneSentence(result.stderr);
        expect(result.stderr).toContain(
          `cannot use ${key}, in the Taskville folder (permission denied)`,
        );
        expect(asked).toBe(0);
        expect(existsSync(join(home, "watch.lock"))).toBe(false);
      } finally {
        rmSync(key, { force: true });
        await running.stop();
      }
    },
  );
});
