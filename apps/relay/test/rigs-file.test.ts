// The one thing the relay writes: rig, name, key digest and last heard.

import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

  it("can be read by its owner alone, also after somebody loosened it", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    expect(mode(path)).toBe(0o600);
    expect(mode(join(dir, "home"))).toBe(0o700);
    chmodSync(path, 0o644);
    await file.add("Attic");
    expect(mode(path)).toBe(0o600);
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

  it("is left alone while another command is writing it", async () => {
    const file = rigsFile(path);
    await file.add("Desk");
    const before = text();
    writeFileSync(`${path}.lock`, "");
    await expect(file.add("Attic")).rejects.toEqual(code("locked"));
    await expect(file.cancel("Desk")).rejects.toEqual(code("locked"));
    expect(text()).toBe(before);
    rmSync(`${path}.lock`);
    await file.cancel("Desk");
    expect(await file.list()).toEqual([]);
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
