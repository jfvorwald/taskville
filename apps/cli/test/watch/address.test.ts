// M12.03 (#685): until G10 the publisher sends to this computer only. Anything that is not one of
// the two loopback spellings with a port is refused before a byte leaves.

import { describe, expect, it } from "vitest";
import { relayAddress } from "../../src/watch/address.ts";

describe("the relay's address", () => {
  it.each([
    ["http://127.0.0.1:4790", { host: "127.0.0.1", port: 4790 }],
    ["http://[::1]:4790", { host: "::1", port: 4790 }],
    ["http://127.0.0.1:80", { host: "127.0.0.1", port: 80 }],
    ["http://127.0.0.1:65535", { host: "127.0.0.1", port: 65535 }],
  ])("takes %s", (raw, address) => {
    expect(relayAddress(raw)).toEqual(address);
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
