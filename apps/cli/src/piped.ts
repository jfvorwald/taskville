import type { Readable } from "node:stream";
import type { Io } from "./context.ts";

/** Longer than any answer. What is read past it is none. */
const ANSWER_MAX = 64;

/** Whether the next line of `input` is `yes` and nothing else. A line cut off by the end is no line. */
async function saysYes(input: Readable, signal: AbortSignal | undefined): Promise<boolean> {
  let text = "";
  const stop = () => input.destroy(new DOMException("The question was interrupted", "AbortError"));
  if (signal?.aborted === true) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  try {
    for await (const chunk of input) {
      text += String(chunk);
      if (text.includes("\n") || text.length > ANSWER_MAX) break;
    }
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  return /^yes\r?\n/.test(text);
}

/**
 * The CLI for a program that shows it to a person (M13.05): what it prints comes as lines of JSON,
 * `{"text": ...}`, and its question as `{"ask": ...}`, so nothing that is shown can look like the
 * question. Only the line `yes` on its input is a yes; the end of the input is a no. Errors stay
 * plain text on stderr.
 */
export function piped<T extends Io>(io: T, input: Readable): T {
  const line = (value: { text: string } | { ask: string }) =>
    io.stdout(`${JSON.stringify(value)}\n`);
  return {
    ...io,
    stdout: (text: string) => line({ text }),
    confirm: (question: string) => {
      line({ ask: question });
      return saysYes(input, io.signal);
    },
  };
}
