// The questions of `taskville watch on` (M12.05), and of `main.ts` for the other commands that
// ask. What was typed before a question answers none, the key is never shown, and Ctrl-C or a
// signal ends a question with an `AbortError`.

import { createInterface } from "node:readline";
import { addAbortSignal, type Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

/** A terminal's input, as far as it is asked here. */
export type Terminal = Readable & { setRawMode?: (raw: boolean) => unknown };

/** Long enough to read what already waits. */
const DRAIN_MS = 50;
/** Longer than any rig key. What is read past it is no key. */
const SECRET_MAX = 512;

const interrupted = () => new DOMException("The question was interrupted", "AbortError");

/** Reads and drops what was typed before now. A Ctrl-C among it ends the question all the same. */
async function discardTyped(input: Terminal): Promise<void> {
  // Out of line mode, or the terminal would keep a line that has no Enter yet.
  input.setRawMode?.(true);
  let ctrlC = false;
  const drop = (chunk: unknown) => {
    ctrlC ||= String(chunk).includes("\u0003");
  };
  input.on("data", drop);
  input.resume();
  await sleep(DRAIN_MS);
  input.off("data", drop);
  input.pause();
  input.setRawMode?.(false);
  if (ctrlC) throw interrupted();
}

/** Calls `abort` when the signal comes, or at once where it has. Returns how to stop looking. */
function onAbort(signal: AbortSignal | undefined, abort: () => void): () => void {
  if (signal?.aborted === true) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  return () => signal?.removeEventListener("abort", abort);
}

/** A y/N question. Anything but y or yes is no, and so is the end of the input. */
export async function askYes(
  question: string,
  input: Terminal,
  output: Writable,
  signal?: AbortSignal,
): Promise<boolean> {
  await discardTyped(input);
  signal?.throwIfAborted();
  const lines = createInterface({ input, output });
  let forget = () => {};
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const stop = () => reject(interrupted());
      forget = onAbort(signal, stop);
      lines.once("SIGINT", stop);
      lines.once("close", () => resolve(false));
      lines.question(`${question} [y/N] `, (answer) => resolve(/^(y|yes)$/i.test(answer.trim())));
    });
  } finally {
    forget();
    lines.close();
  }
}

/** Asks on the terminal and shows nothing of what is typed. Ctrl-D or no text give nothing. */
export async function askHidden(
  question: string,
  input: Terminal,
  output: { write(text: string): unknown },
  signal?: AbortSignal,
): Promise<string | undefined> {
  await discardTyped(input);
  signal?.throwIfAborted();
  // Before the question shows: readline takes the terminal out of echoing, and what it would
  // show itself goes nowhere.
  const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() });
  const lines = createInterface({ input, output: nowhere, terminal: true, historySize: 0 });
  output.write(question);
  let forget = () => {};
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const stop = () => reject(interrupted());
      forget = onAbort(signal, stop);
      lines.once("SIGINT", stop);
      lines.once("line", (line) => resolve(line.trim() === "" ? undefined : line.trim()));
      lines.once("close", () => resolve(undefined));
    });
  } finally {
    forget();
    lines.close();
    output.write("\n");
  }
}

/** The first line of a pipe or a file, and no more of it. */
export async function firstLine(
  input: Readable,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (signal !== undefined) addAbortSignal(signal, input);
  let text = "";
  for await (const chunk of input) {
    text += String(chunk);
    if (text.includes("\n") || text.length > SECRET_MAX) break;
  }
  const line = (text.split("\n")[0] ?? "").trim();
  return line === "" || line.length > SECRET_MAX ? undefined : line;
}
