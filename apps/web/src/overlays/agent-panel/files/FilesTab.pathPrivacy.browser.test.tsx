import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AGENT, build } from "../live/liveKit.tsx";
import { FilesTab } from "./FilesTab.tsx";

// M5.23 red (issue #338): under Hide code the Files tab must not carry content in a recorded
// path: not in the row text, the detail heading, the section aria-label, or any attribute.

const MULTI = "/r/src/a.ts\nconst PATH_SENTINEL_FILES = secret();\nexport {};";
const LONG = `/r/${"a".repeat(1990)}/PATH_SENTINEL_LONG/${"b".repeat(1990)}/end.ts`;

async function open(privacy: boolean, path: string) {
  const { calls, evidence } = build([{ id: "f1", tool: "Edit", filePaths: [path] }]);
  const frames = calls.map((data, i) => ({ id: i + 1, data }));
  const view = await render(
    <FilesTab agentId={AGENT} frames={frames} evidence={evidence} privacy={privacy} />,
  );
  await view.getByTestId("file-row").click();
  await expect.element(page.getByTestId("file-edits")).toBeVisible();
  const root = view.container;
  const label = page.getByTestId("file-edits").element().getAttribute("aria-label") ?? "";
  return { text: root.textContent ?? "", html: root.innerHTML, label };
}

/** Nothing a path is made of. */
const PARTS = ["/r/", "src", "a.ts", ".ts", "end.ts", "PATH_SENTINEL", "secret()"];

describe("Files tab paths under privacy", () => {
  it("shows the path in text and aria-label with privacy off (baseline)", async () => {
    const { text, label } = await open(false, "/r/src/a.ts");
    expect(text).toContain("/r/src/a.ts");
    expect(label).toBe("Edits to /r/src/a.ts");
  });

  it.each([
    ["a plain", "/r/src/a.ts"],
    ["a multi-line", MULTI],
    ["a 4,000 character", LONG],
  ])("numbers %s path and shows none of it", async (_, path) => {
    const { text, html, label } = await open(true, path);
    expect(text).toContain("File 1");
    expect(label).toBe("Edits to File 1");
    for (const out of [text, html, label]) {
      for (const part of PARTS) expect(out).not.toContain(part);
    }
    expect(html.length).toBeLessThan(5000);
  });

  it("gives a file the same number in the list and the open view, and keeps it", async () => {
    const { calls, evidence } = build([
      { id: "f1", tool: "Edit", filePaths: ["/r/first.ts"] },
      { id: "f2", tool: "Edit", filePaths: ["/r/second.ts"] },
    ]);
    const frames = calls.map((data, i) => ({ id: i + 1, data }));
    const tab = (shown: typeof frames) => (
      <FilesTab agentId={AGENT} frames={shown} evidence={evidence} privacy />
    );
    const view = await render(tab(frames.slice(0, 1)));
    await view.getByTestId("file-row").click();
    await view.rerender(tab(frames));
    const names = () =>
      [...view.container.querySelectorAll('[data-testid="file-row"]')].map(
        (row) => row.textContent ?? "",
      );
    // The newest is listed first; a file keeps the number it was first given.
    await expect.poll(names).toEqual(["File 21 edit", "File 11 edit"]);
    const open = page.getByTestId("file-edits").element();
    expect(open.getAttribute("aria-label")).toBe("Edits to File 1");
    expect(open.querySelector("h3")?.textContent).toBe("File 1");
  });
});
