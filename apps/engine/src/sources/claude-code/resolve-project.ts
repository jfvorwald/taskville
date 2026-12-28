import { realpath as fsRealpath } from "node:fs/promises";
import { posix } from "node:path";
import { UNSORTED_PROJECT_ID } from "../../storage/index.ts";

/** The parts of a project record that routing needs. */
export interface RoutableProject {
  id: string;
  roots: readonly string[];
  builtin: boolean;
}

export interface ResolveOptions {
  /** Real path lookup, injectable for tests. Defaults to `fs.promises.realpath`. */
  realpath?: (path: string) => Promise<string>;
  /** Whose path rules apply; absent is `process.platform`. */
  platform?: string;
}

/** PATH_MAX on Linux; a longer `cwd` is not a real working directory. */
export const MAX_CWD_LENGTH = 4096;
// C0 controls (including NUL) and DEL never appear in a real working directory.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to find them
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * The form in which a folder path is compared, or undefined for anything that is not a usable
 * absolute path. A path starting with one `/` keeps POSIX rules everywhere: `.` and `..` resolved
 * (never above `/`), repeated slashes collapsed, no trailing slash, case kept. On Windows every
 * other path goes through `windowsKey`.
 */
function normalizeAbsolute(path: unknown, platform: string): string | undefined {
  if (typeof path !== "string") return undefined;
  if (path.length === 0 || path.length > MAX_CWD_LENGTH) return undefined;
  if (!path.isWellFormed() || CONTROL.test(path)) return undefined;
  if (platform === "win32" && !isPosixShaped(path)) return windowsKey(path);
  if (!path.startsWith("/")) return undefined;
  const normalized = posix.normalize(path);
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

const isPosixShaped = (path: string): boolean => /^\/(?![\\/])/.test(path);

/**
 * Lowercases the letters Windows treats as one in either case. Only a letter that is the capital
 * of its own lowercase is folded, so two names the file system keeps apart (`\u212A` and `K`) stay
 * apart.
 */
const fold = (text: string): string =>
  text.replace(/[\p{Lu}\p{Lt}]/gu, (letter) => {
    const lower = letter.toLowerCase();
    return lower.toUpperCase() === letter ? lower : letter;
  });

/**
 * A Windows folder path as `c:/a/b` (folded) or `//server/share/a` (server and share folded; the
 * rest kept, because a share may be a case-sensitive file system such as WSL's). Undefined, so
 * nothing matches, for every form whose folder is not certain: drive-relative or drive-less, a
 * device or volume path, a name ending in a dot or a space (Windows drops them for some calls and
 * not for others), a colon past the drive, and behind `\\?\` anything Windows would take
 * literally there (`.`, `..`, `/`).
 */
function windowsKey(path: string): string | undefined {
  let text = path;
  const literal = text.startsWith("\\\\?\\");
  if (literal) {
    const rest = text.slice(4);
    if (rest.includes("/")) return undefined;
    if (/^UNC\\/i.test(rest)) text = `\\\\${rest.slice(4)}`;
    else if (/^[A-Za-z]:\\/.test(rest)) text = rest;
    else return undefined;
  }
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(text);
  const share = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)(.*)$/.exec(text);
  const host = share?.[1];
  if (drive === null && (host === undefined || host === "?" || host === ".")) return undefined;
  const names: string[] = [];
  for (const name of (drive?.[2] ?? share?.[3] ?? "").split(/[\\/]+/)) {
    if (name === "") continue;
    if (name === "." || name === "..") {
      if (literal) return undefined;
      if (name === "..") names.pop();
      continue;
    }
    if (/[. ]$/.test(name) || name.includes(":")) return undefined;
    names.push(name);
  }
  if (drive !== null) return fold([`${drive[1]}:`, ...names].join("/"));
  const [server = "", volume = ""] = [share?.[1], share?.[2]];
  if (/[. ]$/.test(server) || /[. ]$/.test(volume)) return undefined;
  return [`//${fold(server)}/${fold(volume)}`, ...names].join("/");
}

/** True when `path` is `root` or lies below it, on whole path segments (`/repo-evil` is not under `/repo`). */
function isWithin(path: string, root: string): boolean {
  if (path === root) return true;
  return path.startsWith(root === "/" ? "/" : `${root}/`);
}

/** Whether a session's folder could ever be matched against this root. */
export function isMatchablePath(path: string, platform: string = process.platform): boolean {
  return normalizeAbsolute(path, platform) !== undefined;
}

