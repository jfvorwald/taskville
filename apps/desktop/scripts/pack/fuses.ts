// Electron's fuses (electronjs.org/docs/latest/tutorial/fuses): behaviour that is switched in the
// binary itself, where neither the environment nor the command line reaches. The binary holds a
// sentinel, the wire's version and length, and one character for each fuse: "1", "0", or "r" for
// one that was removed. @electron/fuses does the same rewriting; this is all of it we need.

const SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";

/** The wire of version 1, in its order. */
const NAMES = [
  "runAsNode",
  "cookieEncryption",
  "nodeOptions",
  "nodeCliInspect",
  "asarIntegrity",
  "onlyLoadAppFromAsar",
  "browserSnapshot",
  "fileProtocolPrivileges",
  "wasmTrapHandlers",
] as const;

export type Fuse = (typeof NAMES)[number];

/** Where each copy of the wire has its first fuse: a binary for two machines has two. */
function wires(bytes: Buffer): { at: number; length: number }[] {
  const found: { at: number; length: number }[] = [];
  for (let at = bytes.indexOf(SENTINEL); at !== -1; at = bytes.indexOf(SENTINEL, at + 1)) {
    const version = bytes[at + SENTINEL.length];
    if (version !== 1) throw new Error(`Unknown fuse wire, version ${version}`);
    found.push({
      at: at + SENTINEL.length + 2,
      length: bytes[at + SENTINEL.length + 1] as number,
    });
  }
  if (found.length === 0) throw new Error("This binary has no fuse wire");
  return found;
}

export function readFuses(bytes: Buffer): Partial<Record<Fuse, boolean>> {
  const read = wires(bytes).map(({ at, length }) =>
    bytes.subarray(at, at + length).toString("latin1"),
  );
  if (read.some((wire) => wire !== read[0])) throw new Error("The fuse wires differ");
  const wire = read[0] as string;
  return Object.fromEntries(
    NAMES.slice(0, wire.length).map((name, i) => [name, wire[i] === "1"]),
  );
}

/** Rewrites the named fuses in place. Returns the offsets of the bytes that changed. */
export function writeFuses(bytes: Buffer, values: Partial<Record<Fuse, boolean>>): number[] {
  const changed: number[] = [];
  for (const { at, length } of wires(bytes)) {
    for (const [name, on] of Object.entries(values)) {
      const index = NAMES.indexOf(name as Fuse);
      const now = index >= 0 && index < length ? String.fromCharCode(bytes[at + index] ?? 0) : "";
      // An Electron that lost a fuse would keep the behaviour this build says it has closed.
      if (now !== "0" && now !== "1") throw new Error(`This Electron has no ${name} fuse`);
      const next = on ? "1" : "0";
      if (now === next) continue;
      bytes[at + index] = next.charCodeAt(0);
      changed.push(at + index);
    }
  }
  return changed;
}
