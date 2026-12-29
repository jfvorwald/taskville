// Electron's own Node reads NODE_COMPILE_CACHE, a folder of compiled code that it takes modules
// from, before the first line of the app, and no fuse covers it. On Linux the start script takes the
// variable away; Windows has no such script, so the build takes the name out of the program there,
// as it rewrites the fuses (docs/tasks/M13.08.md).

const NAME = "NODE_COMPILE_CACHE";
/** The same string, emptied: a variable with an empty name does not exist. */
const CLOSED = `\0${NAME.slice(1)}`;

/**
 * Where the program holds `text` as a string of its own: on a boundary of eight bytes, after a zero
 * and ending in one, as the compiler lays its strings out. Node's snapshot has the name too, behind
 * a length and on no boundary. One place, or the program is not the one this was written for.
 */
function place(bytes: Buffer, text: string): number {
  const wanted = Buffer.from(`${text}\0`, "latin1");
  const found: number[] = [];
  for (let at = bytes.indexOf(wanted); at !== -1; at = bytes.indexOf(wanted, at + 1)) {
    if (at % 8 === 0 && bytes[at - 1] === 0) found.push(at);
  }
  if (found.length !== 1) {
    throw new Error(`The program holds the name of ${NAME} ${found.length} times, not once`);
  }
  return found[0] as number;
}

/** Takes the name out, in place. Returns where. */
export function closeCompileCache(bytes: Buffer): number {
  const at = place(bytes, NAME);
  bytes[at] = 0;
  return at;
}

/** Puts it back, for the copy that shows that the test of this can fail. */
export function openCompileCache(bytes: Buffer): number {
  const at = place(bytes, CLOSED);
  bytes[at] = NAME.charCodeAt(0);
  return at;
}
