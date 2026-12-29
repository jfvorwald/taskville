// Where the publisher may send. THE ONE PLACE that says it: `http://127.0.0.1:<port>` or
// `http://[::1]:<port>` on this computer, or `https://<name>` with an optional port for a relay
// elsewhere, and nothing else. The text is matched as written, not parsed as a URL, which would
// read `127.1` or `2130706433` as loopback and drop user info or a path without saying so.

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/;

// A name of two labels at least, the last one beginning with a letter, or it could be read as an
// IP address. No trailing slash or dot, nothing after the port.
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const LAST_LABEL = "[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HTTPS = new RegExp(`^https://((?:${LABEL}\\.)+${LAST_LABEL})(?::([1-9][0-9]{0,4}))?$`);
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
const MAX_NAME = 253;

export interface RelayAddress {
  /**
   * The one spelling of the relay, as it is shown, kept and compared: what was typed, over https
   * in lower case and without the port 443.
   */
  url: string;
  host: string;
  port: number;
  /** Whether it is a relay elsewhere, reached over TLS. */
  tls: boolean;
}

export function relayAddress(raw: string): RelayAddress | undefined {
  const near = LOOPBACK.exec(raw);
  if (near !== null) {
    const port = Number(near[2]);
    if (port > 65535) return undefined;
    return { url: raw, host: near[1] === "[::1]" ? "::1" : "127.0.0.1", port, tls: false };
  }
  // ASCII is asked for before anything is lowered: some other letters lower to ASCII ones.
  if (!PRINTABLE_ASCII.test(raw)) return undefined;
  const url = raw.toLowerCase();
  const far = HTTPS.exec(url);
  const host = far?.[1];
  const port = Number(far?.[2] ?? 443);
  if (host === undefined || port > 65535 || host.length > MAX_NAME) return undefined;
  // A punycode label would be shown as one name and could read as another.
  const labels = host.split(".");
  if (labels.some((label) => label.startsWith("xn--")) || labels.at(-1) === "localhost") {
    return undefined;
  }
  return { url: port === 443 ? `https://${host}` : url, host, port, tls: true };
}
