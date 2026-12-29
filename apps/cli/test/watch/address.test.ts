// M12.03 (#685) and M12.08 (#733): where the publisher may send. To this computer over http, to
// another over https by its name; anything else is refused before a byte leaves.

import { describe, expect, it } from "vitest";
import { relayAddress } from "../../src/watch/address.ts";

describe("the relay's address", () => {
  it.each([
    ["http://127.0.0.1:4790", { host: "127.0.0.1", port: 4790 }],
    ["http://[::1]:4790", { host: "::1", port: 4790 }],
    ["http://127.0.0.1:80", { host: "127.0.0.1", port: 80 }],
    ["http://127.0.0.1:65535", { host: "127.0.0.1", port: 65535 }],
  ])("takes %s", (raw, address) => {
    expect(relayAddress(raw)).toEqual({ url: raw, tls: false, ...address });
  });

  it.each([
    ["https://relay.example", "relay.example", 443],
    ["https://relay.example:8443", "relay.example", 8443],
    ["https://a.b-2.c9.example:65535", "a.b-2.c9.example", 65535],
    // A label of digits is a name where the last one is not.
    ["https://0x7f.1.example", "0x7f.1.example", 443],
    [`https://${"a".repeat(63)}.example`, `${"a".repeat(63)}.example`, 443],
  ])("takes %s", (raw, host, port) => {
    expect(relayAddress(raw)).toEqual({ url: raw, tls: true, host, port });
  });

  // One relay has one spelling: what is kept, shown and compared.
  it.each([
    ["https://relay.example:443", "https://relay.example"],
    ["HTTPS://Relay.Example:443", "https://relay.example"],
    ["HTTPS://RELAY.EXAMPLE", "https://relay.example"],
    ["https://Relay.Example:8443", "https://relay.example:8443"],
  ])("takes %s and shows it as %s", (raw, url) => {
    expect(relayAddress(raw)?.url).toBe(url);
    expect(relayAddress(raw)?.host).toBe("relay.example");
  });

  it.each([
    // Anything after the name or port, a single slash too.
    "https://relay.example/",
    "https://relay.example:8443/",
    "https://relay.example/v1/state",
    "https://relay.example?x=1",
    "https://relay.example?",
    "https://relay.example#x",
    "https://relay.example#",
    // User info.
    "https://user@relay.example",
    "https://user:secret@relay.example",
    "https://@relay.example",
    "https://relay.example@other.example",
    "https://relay.example:443@other.example",
    "https://relay.example\\@other.example",
    // Addresses, in every spelling, and this computer's name.
    "https://127.0.0.1",
    "https://192.0.2.7:443",
    "https://[::1]:4790",
    "https://[2001:db8::1]",
    "https://127.1",
    "https://2130706433",
    "https://0x7f000001",
    "https://relay.0x1",
    "https://relay.example.1",
    "https://localhost",
    "https://LocalHost:4790",
    "https://relay.localhost",
    // Not a whole name.
    "https://relay",
    "https://relay.example.",
    "https://.relay.example",
    "https://relay..example",
    "https://-relay.example",
    "https://relay-.example",
    "https://relay_1.example",
    "https://*.example",
    "https://relay%2eexample",
    `https://${"a".repeat(64)}.example`,
    `https://${"abcdefgh.".repeat(28)}example`,
    // What would show one name and reach another.
    "https://rel\u0430y.example",
    "https://\u212Aite.example",
    "https://\u0130.example",
    "https://relay\uFF0Eexample",
    "https://relay.example\u200B",
    "https://r\u00E9lay.example",
    "https://xn--rlay-bpa.example",
    "https://XN--RLAY-BPA.example",
    "https://relay.xn--p1ai",
    // Not as written.
    "https:/relay.example",
    "https:relay.example",
    "https:\\\\relay.example",
    "//relay.example",
    "relay.example",
    "wss://relay.example",
    " https://relay.example",
    "https://relay.example ",
    "https://relay.example\n",
    "https://relay .example",
    // Ports.
    "https://relay.example:",
    "https://relay.example:0",
    "https://relay.example:0443",
    "https://relay.example:65536",
    "https://relay.example:443:443",
  ])("refuses %j", (raw) => {
    expect(relayAddress(raw)).toBeUndefined();
  });

  it.each([
    // Names, whatever they resolve to.
    "http://localhost:4790",
    "http://relay.example:4790",
    "http://127.0.0.1.nip.io:4790",
    "http://ip6-localhost:4790",
    // Other addresses.
    "http://0.0.0.0:4790",
    "http://127.0.0.2:4790",
    "http://192.168.1.10:4790",
    "http://[::]:4790",
    "http://[::ffff:127.0.0.1]:4790",
    // Other spellings of the two, which a URL parser would turn into them.
    "http://127.1:4790",
    "http://2130706433:4790",
    "http://0x7f.0.0.1:4790",
    "http://0177.0.0.1:4790",
    "http://127.000.000.001:4790",
    "http://[0:0:0:0:0:0:0:1]:4790",
    "http://[0::1]:4790",
    "http://::1:4790",
    "HTTP://127.0.0.1:4790",
    "http:/127.0.0.1:4790",
    "http:127.0.0.1:4790",
    "http:\\\\127.0.0.1:4790",
    "http://１２７.0.0.1:4790",
    " http://127.0.0.1:4790",
    "http://127.0.0.1:4790\n",
    // Another scheme.
    "https://127.0.0.1:4790",
    "ws://127.0.0.1:4790",
    "file://127.0.0.1:4790",
    "127.0.0.1:4790",
    // User info.
    "http://user@127.0.0.1:4790",
    "http://user:secret@127.0.0.1:4790",
    "http://@127.0.0.1:4790",
    "http://127.0.0.1:4790@relay.example",
    "http://127.0.0.1:4790@relay.example:80",
    // Paths, queries, fragments.
    "http://127.0.0.1:4790/",
    "http://127.0.0.1:4790/v1",
    "http://127.0.0.1:4790/v1/state",
    "http://127.0.0.1:4790?x=1",
    "http://127.0.0.1:4790#x",
    // Ports.
    "http://127.0.0.1",
    "http://127.0.0.1:",
    "http://127.0.0.1:0",
    "http://127.0.0.1:04790",
    "http://127.0.0.1:65536",
    "http://127.0.0.1:-1",
    "http://127.0.0.1:47 90",
    "",
  ])("refuses %j", (raw) => {
    expect(relayAddress(raw)).toBeUndefined();
  });
});
