// Where the publisher may send. THE ONE PLACE that keeps it on this computer: until the owner's
// answer at G10 (#567) a relay is `http://127.0.0.1:<port>` or `http://[::1]:<port>` and nothing
// else. The text is matched as written, not parsed as a URL, which would read `127.1` or
// `2130706433` as loopback and drop user info or a path without saying so.

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/;

export interface RelayAddress {
  host: "127.0.0.1" | "::1";
  port: number;
}

export function relayAddress(raw: string): RelayAddress | undefined {
  const match = LOOPBACK.exec(raw);
  const port = Number(match?.[2]);
  if (match === null || port > 65535) return undefined;
  return { host: match[1] === "[::1]" ? "::1" : "127.0.0.1", port };
}
