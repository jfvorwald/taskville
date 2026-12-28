// The questions of `taskville watch on` (M12.05), on a terminal that is only pretended: what was
// typed before a question answers none, the key is never shown, and Ctrl-C or a signal ends it.

import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { askHidden, askYes, firstLine } from "../../src/watch/ask.ts";

/** A terminal, as far as readline asks. `shown` is what was written to it. */
function terminal() {
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (on: boolean) => {
      raw.push(on);
    },
  });
  let shown = "";
  /** Whether the terminal echoed nothing when the first text was written to it. */
  let hiddenAtFirst: boolean | undefined;
  const output = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        hiddenAtFirst ??= raw.at(-1) === true;
        shown += chunk;
        done();
      },
    }),
    { isTTY: true, columns: 200 },
  );
  const asked = (question: string) => vi.waitFor(() => expect(shown).toContain(question));
  return {
    input,
    raw,
    output,
    asked,
    shown: () => shown,
    hiddenAtFirst: () => hiddenAtFirst,
  };
}

const ABORTED = { name: "AbortError" };

describe("the yes or no before anything is sent", () => {
  async function answer(typed: string): Promise<boolean> {
    const at = terminal();
    const yes = askYes("Send?", at.input, at.output);
    await at.asked("Send? [y/N] ");
    at.input.write(typed);
    return yes;
  }

  it.each(["y\r", "Y\r", "yes\r", " YES \r"])("is yes at %j", async (typed) => {
    await expect(answer(typed)).resolves.toBe(true);
  });

  it.each(["\r", "n\r", "no\r", "maybe\r", "yess\r", "j\r", "\u0004"])(
    "is no at %j",
    async (typed) => {
      await expect(answer(typed)).resolves.toBe(false);
    },
  );

  it("takes nothing that was typed before it was asked", async () => {
    const at = terminal();
    at.input.write("y\r");
    const yes = askYes("Send?", at.input, at.output);
    await at.asked("Send?");
    at.input.write("n\r");
    await expect(yes).resolves.toBe(false);
  });

  it("ends on Ctrl-C", async () => {
    await expect(answer("y\u0003")).rejects.toMatchObject(ABORTED);
  });

  it("ends on a Ctrl-C that came before it was asked", async () => {
    const at = terminal();
    at.input.write("y\u0003");
    await expect(askYes("Send?", at.input, at.output)).rejects.toMatchObject(ABORTED);
    expect(at.shown()).toBe("");
    expect(at.raw.at(-1)).toBe(false);
  });

  it("ends on a signal, also one that came before, and leaves the terminal as it was", async () => {
    const at = terminal();
    const stop = new AbortController();
    const yes = askYes("Send?", at.input, at.output, stop.signal);
    await at.asked("Send?");
    stop.abort();
    await expect(yes).rejects.toMatchObject(ABORTED);
    expect(at.raw.at(-1)).toBe(false);
    const late = askYes("Send?", at.input, at.output, stop.signal);
    await expect(late).rejects.toMatchObject(ABORTED);
  });
});

describe("asking for the key", () => {
  const ask = (at: ReturnType<typeof terminal>, signal?: AbortSignal) =>
    askHidden("Rig key: ", at.input, at.output, signal);

  it("shows the question and nothing of what is typed, and leaves the terminal as it was", async () => {
    const at = terminal();
    const answered = ask(at);
    await at.asked("Rig key: ");
    at.input.write("tvw_syntheticX\u007f\r");
    await expect(answered).resolves.toBe("tvw_synthetic");
    expect(at.shown()).toBe("Rig key: \n");
    expect(at.raw.at(-1)).toBe(false);
  });

  it("is out of echo before the question appears", async () => {
    const at = terminal();
    const answered = ask(at);
    await at.asked("Rig key: ");
    expect(at.hiddenAtFirst()).toBe(true);
    at.input.write("\r");
    await answered;
  });

  it("takes nothing that was typed before it was asked", async () => {
    const at = terminal();
    at.input.write("earlier\r");
    const answered = ask(at);
    await at.asked("Rig key: ");
    at.input.write("tvw_synthetic\r");
    await expect(answered).resolves.toBe("tvw_synthetic");
  });

  it.each([
    ["Ctrl-D", "\u0004"],
    ["nothing", "\r"],
  ])("gives nothing on %s", async (_, typed) => {
    const at = terminal();
    const answered = ask(at);
    await at.asked("Rig key: ");
    at.input.write(typed);
    await expect(answered).resolves.toBeUndefined();
  });

  it.each(["Ctrl-C", "a signal"])("ends on %s, showing nothing of it", async (how) => {
    const at = terminal();
    const stop = new AbortController();
    const answered = ask(at, stop.signal);
    await at.asked("Rig key: ");
    at.input.write("tvw_half");
    if (how === "Ctrl-C") at.input.write("\u0003");
    else stop.abort();
    await expect(answered).rejects.toMatchObject(ABORTED);
    expect(at.shown()).not.toContain("half");
    expect(at.raw.at(-1)).toBe(false);
  });
});

describe("the key from standard input", () => {
  it.each([
    ["one line, without waiting for the end", "tvw_synthetic\nmore\n", false, "tvw_synthetic"],
    ["a last line with no break", "tvw_synthetic", true, "tvw_synthetic"],
    ["nothing", "", true, undefined],
    ["more than a key can be", "x".repeat(2_000), false, undefined],
  ])("is %s", async (_, text, ends, expected) => {
    const input = new PassThrough();
    const line = firstLine(input);
    input.write(text);
    if (ends) input.end();
    await expect(line).resolves.toBe(expected);
  });

  it("is not waited for after a signal", async () => {
    const stop = new AbortController();
    const line = firstLine(new PassThrough(), stop.signal);
    stop.abort();
    await expect(line).rejects.toMatchObject(ABORTED);
  });
});
