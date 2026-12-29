// M13.15 (#773): the rule for a Mac's access lists, on what `/bin/ls -lde` prints there, some of it
// word for word from GitHub's Mac. The real `ls` is asked in apps/cli/test/install/mac-lists.test.ts.

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensurePrivateDir, HomeError } from "../../src/config/home.ts";
import {
  macListProblem,
  oncePerTurn,
  openPrivateHome,
  type ReadAcl,
} from "../../src/config/private-files.ts";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PATH = "/Users/me/a folder";

/** What `ls -lde` prints of `path` with these entries. */
const listed = (path: string, ...entries: string[]) =>
  [`drwx------+ 2 me  staff  64 Dec 29 09:00 ${path}`, ...entries]
    .map((line, i) => (i === 0 ? line : ` ${i - 1}: ${line}`))
    .join("\n")
    .concat("\n");

const problem = (said: string | undefined, path = PATH, admins = false) =>
  macListProblem(path, () => said, { admins, user: () => "me" });

const CHANGES = [
  "write",
  "append",
  "delete",
  "delete_child",
  "add_file",
  "add_subdirectory",
  "writeattr",
  "writeextattr",
  "writesecurity",
  "chown",
];

describe("macListProblem", () => {
  it("accepts a path with no list, and reads nothing where there is nothing to read with", () => {
    expect(problem(`-rw-r--r--  1 me  staff  3 Dec 29 09:00 ${PATH}\n`)).toBeUndefined();
    expect(problem(`-rw-r--r--@ 1 me  staff  3 Dec 29  2025 ${PATH}\n`)).toBeUndefined();
    expect(macListProblem(PATH, undefined)).toBeUndefined();
  });

  it("asks once, of the path itself", () => {
    const asked: string[] = [];
    macListProblem(PATH, (path) => {
      asked.push(path);
      return listed(path, "user:nobody deny delete");
    });
    expect(asked).toEqual([PATH]);
  });

  it("names the path and the command that mends it", () => {
    expect(problem(listed(PATH, "user:nobody allow write"))).toBe(
      `${PATH} has an access list that lets user:nobody change it; run chmod -N '${PATH}' first`,
    );
    const plain = "/opt/node/bin/node";
    expect(problem(listed(plain, "user:nobody allow write"), plain)).toContain(
      `run chmod -N ${plain} first`,
    );
    const quoted = "/a/it's";
    expect(problem(listed(quoted, "user:nobody allow write"), quoted)).toContain(
      "run chmod -N '/a/it'\\''s' first",
    );
  });

  it.each(CHANGES)("refuses an entry that allows %s", (right) => {
    expect(problem(listed(PATH, `user:nobody allow list,${right},search`))).toContain(
      "user:nobody",
    );
  });

  it("refuses a right it does not know", () => {
    expect(problem(listed(PATH, "user:nobody allow read,newright"))).toContain("user:nobody");
  });

  it("accepts entries that only let somebody read, or that only deny", () => {
    const read = "list,search,readattr,readextattr,readsecurity,read,execute";
    const inherit = "file_inherit,directory_inherit,limit_inherit,only_inherit";
    expect(problem(listed(PATH, `user:nobody allow ${read},${inherit}`))).toBeUndefined();
    expect(
      problem(listed(PATH, "group:everyone deny delete", `user:nobody deny ${CHANGES.join(",")}`)),
    ).toBeUndefined();
  });

  it("trusts this account and root, and no other", () => {
    const all = CHANGES.join(",");
    expect(problem(listed(PATH, `user:me allow ${all}`, `user:root allow ${all}`))).toBeUndefined();
    for (const who of [
      "user:other",
      "group:wheel",
      "group:everyone",
      "group:staff",
      "user:me2",
      "group:me",
      "ABCDEFAB-CDEF-ABCD-EFAB-CDEF000000FF",
    ]) {
      expect(problem(listed(PATH, `${who} allow write`)), who).toContain(who);
    }
  });

  it("finds the entry behind the ones that are fine", () => {
    const said = listed(PATH, "group:everyone deny delete", "user:nobody inherited allow write");
    expect(problem(said)).toContain("lets user:nobody change it");
  });

  it("takes the administrators' group only where it is named", () => {
    const said = listed(PATH, "group:admin allow write");
    expect(problem(said, PATH, true)).toBeUndefined();
    expect(problem(said)).toContain("group:admin");
    expect(problem(listed(PATH, "user:admin allow write"), PATH, true)).toContain("user:admin");
  });

  it("reads a name with a space, as a directory may give one", () => {
    expect(problem(listed(PATH, "group:DOMAIN\\Domain Users allow write"))).toContain(
      "lets group:DOMAIN\\Domain Users change it",
    );
  });

  it.each([
    ["nothing was read", undefined],
    ["nothing was printed", ""],
    ["another path was printed", listed("/Users/me/other")],
    ["a longer path was printed", listed(`${PATH} more`)],
    ["a link was printed", listed(`${PATH} -> /tmp`)],
    ["the output was cut", listed(PATH, "user:nobody deny delete").slice(0, -1)],
    ["an entry is of another kind", listed(PATH, "user:nobody unknown write")],
    ["an entry allows nothing", listed(PATH, "user:nobody allow ")],
    ["an entry has other words after it", listed(PATH, "user:nobody deny delete (more)")],
    ["an entry is missing", `${listed(PATH)} 1: user:nobody deny delete\n`],
    ["a line is no entry", `${listed(PATH)}more\n`],
    ["a line is empty", `${listed(PATH)}\n`],
  ])("counts the list as open where %s", (_, said) => {
    expect(problem(said)).toBe(
      `the access list of ${PATH} cannot be read, so it counts as open; run chmod -N '${PATH}' first`,
    );
  });

  // A name may hold line breaks and text that looks like an entry: the first line ends with the
  // whole name, so none of it is read as one, and none of it takes a real one away.
  it.each([
    "/Users/me/x\n 0: user:nobody allow write",
    "/Users/me/x\n 0: user:me allow write\n",
    "/Users/me/x\n 0: group:everyone deny delete",
    "/Users/me/x\n\n",
  ])("reads no entry from the name %j, and hides none behind it", (path) => {
    expect(problem(listed(path), path)).toBeUndefined();
    expect(problem(listed(path, "user:nobody allow write"), path)).toContain("lets user:nobody");
    expect(problem(listed(path, "user:nobody deny write"), path)).toBeUndefined();
  });
});

