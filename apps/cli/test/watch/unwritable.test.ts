// M11.57 (#788): `watch on` where its state cannot be written says so of the folder, ends the
// publisher and leaves no lock. Everything is invented and lives in a temporary home.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { lockHolder, sharing } from "../../src/watch/state.ts";
import { rig, WAIT } from "./keep-rig.ts";

/** While set, the state cannot be written, with this code; or what `only` names instead. */
const disk = vi.hoisted(() => ({
  fails: undefined as string | undefined,
  only: undefined as "watch-key" | "watch-id-secret" | undefined,
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const refuse = (path: unknown, text?: unknown) => {
    if (disk.fails === undefined) return;
    // The ID secret goes into a file that is open already.
    const secret = typeof path === "number" && /^[\w-]{43}\n$/.test(String(text));
    const what = disk.only ?? "watch-state.json";
    if (what === "watch-id-secret" ? !secret : !String(path).includes(what)) return;
    // A full disk fails the write to the open file, which names no path.
    const named = disk.fails === "ENOSPC" ? {} : { path: String(path) };
    throw Object.assign(new Error(`${disk.fails}, write`), { code: disk.fails, ...named });
  };
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      try {
        refuse(args[0], args[1]);
      } catch (error) {
        // The file is there by then, with a part of what was to be written.
        if (disk.only === "watch-key") fs.writeFileSync(args[0], "tvw_", args[2]);
        throw error;
      }
      fs.writeFileSync(...args);
    },
    lutimesSync: (...args: Parameters<typeof fs.lutimesSync>) => {
      refuse(args[0]);
      fs.lutimesSync(...args);
    },
  };
});

const CASES = [
  ["EACCES", "permission denied"],
  ["ENOSPC", "the disk is full"],
] as const;

describe("watch on where its state cannot be written", { timeout: 60_000 }, () => {
  it.each(CASES)("says so where the first write fails: %s", async (code, why) => {
    const at = await rig();
    disk.fails = code;
    const running = at.watch(["on", "--relay", at.relay.url, "--yes"]);
    const ended = await running.done.finally(() => {
      disk.fails = undefined;
    });
    expect(ended).toBe(1);
    expect(running.said.err.trimEnd().split("\n")).toHaveLength(1);
    expect(running.said.err).toContain(join(at.engine.home, "watch-state.json"));
    expect(running.said.err).toContain(why);
    expect(lockHolder(at.engine.home)).toBeUndefined();
  });

  it.each(["watch-key", "watch-id-secret"] as const)(
    "says so where the disk is full as %s is written, and keeps nothing of it",
    async (only) => {
      const at = await rig({ key: only !== "watch-key" });
      const on = () =>
        at.watch(["on", "--relay", at.relay.url, "--yes"], { readSecret: async () => at.key });
      Object.assign(disk, { fails: "ENOSPC", only });
      const running = on();
      const ended = await running.done.finally(() => {
        Object.assign(disk, { fails: undefined, only: undefined });
      });
      expect(ended).toBe(1);
      const said = running.said.err;
      expect(said).toContain(`${join(at.engine.home, only)}, in the Taskville folder`);
      expect(said).toContain("the disk is full");
      expect(said).not.toContain("    at ");
      expect(readdirSync(at.engine.home).filter((name) => name.startsWith(only))).toEqual([]);
      expect(lockHolder(at.engine.home)).toBeUndefined();
      // Once there is room, the same command works.
      on();
      await vi.waitFor(() => expect(sharing(at.engine.home)?.sent).toBeDefined(), WAIT);
    },
  );

  it.each(CASES)("says so where a later write fails, and stops: %s", async (code, why) => {
    const at = await rig();
    const running = at.watch(["on", "--relay", at.relay.url, "--yes"]);
    await vi.waitFor(() => expect(sharing(at.engine.home)?.sent).toBeDefined(), WAIT);
    disk.fails = code;
    const ended = await running.done.finally(() => {
      disk.fails = undefined;
    });
    expect(ended).toBe(1);
    expect(running.said.err).toContain(why);
    expect(running.said.err).not.toContain("    at ");
    expect(lockHolder(at.engine.home)).toBeUndefined();
    const sent = at.relay.received.length;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(at.relay.received.length).toBe(sent);
  });
});
