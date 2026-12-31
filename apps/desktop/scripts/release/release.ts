// The steps of .github/workflows/desktop-release.yml that are more than one command. A build job
// takes the checksum of its archive, has it proved, and stages those bytes under the name they are
// published under. The last job takes the four files only as their build jobs printed them.
// Nothing here but Node: the job that may write to the repository installs no dependency.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

/** The systems that are published for, as Node names them. */
export const SYSTEMS = ["linux-x64", "darwin-arm64", "darwin-x64", "win32-x64"] as const;

/** Runs `gh` with these arguments and returns what it printed. Throws where it fails. */
export type Run = (args: string[]) => string;

export interface Surroundings {
  env: Record<string, string | undefined>;
  args?: string[];
  /** The checkout. */
  root: string;
  home: string;
  /** This computer, as `<platform>-<arch>`. */
  system: string;
  gh: Run;
  say: (line: string) => void;
}

const SHA256 = /^[0-9a-f]{64}$/;

const extension = (system: string) => (system.startsWith("linux-") ? ".tar.gz" : ".zip");
/** As `pnpm desktop:build` names the archive. */
const builtName = (system: string) => `Taskville-${system}${extension(system)}`;
const publishedName = (version: string, system: string) =>
  `Taskville-${version}-${system}${extension(system)}`;

const hashOf = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

function need(env: Surroundings["env"], name: string, shape = /./): string {
  const value = env[name] ?? "";
  if (!shape.test(value)) throw new Error(`${name} is ${JSON.stringify(value)}`);
  return value;
}

/** The version that was asked for, only where it is the app's own. */
function versionOf({ env, root }: Surroundings): string {
  const file = join(root, "apps/desktop/package.json");
  const { version } = JSON.parse(readFileSync(file, "utf8")) as { version: string };
  if (env.VERSION !== version) {
    throw new Error(
      `The version asked for is ${JSON.stringify(env.VERSION ?? "")}, and apps/desktop/package.json says ${version}`,
    );
  }
  return version;
}

/** What was not merged is not published, whoever starts the run from another branch. */
function fromMain({ env }: Surroundings): void {
  if (env.GITHUB_REF !== "refs/heads/main") {
    throw new Error(
      `This run is of ${JSON.stringify(env.GITHUB_REF ?? "")}: only main is published`,
    );
  }
}

/** Leaves a value for the next steps of the job. */
function output({ env }: Surroundings, name: string, value: string): void {
  appendFileSync(need(env, "GITHUB_OUTPUT"), `${name}=${value}\n`);
}

/** In one's own folder: the proof starts nothing that another account could have changed. */
const outOf = ({ home }: Surroundings) => join(home, "taskville-release");

function prepare(at: Surroundings): void {
  const version = versionOf(at);
  if (at.env.PUBLISH === "true") fromMain(at);
  // The build takes its version from there, and it would be another one's.
  const cli = JSON.parse(readFileSync(join(at.root, "apps/cli/package.json"), "utf8")) as {
    version: string;
  };
  if (cli.version !== version) {
    throw new Error(`The version is ${version}, and apps/cli/package.json says ${cli.version}`);
  }
  const system = need(at.env, "SYSTEM");
  if (at.system !== system || !(SYSTEMS as readonly string[]).includes(system)) {
    throw new Error(`This runner is ${at.system}, and the job is for ${system}`);
  }
  const out = outOf(at);
  mkdirSync(out, { recursive: true, mode: 0o755 });
  output(at, "out", out);
  output(at, "folder", join(out, `Taskville-${system}`));
}

function checksum(at: Surroundings): void {
  const version = versionOf(at);
  const commit = need(at.env, "GITHUB_SHA");
  const out = outOf(at);
  const manifest = JSON.parse(
    readFileSync(join(out, `Taskville-${at.system}.manifest.json`), "utf8"),
  ) as { version: string; commit: string; dirty?: true };
  if (manifest.version !== version) {
    throw new Error(`The build says it is version ${manifest.version}, not ${version}`);
  }
  if (manifest.commit !== commit) {
    throw new Error(`The build is of commit ${manifest.commit}, not of ${commit}`);
  }
  if (manifest.dirty) throw new Error("The build is of a tree with changes that are not committed");
  const name = builtName(at.system);
  const sum = hashOf(join(out, name));
  at.say(`${name} before the proof: SHA-256 ${sum}`);
  output(at, "sha256", sum);
}

