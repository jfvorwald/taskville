import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadOrCreateToken } from "../../src/auth/token-file.ts";
import { loadConfig } from "../../src/config/config.ts";
import { ensureHome, resolveHome } from "../../src/config/home.ts";
import {
  enterHome,
  openPrivateHome,
  presentHomeProblem,
  privateHomeProblem,
  type RunPowerShell,
  untrustedWay,
  wayProblem,
} from "../../src/config/private-files.ts";

// M13.02, decision #710 (D2): on Windows only this account, the system and administrators may
// open the Taskville folder and what is in it. The platform and PowerShell are passed in, so the
// rule is tested everywhere; the last group asks Windows itself.

// Which paths were looked up or opened, by the code under test and by the tests.
const seen = vi.hoisted(() => ({ looked: [] as string[], opened: [] as string[] }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const noted = <F extends (...args: never[]) => unknown>(to: string[], call: F) =>
    ((...args: Parameters<F>) => {
      to.push(String(args[0]));
      return call(...args);
    }) as F;
  return {
    ...fs,
    existsSync: noted(seen.looked, fs.existsSync),
    lstatSync: noted(seen.looked, fs.lstatSync),
    statSync: noted(seen.looked, fs.statSync),
    openSync: noted(seen.opened, fs.openSync),
  };
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** What the door says of a way that leads off this computer. */
const away = { problem: expect.stringContaining("is on a network drive") };
const temp = () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "tv-private-"));
  dirs.push(dir);
  return dir;
};

const ME = "S-1-5-21-1-2-3-1001";
const SYSTEM = "S-1-5-18";
const ADMINS = "S-1-5-32-544";
const OTHER = "S-1-5-21-1-2-3-1002";
const EVERYONE = "S-1-1-0";

const INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
const FULL = 0x1f01ff;

/** An access entry as PowerShell reports it: a plain allow, a plain deny or another kind. */
const entry = (sid: string, mask = FULL, flags = 3, type: "A" | "D" | "X" = "A") =>
  `${type};${mask};${flags};${sid}`;

interface Item {
  path?: string;
  /** Left out, the home itself is a folder and what is in it a file. */
  kind?: "folder" | "file" | "link";
  owner?: string;
  allowed?: string[];
  entries?: string;
}
const item = ({
  path = "",
  kind = path === "" ? "folder" : "file",
  owner = ME,
  allowed,
  entries,
}: Item) =>
  `item\t${kind}\t${owner}\t${entries ?? (allowed ?? [ME, SYSTEM, ADMINS]).map((sid) => entry(sid)).join(",")}\t${path}`;

interface Above {
  link?: boolean;
  owner?: string;
  entries?: string;
}
interface Shape {
  type?: string;
  format?: string;
  /** What a folder above the home holds, by its path; ours alone when not said. */
  above?: (path: string) => Above;
}
type Answer = (env: Record<string, string>) => string | undefined;

/** A report as PowerShell writes it, for the folders above that were asked about. */
const report =
  (items: Item[], { type = "Fixed", format = "NTFS", above }: Shape = {}): Answer =>
  (env) => {
    const asked = (env.TASKVILLE_CHECK_ABOVE ?? "").split("\n").filter(Boolean);
    const lines = /^(NTFS|ReFS)$/.test(format) && type !== "Network" ? asked : [];
    const up = lines.map((path) => {
      const { link = false, owner = SYSTEM, entries = entry(ME) } = above?.(path) ?? {};
      return `above\t${link ? "link" : "plain"}\t${owner}\t${entries}\t${path}`;
    });
    const rest = [...up, ...items.map(item)];
    return [`me\t${ME}`, `volume\t${type}\t${format}`, ...rest, `end\t${rest.length}`, ""].join(
      "\r\n",
    );
  };
