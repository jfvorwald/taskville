// What the run that publishes the desktop app does (.github/workflows/desktop-release.yml).
// Nothing here talks to GitHub: `gh` is a function of this file.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { command, type Run, SYSTEMS } from "../../scripts/release/release.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const REPO = "someone/something";
const NAMES = {
  "linux-x64": "Taskville-0.1.0-linux-x64.tar.gz",
  "darwin-arm64": "Taskville-0.1.0-darwin-arm64.zip",
  "darwin-x64": "Taskville-0.1.0-darwin-x64.zip",
  "win32-x64": "Taskville-0.1.0-win32-x64.zip",
} as const;

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");

let scratch: string;
let root: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "tv-release-test-"));
  root = join(scratch, "checkout");
  mkdirSync(join(root, "apps/desktop"), { recursive: true });
  writeFileSync(join(root, "apps/desktop/package.json"), JSON.stringify({ version: "0.1.0" }));
  mkdirSync(join(root, "apps/cli"));
  writeFileSync(join(root, "apps/cli/package.json"), JSON.stringify({ version: "0.1.0" }));
  mkdirSync(join(root, "docs/releases"), { recursive: true });
  writeFileSync(join(root, "docs/releases/desktop-0.1.0.md"), "The text.\n");
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** The values a step left for the next ones, as `$GITHUB_OUTPUT` holds them. */
const outputs = (file: string) =>
  Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );

const never: Run = () => {
  throw new Error("gh must not run here");
};

describe("the steps of a build job", () => {
  let home: string;
  let env: Record<string, string>;
  let said: string[];

  beforeEach(() => {
    home = join(scratch, "home");
    mkdirSync(home);
    said = [];
    env = {
      VERSION: "0.1.0",
      SYSTEM: "linux-x64",
      GITHUB_SHA: COMMIT,
      GITHUB_OUTPUT: join(scratch, "output"),
      GITHUB_STEP_SUMMARY: join(scratch, "summary"),
    };
  });

  const step = (name: string, more: Record<string, string> = {}, system = "linux-x64") => {
    writeFileSync(env.GITHUB_OUTPUT as string, "");
    command(name, {
      env: { ...env, ...more },
      root,
      home,
      system,
      gh: never,
      say: (line) => said.push(line),
    });
    return outputs(env.GITHUB_OUTPUT as string);
  };

  /** What `pnpm desktop:build` leaves: an archive and a manifest. */
  const built = (manifest: Record<string, unknown> = {}, content = "the archive") => {
    const out = join(home, "taskville-release");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "Taskville-linux-x64.tar.gz"), content);
    writeFileSync(
      join(out, "Taskville-linux-x64.manifest.json"),
      JSON.stringify({ version: "0.1.0", commit: COMMIT, ...manifest }),
    );
    return out;
  };

  it("names a folder in one's own for the build", () => {
    const out = join(home, "taskville-release");
    expect(step("prepare")).toEqual({ out, folder: join(out, "Taskville-linux-x64") });
    expect(existsSync(out)).toBe(true);
  });

  // The build takes its version from the command line's package: the two go together.
  it("stops before a build that would carry another version than the one published", () => {
    writeFileSync(join(root, "apps/cli/package.json"), JSON.stringify({ version: "0.0.9" }));
    expect(() => step("prepare")).toThrow(/apps\/cli\/package\.json says 0\.0\.9/);
    expect(existsSync(join(home, "taskville-release"))).toBe(false);
  });

  it("builds any branch, but stops before a build that would be published from another than main", () => {
    const branch = { GITHUB_REF: "refs/heads/some-branch" };
    expect(() => step("prepare", { ...branch, PUBLISH: "true" })).toThrow(/only main is published/);
    expect(existsSync(join(home, "taskville-release"))).toBe(false);
    step("prepare", { ...branch, PUBLISH: "false" });
    step("prepare", { GITHUB_REF: "refs/heads/main", PUBLISH: "true" });
  });

  it("stops before a build where the version asked for is not the app's", () => {
    expect(() => step("prepare", { VERSION: "0.2.0" })).toThrow(/0\.2\.0.*0\.1\.0/);
    expect(() => step("prepare", { VERSION: "" })).toThrow(/0\.1\.0/);
    expect(() => step("prepare", { VERSION: "v0.1.0" })).toThrow(/0\.1\.0/);
    expect(existsSync(join(home, "taskville-release"))).toBe(false);
  });

  it("stops where the runner is not the system that the job is for", () => {
    expect(() => step("prepare", { SYSTEM: "darwin-x64" }, "darwin-arm64")).toThrow(
      /darwin-arm64.*darwin-x64/,
    );
  });

  it("takes the checksum of the archive that was built, and says its size", () => {
    built();
    expect(step("checksum")).toEqual({ sha256: sha256("the archive") });
    expect(said.join("\n")).toContain("Taskville-linux-x64.tar.gz");
    expect(said.join("\n")).toContain(sha256("the archive"));
  });

  it.each([
    [{ version: "0.0.9" }, /version 0\.0\.9/],
    [{ commit: "f".repeat(40) }, /commit/],
    [{ dirty: true }, /not committed/],
  ])("refuses a build that says %j", (manifest, why) => {
    built(manifest);
    expect(() => step("checksum")).toThrow(why);
  });

  it("copies the proven bytes under the published name, and prints them", () => {
    const out = built();
    const given = step("stage", { SHA256: sha256("the archive") });
    const file = join(out, "publish", NAMES["linux-x64"]);
    expect(given).toEqual({ sha256_linux_x64: sha256("the archive"), file });
    expect(readFileSync(file, "utf8")).toBe("the archive");
    expect(readdirSync(join(out, "publish"))).toEqual([NAMES["linux-x64"]]);
    const summary = readFileSync(env.GITHUB_STEP_SUMMARY as string, "utf8");
    for (const text of [said.join("\n"), summary]) {
      expect(text).toContain(NAMES["linux-x64"]);
      expect(text).toContain("11 bytes");
      expect(text).toContain(sha256("the archive"));
    }
  });

  it("refuses an archive that changed while it was proved", () => {
    const out = built({}, "other bytes");
    expect(() => step("stage", { SHA256: sha256("the archive") })).toThrow(/changed/);
    expect(existsSync(join(out, "publish"))).toBe(false);
  });

  it("refuses to stage without the checksum from before the proof", () => {
    built();
    expect(() => step("stage")).toThrow(/SHA256/);
  });
});

