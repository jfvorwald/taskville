import { describe, expect, it } from "vitest";
import {
  containsFolder,
  isMatchablePath,
  matchProjectRoot,
  mayLookUp,
  resolveProjectId,
  sameFolder,
} from "../../../src/sources/claude-code/resolve-project.ts";

// M13.02: Windows path rules. The platform is passed in, so these run everywhere.

const one = (id: string, root: string) => ({ id, roots: [root], builtin: false });
const projects = [
  { id: "unsorted", roots: [], builtin: true },
  one("app", "C:\\work\\app"),
  one("inner", "C:\\work\\app\\packages\\inner"),
];
const win = (cwd: string, list = projects) => matchProjectRoot(cwd, list, "win32");

describe("Windows drive paths", () => {
  it("matches the root and anything below it, whatever the slashes", () => {
    for (const cwd of [
      "C:\\work\\app",
      "C:\\work\\app\\src\\deep",
      "C:/work/app/src",
      "C:/work\\app/src\\",
      "C:\\work\\\\app",
    ]) {
      expect(win(cwd), cwd).toBe("app");
    }
  });

  it("ignores the case of the drive letter and of the folder names", () => {
    expect(win("c:\\WORK\\App\\Src")).toBe("app");
    expect(win("C:\\Work\\APP\\Packages\\Inner\\x")).toBe("inner");
    expect(win("c:\\usuários\\JOSÉ\\src", [one("jose", "C:\\Usuários\\José")])).toBe("jose");
  });

  it("does not fold two letters that Windows keeps apart", () => {
    // U+212A (Kelvin sign) lowercases to "k" in JavaScript; NTFS keeps them as two names.
    expect(win("C:\\work\\\u212Aapp", [one("k", "C:\\work\\kapp")])).toBeUndefined();
  });

  it("stops at a folder boundary", () => {
    for (const cwd of ["C:\\work\\app2", "C:\\work\\app-evil\\src", "C:\\work", "D:\\work\\app"]) {
      expect(win(cwd), cwd).toBeUndefined();
    }
  });

  it("takes a drive root as a root", () => {
    expect(win("d:\\any\\where", [one("d", "D:\\")])).toBe("d");
    expect(win("C:\\any", [one("d", "D:\\")])).toBeUndefined();
  });

  it("resolves . and .. before it compares, never above the drive", () => {
    expect(win("C:\\work\\other\\..\\app\\.\\src")).toBe("app");
    expect(win("C:\\..\\..\\work\\app")).toBe("app");
    expect(win("C:\\work\\app\\..\\app2")).toBeUndefined();
    expect(win("C:\\work\\app\\..")).toBeUndefined();
  });

  it("reads the \\\\?\\ prefix as the same folder", () => {
    expect(win("\\\\?\\C:\\work\\app\\src")).toBe("app");
    expect(win("\\\\?\\c:\\Work\\App")).toBe("app");
    expect(win("C:\\work\\app\\src", [one("long", "\\\\?\\C:\\work\\app")])).toBe("long");
  });

  it("matches nothing for a form it cannot read safely", () => {
    for (const cwd of [
      // Drive-relative and drive-less: which folder they name depends on the process.
      "C:work\\app",
      "C:",
      "\\work\\app",
      "work\\app",
      // Behind \\?\ Windows takes . .. and / literally.
      "\\\\?\\C:\\work\\other\\..\\app",
      "\\\\?\\C:\\work\\app\\.",
      "\\\\?\\C:/work/app",
      "\\\\?\\Volume{01234567-89ab-cdef-0123-456789abcdef}\\work\\app",
      "\\\\?\\GLOBALROOT\\Device\\x",
      "\\\\.\\C:\\work\\app",
      "//./C:/work/app",
      // Windows drops trailing dots and spaces for some calls and not for others.
      "C:\\work\\app.",
      "C:\\work\\app ",
      "C:\\work\\app\\src. ",
      "C:\\work\\app...\\src",
      // A colon past the drive names a stream, not a folder.
      "C:\\work\\app\\file:stream",
      "C:\\work\\app\u0000",
      // Characters Windows allows in no name.
      "C:\\work\\app\\a*b",
      "C:\\work\\app\\a?b",
      "C:\\work\\app\\a<b",
      "C:\\work\\app\\a>b",
      'C:\\work\\app\\a"b',
      "C:\\work\\app\\a|b",
    ]) {
      expect(win(cwd), cwd).toBeUndefined();
    }
  });

  it("skips a configured root of such a form rather than reading it as another folder", () => {
    for (const root of ["C:\\work\\app.", "C:\\work\\app ", "C:work\\app", "\\work\\app"]) {
      expect(win("C:\\work\\app", [one("odd", root)]), root).toBeUndefined();
    }
  });

  it("does not match drive paths on another system", () => {
    expect(matchProjectRoot("C:\\work\\app", projects, "linux")).toBeUndefined();
  });

  it("lets the POSIX root take no network folder, on Windows", () => {
    const root = [one("posix", "/")];
    for (const cwd of ["\\\\server\\share", "//server/share/x", "\\\\?\\UNC\\server\\share"]) {
      expect(win(cwd, root), cwd).toBeUndefined();
      expect(containsFolder("/", cwd, "win32"), cwd).toBe(false);
    }
    expect(win("/home/x", root)).toBe("posix");
  });

  it("takes a network folder with a name Windows allows in none for nothing", () => {
    const root = [one("unc", "\\\\server\\share")];
    for (const cwd of [
      "\\\\ser*ver\\share",
      "\\\\server\\sha?re",
      "\\\\server\\share\\a|b",
      "\\\\server:80\\share",
      "\\\\server\\share:stream",
    ]) {
      expect(isMatchablePath(cwd, "win32"), cwd).toBe(false);
      expect(win(cwd, root), cwd).toBeUndefined();
    }
  });

  it("keeps POSIX paths case-sensitive on Windows", () => {
    expect(win("/work/repo/src", [one("posix", "/work/repo")])).toBe("posix");
    expect(win("/work/Repo", [one("posix", "/work/repo")])).toBeUndefined();
  });
});

