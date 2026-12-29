export interface PairingLink {
  /** `http://127.0.0.1:<port>`. */
  origin: string;
  /** The whole one-time link. It goes to the window that pairs and nowhere else. */
  url: string;
  /** The engine's terminal reads the p key (`&keys=1`). */
  keys: boolean;
}

// The engine's link and nothing looser: what is accepted is loaded into the city's window.
const LINK =
  /^http:\/\/(127\.0\.0\.1|localhost):([1-9]\d{0,4})\/#pair=[A-Za-z0-9_-]{1,256}(&keys=1)?$/;

export function parsePairingLink(text: string): PairingLink | undefined {
  const given = text.trim();
  const found = LINK.exec(given);
  const port = Number(found?.[2] ?? 0);
  // Not 80: an origin does not say it, so no record would ever be seen to name it.
  if (port < 1 || port > 65535 || port === 80) return undefined;
  // The engine listens on 127.0.0.1; `localhost` may mean whoever holds the port on [::1].
  const url = given.replace("//localhost:", "//127.0.0.1:");
  return { origin: new URL(url).origin, url, keys: found?.[3] !== undefined };
}

/** The link in what an engine has printed so far. Only whole lines are read. */
export function linkInOutput(output: string): PairingLink | undefined {
  for (const line of output.split("\n").slice(0, -1)) {
    const url = /^Pair a browser .*: (\S+)\r?$/.exec(line)?.[1];
    const link = url === undefined ? undefined : parsePairingLink(url);
    if (link !== undefined) return link;
  }
  return undefined;
}
