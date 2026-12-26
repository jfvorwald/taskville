import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { LiveTab } from "../live/LiveTab.tsx";
import { AGENT, articles, build, paint, seedStore, slot } from "../live/liveKit.tsx";

// Issue #338, made stricter in M11.19 (brief 19d): under Hide code the hidden tool card carries no
// part of any path, in its text or its innerHTML (which also covers title, aria-label and href).

const MULTI = "/r/src/a.ts\nconst PATH_SENTINEL_LIVE = secret();\nexport {};";
const LONG = `/r/${"a".repeat(1990)}/PATH_SENTINEL_LONG/${"b".repeat(1990)}/end.ts`;

async function show(privacy: boolean, path: string) {
  const { calls, evidence } = build([{ id: "p1", tool: "Edit", filePaths: [path] }]);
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

describe("Live hidden card paths under privacy", () => {
  it("shows the path as recorded with privacy off (baseline)", async () => {
    const { text } = await show(false, "/r/src/a.ts");
    expect(text).toContain("/r/src/a.ts");
  });

  it.each([
    ["a plain", "/r/src/a.ts"],
    ["a multi-line", MULTI],
    ["a 4,000 character", LONG],
  ])("says a file was edited and shows none of %s path", async (_, path) => {
    const { text, html } = await show(true, path);
    expect(text).toContain("Edited a file");
    for (const out of [text, html]) {
      for (const part of ["/r/", "src", "a.ts", "end.ts", "PATH_SENTINEL", "secret()"]) {
        expect(out).not.toContain(part);
      }
      expect(out.length).toBeLessThan(1500);
    }
  });
});
