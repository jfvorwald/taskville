import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrCreateToken } from "../../src/auth/token-file.ts";
import { loadConfig } from "../../src/config/config.ts";
import { ensureHome } from "../../src/config/home.ts";
import {
  openPrivateHome,
  privateHomeProblem,
  type RunPowerShell,
} from "../../src/config/private-files.ts";

// M13.02, decision #710 (D2): on Windows only this account, the system and administrators may
// open the Taskville folder and what is in it. The platform and PowerShell are passed in, so the
// rule is tested everywhere; the last group asks Windows itself.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "tv-private-"));
  dirs.push(dir);
  return dir;
};

const ME = "S-1-5-21-1-2-3-1001";
const SYSTEM = "S-1-5-18";
const ADMINS = "S-1-5-32-544";
const OTHER = "S-1-5-21-1-2-3-1002";
const EVERYONE = "S-1-1-0";

interface Item {
  path?: string;
  kind?: "plain" | "link";
  owner?: string;
  allowed?: string[];
}
const item = ({ path = "", kind = "plain", owner = ME, allowed = [ME, SYSTEM, ADMINS] }: Item) =>
  `item\t${kind}\t${owner}\t${allowed.join(",")}\t${path}`;
const onDrive = (type: string, format: string, ...items: Item[]) =>
  [`me\t${ME}`, `volume\t${type}\t${format}`, ...items.map(item), `end\t${items.length}`, ""].join(
    "\r\n",
  );
const listing = (...items: Item[]) => onDrive("Fixed", "NTFS", ...items);
const answering = (output: string | undefined, asked: Record<string, string>[] = []) => {
  const run: RunPowerShell = (_script, env) => {
    asked.push(env);
    return output;
  };
  return run;
};
const check = (output: string | undefined) =>
  privateHomeProblem(temp(), { platform: "win32", run: answering(output) });

describe("the rule for private files on Windows", () => {
  it("passes a folder that this account, the system and administrators alone may open", () => {
    expect(
      check(listing({}, { path: "\\token", owner: ADMINS }, { path: "\\logs", owner: SYSTEM })),
    ).toBeUndefined();
  });

  it("names the file and the account that may also open it", () => {
    const problem = check(listing({}, { path: "\\token", allowed: [ME, OTHER] }));
    expect(problem).toContain("does not start");
    expect(problem).toContain("\\token may be opened by another account");
    expect(problem).toContain(OTHER);
    expect(problem).toContain("only your account, the system and administrators may open");
  });

  it("refuses the folder itself the same way, and Everyone, as for a folder with no access list", () => {
    expect(check(listing({ allowed: [ME, EVERYONE] }))).toContain(EVERYONE);
    expect(check(listing({ allowed: [EVERYONE] }))).toContain(EVERYONE);
  });

  it("refuses a placeholder for whoever creates a file, too", () => {
    expect(check(listing({ allowed: [ME, "S-1-3-0"] }))).toContain("S-1-3-0");
  });

  it("refuses an owner who is somebody else, who could always let themselves in", () => {
    expect(check(listing({}, { path: "\\config.json", owner: OTHER }))).toContain(
      "\\config.json belongs to another account",
    );
  });

  it("refuses a link inside, whose target is not checked", () => {
    expect(check(listing({}, { path: "\\spool", kind: "link" }))).toContain("\\spool is a link");
  });

  it("refuses when it cannot be sure: no answer, or half of one", () => {
    const whole = listing({}, { path: "\\token" });
    for (const output of [
      undefined,
      "",
      whole.slice(0, whole.indexOf("end")),
      whole.replace("end\t2", "end\t3"),
      listing(),
      listing({ path: "\\token" }),
      whole.replace(`me\t${ME}`, "me\t"),
      whole.replace("volume\tFixed\tNTFS\r\n", ""),
      whole.replace("item\tplain", "item\tother"),
      `${whole}trailing`,
    ]) {
      expect(check(output), JSON.stringify(output)).toContain("cannot check who may open");
    }
  });

  it("passes a local NTFS or ReFS drive, fixed or removable", () => {
    for (const [type, format] of [
      ["Fixed", "ReFS"],
      ["Removable", "NTFS"],
    ] as const) {
      expect(check(onDrive(type, format, {}))).toBeUndefined();
    }
  });

  it("refuses a drive that keeps no access lists, whatever the listing says", () => {
    for (const format of ["FAT32", "exFAT", "FAT"]) {
      const problem = check(onDrive("Removable", format));
      expect(problem).toContain(`formatted as ${format}, which keeps no access lists`);
      expect(problem).toContain("local NTFS drive");
    }
    expect(check(onDrive("Fixed", "FAT32", {}))).toContain("keeps no access lists");
  });

  it("refuses a network drive, whose sharing cannot be read from here", () => {
    expect(check(onDrive("Network", "NTFS", {}))).toContain("is on a network drive");
  });

  it("refuses a share by its name, before it makes or asks anything", () => {
    const asked: Record<string, string>[] = [];
    const run = answering(listing({}), asked);
    for (const home of ["\\\\nas\\share\\tv", "//nas/share/tv", "\\\\?\\UNC\\nas\\share"]) {
      const problem = openPrivateHome(home, { platform: "win32", run });
      expect(problem, home).toContain("is on a network drive");
      expect(privateHomeProblem(home, { platform: "win32", run }), home).toBe(problem);
    }
    expect(asked).toEqual([]);
  });

  it("says of a home that is itself a link to give the folder it leads to", () => {
    expect(check(listing({ kind: "link" }))).toMatch(/is a link, .* Give the folder itself/);
  });

  it("asks once in a process, and never off Windows", () => {
    const home = temp();
    const asked: Record<string, string>[] = [];
    const run = answering(listing({}), asked);
    expect(privateHomeProblem(home, { platform: "linux", run })).toBeUndefined();
    expect(asked).toEqual([]);
    privateHomeProblem(home, { platform: "win32", run });
    privateHomeProblem(home, { platform: "win32", run });
    expect(asked).toHaveLength(1);
  });

  it("sets the access of a folder it creates, and only checks one that was there", () => {
    const asked: Record<string, string>[] = [];
    const run = answering(listing({}), asked);
    const made = join(temp(), "new", "home");
    expect(openPrivateHome(made, { platform: "win32", run })).toBeUndefined();
    expect(existsSync(made)).toBe(true);
    openPrivateHome(temp(), { platform: "win32", run });
    expect(asked.map((env) => env.TASKVILLE_CHECK_SET)).toEqual(["1", "0"]);
    expect(asked[0]?.TASKVILLE_CHECK_DIR).toBe(made);
  });

  it("makes no folder off Windows", () => {
    const home = join(temp(), "home");
    expect(openPrivateHome(home, { platform: "linux" })).toBeUndefined();
    expect(existsSync(home)).toBe(false);
  });
});

