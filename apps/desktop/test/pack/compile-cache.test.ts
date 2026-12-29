// The one name that the Windows build takes out of Electron's program, and puts back for the copy
// that shows the test can fail (docs/tasks/M13.08.md).
import { describe, expect, it } from "vitest";
import { closeCompileCache, openCompileCache } from "../../scripts/pack/compile-cache.ts";

const NAME = "NODE_COMPILE_CACHE";

/** Bytes with each piece at the next place that leaves `over` after a division by eight. */
function program(...pieces: [text: string, over: number][]): Buffer {
  let bytes = Buffer.alloc(8);
  for (const [text, over] of pieces) {
    const gap = 8 + ((over - (bytes.length % 8) + 8) % 8);
    bytes = Buffer.concat([bytes, Buffer.alloc(gap), Buffer.from(`${text}\0`, "latin1")]);
  }
  return Buffer.concat([bytes, Buffer.alloc(16)]);
}
const own = () => program([NAME, 0]);

describe("the name of the compile cache in the program", () => {
  it("is taken out, so that no variable has it, and can be put back", () => {
    const bytes = own();
    const before = Buffer.from(bytes);
    const at = closeCompileCache(bytes);
    // A name that ends where it starts is no variable's.
    expect(bytes[at]).toBe(0);
    expect(bytes.toString("latin1")).not.toContain(NAME);
    expect(bytes.filter((byte, i) => byte !== before[i])).toHaveLength(1);
    expect(openCompileCache(bytes)).toBe(at);
    expect(bytes.equals(before)).toBe(true);
  });

  it("is the string on its boundary, not a mention or the copy in Node's snapshot", () => {
    // A comment in a module's source, the snapshot's copy behind its length, and a longer name.
    const bytes = program(
      [`see ${NAME} here`, 4],
      [NAME, 7],
      [`${NAME}_PORTABLE`, 0],
      [NAME, 0],
    );
    const before = bytes.toString("latin1");
    const at = closeCompileCache(bytes);
    expect(at % 8).toBe(0);
    const after = bytes.toString("latin1");
    expect(after.split(NAME)).toHaveLength(before.split(NAME).length - 1);
    expect(after).toContain(`see ${NAME} here`);
    expect(after).toContain(`${NAME}_PORTABLE`);
  });

  it("has to be there exactly once: a program that changed is not passed as closed", () => {
    expect(() => closeCompileCache(program([`${NAME}_PORTABLE`, 0]))).toThrow(/0 times/);
    expect(() => closeCompileCache(program([NAME, 0], [NAME, 0]))).toThrow(/2 times/);
    expect(() => openCompileCache(own())).toThrow(/0 times/);
  });
});
