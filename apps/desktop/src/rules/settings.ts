import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isLoopbackUrl } from "@taskville/cli/src/context.ts";

/** All the app keeps of its own, beside the profile. No secret: the pairing is the page's. */
export interface Settings {
  /** The origin of the last link that was given to the app. */
  linkOrigin?: string;
  window?: unknown;
  maximized?: boolean;
}

export function loadSettings(path: string): Settings {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (typeof raw !== "object" || raw === null) return {};
  } catch {
    return {};
  }
  const { linkOrigin, window, maximized } = raw;
  return {
    ...(typeof linkOrigin === "string" && isLoopbackUrl(linkOrigin) ? { linkOrigin } : {}),
    ...(window === undefined ? {} : { window }),
    ...(maximized === true ? { maximized } : {}),
  };
}

export function saveSettings(path: string, settings: Settings): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify(settings)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}
