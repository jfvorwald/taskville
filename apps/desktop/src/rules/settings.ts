import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isLoopbackUrl } from "@taskville/cli/src/context.ts";

/** All the app keeps of its own, beside the profile. No secret: the pairing is the page's. */
export interface Settings {
  /** The origin of the last link that was given to the app. */
  linkOrigin?: string;
  /** Whether that engine's terminal reads the p key, as its link said. */
  linkKeys?: boolean;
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
  const { linkOrigin, linkKeys, window, maximized } = raw;
  return {
    ...(typeof linkOrigin === "string" && isLoopbackUrl(linkOrigin)
      ? { linkOrigin: linkOrigin.replace("//localhost:", "//127.0.0.1:") }
      : {}),
    ...(typeof linkKeys === "boolean" ? { linkKeys } : {}),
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

/** The saved address of a link, dropped where it is `origin`. */
export function forgetLink(settings: Settings, origin: string | undefined): Settings {
  if (origin === undefined || settings.linkOrigin !== origin) return settings;
  const { linkOrigin: _origin, linkKeys: _keys, ...rest } = settings;
  return rest;
}

/**
 * Saves the address of a link, except where this home's record or the app's own engine names it
 * (`named`): such an engine is found by its record. A saved address would outlive the record, and
 * the app would then load whoever takes the port.
 */
export function keepLink(
  settings: Settings,
  link: { origin: string; keys: boolean },
  named: readonly (string | undefined)[],
): Settings {
  if (named.includes(link.origin)) return forgetLink(settings, link.origin);
  return { ...settings, linkOrigin: link.origin, linkKeys: link.keys };
}