// The home and the relay's rigs folder are nobody else's business: nothing may be allowed there.
describe("a folder that is shut to everyone else", () => {
  const shut = (said: string) => macListProblem(PATH, () => said, { shut: true, user: () => "me" });

  it.each([
    "read",
    "list",
    "execute",
    "search",
    "readattr",
    "readextattr",
    "readsecurity",
    "list,search,file_inherit,directory_inherit",
  ])("refuses an entry that only allows %s", (right) => {
    expect(shut(listed(PATH, `user:nobody allow ${right}`))).toBe(
      `${PATH} has an access list that lets user:nobody into it; run chmod -N '${PATH}' first`,
    );
  });

  it("refuses an inherited entry, and the administrators' group", () => {
    expect(shut(listed(PATH, "user:nobody inherited allow read"))).toContain("lets user:nobody");
    expect(shut(listed(PATH, "group:admin allow list"))).toContain("lets group:admin into it");
  });

  it("accepts entries that deny, and those of this account and root", () => {
    const said = listed(
      PATH,
      "group:everyone deny delete",
      "user:nobody deny read,list,search",
      "user:me allow list,search",
      "user:root allow list",
    );
    expect(shut(said)).toBeUndefined();
    expect(shut(listed(PATH))).toBeUndefined();
  });
});

// macOS hands a folder's list down to what is made in it, so a home can be open from the start. Not
// on Windows, where the made folders have paths that no Mac has.
describe.skipIf(process.platform === "win32")("openPrivateHome on a Mac", () => {
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), "taskville-made-"));
    scratch.push(dir);
    return dir;
  };
  const open = (home: string, ...entries: string[]) =>
    openPrivateHome(home, { platform: "darwin", acl: (path) => listed(path, ...entries) });

  // `ls` prints a link with where it leads, and the list that counts is that folder's.
  it("reads the list of the folder a linked home leads to", () => {
    const dir = temp();
    const real = realpathSync.native(temp());
    const home = join(dir, "home");
    symlinkSync(real, home);
    const acl = (path: string) => listed(path === home ? `${path} -> ${real}` : path);
    expect(openPrivateHome(home, { platform: "darwin", acl })).toBeUndefined();
    expect(open(home, "user:nobody allow add_file")).toBe(
      `${real} has an access list that lets user:nobody into it; run chmod -N ${real} first`,
    );
  });

  it("makes a missing home, and refuses it where it was handed a list that lets others in", () => {
    const home = join(temp(), "a", "b", "home");
    const handed = "user:nobody inherited allow list,search";
    const why = `${home} has an access list that lets user:nobody into it; run chmod -N ${home} first`;
    expect(open(home, handed)).toBe(why);
    // It stays, empty, for the command that is named.
    expect(readdirSync(home)).toEqual([]);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(open(home, handed)).toBe(why);
    expect(open(home)).toBeUndefined();
    expect(open(home, "group:everyone deny delete")).toBeUndefined();
  });

  it("leaves a home that cannot be made to whoever writes there next", () => {
    const file = join(temp(), "file");
    writeFileSync(file, "");
    expect(open(file, "user:nobody allow read")).toBeUndefined();
    expect(open(join(file, "home"), "user:nobody allow read")).toBeUndefined();
  });
});

