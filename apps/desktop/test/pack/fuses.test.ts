// Electron's fuses: switches built into its binary, flipped by rewriting one byte each.
import { describe, expect, it } from "vitest";
import { readFuses, writeFuses } from "../../scripts/pack/fuses.ts";

const SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
/** A binary as far as the fuses care: the wire of Electron 46 between other bytes. */
const binary = (wire = "101100011", version = 1) =>
  Buffer.concat([
    Buffer.from("before "),
    Buffer.from(SENTINEL),
    Buffer.from([version, wire.length]),
    Buffer.from(wire),
    Buffer.from(" after"),
  ]);
const CLOSED = { runAsNode: false, nodeOptions: false, nodeCliInspect: false };

describe("the fuses of the Electron binary", () => {
  it("reads the wire", () => {
    expect(readFuses(binary())).toEqual({
      runAsNode: true,
      cookieEncryption: false,
      nodeOptions: true,
      nodeCliInspect: true,
      asarIntegrity: false,
      onlyLoadAppFromAsar: false,
      browserSnapshot: false,
      fileProtocolPrivileges: true,
      wasmTrapHandlers: true,
    });
  });

  it("closes the three named and nothing else", () => {
    const bytes = binary();
    const changed = writeFuses(bytes, CLOSED);
    expect(changed).toHaveLength(3);
    expect(readFuses(bytes)).toMatchObject({ ...CLOSED, fileProtocolPrivileges: true });
    expect(bytes.toString("latin1")).toContain("\x01\x09000000011");
  });

  it("opens them again, byte for byte as before", () => {
    const bytes = binary();
    writeFuses(bytes, CLOSED);
    writeFuses(bytes, { runAsNode: true, nodeOptions: true, nodeCliInspect: true });
    expect(bytes.equals(binary())).toBe(true);
  });

  it("does it in every slice of a binary of two", () => {
    const both = Buffer.concat([binary(), binary()]);
    expect(writeFuses(both, CLOSED)).toHaveLength(6);
  });

  it("refuses what it does not know", () => {
    expect(() => readFuses(Buffer.from("no wire here"))).toThrow(/no fuse wire/);
    expect(() => writeFuses(binary("101100011", 2), CLOSED)).toThrow(/version 2/);
    expect(() => writeFuses(binary("r01100011"), CLOSED)).toThrow(/runAsNode/);
    expect(() => writeFuses(binary("10"), CLOSED)).toThrow(/nodeOptions/);
    expect(() => readFuses(Buffer.concat([binary(), binary("001100011")]))).toThrow(/differ/);
  });
});