const listing = (...items: Item[]) => report(items);
const onDrive = (type: string, format: string, ...items: Item[]) => report(items, { type, format });
const answering = (answer: Answer | undefined, asked: Record<string, string>[] = []) => {
  const run: RunPowerShell = (_script, env) => {
    asked.push(env);
    return answer?.(env);
  };
  return run;
};
const check = (answer: Answer | undefined) =>
  privateHomeProblem(temp(), { platform: "win32", run: answering(answer) });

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
    const home = temp();
    const whole = listing({}, { path: "\\token" });
    const changed: [string, (text: string) => string | undefined][] = [
      ["no answer", () => undefined],
      ["nothing", () => ""],
      ["cut off", (t) => t.slice(0, t.indexOf("end"))],
      ["miscounted", (t) => t.replace(/end\t(\d+)/, (_m, n) => `end\t${Number(n) + 1}`)],
      ["no me", (t) => t.replace(`me\t${ME}`, "me\t")],
      ["no volume", (t) => t.replace("volume\tFixed\tNTFS\r\n", "")],
      ["another kind", (t) => t.replace("item\tfolder", "item\tother")],
      ["a folder above of another kind", (t) => t.replace("above\tplain", "above\tother")],
      ["trailing", (t) => `${t}trailing`],
      [
        "a folder above left out",
        (t) =>
          t.replace(/above[^\n]*\n/, "").replace(/end\t(\d+)/, (_m, n) => `end\t${Number(n) - 1}`),
      ],
      ["an entry of no form", (t) => t.replace(entry(ME), "A;x;3;ME")],
    ];
    for (const [what, change] of changed) {
      const run: RunPowerShell = (_script, env) => change(whole(env) as string);
      const problem = privateHomeProblem(join(home, what), { platform: "win32", run });
      expect(problem, what).toContain("cannot check who may open");
    }
    for (const answer of [listing(), listing({ path: "\\token" })]) {
      expect(check(answer)).toContain("cannot check who may open");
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

  it("refuses a file where the folder itself is to be", () => {
    expect(check(listing({ kind: "file" }))).toContain("is not a folder");
  });

  it("says of a home that is itself a link to give the folder it leads to", () => {
    expect(check(listing({ kind: "link" }))).toMatch(/is a link, .* Give the folder itself/);
  });

  it("refuses an entry that is not a plain allow or deny, whoever it names", () => {
    for (const sid of [EVERYONE, ME]) {
      const entries = [entry(ME), entry(sid, 0x1200a9, 3, "X")].join(",");
      expect(check(listing({ entries })), sid).toContain("an access entry Taskville does not read");
    }
    expect(check(listing({ entries: "none" }))).toContain(EVERYONE);
    const denied = [entry(ME), entry(EVERYONE, FULL, 3, "D")].join(",");
    expect(check(listing({ entries: denied }))).toBeUndefined();
  });

  it("says to move a folder away, and gives no command that would open the tokens", () => {
    for (const items of [[{}, { path: "\\token", allowed: [ME, OTHER] }], [{ owner: OTHER }]]) {
      const problem = check(listing(...items));
      // The hooks run what lies at the old place, so they go first.
      expect(problem).toMatch(/Uninstall the hooks first .*, then move .* away;/);
      expect(problem).not.toContain("icacls");
    }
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

  it("has a missing folder made with its access list, after the folders above are judged", () => {
    const asked: Record<string, string>[] = [];
    const run = answering(listing({}), asked);
    const there = temp();
    const made = join(there, "new", "home");

    expect(openPrivateHome(made, { platform: "win32", run })).toBeUndefined();
    openPrivateHome(temp(), { platform: "win32", run });

    expect(asked.map((env) => env.TASKVILLE_CHECK_SET)).toEqual(["0", "1", "0"]);
    expect(asked[0]?.TASKVILLE_CHECK_ABOVE?.split("\n")[0]).toBe(there);
    expect(asked[1]?.TASKVILLE_CHECK_DIR).toBe(made);
    // The folder it makes on the way is judged once it is there.
    expect(asked[1]?.TASKVILLE_CHECK_ABOVE?.split("\n")[0]).toBe(join(there, "new"));
    // PowerShell makes it, with its list, in one step: nothing is made here before.
    expect(existsSync(join(there, "new"))).toBe(false);
  });

  it("asks again when told to, and writes no token into a folder that changed meanwhile", () => {
    const home = temp();
    let answer = listing({});
    const run: RunPowerShell = (_script, env) => answer(env);
    expect(privateHomeProblem(home, { platform: "win32", run })).toBeUndefined();

    answer = listing({ allowed: [ME, EVERYONE] });

    expect(privateHomeProblem(home, { platform: "win32", run })).toBeUndefined();
    expect(() => ensureHome(home, "win32", run)).toThrow(EVERYONE);
    expect(existsSync(join(home, "token"))).toBe(false);
  });

  it("makes no folder off Windows", () => {
    const home = join(temp(), "home");
    expect(openPrivateHome(home, { platform: "linux" })).toBeUndefined();
    expect(existsSync(home)).toBe(false);
  });
});

describe("the folders above the home, on Windows", () => {
  const DELETE = 0x10000;
  const DELETE_CHILD = 0x40;
  const WRITE_DAC = 0x40000;
  const WRITE_OWNER = 0x80000;
  const GENERIC_ALL = 0x10000000;
  const GENERIC_WRITE = 0x40000000;

  /** Asks about a home whose parent holds `held`, the rest being ours. */
  const below = (held: Above, at: (home: string) => string = dirname) => {
    const home = join(temp(), "home");
    mkdirSync(home);
    const run = answering(report([{}], { above: (path) => (path === at(home) ? held : {}) }));
    return { home, problem: privateHomeProblem(home, { platform: "win32", run }) };
  };

  it.each<[string, Above]>([
    ["delete what is below", { entries: entry(OTHER, DELETE_CHILD) }],
    ["delete the folder", { entries: entry(OTHER, DELETE, 0) }],
    ["change the list", { entries: entry(OTHER, WRITE_DAC) }],
    ["take it over", { entries: entry(OTHER, WRITE_OWNER) }],
    ["do everything", { entries: entry(EVERYONE, GENERIC_ALL) }],
    ["an entry of another kind", { entries: entry(EVERYONE, DELETE_CHILD, 3, "X") }],
    ["no list", { entries: "none" }],
    ["own it", { owner: OTHER }],
    ["have left a link or a mounted drive", { link: true }],
  ])("refuses one where somebody else may %s", (_what, held) => {
    const { home, problem } = below(held);

    expect(problem).toContain(`does not start: ${dirname(home)} `);
    expect(problem).toContain("your own user profile");
    // A folder there can be made again by anybody, once it was moved away.
    expect(problem).not.toContain("below the drive");
  });

  it.each<[string, Above]>([
    ["create folders there", { entries: entry("S-1-5-11", 0x4, 0) }],
    ["write by the generic right", { entries: entry(EVERYONE, GENERIC_WRITE) }],
  ])(
    "refuses a folder holding the home where somebody may %s, and passes one higher up",
    (_what, held) => {
      const { home, problem } = below(held);
      expect(problem).toContain(`does not start: ${dirname(home)} lets another account`);
      expect(problem).toContain("add folders");
      expect(problem).toContain("your own user profile");

      expect(below(held, (at) => dirname(dirname(at))).problem).toBeUndefined();
    },
  );

  it("makes no home where the folder that would hold it lets somebody add folders", () => {
    const asked: Record<string, string>[] = [];
    const there = temp();
    const held = { entries: entry(OTHER, 0x4, 0) };
    const run = answering(report([{}], { above: (path) => (path === there ? held : {}) }), asked);

    expect(openPrivateHome(join(there, "home"), { platform: "win32", run })).toContain(
      "add folders",
    );
    expect(asked.map((env) => env.TASKVILLE_CHECK_SET)).toEqual(["0"]);
    // Where Taskville makes the folder between, with its list, the one above may be added to.
    expect(openPrivateHome(join(there, "new", "home"), { platform: "win32", run })).toBeUndefined();
  });

  it.each<[string, Above]>([
    ["add files there", { entries: entry("S-1-5-11", 0x2, 0) }],
    ["inherit everything, only", { entries: entry(EVERYONE, GENERIC_ALL, 0x0b) }],
    ["be denied everything", { entries: entry(EVERYONE, FULL, 3, "D") }],
    ["be the installer that owns it", { owner: INSTALLER, entries: entry(INSTALLER) }],
    [
      "be its owner or its creator, by those names",
      { entries: `${entry("S-1-3-4")},${entry("S-1-3-0")}` },
    ],
  ])("passes one where somebody may %s", (_what, held) => {
    expect(below(held).problem).toBeUndefined();
  });

  it("lets the root of a drive be deletable, which it is not", () => {
    const root = () => parse(tmpdir()).root;
    expect(below({ entries: entry(EVERYONE, DELETE, 0) }, root).problem).toBeUndefined();
    expect(below({ entries: entry(EVERYONE, DELETE_CHILD, 0) }, root).problem).toContain(EVERYONE);
  });

  it("makes nothing below a folder that somebody else could swap", () => {
    const asked: Record<string, string>[] = [];
    const there = temp();
    const held = { entries: entry(OTHER, DELETE_CHILD) };
    const run = answering(report([], { above: (path) => (path === there ? held : {}) }), asked);

    const problem = openPrivateHome(join(there, "new"), { platform: "win32", run });

    expect(problem).toContain(OTHER);
    expect(asked.map((env) => env.TASKVILLE_CHECK_SET)).toEqual(["0"]);
  });
});

describe.runIf(process.platform !== "win32")("a link above the home, on Windows", () => {
  const linked = () => {
    const real = temp();
    const link = join(temp(), "link");
    symlinkSync(real, link);
    return { real, link };
  };

  it("is followed first, and the real folder is judged and used", () => {
    const { real, link } = linked();
    const asked: Record<string, string>[] = [];
    const run = answering(listing({}), asked);
    mkdirSync(join(real, "home"));

    expect(privateHomeProblem(join(link, "home"), { platform: "win32", run })).toBeUndefined();

    expect(asked[0]?.TASKVILLE_CHECK_DIR).toBe(join(real, "home"));
    expect(resolveHome({ flag: join(link, "home"), env: {}, platform: "win32" })).toBe(
      join(real, "home"),
    );
    expect(resolveHome({ flag: join(link, "home"), env: {}, platform: "linux" })).toBe(
      join(link, "home"),
    );
  });

  /** `held/link` leads to `real`; `bad` says what a folder or link on the way holds. */
  const through = (bad: (at: { held: string; link: string; real: string }) => [string, Above]) => {
    const real = temp();
    const held = join(temp(), "held");
    mkdirSync(held);
    const link = join(held, "link");
    symlinkSync(real, link);
    mkdirSync(join(real, "home"));
    const [at, what] = bad({ held, link, real });
    const run = answering(report([{}], { above: (path) => (path === at ? what : {}) }));
    return { held, link, real, run, home: join(link, "home") };
  };
  const windows = (run: RunPowerShell) => ({ platform: "win32", run });

  it("judges the folders of the path as given, too", () => {
    const { held, run, home } = through((at) => [at.held, { entries: entry(OTHER, 0x40) }]);

    expect(privateHomeProblem(home, windows(run))).toContain(`does not start: ${held} lets`);
    // And through the real folder, which is all that a command holds after resolving.
    const used = resolveHome({ flag: home, env: {}, platform: "win32" });
    expect(privateHomeProblem(used, windows(run))).toContain(`does not start: ${held} lets`);
    expect(untrustedWay(used, windows(run))).toContain(held);
  });

  it("refuses a link of the path that another account may point elsewhere", () => {
    // Write attributes alone is enough to give a junction another target.
    for (const mask of [0x2, 0x100, 0x40000000]) {
      const { link, run, home } = through((at) => [
        at.link,
        { link: true, entries: entry(OTHER, mask, 0) },
      ]);
      const problem = privateHomeProblem(home, windows(run));
      expect(problem, `${mask}`).toContain(`does not start: ${link} is a link that another`);
      expect(problem, `${mask}`).toContain(OTHER);
    }
    const owned = through((at) => [at.link, { link: true, owner: OTHER }]);
    expect(privateHomeProblem(owned.home, windows(owned.run))).toContain(owned.link);
  });

  it("uses a link of the path that only trusted accounts may change", () => {
    const { run, home } = through((at) => [at.link, { link: true }]);
    expect(privateHomeProblem(home, windows(run))).toBeUndefined();
    expect(untrustedWay(home, windows(run))).toBeUndefined();
  });

  it("judges every link of a chain", () => {
    const real = temp();
    const second = join(temp(), "second");
    symlinkSync(real, second);
    const first = join(temp(), "first");
    symlinkSync(second, first);
    mkdirSync(join(real, "home"));
    const bad = { entries: entry(OTHER, 0x40) };
    const run = answering(report([{}], { above: (path) => (path === dirname(second) ? bad : {}) }));

    expect(privateHomeProblem(join(first, "home"), windows(run))).toContain(dirname(second));
  });

  it("is judged also where nothing is at the end of it", () => {
    const { held, real, run, home } = through((at) => [at.held, { owner: OTHER }]);
    // As a link that was pointed at an empty place after sharing began.
    rmSync(join(real, "home"), { recursive: true });

    expect(presentHomeProblem(home, windows(run))).toContain(held);
    expect(untrustedWay(home, windows(run))).toContain(held);
  });

  it("is not the way that fails where only the folder holds what it must not", () => {
    const home = temp();
    const run = answering(listing({ allowed: [ME, EVERYONE] }));
    expect(privateHomeProblem(home, windows(run))).toContain(EVERYONE);
    expect(untrustedWay(home, windows(run))).toBeUndefined();
  });

  it("that leads to a share is refused before anything is asked or made", () => {
    const asked: Record<string, string>[] = [];
    const run = answering(listing({}), asked);
    const realpath = () => "\\\\nas\\share";

    const problem = openPrivateHome(join(temp(), "home"), { platform: "win32", run, realpath });

    expect(problem).toContain("is on a network drive");
    expect(asked).toEqual([]);
  });

  it("that names a share is turned away, and nothing beyond the link is looked up", () => {
    const dir = temp();
    const link = join(dir, "link");
    symlinkSync("//nas/share", link);
    // The second is the same place: Windows takes `..` out of a path before it follows a link.
    for (const home of [join(link, "home"), `${dir}/missing/../link/home`]) {
      seen.looked.length = 0;
      expect(enterHome(home, { platform: "win32" }), home).toEqual(away);
      expect(() => resolveHome({ flag: home, env: {}, platform: "win32" })).toThrow(
        "is on a network drive",
      );
      expect(
        seen.looked.filter((path) => path.startsWith(`${link}/`)),
        home,
      ).toEqual([]);
    }
  });

  it("whose target is gone is refused", () => {
    const { real, link } = linked();
    rmSync(real, { recursive: true });
    const run = answering(listing({}));

    for (const open of [openPrivateHome, privateHomeProblem]) {
      expect(open(join(link, "home"), { platform: "win32", run })).toContain("leads nowhere");
    }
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

  it("needs no check where there is no config file, and opens nothing", () => {
    const home = temp();
    seen.opened.length = 0;
    expect(loadConfig({ home, platform: "win32" }).config.port).toBe(4807);
    expect(seen.opened).toEqual([]);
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

  it("gives every folder it makes on the way the same list", () => {
    const shared = temp();
    icacls(shared, "/grant", `*${EVERYONE}:${READ}`);
    expect(openPrivateHome(join(shared, "new", "deeper", "home"))).toBeUndefined();
    for (const made of [join(shared, "new"), join(shared, "new", "deeper")]) {
      expect(privateHomeProblem(made), made).toBeUndefined();
    }
  });

  it("refuses a home below a folder where others may delete or rename, and not where they may add", () => {
    for (const right of ["(DC)", "(OI)(CI)M", "(WDAC)", "(WO)"]) {
      const shared = temp();
      icacls(shared, "/grant", `*${EVERYONE}:${right}`);
      const problem = openPrivateHome(join(shared, "home"));
      expect(problem, right).toContain(`does not start: ${shared} `);
      expect(problem, right).toContain(EVERYONE);
      expect(existsSync(join(shared, "home")), right).toBe(false);
    }
    // Adding folders: not to the folder that holds the home, and fine further up.
    const shared = temp();
    icacls(shared, "/grant", `*${EVERYONE}:(AD)`);
    expect(openPrivateHome(join(shared, "home"))).toContain(`does not start: ${shared} lets`);
    expect(existsSync(join(shared, "home"))).toBe(false);
    mkdirSync(join(shared, "between"));
    icacls(join(shared, "between"), "/inheritance:r", "/grant:r", `*${SYSTEM}:(OI)(CI)F`);
    icacls(join(shared, "between"), "/grant", `${process.env.USERNAME}:(OI)(CI)F`);
    expect(openPrivateHome(join(shared, "between", "home"))).toBeUndefined();
  });

  it("refuses a junction on the way that others may point elsewhere", () => {
    const real = temp();
    const held = temp();
    const junction = join(held, "junction");
    symlinkSync(real, junction, "junction");
    expect(openPrivateHome(join(junction, "home"))).toBeUndefined();

    icacls(junction, "/L", "/grant", `*${EVERYONE}:(WA)`);

    const problem = privateHomeProblem(join(junction, "home"), { fresh: true });
    expect(problem).toContain(`does not start: ${junction} is a link that another account`);
  });

  it("refuses an object entry, which Windows honours", () => {
    const home = join(temp(), "home");
    expect(openPrivateHome(home)).toBeUndefined();
    const copy = `${home}-copy`;
    execFileSync("cmd.exe", ["/c", "move", home, copy], { stdio: "pipe" });
    // SDDL and PowerShell's setters turn `OA` without an object into a plain entry, so the entry
    // is built as it is and set with the Win32 call.
    const script = `
      $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      $sd = [Security.AccessControl.RawSecurityDescriptor]::new("D:P(A;OICI;FA;;;$me)")
      $everyone = [Security.Principal.SecurityIdentifier]::new('S-1-1-0')
      $acl = [Security.AccessControl.RawAcl]::new(4, 2)
      $acl.InsertAce(0, $sd.DiscretionaryAcl[0])
      $acl.InsertAce(1, [Security.AccessControl.ObjectAce]::new(3, 0, 0x1200a9, $everyone, 0, [guid]::Empty, [guid]::Empty, $false, $null))
      $sd.DiscretionaryAcl = $acl
      $bytes = [byte[]]::new($sd.BinaryLength); $sd.GetBinaryForm($bytes, 0)
      Add-Type -Namespace Tv -Name Sec -MemberDefinition '[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool SetFileSecurity(string name, int what, byte[] descriptor);'
      if (-not [Tv.Sec]::SetFileSecurity($env:TV_DIR, 4, $bytes)) { exit 1 }
    `;
    execFileSync(
      `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      ["-NoProfile", "-NonInteractive", "-Command", "-"],
      { input: script, env: { ...process.env, TV_DIR: copy }, stdio: ["pipe", "pipe", "pipe"] },
    );

    expect(privateHomeProblem(copy)).toContain("an access entry Taskville does not read");
  });

  it("sees a junction above that was not followed, and makes nothing", () => {
    const real = temp();
    const junction = join(temp(), "junction");
    symlinkSync(real, junction, "junction");

    // As a folder that turned into one after its path was resolved.
    const problem = openPrivateHome(join(junction, "home"), { realpath: (path) => path });

    expect(problem).toContain(`does not start: ${junction} is a link`);
    expect(existsSync(join(real, "home"))).toBe(false);
  });

  it("refuses a plain file as the home", () => {
    const home = join(temp(), "home");
    writeFileSync(home, "x");
    expect(privateHomeProblem(home)).toContain("is not a folder");
  });

  it("judges and uses the real folder behind a junction above the home", () => {
    const real = temp();
    const junction = join(temp(), "junction");
    symlinkSync(real, junction, "junction");

    expect(openPrivateHome(join(junction, "home"))).toBeUndefined();

    expect(resolveHome({ flag: join(junction, "home"), env: {} })).toBe(
      join(realpathSync.native(real), "home"),
    );
    rmSync(real, { recursive: true, force: true });
    expect(privateHomeProblem(join(junction, "gone"))).toContain("leads nowhere");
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

describe("a home on a share", () => {
  it.each(["\\\\server\\share\\tv", "//server/share/tv", "\\\\?\\UNC\\server\\share\\tv"])(
    "is told by its text: %s",
    (home) => {
      expect(enterHome(home, { platform: "win32" })).toEqual(away);
      expect(enterHome(home, { platform: "linux" })).toEqual({ home });
      expect(() => ensureHome(home, "win32")).toThrow("is on a network drive");
    },
  );

  it("is not a folder of this computer", () => {
    const home = temp();
    expect(enterHome(home, { platform: "win32" })).toEqual({ home });
  });

  it("is a mapped drive, which is told without looking anything up there", () => {
    seen.looked.length = 0;
    expect(wayProblem("Z:\\team\\tv", () => "Network")).toContain("is on a network drive");
    for (const kind of [undefined, "NoRootDirectory", "Unknown"]) {
      expect(
        wayProblem("Z:\\team\\tv", () => kind),
        kind,
      ).toContain("cannot check which drives");
    }
    expect(seen.looked).toEqual([]);
  });

  it("is not the drive Windows runs from, which nothing is asked about", () => {
    const root = process.env.SystemRoot;
    process.env.SystemRoot = "C:\\Windows";
    try {
      expect(wayProblem("c:\\tv", () => "Network")).toBeUndefined();
      // By its long name too.
      expect(wayProblem("\\\\?\\C:\\tv", () => "Network")).toBeUndefined();
    } finally {
      if (root === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = root;
    }
  });

  // Needs the right to make a symlink, which a build machine has.
  it.runIf(process.platform === "win32")(
    "is told through a link, however the path is written, and not looked up",
    () => {
      const dir = temp();
      const link = join(dir, "link");
      symlinkSync("\\\\127.0.0.1\\tv-nowhere", link, "dir");
      for (const home of [join(link, "home"), `${link.replaceAll("\\", "/")}/home`]) {
        seen.looked.length = 0;
        expect(enterHome(home), home).toEqual(away);
        const beyond = seen.looked.filter((path) => /[\\/]link[\\/]home/.test(path));
        expect(beyond, home).toEqual([]);
      }
    },
  );
});
