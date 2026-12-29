import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkHookRuntime,
  checkShim,
  installShim,
  parentDirProblem,
  privateDirProblem,
  programProblem,
  type StatLike,
} from "../../src/commands/install-files.ts";
import { homeProblem } from "../../src/watch/keep/service.ts";
import { guardRealSettings, mode, type Sandbox, sandbox, tv, WINDOWS } from "./helpers.ts";

// M2.23 (#212, M2.11 F3): the installer applies the engine's rule to the Taskville home and its
// hooks directory: refuse another owner and group/other write; refuse a parent others can write
// without the sticky bit. A refusal says why and changes nothing.

guardRealSettings();

let sb: Sandbox;
afterEach(() => sb?.remove());

const stat = (
  over: Partial<{ uid: number; gid: number; mode: number; kind: "dir" | "link" | "file" }> = {},
) =>
  ({
    uid: over.uid ?? 1000,
    gid: over.gid ?? 1000,
    mode: over.mode ?? 0o40700,
    isDirectory: () => (over.kind ?? "dir") === "dir",
    isSymbolicLink: () => over.kind === "link",
  }) satisfies StatLike;

describe("privateDirProblem (injected stat)", () => {
  it("accepts a directory we own with no group or other write", () => {
    expect(privateDirProblem("/h", stat({ mode: 0o40700 }), 1000, {})).toBeUndefined();
    expect(privateDirProblem("/h", stat({ mode: 0o40755 }), 1000, {})).toBeUndefined();
  });

  it("refuses a directory another uid owns", () => {
    expect(privateDirProblem("/h", stat({ uid: 1001 }), 1000)).toMatch(/owned by another user/);
  });

  it("refuses group and other write, each alone", () => {
    expect(privateDirProblem("/h", stat({ mode: 0o40770 }), 1000)).toMatch(/group or other/);
    expect(privateDirProblem("/h", stat({ mode: 0o40707 }), 1000)).toMatch(/group or other/);
    expect(privateDirProblem("/h", stat({ mode: 0o41777 }), 1000)).toMatch(/group or other/);
  });

  it("still refuses a symlink and a non-directory", () => {
    expect(privateDirProblem("/h", stat({ kind: "link" }), 1000)).toMatch(/symlink/);
    expect(privateDirProblem("/h", stat({ kind: "file" }), 1000)).toMatch(/not a directory/);
  });

  it("skips the owner check where there is no uid (Windows)", () => {
    expect(privateDirProblem("/h", stat({ uid: 7 }), undefined, {})).toBeUndefined();
  });
});

