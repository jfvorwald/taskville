// M13.02: on Windows a file of the home is opened only after the home passed its check, also to
// find the engine's address. The check is stood in for here: it is noted and refuses.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cli, freePort, realTempDir } from "./helpers.ts";

const seen = vi.hoisted(() => ({ home: "", checked: false, early: new Set<string>() }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const noted = <F>(open: F): F =>
    ((...args: unknown[]) => {
      const path = String(args[0]);
      if (!seen.checked && seen.home !== "" && path.startsWith(`${seen.home}${sep}`)) {
        seen.early.add(path.slice(seen.home.length + 1));
      }
      return (open as (...all: unknown[]) => unknown)(...args);
    }) as F;
  const wrapped = {
    ...fs,
    openSync: noted(fs.openSync),
    readFileSync: noted(fs.readFileSync),
    readdirSync: noted(fs.readdirSync),
    writeFileSync: noted(fs.writeFileSync),
  };
  return { ...wrapped, default: wrapped };
});

vi.mock("@taskville/engine/src/config/private-files.ts", async (original) => {
  const refuse = () => {
    seen.checked = true;
    return "Taskville does not start: refused";
  };
  return {
    ...(await original<typeof import("@taskville/engine/src/config/private-files.ts")>()),
    openPrivateHome: refuse,
    privateHomeProblem: refuse,
    presentHomeProblem: refuse,
    untrustedWay: refuse,
  };
});

/** A home with everything a command could read in it. */
function full(): { home: string; remove: () => void } {
  const dir = realTempDir("taskville-first-");
  const home = join(dir.path, "home");
  mkdirSync(home, { mode: 0o700 });
  const engine = { url: "http://127.0.0.1:9", pid: process.pid };
  for (const [file, text] of [
    ["engine.json", JSON.stringify(engine)],
    ["token", "t".repeat(43)],
    ["config.json", "{}"],
    ["watch.lock", `${process.pid}`],
    ["watch-state.json", "{}"],
  ] as const) {
    writeFileSync(join(home, file), `${text}\n`, { mode: 0o600 });
  }
  return { home, remove: dir.remove };
}

describe("on Windows, before the home is checked", () => {
  it.each([
    [["start", "--no-open"], []],
    [["serve", "--headless"], []],
    [["watch", "on", "--yes"], []],
    [["watch", "status"], []],
    [["watch", "name"], []],
    // Ending comes first: what the one that is stopped left is read before the check.
    [
      ["watch", "off"],
      ["watch-state.json", "watch.lock"],
    ],
    [["install", "claude-code", "--scope", "project", "--yes"], []],
  ])("`%s` opens only %s of it", async (command, expected) => {
    const { home, remove } = full();
    try {
      const port =
        command[0] === "start" || command[0] === "serve"
          ? ["--port", String(await freePort())]
          : [];
      // Where `install` would write: a folder beside the home.
      const project = command[0] === "install" ? ["--project-dir", dirname(home)] : [];
      Object.assign(seen, { home, checked: false });
      seen.early.clear();

      await cli([...command, ...port, ...project, "--home", home], { platform: "win32" });

      expect(seen.checked).toBe(true);
      expect([...seen.early].sort()).toEqual(expected);
    } finally {
      seen.home = "";
      remove();
    }
  });
});