function stage(at: Surroundings): void {
  const version = versionOf(at);
  const before = need(at.env, "SHA256", SHA256);
  const out = outOf(at);
  const archive = join(out, builtName(at.system));
  if (hashOf(archive) !== before) {
    throw new Error(`${builtName(at.system)} changed while it was proved`);
  }
  const name = publishedName(version, at.system);
  const file = join(out, "publish", name);
  mkdirSync(join(out, "publish"), { recursive: true });
  copyFileSync(archive, file);
  if (hashOf(file) !== before) throw new Error(`${name} is not a copy of the proven archive`);
  const size = `${lstatSync(file).size} bytes`;
  at.say(`File:    ${name}\nSize:    ${size}\nSHA-256: ${before}`);
  appendFileSync(
    need(at.env, "GITHUB_STEP_SUMMARY"),
    `| File | Size | SHA-256 |\n| --- | --- | --- |\n| \`${name}\` | ${size} | \`${before}\` |\n`,
  );
  output(at, `sha256_${at.system.replace("-", "_")}`, before);
  output(at, "file", file);
}

function publish(at: Surroundings): void {
  const version = versionOf(at);
  fromMain(at);
  const commit = need(at.env, "GITHUB_SHA", /^[0-9a-f]{40}$/);
  const repo = need(at.env, "GITHUB_REPOSITORY", /^\w[\w.-]*\/[\w.-]+$/);
  // What each build job printed. A checksum that came with a file would prove nothing about it.
  const expected = SYSTEMS.map((system) => ({
    name: publishedName(version, system),
    sum: need(at.env, `SHA256_${system.toUpperCase().replace("-", "_")}`, SHA256),
  }));

  const dir = resolve(at.args?.[0] ?? "");
  const found = readdirSync(dir);
  const missing = expected.filter(({ name }) => !found.includes(name)).map(({ name }) => name);
  if (missing.length > 0) throw new Error(`Files are missing: ${missing.join(", ")}`);
  const more = found.filter((one) => !expected.some(({ name }) => name === one));
  if (more.length > 0) throw new Error(`What does not belong here: ${more.join(", ")}`);
  for (const { name, sum } of expected) {
    const file = join(dir, name);
    if (!lstatSync(file).isFile()) throw new Error(`${name} is not a plain file`);
    if (hashOf(file) !== sum) {
      throw new Error(`${name} does not have the checksum that its build job printed`);
    }
  }
  const notes = join(at.root, `docs/releases/desktop-${version}.md`);
  if (!existsSync(notes)) throw new Error(`There is no text for this release: ${notes}`);

  const tag = `desktop-v${version}`;
  const listed = (path: string, field: string) =>
    at.gh(["api", "--paginate", `repos/${repo}/${path}`, "--jq", `.[].${field}`]).split("\n");
  // Both answer with a list, so "there is none" is never read out of an error.
  if (listed(`git/matching-refs/tags/${tag}`, "ref").includes(`refs/tags/${tag}`)) {
    throw new Error(`The tag ${tag} exists. A published version is not replaced`);
  }
  // Drafts are listed too, such as one that a run that failed left behind.
  if (listed("releases", "tag_name").includes(tag)) {
    throw new Error(`A release or draft of ${tag} exists. Look at it, and remove it by hand`);
  }

  const sums = join(dir, "SHA256SUMS");
  writeFileSync(sums, expected.map(({ name, sum }) => `${sum}  ${name}\n`).join(""));
  at.gh([
    "release",
    "create",
    tag,
    ...expected.map(({ name }) => join(dir, name)),
    sums,
    "--repo",
    repo,
    "--prerelease",
    "--target",
    commit,
    "--title",
    `Taskville desktop ${version} (unsigned test build)`,
    "--notes-file",
    notes,
  ]);
  at.say(`Made the pre-release ${tag} on ${commit}.`);
}

const COMMANDS: Record<string, (at: Surroundings) => void> = { prepare, checksum, stage, publish };

export function command(name: string, at: Surroundings): void {
  const run = COMMANDS[name];
  if (run === undefined) throw new Error(`Use one of: ${Object.keys(COMMANDS).join(", ")}`);
  run(at);
}