// The Unix rule of owners and modes, with `/` paths. Windows reads access lists instead
// (windows-check-first.test.ts, engine test/config/private-files.test.ts).
describe.skipIf(WINDOWS)("parentDirProblem (injected stat)", () => {
  const ME = 1000;
  /** `dirs` are directories by path and mode; `links` map a link path to its target. */
  const view = (
    dirs: Record<string, number>,
    links: Record<string, string> = {},
    owners: Record<string, number> = {},
  ) => ({
    readlink: (p: string) => links[p] ?? "",
    lstat: (p: string) =>
      p in links
        ? stat({ kind: "link", mode: 0o120777, uid: owners[p] ?? ME })
        : p in dirs
          ? stat({ mode: dirs[p] ?? 0, uid: owners[p] ?? ME })
          : undefined,
  });
  const problem = (path: string, v: ReturnType<typeof view>) => parentDirProblem(path, v, ME);

  it("accepts parents that others cannot write, and sticky world-writable ones", () => {
    const v = view({ "/": 0o40755, "/home": 0o40755, "/home/u": 0o40700, "/tmp": 0o41777 });
    expect(problem("/home/u/.taskville", v)).toBeUndefined();
    expect(problem("/tmp/.taskville", v)).toBeUndefined();
  });

  // For a program that is run later (M13.06) a sticky folder excuses nothing, and is not called
  // one that is not sticky.
  it("says of a sticky folder that others can put a program there, once it is gone", () => {
    const v = view({ "/": 0o40755, "/tmp": 0o41777, "/tmp/x": 0o40700 }, {}, { "/tmp": 0 });
    const why = parentDirProblem("/tmp/x/run", v, ME, false);
    expect(why).toMatch(/^\/tmp is writable by other accounts/);
    expect(why).not.toMatch(/sticky|chmod/);
  });

  // macOS keeps /Applications writable by the group that administers the computer.
  it("takes a folder that only the administrators' group can write, where it is named", () => {
    const applications = (mode: number, gid: number) => ({
      readlink: () => "",
      lstat: (p: string) =>
        stat(p === "/Applications" ? { mode, gid, uid: 0 } : { mode: 0o40755, uid: 0 }),
    });
    const why = (mode: number, gid: number, admins?: number) =>
      parentDirProblem("/Applications/T/run", applications(mode, gid), ME, false, { admins });
    expect(why(0o40775, 80, 80)).toBeUndefined();
    expect(why(0o40775, 20, 80)).toMatch(/\/Applications is writable by/);
    expect(why(0o40777, 80, 80)).toMatch(/\/Applications is writable by/);
    expect(why(0o40775, 80)).toMatch(/\/Applications is writable by/);
  });

  it("refuses a parent others can write without the sticky bit", () => {
    const v = view({ "/": 0o40755, "/home": 0o40755, "/home/u": 0o40777 });
    expect(problem("/home/u/.taskville", v)).toMatch(/\/home\/u is writable by/);
  });

  it("refuses a group-writable parent without the sticky bit, and walks above the first parent", () => {
    const v = view({ "/": 0o40755, "/home": 0o40775, "/home/u": 0o40700 });
    expect(problem("/home/u/.taskville", v)).toMatch(/\/home is writable by/);
  });

  it("starts at the nearest existing ancestor when the home does not exist yet", () => {
    const v = view({ "/": 0o40755, "/home": 0o40755, "/home/u": 0o40777 });
    expect(problem("/home/u/a/b/.taskville", v)).toMatch(/\/home\/u is writable by/);
  });

  it("refuses a sticky world-writable parent that another user owns, accepts root's and ours", () => {
    const dirs = { "/": 0o40755, "/shared": 0o41777 };
    expect(problem("/shared/.taskville", view(dirs, {}, { "/shared": 2000 }))).toMatch(
      /\/shared is owned by another user/,
    );
    expect(problem("/shared/.taskville", view(dirs, {}, { "/shared": 0 }))).toBeUndefined();
    expect(problem("/shared/.taskville", view(dirs, {}, { "/shared": ME }))).toBeUndefined();
  });

  it("applies the same rule to the filesystem root", () => {
    expect(problem("/.taskville", view({ "/": 0o40777 }))).toMatch(/^\/ is writable by/);
    expect(problem("/.taskville", view({ "/": 0o40755 }, {}, { "/": 2000 }))).toMatch(
      /^\/ is owned by another user/,
    );
    expect(problem("/.taskville", view({ "/": 0o41777 }, {}, { "/": 0 }))).toBeUndefined();
    expect(problem("/.taskville", view({ "/": 0o40755 }, {}, { "/": 0 }))).toBeUndefined();
  });

  it("refuses a parent another user owns even without write bits for others", () => {
    const v = view({ "/": 0o40755, "/srv": 0o40755 }, {}, { "/srv": 2000 });
    expect(problem("/srv/.taskville", v)).toMatch(/\/srv is owned by another user/);
  });

  it("checks the directory holding a symlink on the way, not only where it points", () => {
    const v = view(
      { "/": 0o40755, "/shared": 0o40777, "/private": 0o40755, "/private/real": 0o40700 },
      { "/shared/link": "/private/real" },
    );
    expect(problem("/shared/link/.taskville", v)).toMatch(/\/shared is writable by/);
  });

  it("follows chained symlinks, and checks where each one points", () => {
    const v = view(
      {
        "/": 0o40755,
        "/safe": 0o40700,
        "/shared": 0o40777,
        "/private": 0o40755,
        "/private/real": 0o40700,
      },
      { "/safe/link": "/shared/hop", "/shared/hop": "/private/real" },
    );
    expect(problem("/safe/link/.taskville", v)).toMatch(/\/shared is writable by/);
  });

  it("checks the target of a symlink, relative ones included", () => {
    const dirs = { "/": 0o40755, "/home": 0o40755, "/home/u": 0o40700, "/w": 0o40777 };
    expect(problem("/home/u/l/.taskville", view(dirs, { "/home/u/l": "/w" }))).toMatch(
      /\/w is writable by/,
    );
    const rel = view({ ...dirs, "/w/x": 0o40700 }, { "/home/u/l": "../../w/x" });
    expect(problem("/home/u/l/.taskville", rel)).toMatch(/\/w is writable by/);
  });

  it("applies `..` after resolving a link, not before (link/.. is not the link's directory)", () => {
    // /safe/l1 -> /safe/a/l2, and /safe/a/l2 -> /shared/deep. Target "l2/../x" inside /safe/a
    // means /shared/x, so a lexical join (/safe/a/x) would skip the writable /shared.
    const v = view(
      {
        "/": 0o40755,
        "/safe": 0o40700,
        "/safe/a": 0o40700,
        "/shared": 0o40777,
        "/shared/deep": 0o40700,
        "/shared/x": 0o40700,
      },
      { "/safe/a/l1": "l2/../x", "/safe/a/l2": "/shared/deep" },
    );
    expect(problem("/safe/a/l1/.taskville", v)).toMatch(/\/shared is writable by/);
  });

  it("refuses a symlink on the way that another user owns, even in a root-owned sticky dir", () => {
    const v = view(
      { "/": 0o40755, "/shared": 0o41770, "/private": 0o40700 },
      { "/shared/link": "/private" },
      { "/shared": 0, "/shared/link": 2000 },
    );
    expect(problem("/shared/link/.taskville", v)).toMatch(/symlink owned by another user/);
  });

  it("gives up on a symlink loop", () => {
    const v = view({ "/": 0o40755 }, { "/a": "/b", "/b": "/a" });
    expect(problem("/a/.taskville", v)).toMatch(/too many symlinks/);
  });
});

