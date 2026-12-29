// M13.02: the one door to a home on Windows. Every command looks at the way there first and refuses
// a share, a mapped drive, a link that leads to one and a home that is itself a link, before it
// looks up, reads or removes anything past it. The platform, PowerShell and the file system calls
// are stood in, so it is tested everywhere.

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { RunPowerShell } from "@taskville/engine/src/config/private-files.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WatchIo } from "../src/commands/watch.ts";
import { run } from "../src/main.ts";
import { sharing } from "../src/watch/state.ts";
import { cli, tempDir } from "./helpers.ts";
import { putKey, rigKey, testEngine, testRelay } from "./watch/helpers.ts";

const seen = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const noted = <F>(call: F): F =>
    ((...args: unknown[]) => {
      seen.paths.push(String(args[0]));
      return (call as (...all: unknown[]) => unknown)(...args);
    }) as F;
  const wrapped = {
    ...fs,
    existsSync: noted(fs.existsSync),
    lstatSync: noted(fs.lstatSync),
    statSync: noted(fs.statSync),
    openSync: noted(fs.openSync),
    readFileSync: noted(fs.readFileSync),
    readdirSync: noted(fs.readdirSync),
    rmSync: noted(fs.rmSync),
    writeFileSync: noted(fs.writeFileSync),
    mkdirSync: noted(fs.mkdirSync),
    chmodSync: noted(fs.chmodSync),
    realpathSync: Object.assign(noted(fs.realpathSync), {
      native: noted(fs.realpathSync.native),
    }),
  };
  return { ...wrapped, default: wrapped };
});

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const temp = () => {
  const dir = tempDir("tv-door-");
  cleanup.push(() => dir.remove());
  return realpathSync.native(dir.path);
};

/** Stands in for PowerShell: which kind each drive is, and a home only this account may open. */
const windows =
  (drives: Record<string, string> = {}): RunPowerShell =>
  (_script, env) => {
    if (env.TASKVILLE_DRIVE !== undefined)
      return drives[env.TASKVILLE_DRIVE.slice(0, 2)] ?? "Fixed";
    const me = "S-1-5-21-1-2-3-1001";
    const list = `A;2032127;3;${me}`;
    const above = (env.TASKVILLE_CHECK_ABOVE ?? "").split("\n").filter(Boolean);
    const lines = above.map((path) => `above\tplain\t${me}\t${list}\t${path}`);
    lines.push(`item\tfolder\t${me}\t${list}\t`);
    return [`me\t${me}`, "volume\tFixed\tNTFS", ...lines, `end\t${lines.length}`, ""].join("\n");
  };

const under = (folder: string) =>
  seen.paths.filter((path) => path.startsWith(`${folder}/`) || path.startsWith(`${folder}\\`));

/** Every command, in a form that gets as far as its home. */
const COMMANDS = [
  ["serve", "--headless"],
  ["start", "--no-open"],
  ["project", "list"],
  ["project", "add", "--name", "x"],
  ["status", "--project", "x"],
  ["events", "ingest", "--file", "x.jsonl"],
  ["events", "follow", "--all"],
  ["requests"],
  ["import", "git"],
  ["unpair"],
  ["watch", "on", "--yes"],
  ["watch", "off"],
  ["watch", "status"],
  ["watch", "name", "--sessions", "--name", "x"],
  ["demo"],
  ["demo", "run", "--seed", "1", "--duration", "1m"],
  ["install", "claude-code", "--scope", "user"],
  ["uninstall", "claude-code", "--scope", "user"],
  ["install", "codex", "--scope", "user"],
  ["uninstall", "codex", "--scope", "user"],
  ["init", "--yes"],
  ["doctor"],
];

/** Each command refuses `home`, and looks up nothing inside `past`. */
async function allRefuse(home: string, past: string, sentence: string, run: RunPowerShell) {
  const user = temp();
  for (const command of COMMANDS) {
    seen.paths.length = 0;
    const result = await cli([...command, "--home", home], {
      platform: "win32",
      checkWindows: run,
      env: { HOME: user },
      cwd: user,
    });
    const what = command.join(" ");
    expect([result.code, result.stdout], what).toEqual([command[0] === "watch" ? 5 : 1, ""]);
    expect(result.stderr, what).toContain(sentence);
    if (command[1] === "off") {
      expect(result.stderr, what).toContain("cannot confirm that sharing stopped");
    }
    expect(under(past), what).toEqual([]);
  }
}