/** Whether two paths name one folder, by the text alone. */
export function sameFolder(a: string, b: string, platform: string = process.platform): boolean {
  const key = normalizeAbsolute(a, platform);
  return key !== undefined && key === normalizeAbsolute(b, platform);
}

/** Whether `path` is the folder `root` or lies below it, by the text alone. */
export function containsFolder(
  root: string,
  path: string,
  platform: string = process.platform,
): boolean {
  const outer = normalizeAbsolute(root, platform);
  const inner = normalizeAbsolute(path, platform);
  return outer !== undefined && inner !== undefined && isWithin(inner, outer);
}

interface Candidate {
  id: string;
  /** The root as compared. */
  root: string;
}

function candidates(projects: readonly RoutableProject[], platform: string): Candidate[] {
  const out: Candidate[] = [];
  for (const project of projects) {
    // The built-in Unsorted project is the fallback, never a match.
    if (project.builtin) continue;
    for (const raw of project.roots) {
      const root = normalizeAbsolute(raw, platform);
      if (root !== undefined) out.push({ id: project.id, root });
    }
  }
  return out;
}

/** Longest matching root wins; equal roots go to the smallest project ID, so order never matters. */
function bestMatch(path: string, roots: readonly Candidate[]): string | undefined {
  let best: Candidate | undefined;
  for (const candidate of roots) {
    if (!isWithin(path, candidate.root)) continue;
    if (
      best === undefined ||
      candidate.root.length > best.root.length ||
      (candidate.root.length === best.root.length && candidate.id < best.id)
    ) {
      best = candidate;
    }
  }
  return best?.id;
}

/**
 * Lexical routing only: the project whose configured root contains `cwd`
 * after normalizing both, or undefined. No file system access.
 */
export function matchProjectRoot(
  cwd: string,
  projects: readonly RoutableProject[],
  platform: string = process.platform,
): string | undefined {
  const path = normalizeAbsolute(cwd, platform);
  return path === undefined ? undefined : bestMatch(path, candidates(projects, platform));
}

/**
 * Resolves the project for a hook's working directory (ARCHITECTURE.md 8.1).
 * `cwd` is untrusted input: anything that is not a well-formed absolute path
 * of at most 4,096 characters without control characters goes to Unsorted.
 *
 * Symlinks: the path as Claude Code reported it is matched first, lexically,
 * against the normalized configured roots. Only when that matches nothing are
 * real paths consulted (the `cwd`'s and each root's), so a root configured
 * through a symlink, or a `cwd` reported through one (macOS `/tmp` versus
 * `/private/tmp`), still routes. A path that cannot be resolved, for example
 * a folder deleted before a spooled event is replayed, falls back to Unsorted.
 * POSIX paths are matched case-sensitively, also on case-insensitive file systems.
 * On Windows, drive paths are not (`windowsKey`). There a network path from a hook is
 * never looked up on the file system, which would sign in to whatever server it names.
 */
export async function resolveProjectId(
  cwd: unknown,
  projects: readonly RoutableProject[],
  options: ResolveOptions = {},
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const path = normalizeAbsolute(cwd, platform);
  if (path === undefined) return UNSORTED_PROJECT_ID;
  const roots = candidates(projects, platform);
  const lexical = bestMatch(path, roots);
  if (lexical !== undefined) return lexical;
  if (roots.length === 0) return UNSORTED_PROJECT_ID;

  const realpath = options.realpath ?? fsRealpath;
  const real = async (p: string) => {
    const found = normalizeAbsolute(await realpath(p).catch(() => undefined), platform);
    // A path without a drive must not gain the drive the engine happens to run on.
    return platform === "win32" && isPosixShaped(p) && !found?.startsWith("/") ? undefined : found;
  };
  const realRoots = await Promise.all(
    roots.map(async ({ id, root }) => {
      const resolved = await real(root);
      return resolved === undefined ? undefined : { id, root: resolved };
    }),
  );
  const expanded = [...roots, ...realRoots.filter((r): r is Candidate => r !== undefined)];
  const viaRealRoot = bestMatch(path, expanded);
  if (viaRealRoot !== undefined) return viaRealRoot;
  const network = platform === "win32" && path.startsWith("//");
  const realCwd = network ? undefined : await real(cwd as string);
  return (realCwd === undefined ? undefined : bestMatch(realCwd, expanded)) ?? UNSORTED_PROJECT_ID;
}