// `chmod` opens nothing on Windows; windows.test.ts tries a home others may open with `icacls`.
describe.skipIf(WINDOWS)("install against a home that is not private", () => {
  const args = (box: Sandbox) => [
    "install",
    "claude-code",
    "--scope",
    "user",
    "--yes",
    "--home",
    box.tv,
  ];

  it("refuses a 0777 Taskville home and changes nothing", async () => {
    sb = sandbox();
    mkdirSync(sb.tv, { mode: 0o700 });
    chmodSync(sb.tv, 0o777);
    const r = await tv(sb, args(sb));
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/group or other/);
    expect(existsSync(sb.shim)).toBe(false);
    expect(existsSync(join(sb.tv, "hooks"))).toBe(false);
    expect(existsSync(sb.userSettings)).toBe(false);
    expect(mode(sb.tv)).toBe(0o777);
  });

  it("refuses a group-writable hooks directory and does not replace the shim", async () => {
    sb = sandbox();
    mkdirSync(dirname(sb.shim), { recursive: true, mode: 0o700 });
    writeFileSync(sb.shim, "#!/bin/sh\n# old\n", { mode: 0o755 });
    chmodSync(dirname(sb.shim), 0o770);
    const r = await tv(sb, args(sb));
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/group or other/);
    expect(statSync(sb.shim).size).toBe("#!/bin/sh\n# old\n".length);
    expect(existsSync(sb.userSettings)).toBe(false);
  });

  it("refuses a 0777 parent without the sticky bit, even when the home does not exist", async () => {
    sb = sandbox();
    chmodSync(sb.home, 0o777);
    const r = await tv(sb, args(sb));
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/writable by/);
    expect(r.stderr).toContain(sb.home);
    expect(existsSync(sb.tv)).toBe(false);
    expect(existsSync(sb.userSettings)).toBe(false);
  });

  it("dry-run (checkShim) refuses a 0777 parent for a home that does not exist yet", () => {
    sb = sandbox();
    chmodSync(sb.home, 0o777);
    expect(() => checkShim(sb.tv, "s.sh", "#!/bin/sh\n")).toThrow(/writable by/);
  });

  it("refuses a home reached through a symlink that sits in a directory others can write", async () => {
    sb = sandbox();
    const shared = join(sb.root, "shared");
    const real = join(sb.root, "real");
    mkdirSync(shared, { mode: 0o700 });
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, join(shared, "link"));
    chmodSync(shared, 0o777);
    const home = join(shared, "link", ".taskville");
    const r = await tv(sb, ["install", "claude-code", "--scope", "user", "--yes", "--home", home]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(shared);
    expect(existsSync(join(real, ".taskville"))).toBe(false);
  });

  it("accepts a 0777 parent that has the sticky bit", async () => {
    sb = sandbox();
    chmodSync(sb.home, 0o1777);
    const r = await tv(sb, args(sb));
    expect(r.code, r.stderr).toBe(0);
  });

  it("checkShim and installShim refuse a 0777 home directly", () => {
    sb = sandbox();
    mkdirSync(sb.tv, { mode: 0o700 });
    chmodSync(sb.tv, 0o777);
    expect(() => checkShim(sb.tv, "s.sh", "#!/bin/sh\n")).toThrow(/group or other/);
    expect(() => installShim(sb.tv, "s.sh", "#!/bin/sh\n")).toThrow(/group or other/);
    expect(existsSync(join(sb.tv, "hooks"))).toBe(false);
  });
});