// A link can name a share or a drive that is not there; Windows gives that right to few.
describe.runIf(process.platform !== "win32")("a home behind a link off this computer", () => {
  it("that names a share: every command refuses, and nothing past the link is looked up", async () => {
    const link = join(temp(), "link");
    symlinkSync("//nas/share", link);

    await allRefuse(join(link, "home"), link, "is on a network drive", windows());
  }, 60_000);

  it("that names a mapped drive: the same", async () => {
    const link = join(temp(), "link");
    symlinkSync("Z:\\team", link);

    await allRefuse(
      join(link, "home"),
      link,
      "is on a network drive",
      windows({ "Z:": "Network" }),
    );
  }, 60_000);

  it("on a drive that cannot be told: every command refuses all the same", async () => {
    const link = join(temp(), "link");
    symlinkSync("Z:\\team", link);
    const cannot: RunPowerShell = () => undefined;

    await allRefuse(join(link, "home"), link, "cannot check which drives", cannot);
  }, 60_000);
});

describe("a home that is itself a link, on Windows", () => {
  /** A home with a sharing in it, and a junction that leads to it. */
  function junction() {
    const real = join(temp(), "real");
    mkdirSync(real);
    for (const [file, text] of [
      ["watch.lock", "2147483646"],
      ["token", "t".repeat(43)],
      ["config.json", "{}"],
    ] as const) {
      writeFileSync(join(real, file), `${text}\n`, { mode: 0o600 });
    }
    const link = join(dirname(real), "home");
    symlinkSync(real, link, "junction");
    return { real, link };
  }

  it("is refused by every command, and nothing in it is read or removed", async () => {
    const { real, link } = junction();

    await allRefuse(link, link, "is a link", windows());

    expect(existsSync(join(real, "watch.lock"))).toBe(true);
    expect(readdirSync(real).sort()).toEqual(["config.json", "token", "watch.lock"]);
  }, 60_000);
});

/** `watch on`, sharing, with `home` as it was given. */
async function on(engine: Awaited<ReturnType<typeof testEngine>>, home: string, ps: RunPowerShell) {
  const relay = await testRelay();
  cleanup.push(() => relay.close());
  putKey(engine.home, rigKey());
  const said = { out: "", err: "" };
  const abort = new AbortController();
  const args = ["watch", "on", "--yes", "--relay", relay.url, "--home", home];
  const running = run(args, {
    stdout: (text) => {
      said.out += text;
    },
    stderr: (text) => {
      said.err += text;
    },
    env: {},
    cwd: engine.home,
    signal: abort.signal,
    platform: "win32",
    checkWindows: ps,
  } as WatchIo);
  cleanup.push(() => {
    abort.abort();
    return running;
  });
  const wait = { timeout: 20_000, interval: 50 };
  await vi.waitFor(() => expect(sharing(engine.home), said.err).toBeDefined(), wait);
  await vi.waitFor(() => expect(said.out).toContain("Sharing is on"), wait);
  return { said, running, wait };
}

async function engineWithProject() {
  const engine = await testEngine();
  cleanup.push(() => engine.remove());
  await engine.project("kite-fen", "Kite Fen");
  return engine;
}

/** The home moved aside, and a junction to it in its place: `watch off` refuses that. */
function junctionInItsPlace(home: string) {
  const aside = `${home}-aside`;
  renameSync(home, aside);
  seen.paths.length = 0;
  symlinkSync(aside, home, "junction");
  cleanup.push(() => {
    rmSync(home);
    renameSync(aside, home);
  });
  return aside;
}

