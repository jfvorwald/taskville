import { describe, expect, it } from "vitest";
import { linkInOutput, parsePairingLink } from "../src/rules/link.ts";

const code = "Ab3_-".repeat(8).slice(0, 43);

describe("parsePairingLink", () => {
  it("accepts the link the engine prints, and says whether its terminal reads the p key", () => {
    for (const keys of [false, true]) {
      const url = `http://127.0.0.1:4807/#pair=${code}${keys ? "&keys=1" : ""}`;
      expect(parsePairingLink(url)).toEqual({ origin: "http://127.0.0.1:4807", url, keys });
    }
  });

  // `localhost` may reach another program on [::1] than the engine that was looked at.
  it("turns localhost into 127.0.0.1, where the engine listens", () => {
    expect(parsePairingLink(`http://localhost:4807/#pair=${code}&keys=1`)).toEqual({
      origin: "http://127.0.0.1:4807",
      url: `http://127.0.0.1:4807/#pair=${code}&keys=1`,
      keys: true,
    });
  });

  it("forgives the blanks a paste brings", () => {
    expect(parsePairingLink(`  http://127.0.0.1:4807/#pair=${code}\n`)?.origin).toBe(
      "http://127.0.0.1:4807",
    );
  });

  it.each([
    "",
    "http://127.0.0.1:4807/",
    "http://127.0.0.1:4807/#pair=",
    `https://127.0.0.1:4807/#pair=${code}`,
    `http://127.0.0.1/#pair=${code}`,
    `http://127.0.0.1:0/#pair=${code}`,
    `http://127.0.0.1:65536/#pair=${code}`,
    `http://127.0.0.2:4807/#pair=${code}`,
    `http://0.0.0.0:4807/#pair=${code}`,
    `http://example.com:4807/#pair=${code}`,
    `http://127.0.0.1.example.com:4807/#pair=${code}`,
    `http://user@127.0.0.1:4807/#pair=${code}`,
    `http://127.0.0.1:4807@example.com/#pair=${code}`,
    `http://127.0.0.1:4807/other#pair=${code}`,
    `http://127.0.0.1:4807/?a=1#pair=${code}`,
    `http://127.0.0.1:4807/#pair=${code}&x=1`,
    `http://127.0.0.1:4807/#pair=${code} and more`,
    `file:///etc/passwd#pair=${code}`,
  ])("refuses %j", (text) => {
    expect(parsePairingLink(text)).toBeUndefined();
  });
});

describe("linkInOutput", () => {
  const url = `http://127.0.0.1:4807/#pair=${code}`;

  it("finds the link in what a starting engine prints", () => {
    const out = [
      "Taskville engine listening on http://127.0.0.1:4807 (home /h)",
      `Pair a browser (one-time link, valid for 10 minutes): ${url}`,
      "For a new pairing link later, restart taskville start.",
      "",
    ].join("\n");
    expect(linkInOutput(out)?.url).toBe(url);
  });

  it("waits for the whole line, so a link cut between two reads is not taken short", () => {
    expect(linkInOutput(`Pair a browser (one-time link): ${url.slice(0, -5)}`)).toBeUndefined();
  });

  it("finds nothing in the address line alone", () => {
    expect(linkInOutput("Taskville engine listening on http://127.0.0.1:4807\n")).toBeUndefined();
  });
});

// `URL.origin` drops port 80, so a record there would never be recognized.
describe("parsePairingLink and port 80", () => {
  it("takes no link to it", () => {
    expect(parsePairingLink("http://127.0.0.1:80/#pair=abc")).toBeUndefined();
    expect(parsePairingLink("http://localhost:80/#pair=abc&keys=1")).toBeUndefined();
    expect(parsePairingLink("http://127.0.0.1:8080/#pair=abc")).toBeDefined();
  });
});