describe.skipIf(WINDOWS)("programProblem", () => {
  it("says why a program others could replace cannot be one that is run later", () => {
    sb = sandbox();
    const open = join(sb.root, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const file = join(open, "run");
    writeFileSync(file, "", { mode: 0o700 });
    expect(programProblem(file)).toMatch(/is writable by other accounts/);
    expect(programProblem("run")).toMatch(/not a full path/);
  });
});

// M13.15 (#773): on a Mac an access list opens what the mode does not. A view with `acl` reads it,
// as the real one does there; the rule for what it says is the engine's (test/config/mac-lists).
describe.skipIf(WINDOWS)("a Mac's access list", () => {
  /** What `ls -lde` prints of `path`: `nobody` may write it where it is one of `open`. */
  const acl =
    (open: string[], who = "user:nobody", asked: string[] = [], right = "write") =>
    (path: string) => {
      asked.push(path);
      const entry = open.includes(path) ? ` 0: ${who} allow ${right}\n` : "";
      return `drwxr-xr-x+ 2 me  staff  64 Dec 29 09:00 ${path}\n${entry}`;
    };
  /** Every folder is closed by its mode, so only the list can open one. */
  const closed = (read: (path: string) => string) => ({
    // Root's, which every account trusts.
    lstat: () => stat({ uid: 0, mode: 0o40755 }),
    readlink: () => "",
    acl: read,
  });

  it("opens a private folder whose mode is closed", () => {
    expect(privateDirProblem("/h", stat(), 1000, { acl: acl(["/h"]) })).toContain(
      "run chmod -N /h first",
    );
    expect(privateDirProblem("/h", stat(), 1000, { acl: acl([]) })).toBeUndefined();
  });

  it("opens a folder above, each asked once", () => {
    const asked: string[] = [];
    expect(parentDirProblem("/a/b/c", closed(acl([], "", asked)), 1000)).toBeUndefined();
    expect(asked).toEqual(["/", "/a", "/a/b"]);
    for (const open of ["/", "/a", "/a/b"]) {
      expect(parentDirProblem("/a/b/c", closed(acl([open])), 1000)).toContain(
        `run chmod -N ${open} first`,
      );
    }
  });

  // A sticky folder keeps others from a name that is taken; an entry of its list is another thing.
  it("opens a sticky folder too", () => {
    const view = { ...closed(acl(["/t"])), lstat: () => stat({ mode: 0o41777 }) };
    expect(parentDirProblem("/t/x", view, 1000)).toContain("run chmod -N /t first");
  });

  it("lets the administrators' group in only where it is named", () => {
    const view = closed(acl(["/a"], "group:admin"));
    expect(parentDirProblem("/a/x", view, 1000, false, { admins: 80 })).toBeUndefined();
    expect(parentDirProblem("/a/x", view, 1000, false)).toContain("group:admin");
  });

  it("opens a program, and a folder above it", () => {
    const node = realpathSync(process.execPath);
    for (const open of [node, dirname(node)]) {
      expect(programProblem(process.execPath, { view: closed(acl([open])) })).toContain(
        `chmod -N ${open} `,
      );
    }
    expect(programProblem(process.execPath, { view: closed(acl([])) })).toBeUndefined();
  });

  // The installer says of an unsafe Node only that it is one; a list, which no listing shows,
  // it names with its command.
  it("has the installer name the list on the way to its Node", () => {
    const node = realpathSync(process.execPath);
    const view = closed(acl([dirname(node)]));
    expect(() => checkHookRuntime(process.execPath, view)).toThrow(
      /privately installed Node\. .*run chmod -N /,
    );
    expect(() => checkHookRuntime(process.execPath, closed(acl([])))).not.toThrow();
  });

  const real = (read: (path: string) => string) => ({
    lstat: (path: string) => lstatSync(path, { throwIfNoEntry: false }),
    readlink: (path: string) => readlinkSync(path),
    acl: read,
  });

  it("opens the Taskville home for the installer and for `watch on --keep`", () => {
    sb = sandbox();
    mkdirSync(sb.tv, { mode: 0o700 });
    const view = real(acl([sb.tv]));
    expect(() => checkShim(sb.tv, "s.sh", "#!/bin/sh\n", view)).toThrow(`chmod -N ${sb.tv} `);
    expect(homeProblem(sb.tv, view)).toContain(`chmod -N ${sb.tv} `);
    expect(homeProblem(sb.tv, real(acl([])))).toBeUndefined();
  });

  it("has a shim that others may write copied anew", () => {
    sb = sandbox();
    mkdirSync(dirname(sb.shim), { recursive: true, mode: 0o700 });
    writeFileSync(sb.shim, "#!/bin/sh\n");
    chmodSync(sb.shim, 0o755);
    const name = basename(sb.shim);
    expect(checkShim(sb.tv, name, "#!/bin/sh\n", real(acl([]))).changes).toBe(false);
    expect(checkShim(sb.tv, name, "#!/bin/sh\n", real(acl([sb.shim]))).changes).toBe(true);
  });

  const reads = (open: string[]) => acl(open, "user:nobody", [], "read");

  // The home is nobody else's business. Above it, and what is started, only what changes counts.
  it("shuts the home to an account that may only read, and nothing above or beside it", () => {
    expect(privateDirProblem("/h", stat(), 1000, { acl: reads(["/h"]) })).toContain(
      "lets user:nobody into it",
    );
    expect(parentDirProblem("/a/b/c", closed(reads(["/", "/a", "/a/b"])), 1000)).toBeUndefined();
    const node = realpathSync(process.execPath);
    const view = closed(reads([node, dirname(node)]));
    expect(programProblem(process.execPath, { view })).toBeUndefined();
  });

  it("shuts it for the installer and for `watch on --keep`, not the hooks or the shim", () => {
    sb = sandbox();
    mkdirSync(dirname(sb.shim), { recursive: true, mode: 0o700 });
    writeFileSync(sb.shim, "#!/bin/sh\n");
    chmodSync(sb.shim, 0o755);
    const name = basename(sb.shim);
    const inside = real(reads([dirname(sb.shim), sb.shim]));
    expect(checkShim(sb.tv, name, "#!/bin/sh\n", inside).changes).toBe(false);
    const view = real(reads([sb.tv]));
    expect(() => checkShim(sb.tv, name, "#!/bin/sh\n", view)).toThrow("lets user:nobody into it");
    expect(homeProblem(sb.tv, view)).toContain("lets user:nobody into it");
  });

  it("puts nothing into a home that it makes where that is handed a list that lets others in", () => {
    sb = sandbox();
    const home = join(sb.root, "handed", "home");
    const view = real(reads([home]));
    const why = `${home} has an access list that lets user:nobody into it; run chmod -N ${home} first`;
    expect(() => installShim(home, "s.sh", "#!/bin/sh\n", view)).toThrow(why);
    expect(readdirSync(home)).toEqual([]);
    installShim(home, "s.sh", "#!/bin/sh\n", real(acl([])));
    expect(readdirSync(join(home, "hooks"))).toEqual(["s.sh"]);
  });
});