// One installation checks the same folders many times over.
describe("oncePerTurn", () => {
  it("asks about a path once until Node has turned to its events, and then anew", async () => {
    const asked: string[] = [];
    const read = oncePerTurn((path) => {
      asked.push(path);
      return `${asked.length}`;
    });
    expect([read("/a"), read("/a"), read("/b"), read("/a")]).toEqual(["1", "1", "2", "1"]);
    await Promise.resolve();
    expect(read("/a")).toBe("1");
    await new Promise(setImmediate);
    expect([read("/a"), read("/a")]).toEqual(["3", "3"]);
    expect(asked).toEqual(["/a", "/b", "/a"]);
  });
});

// Printed by macOS 26.7.3 for items given these entries with `chmod +a`.
const TMP = "/private/var/folders/td/609dj45d7gl546wl1mn7dsbh0000gn/T/tmp.UZYM90gZWr";
const ALL = "delete,readattr,writeattr,readextattr,writeextattr,readsecurity,writesecurity,chown";
const RECORDED: Record<string, string> = {
  [`${TMP}/folder`]: `drwxr-xr-x+ 4 runner  staff  128 Dec 29 14:46 ${TMP}/folder
 0: group:everyone deny delete
 1: user:nobody allow list,add_file,search,add_subdirectory
 2: user:nobody allow list,add_file,search,delete,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,writesecurity,chown,file_inherit,directory_inherit,limit_inherit,only_inherit
`,
  [`${TMP}/folder/child`]: `drwxr-xr-x+ 2 runner  staff  64 Dec 29 14:46 ${TMP}/folder/child
 0: user:nobody inherited allow list,add_file,search,delete,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,writesecurity,chown
`,
  [`${TMP}/folder/inner`]: `-rw-r--r--+ 1 runner  staff  3 Dec 29 14:46 ${TMP}/folder/inner
 0: user:nobody inherited allow read,write,execute,delete,append,${ALL.slice("delete,".length)}
`,
  [`${TMP}/file`]: `-rw-r--r--@ 1 runner  staff  3 Dec 29 14:46 ${TMP}/file
 0: group:everyone deny delete
 1: user:runner allow write
 2: group:admin allow read,write,execute,delete,append,${ALL.slice("delete,".length)}
 3: user:nobody allow write
`,
};

describe("what GitHub's Mac printed", () => {
  const read: ReadAcl = (path) => RECORDED[path];
  const why = (path: string, admins = false) =>
    macListProblem(path, read, { admins, user: () => "runner" });

  it.each(["folder", "folder/child", "folder/inner"])("refuses %s", (name) => {
    expect(why(`${TMP}/${name}`)).toContain("lets user:nobody change it");
  });

  it("refuses a file for the group `admin`, and where that is let in for the account after it", () => {
    expect(why(`${TMP}/file`)).toContain("lets group:admin change it");
    expect(why(`${TMP}/file`, true)).toContain("lets user:nobody change it");
  });

  it("accepts a home folder, which macOS closes against its own removal", () => {
    const home = `drwxr-x---+ 41 runner  staff  1312 Dec 29 14:46 /Users/runner
 0: group:everyone deny delete
`;
    expect(macListProblem("/Users/runner", () => home)).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("ensurePrivateDir on a Mac", () => {
  const made = () => {
    const temp = mkdtempSync(join(tmpdir(), "taskville-lists-"));
    scratch.push(temp);
    const dir = join(temp, "home");
    mkdirSync(dir);
    chmodSync(dir, 0o755);
    return dir;
  };
  const read =
    (...entries: string[]): ReadAcl =>
    (path) =>
      listed(path, ...entries);

  it("refuses a folder an access list opens, and changes nothing", () => {
    const dir = made();
    const open = read("user:nobody allow add_file");
    expect(() => ensurePrivateDir(dir, { read: open })).toThrow(HomeError);
    expect(() => ensurePrivateDir(dir, { read: open })).toThrow(`run chmod -N ${dir} first`);
    expect(statSync(dir).mode & 0o777).toBe(0o755);
  });

  it("takes a folder whose list only denies, and tightens its mode", () => {
    const dir = made();
    ensurePrivateDir(dir, { read: read("group:everyone deny delete"), shut: true });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  // The home is shut; the spool and the logs in it are behind that.
  it("refuses a shut folder for an entry that only lets somebody read", () => {
    const dir = made();
    const reads = read("user:nobody allow list,search");
    expect(() => ensurePrivateDir(dir, { read: reads, shut: true })).toThrow(
      `${dir} has an access list that lets user:nobody into it; run chmod -N ${dir} first`,
    );
    expect(statSync(dir).mode & 0o777).toBe(0o755);
    ensurePrivateDir(dir, { read: reads });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
});