describe("Windows UNC paths", () => {
  const shared = [one("unc", "\\\\server\\share\\app")];

  it("matches the server and share whatever their case and slashes", () => {
    for (const cwd of [
      "\\\\server\\share\\app",
      "\\\\SERVER\\Share\\app\\src",
      "//server/share/app/src",
      "\\\\?\\UNC\\server\\share\\app\\src",
    ]) {
      expect(win(cwd, shared), cwd).toBe("unc");
    }
  });

  it("never lets .. climb above the share", () => {
    expect(win("\\\\server\\share\\..\\..\\app", shared)).toBe("unc");
  });

  it("keeps the case below the share, which may be a case-sensitive file system", () => {
    expect(win("\\\\server\\share\\App", shared)).toBeUndefined();
  });

  it("does not mix servers, shares or drives", () => {
    for (const cwd of [
      "\\\\server\\other\\app",
      "\\\\other\\share\\app",
      "\\\\server\\share\\app2",
      "C:\\server\\share\\app",
      "\\server\\share\\app",
    ]) {
      expect(win(cwd, shared), cwd).toBeUndefined();
    }
  });
});

describe("resolveProjectId on Windows", () => {
  const realpathOf = (map: Record<string, string>, asked: string[] = []) => {
    return async (path: string) => {
      asked.push(path);
      const real = map[path];
      if (real === undefined) throw new Error("ENOENT");
      return real;
    };
  };

  it("routes through real paths, as for a junction or a short name", async () => {
    const realpath = realpathOf({
      "C:\\link\\src": "C:\\work\\app\\src",
      "C:\\work\\app": "C:\\work\\app",
      "C:\\work\\app\\packages\\inner": "C:\\work\\app\\packages\\inner",
    });
    await expect(
      resolveProjectId("C:\\link\\src", projects, { realpath, platform: "win32" }),
    ).resolves.toBe("app");
  });

  const nested = [one("wide", "C:\\wide"), one("deep", "C:\\wide\\a long folder name")];

  it("looks a short name up before it routes by the text", async () => {
    const realpath = realpathOf({
      "C:\\wide\\ALONGF~1\\src": "C:\\wide\\a long folder name\\src",
      "C:\\wide": "C:\\wide",
      "C:\\wide\\a long folder name": "C:\\wide\\a long folder name",
    });

    await expect(
      resolveProjectId("C:\\wide\\ALONGF~1\\src", nested, { realpath, platform: "win32" }),
    ).resolves.toBe("deep");
  });

  it.each(["ALONGF~1", "ALONG~12", "a~1.TXT", "A~1"])("knows %s for a short name", async (name) => {
    const realpath = realpathOf({ [`C:\\wide\\${name}`]: "C:\\wide\\a long folder name" });

    await expect(
      resolveProjectId(`C:\\wide\\${name}`, nested, { realpath, platform: "win32" }),
    ).resolves.toBe("deep");
  });

  it("routes a short name by its text when the folder is gone", async () => {
    const options = { realpath: realpathOf({}), platform: "win32" };

    await expect(resolveProjectId("C:\\wide\\ALONGF~1", nested, options)).resolves.toBe("wide");
  });

  it("asks nothing about a folder without a short name that its text already places", async () => {
    const asked: string[] = [];
    const options = { realpath: realpathOf({}, asked), platform: "win32" };

    // Windows makes no short name of more than eight letters and three, or with a second dot.
    for (const name of ["a~b", "build~1-output", "longname~1", "a~1.json", "a~1.b.c", "~1"]) {
      const cwd = `C:\\wide\\${name}\\src`;
      await expect(resolveProjectId(cwd, nested, options), name).resolves.toBe("wide");
    }
    expect(asked).toEqual([]);
  });

  it("never asks the file system about a network path from a hook, which would sign in to it", async () => {
    const asked: string[] = [];
    const realpath = realpathOf({}, asked);
    for (const cwd of ["\\\\attacker\\share\\x", "\\\\?\\UNC\\attacker\\share", "//attacker/s/x"]) {
      await expect(resolveProjectId(cwd, projects, { realpath, platform: "win32" })).resolves.toBe(
        "unsorted",
      );
    }
    expect(asked.filter((path) => path.includes("attacker"))).toEqual([]);
  });

  it("never gives a path without a drive the process's drive", async () => {
    const realpath = realpathOf({
      "/work/app": "C:\\work\\app",
      "C:\\work\\app": "C:\\work\\app",
    });
    await expect(
      resolveProjectId("/work/app", projects, { realpath, platform: "win32" }),
    ).resolves.toBe("unsorted");
  });
});

