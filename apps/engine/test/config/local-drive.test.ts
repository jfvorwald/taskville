// What `onLocalDrive` looks at, with the file system of a Windows path stood in: a link to a share
// must be seen at the link, before anything beyond it is asked for.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { onLocalDrive } from "../../src/config/private-files.ts";

const disk = vi.hoisted(() => ({
  looked: [] as string[],
  links: new Map<string, string>(),
  missing: new Set<string>(),
  refused: new Set<string>(),
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const refuse = () => {
    throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
  };
  return {
    ...fs,
    lstatSync: ((path: string, options?: never) => {
      if (!path.startsWith("C:")) return fs.lstatSync(path, options);
      disk.looked.push(path);
      if (disk.refused.has(path)) refuse();
      if (disk.missing.has(path)) return undefined;
      return { isSymbolicLink: () => disk.links.has(path) };
    }) as typeof fs.lstatSync,
    readlinkSync: ((path: string) => {
      const target = disk.links.get(path);
      if (target === "") refuse();
      return target ?? fs.readlinkSync(path);
    }) as typeof fs.readlinkSync,
  };
});

const fixed = () => "Fixed";

beforeEach(() => {
  disk.looked.length = 0;
  disk.links.clear();
  disk.missing.clear();
  disk.refused.clear();
});

describe("onLocalDrive", () => {
  it.each(["C:/work/bin/node.exe", "C:\\work\\bin\\node.exe", "C:/work\\bin/node.exe"])(
    "looks at nothing beyond a link to a share on %s",
    (path) => {
      disk.links.set("C:\\work\\bin", "\\\\server\\share");
      expect(onLocalDrive(path, fixed)).toBe(false);
      expect(disk.looked).toEqual(["C:\\work", "C:\\work\\bin"]);
    },
  );

  it.each(["C:\\proj\\loc\\..\\b\\node.exe", "C:/proj/loc/../b/node.exe"])(
    "drops `..` after a link by text, as Windows does, before it walks %s",
    (path) => {
      disk.links.set("C:\\proj\\loc", "C:\\elsewhere\\deep");
      disk.links.set("C:\\proj\\b", "\\\\server\\share");
      expect(onLocalDrive(path, fixed)).toBe(false);
      expect(disk.looked).toEqual(["C:\\proj", "C:\\proj\\b"]);
    },
  );

  // Node undoes `\??\` for a drive and for UNC only; any other target comes back as Windows keeps it.
  it.each([
    "\\??\\GLOBALROOT\\Device\\Mup\\evil\\share",
    "\\??\\Volume{0f6b0a2c-1111-2222-3333-100000000000}\\",
  ])("looks at nothing beyond a link that Windows keeps as %s", (target) => {
    disk.links.set("C:\\work\\bin", target);
    expect(onLocalDrive("C:\\work\\bin\\node.exe", fixed)).toBe(false);
    expect(disk.looked).toEqual(["C:\\work", "C:\\work\\bin"]);
  });

  it("says no where a part cannot be looked at", () => {
    disk.refused.add("C:\\work");
    expect(onLocalDrive("C:/work/node.exe", fixed)).toBe(false);
  });

  it("says no where a link cannot be read", () => {
    disk.links.set("C:\\work", "");
    expect(onLocalDrive("C:/work/node.exe", fixed)).toBe(false);
  });

  it("says yes where the rest is not there", () => {
    disk.missing.add("C:\\work\\gone");
    expect(onLocalDrive("C:/work/gone/node.exe", fixed)).toBe(true);
  });
});
