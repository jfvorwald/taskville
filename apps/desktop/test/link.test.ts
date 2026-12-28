import { describe, expect, it } from "vitest";
import { linkInOutput, parsePairingLink } from "../src/rules/link.ts";

const code = "Ab3_-".repeat(8).slice(0, 43);

describe("parsePairingLink", () => {
  it("accepts the link the engine prints, on 127.0.0.1 and on localhost", () => {
    for (const host of ["127.0.0.1", "localhost"]) {
      for (const tail of ["", "&keys=1"]) {
        const url = `http://${host}:4807/#pair=${code}${tail}`;
        expect(parsePairingLink(url)).toEqual({ origin: `http://${host}:4807`, url });
      }
    }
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
