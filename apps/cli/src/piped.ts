import type { Readable } from "node:stream";
import type { Io } from "./context.ts";
import { firstLine } from "./watch/ask.ts";

/**
 * The CLI for a program that shows it to a person (M13.05): what it prints comes as lines of JSON,
 * `{"text": ...}`, and its question as `{"ask": ...}`, so nothing that is shown can look like the
 * question. Only a line `yes` on its input is a yes; the end of the input is a no. Errors stay
 * plain text on stderr.
 */
export function piped<T extends Io>(io: T, input: Readable): T {
  const line = (value: { text: string } | { ask: string }) =>
    io.stdout(`${JSON.stringify(value)}\n`);
  return {
    ...io,
    stdout: (text: string) => line({ text }),
    confirm: async (question: string) => {
      line({ ask: question });
      return (await firstLine(input, io.signal)) === "yes";
    },
  };
}