// A junction needs no right that few have, so these run on Windows with real ones.
describe("watch on, when a junction takes the home's place", () => {
  // Windows refuses to move the folder of a running engine (EPERM), so this runs elsewhere only.
  it.skipIf(process.platform === "win32")(
    "ends the sharing",
    async () => {
      const engine = await engineWithProject();
      const { said, running, wait } = await on(engine, engine.home, windows());

      junctionInItsPlace(engine.home);

      await vi.waitFor(() => expect(said.out).toContain("Sharing is off."), wait);
      expect(await running).toBe(0);
      expect(under(engine.home)).toEqual([]);
    },
    60_000,
  );

  /** A home of the command's own, beside the engine's, that names the engine. */
  function ownHome(engine: { home: string }) {
    const home = join(temp(), "home");
    mkdirSync(home, { mode: 0o700 });
    for (const file of ["engine.json", "token"]) {
      writeFileSync(join(home, file), readFileSync(join(engine.home, file)), { mode: 0o600 });
    }
    return home;
  }

  it.each(["the question", "the key prompt"])(
    "shares and writes nothing where the home is moved while %s is open",
    async (prompt) => {
      const engine = await engineWithProject();
      const relay = await testRelay();
      cleanup.push(() => relay.close());
      const home = ownHome(engine);
      const asked = prompt === "the question";
      if (asked) putKey(home, rigKey());
      const said = { err: "", code: undefined as number | undefined, aside: "" };
      const move = () => {
        said.aside = junctionInItsPlace(home);
      };
      const abort = new AbortController();
      const running = run(
        ["watch", "on", ...(asked ? [] : ["--yes"]), "--relay", relay.url, "--home", home],
        {
          stdout: () => {},
          stderr: (text) => {
            said.err += text;
          },
          env: {},
          cwd: dirname(home),
          signal: abort.signal,
          platform: "win32",
          checkWindows: windows(),
          stdoutIsTTY: true,
          confirm: async () => {
            move();
            return true;
          },
          readSecret: async () => {
            move();
            return rigKey();
          },
        } as WatchIo,
      ).then((code) => {
        said.code = code;
      });
      cleanup.push(() => {
        abort.abort();
        return running;
      });

      const wait = { timeout: 20_000, interval: 50 };
      await vi.waitFor(() => expect(said.code, said.err).toBeDefined(), wait);
      expect(said.code).not.toBe(0);
      expect(said.err).toContain("no longer leads to");
      expect(said.err).toContain("Nothing is shared");
      expect(under(home)).toEqual([]);
      // Nothing was written through the junction: no key where there was none, and at the
      // question no lock either.
      expect(existsSync(join(said.aside, "watch-key"))).toBe(asked);
      if (asked) expect(existsSync(join(said.aside, "watch.lock"))).toBe(false);
    },
    60_000,
  );
});

// `watch on` looks along the path it was given again with every beat.
describe.runIf(process.platform !== "win32")(
  "watch on, when its path leads off this computer",
  () => {
    const targets = [
      ["a share", "//nas/share", windows()],
      ["a mapped drive", "Z:\\team", windows({ "Z:": "Network" })],
      ["what cannot be told", "Z:\\team", windows({ "Z:": "Unknown" })],
    ] as const;

    it.each(targets)(
      "ends the sharing at %s, and looks up nothing past the link",
      async (_what, target, ps) => {
        const engine = await engineWithProject();
        const link = join(temp(), "link");
        symlinkSync(dirname(engine.home), link);
        const { said, running, wait } = await on(engine, join(link, "home"), ps);

        rmSync(link);
        seen.paths.length = 0;
        symlinkSync(target, link);

        await vi.waitFor(() => expect(said.out).toContain("Sharing is off."), wait);
        expect(await running).toBe(0);
        expect(said.err).toContain("no longer leads to");
        expect(under(link)).toEqual([]);
        expect(sharing(engine.home)).toBeUndefined();
      },
      60_000,
    );

    // Only this account or an administrator can do this: the order is what is held to.
    it.each(targets)(
      "where the home itself becomes a link to %s, touches nothing in it",
      async (_what, target, ps) => {
        const engine = await engineWithProject();
        const { said, running, wait } = await on(engine, engine.home, ps);
        const aside = `${engine.home}-aside`;

        renameSync(engine.home, aside);
        seen.paths.length = 0;
        symlinkSync(target, engine.home);

        await vi.waitFor(() => expect(said.out).toContain("Sharing is off."), wait);
        expect(await running).toBe(0);
        expect(under(engine.home)).toEqual([]);
        rmSync(engine.home);
        renameSync(aside, engine.home);
      },
      60_000,
    );
  },
);
