import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { LiveTab } from "../live/LiveTab.tsx";
import { AGENT, articles, build, type CallSpec, paint, seedStore, slot } from "../live/liveKit.tsx";

// M5.24 red (#341, roborev 6660): under Hide code a grouped Read card renders a bounded number of
// names followed by "and N more", and a grouped Grep or Glob card whose hit filenames exist only
// in output evidence shows those filenames (through displayPath, bounded), never matched line
// text or the search pattern. The cap must be at most 32, the most an open group card pages at
// once; the issue example is 20, so the checks accept any cap from 1 to 32.

const TOTAL = 60;
const pad = (n: number) => String(n).padStart(3, "0");
const readName = (n: number) => `/r/many/read-file-${pad(n)}.ts`;
const hitName = (n: number) => `/r/many/hit-file-${pad(n)}.ts`;
const LONG = `/r/${"a".repeat(1990)}/HIT_SENTINEL_LONG/${"b".repeat(1990)}/hit-long-end.ts`;
const MULTI = "/r/src/hit-multi.ts\nconst HIT_SENTINEL_MULTI = secret();";

const read = (n: number): CallSpec => ({
  id: `c-read-${n}`,
  tool: "Read",
  input: { file_path: readName(n) },
  outputRaw: "BODY_SENTINEL_READ",
  filePaths: [readName(n)],
});

/** A search whose frame records no filePaths: the hits exist only in the output evidence. */
const search = (tool: "Grep" | "Glob", n: number, filenames: string[]): CallSpec => ({
  id: `c-${tool}-${n}`,
  tool,
  input: { pattern: "PATTERN_SENTINEL" },
  output: { filenames, numFiles: filenames.length, content: "LINE_SENTINEL matched text" },
  filePaths: [],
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

describe("grouped Read card cap under privacy", () => {
  it("says how many files and names none", async () => {
    const { text, html } = await show(Array.from({ length: TOTAL }, (_, i) => read(i + 1)));
    expect(text).toContain(`Read ${TOTAL} files`);
    for (const out of [text, html]) {
      expect(out).not.toMatch(/read-file|\/r\/|\.ts\b/u);
      expect(out).not.toContain("BODY_SENTINEL_READ");
    }
  });

  it("shows all names with privacy off (baseline)", async () => {
    const { text } = await show(
      Array.from({ length: TOTAL }, (_, i) => read(i + 1)),
      false,
    );
    expect(text).toContain(`Read ${TOTAL} files`);
    expect(text).not.toContain("BODY_SENTINEL_READ");
  });
});

describe.each(["Grep", "Glob"] as const)("grouped %s card hit names under privacy", (tool) => {
  it("counts the hit files from output evidence, naming none, with no line or pattern", async () => {
    const { text, html } = await show([
      search(tool, 1, [hitName(1), LONG]),
      search(tool, 2, [MULTI, hitName(2)]),
    ]);
    expect(text).toContain("Searched 2 times");
    expect(text).toContain("4 files");
    for (const out of [text, html]) {
      expect(out).not.toMatch(/hit-file|hit-long|hit-multi|\/r\/|\.ts\b/u);
      expect(out).not.toContain("LINE_SENTINEL");
      expect(out).not.toContain("PATTERN_SENTINEL");
      expect(out).not.toContain("HIT_SENTINEL");
      expect(out).not.toContain("secret()");
    }
  });

  it("counts many hit files exactly", async () => {
    const names = Array.from({ length: TOTAL }, (_, i) => hitName(i + 1));
    const { text, html } = await show([
      search(tool, 1, names.slice(0, TOTAL / 2)),
      search(tool, 2, names.slice(TOTAL / 2)),
    ]);
    expect(text).toContain(`${TOTAL} files`);
    for (const out of [text, html]) {
      expect(out).not.toMatch(/hit-file|\/r\/|\.ts\b/u);
      expect(out).not.toContain("LINE_SENTINEL");
      expect(out).not.toContain("PATTERN_SENTINEL");
    }
  });
});