describe("the job that publishes", () => {
  let dir: string;
  let calls: string[][];
  let tags: string;
  let releases: string;
  let env: Record<string, string>;

  beforeEach(() => {
    dir = join(scratch, "in");
    mkdirSync(dir);
    for (const name of Object.values(NAMES)) writeFileSync(join(dir, name), `bytes of ${name}`);
    calls = [];
    tags = "";
    releases = "";
    env = {
      VERSION: "0.1.0",
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: COMMIT,
      GITHUB_REPOSITORY: REPO,
    };
    for (const [system, name] of Object.entries(NAMES)) {
      env[`SHA256_${system.toUpperCase().replace("-", "_")}`] = sha256(`bytes of ${name}`);
    }
  });

  const gh: Run = (args) => {
    calls.push(args);
    if (args[0] !== "api") return "";
    return args.some((arg) => arg.includes("matching-refs")) ? tags : releases;
  };
  const publish = (more: Record<string, string> = {}, run: Run = gh) =>
    command("publish", {
      env: { ...env, ...more },
      args: [dir],
      root,
      home: scratch,
      system: "linux-x64",
      gh: run,
      say: () => {},
    });
  const created = () => calls.filter((args) => args[1] === "create");

  const looks = [
    ["api", "--paginate", `repos/${REPO}/git/matching-refs/tags/desktop-v0.1.0`, "--jq", ".[].ref"],
    ["api", "--paginate", `repos/${REPO}/releases`, "--jq", ".[].tag_name"],
  ];

  it("has the four systems and no other", () => {
    expect(SYSTEMS).toEqual(Object.keys(NAMES));
  });

  it("looks for the tag and the release, then makes a pre-release on the built commit", () => {
    publish();
    expect(calls).toEqual([
      ...looks,
      [
        "release",
        "create",
        "desktop-v0.1.0",
        ...Object.values(NAMES).map((name) => join(dir, name)),
        join(dir, "SHA256SUMS"),
        "--repo",
        REPO,
        "--prerelease",
        "--target",
        COMMIT,
        "--title",
        "Taskville desktop 0.1.0 (unsigned test build)",
        "--notes-file",
        join(root, "docs/releases/desktop-0.1.0.md"),
      ],
    ]);
    expect(readFileSync(join(dir, "SHA256SUMS"), "utf8")).toBe(
      Object.values(NAMES)
        .map((name) => `${sha256(`bytes of ${name}`)}  ${name}\n`)
        .join(""),
    );
  });

  it("makes a tag that the other release workflow does not answer to", () => {
    publish();
    expect(created()[0]?.[2]).not.toMatch(/^v/);
  });

  it("refuses where a file is missing", () => {
    rmSync(join(dir, NAMES["darwin-x64"]));
    expect(() => publish()).toThrow(/missing.*darwin-x64/);
    expect(calls).toEqual([]);
  });

  it.each(["SHA256SUMS", "Taskville-0.1.0-linux-arm64.tar.gz", ".hidden"])(
    "refuses where there is one file more: %s",
    (name) => {
      writeFileSync(join(dir, name), "more");
      expect(() => publish()).toThrow(/does not belong/);
      expect(calls).toEqual([]);
    },
  );

  it("refuses a folder under an expected name", () => {
    rmSync(join(dir, NAMES["win32-x64"]));
    mkdirSync(join(dir, NAMES["win32-x64"]));
    expect(() => publish()).toThrow(/not a plain file/);
    expect(calls).toEqual([]);
  });

  it("refuses a file that is not what its build job printed", () => {
    writeFileSync(join(dir, NAMES["darwin-arm64"]), "swapped");
    expect(() => publish()).toThrow(/darwin-arm64.*checksum/);
    expect(calls).toEqual([]);
  });

  it.each(["", "abc", "F".repeat(64)])(
    "refuses where a build job gave %j for a checksum",
    (sum) => {
      expect(() => publish({ SHA256_WIN32_X64: sum })).toThrow(/SHA256_WIN32_X64/);
      expect(calls).toEqual([]);
    },
  );

  it("refuses a tag that exists", () => {
    tags = "refs/tags/desktop-v0.1.0\n";
    expect(() => publish()).toThrow(/tag desktop-v0\.1\.0 exists/);
    expect(created()).toEqual([]);
  });

  it("does not take a longer tag for this one", () => {
    tags = "refs/tags/desktop-v0.1.0-rc1\n";
    releases = "desktop-v0.1.0-rc1\nv0.1.0\n";
    publish();
    expect(created()).toHaveLength(1);
  });

  it("refuses a release, or a draft, of that tag", () => {
    releases = "v1.0.0\ndesktop-v0.1.0\n";
    expect(() => publish()).toThrow(/release.*desktop-v0\.1\.0 exists/);
    expect(created()).toEqual([]);
  });

  it("refuses where GitHub cannot be asked", () => {
    const failing: Run = (args) => {
      calls.push(args);
      throw new Error("HTTP 502");
    };
    expect(() => publish({}, failing)).toThrow("HTTP 502");
    expect(created()).toEqual([]);
  });

  it("refuses another version than the app's", () => {
    expect(() => publish({ VERSION: "0.1.1" })).toThrow(/0\.1\.1.*0\.1\.0/);
    expect(calls).toEqual([]);
  });

  it("refuses a version without its text", () => {
    rmSync(join(root, "docs/releases/desktop-0.1.0.md"));
    expect(() => publish()).toThrow(/desktop-0\.1\.0\.md/);
    expect(calls).toEqual([]);
  });

  it.each(["refs/heads/some-branch", "refs/tags/main", ""])(
    "publishes from main only, not %j",
    (ref) => {
      expect(() => publish({ GITHUB_REF: ref })).toThrow(/only main is published/);
      expect(calls).toEqual([]);
    },
  );

  it.each([
    ["GITHUB_SHA", "main"],
    ["GITHUB_REPOSITORY", "--repo"],
  ])("refuses %s that is %j", (name, value) => {
    expect(() => publish({ [name]: value })).toThrow(name);
    expect(calls).toEqual([]);
  });
});

it("has a text for 0.1.0 that names the files and how to check them", () => {
  const text = readFileSync(
    new URL("../../../../docs/releases/desktop-0.1.0.md", import.meta.url),
    "utf8",
  );
  for (const name of [...Object.values(NAMES), "SHA256SUMS"]) expect(text).toContain(name);
  expect(text).not.toContain("\u2014");
});

it("needs nothing but Node: its job installs no dependency", () => {
  const folder = fileURLToPath(new URL("../../scripts/release/", import.meta.url));
  const files = readdirSync(folder);
  expect(files.sort()).toEqual(["main.ts", "release.ts"]);
  for (const file of files) {
    const text = readFileSync(join(folder, file), "utf8");
    const imported = [...text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*"([^"]+)"/g)].map((m) => m[1]);
    for (const name of imported) expect(name).toMatch(/^(node:|\.\/)/);
    expect(text).not.toMatch(/\brequire\s*\(/);
  }
});
