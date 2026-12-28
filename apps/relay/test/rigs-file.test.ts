// The one thing the relay writes: rig, name, key digest and last heard.

import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOwn } from "../src/node/owned.ts";
import { rigsFile } from "../src/node/rigs-file.ts";

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "relay-rigs-"));
  path = join(dir, "home", "rigs.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const text = () => readFileSync(path, "utf8");
const mode = (at: string) => statSync(at).mode & 0o777;
const code = (error: string) => expect.objectContaining({ code: error });

describe("the rigs file", () => {
  it("is no rigs while it does not exist", async () => {
    expect(await rigsFile(path).list()).toEqual([]);
  });

  it("adds a rig and keeps only the digest of its key", async () => {
    const file = rigsFile(path);
    const key = await file.add("Desk");
    expect(key).toMatch(/^tvw_[A-Za-z0-9_-]{43}$/);
    expect(await file.list()).toEqual([
      {
        rig: expect.stringMatching(/^[0-9a-f]{16}$/),
        name: "Desk",
        sha256: createHash("sha256").update(key).digest("hex"),
      },
    ]);
    expect(text()).not.toContain(key);
    expect(text()).not.toContain(key.slice(4));
  });

  it("can be read by its owner alone", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    expect(mode(path)).toBe(0o600);
    expect(mode(join(dir, "home"))).toBe(0o700);
  });

  /** Nothing is read, nothing is written, and the error says where to look. */
  async function refused(file: ReturnType<typeof rigsFile>, where: string) {
    const unsafe = expect.objectContaining({
      code: "unsafe",
      detail: expect.stringContaining(where),
    });
    await expect(file.list()).rejects.toEqual(unsafe);
    await expect(file.add("Attic")).rejects.toEqual(unsafe);
    await expect(file.cancel("Desk")).rejects.toEqual(unsafe);
    await expect(file.heard("0".repeat(16), "2026-12-27T12:00:00Z")).rejects.toEqual(unsafe);
  }

  it("is refused when others can read or write it", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    const before = text();
    for (const loose of [0o644, 0o640, 0o604]) {
      chmodSync(path, loose);
      await refused(file, `is open to others; run: chmod 600 ${path}`);
      expect(mode(path)).toBe(loose);
    }
    // What others could write is not made good by closing it to them.
    for (const loose of [0o660, 0o620, 0o602]) {
      chmodSync(path, loose);
      for (const words of [
        "cannot be trusted",
        "Stop the relay",
        "remove that file",
        "add every rig anew",
      ]) {
        await refused(file, words);
      }
      expect(mode(path)).toBe(loose);
    }
    expect(text()).toBe(before);
  });

  it("is refused in a folder that others can write to, which is left as it is", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    const home = join(dir, "home");
    for (const loose of [0o777, 0o770, 0o702, 0o1777]) {
      chmodSync(home, loose);
      await refused(file, home);
      expect(statSync(home).mode & 0o7777).toBe(loose);
    }
    // One that others can only look into is closed to them, as the engine does with its home.
    chmodSync(home, 0o755);
    expect(await file.list()).toHaveLength(1);
    expect(mode(home)).toBe(0o700);
  });

  it("is refused through a link, in place of the folder or of the file", async () => {
    await rigsFile(path).add("Desk");
    const linked = join(dir, "linked");
    symlinkSync(join(dir, "home"), linked);
    await refused(rigsFile(join(linked, "rigs.json")), linked);

    const elsewhere = join(dir, "elsewhere.json");
    renameSync(path, elsewhere);
    symlinkSync(elsewhere, path);
    await refused(rigsFile(path), path);
  });

  it("is refused when another account owns it", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    const uid = process.getuid?.() ?? 0;
    const spy = vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    try {
      await refused(file, join(dir, "home"));
    } finally {
      spy.mockRestore();
    }
  });

  it("is replaced whole, never written over", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    const before = text();
    const open = openSync(path, "r");
    try {
      await file.add("Attic");
      expect(readFileSync(open, "utf8")).toBe(before);
    } finally {
      closeSync(open);
    }
    expect(text()).toContain("Attic");
    expect(readdirSync(join(dir, "home"))).toEqual(["rigs.json"]);
  });

  it("refuses a name the contract refuses", async () => {
    const file = rigsFile(path);
    for (const name of ["", " Desk", "a\u202eb", "a\nb", "x".repeat(25), "   "]) {
      await expect(file.add(name)).rejects.toEqual(code("bad_name"));
    }
    expect(await file.list()).toEqual([]);
  });

  it("refuses a name that would read as one already there", async () => {
    const file = rigsFile(path);
    await file.add("Caf\u00e9");
    for (const name of ["Caf\u00e9", "caf\u00e9", "CAF\u00c9", "Cafe\u0301"]) {
      await expect(file.add(name)).rejects.toEqual(code("taken"));
    }
    expect(await file.list()).toHaveLength(1);
  });

  it("holds at most 16 rigs", async () => {
    const file = rigsFile(path);
    for (let i = 0; i < 16; i++) await file.add(`Rig ${i}`);
    await expect(file.add("One more")).rejects.toEqual(code("full"));
    expect(await file.list()).toHaveLength(16);
  });

  it("cancels a rig by its name, and says when there is none", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    await file.add("Attic");
    await file.cancel("desk");
    expect((await file.list()).map((rig) => rig.name)).toEqual(["Attic"]);
    await expect(file.cancel("Desk")).rejects.toEqual(code("unknown"));
  });

  it("records when a rig was last heard, and never brings a cancelled one back", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    const [desk] = await file.list();
    await file.heard(desk?.rig as string, "2026-12-27T12:00:00Z");
    expect((await file.list())[0]?.lastHeard).toBe("2026-12-27T12:00:00Z");
    expect(mode(path)).toBe(0o600);

    await file.cancel("Desk");
    await file.heard(desk?.rig as string, "2026-12-27T12:00:15Z");
    expect(await file.list()).toEqual([]);
  });

  // The folder's owner is looked at first, so the file's own check is asked for directly.
  it("is not read when the file itself belongs to another account", async () => {
    await rigsFile(path).add("Desk");
    const uid = process.getuid?.() ?? 0;
    const spy = vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
    try {
      expect(() => readOwn(path, 0o077)).toThrow(`${path} belongs to another account.`);
    } finally {
      spy.mockRestore();
    }
  });

  it("is left alone while another command is writing it", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    const [desk] = await file.list();
    const before = text();
    writeFileSync(`${path}.lock`, "");
    await expect(file.add("Attic")).rejects.toEqual(code("locked"));
    await expect(file.cancel("Desk")).rejects.toEqual(code("locked"));
    await expect(file.heard(desk?.rig as string, "2026-12-27T12:00:00Z")).rejects.toEqual(
      code("locked"),
    );
    expect(text()).toBe(before);
    expect(readFileSync(`${path}.lock`, "utf8")).toBe("");
    rmSync(`${path}.lock`);
    await file.cancel("Desk");
    expect(await file.list()).toEqual([]);
  });

  it("waits for the lock to cancel, and stops nothing else meanwhile", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    writeFileSync(`${path}.lock`, "");
    const cancelling = file.cancel("Desk");
    // Only reached because the call above gave the thread back.
    rmSync(`${path}.lock`);
    await cancelling;
    expect(await file.list()).toEqual([]);
  });

  it("says which file is in the way and how to tell that nobody holds it", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    writeFileSync(`${path}.lock`, "4242\n");
    await expect(file.cancel("Desk")).rejects.toEqual(
      expect.objectContaining({
        detail: `${path}.lock is held by process 4242. If "ps -p 4242" shows no relay command, remove that file.`,
      }),
    );
    writeFileSync(`${path}.lock`, "");
    await expect(file.cancel("Desk")).rejects.toEqual(
      expect.objectContaining({
        detail: `${path}.lock is held by another command. If no relay command is running, remove that file.`,
      }),
    );
  });

  it("gives nothing, and is not written over, when it cannot be read as rigs", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    const rig = { rig: "0".repeat(16), name: "Desk", sha256: "0".repeat(64) };
    for (const broken of [
      "",
      "not json",
      "[]",
      '{"rigs":[{}]}',
      JSON.stringify({ rigs: [{ ...rig, key: "kept" }] }),
      JSON.stringify({ rigs: [{ ...rig, name: "a\u202eb" }] }),
      JSON.stringify({ rigs: Array.from({ length: 17 }, () => rig) }),
    ]) {
      writeFileSync(path, broken);
      await expect(file.list()).rejects.toEqual(code("unreadable"));
      await expect(file.add("Attic")).rejects.toEqual(code("unreadable"));
      expect(text()).toBe(broken);
    }
  });
});