describe("folder identity", () => {
  it("mayLookUp allows a drive, and a network folder only below a configured root", () => {
    const roots = ["\\\\server\\share\\app"];
    for (const path of ["C:\\x", "\\\\?\\C:\\x", "//SERVER/Share/app/sub"]) {
      expect(mayLookUp(path, roots, "win32"), path).toBe(true);
    }
    for (const path of ["\\\\server\\share", "\\\\server\\share\\app\\..\\x", "/x", "\\x", "x"]) {
      expect(mayLookUp(path, roots, "win32"), path).toBe(false);
    }
    expect(mayLookUp("//anything", [], "linux")).toBe(true);
  });

  it("sameFolder and containsFolder follow the platform's rules", () => {
    expect(sameFolder("C:/work/App/", "c:\\work\\app", "win32")).toBe(true);
    expect(sameFolder("C:\\work\\app", "C:\\work\\app2", "win32")).toBe(false);
    expect(sameFolder("C:work", "C:work", "win32")).toBe(false);
    expect(sameFolder("/a/B", "/a/b", "linux")).toBe(false);
    expect(containsFolder("C:\\work", "c:\\WORK\\app", "win32")).toBe(true);
    expect(containsFolder("C:\\work\\app", "C:\\work", "win32")).toBe(false);
    expect(containsFolder("/", "/any", "linux")).toBe(true);
  });

  it("isMatchablePath says whether any session folder could be matched against it", () => {
    expect(isMatchablePath("C:\\work\\app", "win32")).toBe(true);
    expect(isMatchablePath("\\\\server\\share", "win32")).toBe(true);
    expect(isMatchablePath("C:\\work\\app.", "win32")).toBe(false);
    expect(isMatchablePath("\\\\.\\C:\\work", "win32")).toBe(false);
  });
});
