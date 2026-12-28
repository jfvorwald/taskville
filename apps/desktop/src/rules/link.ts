export interface PairingLink {
  /** `http://127.0.0.1:<port>` or `http://localhost:<port>`. */
  origin: string;
  /** The whole one-time link. It goes to the window that pairs and nowhere else. */
  url: string;
}

// The engine's link and nothing looser: what is accepted is loaded into the city's window.
const LINK =
  /^http:\/\/(127\.0\.0\.1|localhost):([1-9]\d{0,4})\/#pair=[A-Za-z0-9_-]{1,256}(&keys=1)?$/;

export function parsePairingLink(text: string): PairingLink | undefined {
  const url = text.trim();
  const port = Number(LINK.exec(url)?.[2] ?? 0);
  if (port < 1 || port > 65535) return undefined;
  return { origin: new URL(url).origin, url };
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