// Without PowerShell (here: a Linux that is told it is Windows) nothing is assumed.
describe.runIf(process.platform !== "win32")("without the tool that checks", () => {
  it("makes no token and reads no config file", () => {
    const home = temp();
    writeFileSync(join(home, "config.json"), "{}", { mode: 0o600 });
    const sentence = "cannot check who may open";
    expect(() => ensureHome(home, "win32")).toThrow(sentence);
    expect(() => loadOrCreateToken(join(home, "token"), "win32")).toThrow(sentence);
    expect(() => loadConfig({ home, platform: "win32" })).toThrow(sentence);
    expect(existsSync(join(home, "token"))).toBe(false);
  });

  it("needs no check where there is no config file", () => {
    expect(loadConfig({ home: temp(), platform: "win32" }).config.port).toBe(4807);
  });
});

describe.runIf(process.platform === "win32")("on Windows itself", () => {
  const icacls = (...args: string[]) =>
    execFileSync(`${process.env.SystemRoot}\\System32\\icacls.exe`, args, { stdio: "pipe" });
  const READ = "(OI)(CI)R";

  it("makes a new folder private below one that everybody may open", () => {
    const shared = temp();
    icacls(shared, "/grant", `*${EVERYONE}:${READ}`);
    const home = join(shared, "home");
    expect(openPrivateHome(home)).toBeUndefined();
    ensureHome(home);
    // A later start, which only checks.
    expect(ensureHome(home).cliToken).not.toBe("");
  });

  it("refuses a folder that was there and that others may open", () => {
    const home = temp();
    icacls(home, "/grant", `*${EVERYONE}:${READ}`);
    expect(privateHomeProblem(home)).toContain(EVERYONE);
  });

  it("is closed again by the commands the refusal gives", () => {
    const home = temp();
    writeFileSync(join(home, "token"), "x");
    icacls(join(home, "token"), "/grant", `*${EVERYONE}:R`);
    const problem = privateHomeProblem(home) as string;
    expect(problem).toContain("\\token may be opened by another account");
    const commands = [...problem.matchAll(/icacls "[^"]+"((?: \/\S+| "[^"]+")+)/g)];
    expect(commands).toHaveLength(2);
    for (const [, rest = ""] of commands) {
      icacls(home, ...[...rest.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? ""));
    }
    const copy = temp();
    rmSync(copy, { recursive: true });
    execFileSync("cmd.exe", ["/c", "move", home, copy], { stdio: "pipe" });
    expect(privateHomeProblem(copy)).toBeUndefined();
  });

  it("refuses a file inside that others may open, and a link", () => {
    const home = join(temp(), "home");
    expect(openPrivateHome(home)).toBeUndefined();
    mkdirSync(join(home, "spool"));
    writeFileSync(join(home, "spool", "a.jsonl"), "x");
    const shared = `${home}-copy`;
    execFileSync("cmd.exe", ["/c", "move", home, shared], { stdio: "pipe" });
    icacls(join(shared, "spool", "a.jsonl"), "/grant", "*S-1-5-32-545:R");
    expect(privateHomeProblem(shared)).toContain("\\spool\\a.jsonl may be opened");

    const linked = join(temp(), "home");
    expect(openPrivateHome(linked)).toBeUndefined();
    symlinkSync(temp(), join(linked, "logs"), "junction");
    const moved = `${linked}-copy`;
    execFileSync("cmd.exe", ["/c", "move", linked, moved], { stdio: "pipe" });
    expect(privateHomeProblem(moved)).toContain("\\logs is a link");
  });

  it("refuses a home given as a junction, even to a private folder", () => {
    const real = join(temp(), "home");
    expect(openPrivateHome(real)).toBeUndefined();
    const junction = join(temp(), "junction");
    symlinkSync(real, junction, "junction");
    expect(privateHomeProblem(junction)).toMatch(/is a link, .* Give the folder itself/);
    expect(openPrivateHome(junction)).toMatch(/is a link, .* Give the folder itself/);
  });

  it("checks a long path with letters and signs a command line would trip over", () => {
    const home = join(temp(), "Jos\u00e9 & 'co' $x %y%", "a".repeat(120), "b".repeat(120));
    expect(openPrivateHome(home)).toBeUndefined();
    ensureHome(home);
  });

  it("does not start when PowerShell is not where Windows keeps it", () => {
    const root = process.env.SystemRoot;
    process.env.SystemRoot = temp();
    try {
      expect(privateHomeProblem(temp())).toContain("cannot check who may open");
    } finally {
      process.env.SystemRoot = root;
    }
  });
});
