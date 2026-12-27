import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { LiveTab } from "../live/LiveTab.tsx";
import { AGENT, articles, build, type CallSpec, paint, seedStore, slot } from "../live/liveKit.tsx";

// M5.23 red round 2 (roborev 6653, LiveTab.tsx:576; ARCHITECTURE 2.10): under Hide code a grouped
// Read or Search card keeps its count and the recorded file names, each through displayPath (a
// long name is bounded, a multi-line name is "path hidden"), and shows no evidence body.

const LONG = `/r/${"a".repeat(1990)}/PATH_SENTINEL_LONG/${"b".repeat(1990)}/long-end.ts`;
const MULTI = "/r/src/multi.ts\nconst PATH_SENTINEL_MULTI = secret();";

const read = (n: number, path: string, extra: Partial<CallSpec> = {}): CallSpec => ({
  id: `g-read-${n}`,
  tool: "Read",
  input: { file_path: path },
  outputRaw: "BODY_SENTINEL_READ",
  filePaths: [path],
  ...extra,
});
const grep = (n: number, path: string): CallSpec => ({
  id: `g-grep-${n}`,
  tool: "Grep",
  input: { pattern: "PATTERN_SENTINEL" },
  outputRaw: "BODY_SENTINEL_GREP",
  filePaths: [path],
});

async function show(specs: CallSpec[], privacy = true) {
  const { calls, evidence } = build(specs);
  await render(
    <div data-testid="agent-panel-tab-slot">
      <LiveTab
        agentId={AGENT}
        store={seedStore()}
        select={vi.fn()}
        calls={calls}
        evidence={evidence}
        privacy={privacy}
      />
    </div>,
  );
  await paint();
  await expect.poll(() => articles().elements().length).toBe(1);
  const root = slot().element();
  return { text: root.textContent ?? "", html: root.innerHTML };
}

describe("grouped Read card under privacy", () => {
  it("keeps the count, with no path and no body", async () => {
    const { text, html } = await show([
      read(1, "/r/src/first-file.ts"),
      read(2, "/r/src/second-file.ts"),
      read(3, "/r/src/third-file.ts"),
    ]);
    expect(text).toContain("Read 3 files");
    for (const out of [text, html]) expect(out).not.toMatch(/-file|\/r\/|\.ts\b/u);
    for (const out of [text, html]) expect(out).not.toContain("BODY_SENTINEL_READ");
  });

  it("shows no part of a long or a multi-line path", async () => {
    const { text, html } = await show([
      read(1, LONG),
      read(2, MULTI),
      read(3, "/r/src/plain-file.ts"),
    ]);
    expect(text).toContain("Read 3 files");
    for (const out of [text, html]) expect(out).not.toMatch(/long-end|plain-file|\/r\/|\.ts\b/u);
    for (const out of [text, html]) {
      expect(out).not.toContain(LONG);
      expect(out).not.toContain("PATH_SENTINEL_LONG");
      expect(out).not.toContain("PATH_SENTINEL_MULTI");
      expect(out).not.toContain("secret()");
    }
  });

  it("shows everything as before with privacy off (baseline)", async () => {
    const { text } = await show([read(1, "/r/src/first-file.ts"), read(2, "/r/src/b.ts")], false);
    expect(text).toContain("Read 2 files");
  });
});

// M11.19: the sentence and Details count the same thing.
describe("grouped Read card that reads a file more than once", () => {
  const twice = [read(1, "/r/src/first-file.ts"), read(2, "/r/src/first-file.ts")];
  const detailed = async () => {
    await articles()
      .getByRole("button", { name: /details/i })
      .click();
    await paint();
    return slot().element().textContent ?? "";
  };

  for (const privacy of [true, false]) {
    it(`says the file and the times, privacy ${privacy ? "on" : "off"}`, async () => {
      const { text } = await show(twice, privacy);
      expect(text).toContain("Read 1 file, 2 times");
      expect(text).not.toContain("2 files");
    });
  }

  it("counts the files of a longer run in both places", async () => {
    await show([...twice, read(3, "/r/src/b.ts")]);
    expect(slot().element().textContent).toContain("Read 2 files, 3 times");
    expect((await detailed()).match(/\d+ files?/gu)).toEqual(["2 files", "2 files"]);
  });

  it("says only the times where a call records no file", async () => {
    await show([read(1, "/r/src/b.ts"), read(2, "/r/src/c.ts", { filePaths: [] })]);
    expect(slot().element().textContent).toContain("Read 2 times");
    expect(await detailed()).not.toMatch(/\d+ files?/u);
  });
});

describe("grouped Search card under privacy", () => {
  it("keeps the counts, with no path, pattern or body", async () => {
    const { text, html } = await show([
      grep(1, "/r/src/hit-one.ts"),
      grep(2, LONG),
      grep(3, MULTI),
    ]);
    expect(text).toContain("Searched 3 times");
    expect(text).toContain("3 files");
    for (const out of [text, html]) expect(out).not.toMatch(/hit-one|long-end|\/r\/|\.ts\b/u);
    for (const out of [text, html]) {
      expect(out).not.toContain("BODY_SENTINEL_GREP");
      expect(out).not.toContain("PATTERN_SENTINEL");
      expect(out).not.toContain(LONG);
      expect(out).not.toContain("PATH_SENTINEL_LONG");
      expect(out).not.toContain("PATH_SENTINEL_MULTI");
    }
  });
});
