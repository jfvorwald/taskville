import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isLoopbackUrl } from "@taskville/cli/src/context.ts";

/** All the app keeps of its own, beside the profile. No secret: the pairing is the page's. */
export interface Settings {
  /** The origin of the last link of the link store, for each home (by its store's name). */
  links?: Record<string, string>;
  window?: unknown;
  maximized?: boolean;
  /** The offer to connect a project has had its turn: it comes by itself once. */
  connectOffered?: boolean;
  /** Where the small window was left. */
  small?: unknown;
  /** That closing the window keeps the app running has been said. */
  toldAboutTray?: boolean;
}

export function loadSettings(path: string): Settings {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (typeof raw !== "object" || raw === null) return {};
  } catch {
    return {};
  }
  const { links, window, maximized, connectOffered, small, toldAboutTray } = raw;
  const kept = Object.entries(typeof links === "object" && links !== null ? links : {}).flatMap(
    ([home, origin]) =>
      typeof origin === "string" && isLoopbackUrl(origin)
        ? [[home, origin.replace("//localhost:", "//127.0.0.1:")]]
        : [],
  );
  return {
    ...(kept.length === 0 ? {} : { links: Object.fromEntries(kept) }),
    ...(window === undefined ? {} : { window }),
    ...(maximized === true ? { maximized } : {}),
    ...(connectOffered === true ? { connectOffered } : {}),
    ...(small === undefined ? {} : { small }),
    ...(toldAboutTray === true ? { toldAboutTray } : {}),
  };
}

export function saveSettings(path: string, settings: Settings): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify(settings)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

export const linkFor = (settings: Settings, home: string): string | undefined =>
  settings.links?.[home];

export const withLink = (settings: Settings, home: string, origin: string): Settings => ({
  ...settings,
  links: { ...settings.links, [home]: origin },
});

/** The home's link, dropped where it is `origin`: the very same settings where it is not. */
export function withoutLink(
  settings: Settings,
  home: string,
  origin: string | undefined,
): Settings {
  if (origin === undefined || linkFor(settings, home) !== origin) return settings;
  const { [home]: _dropped, ...links } = settings.links ?? {};
  return { ...settings, links };
}
