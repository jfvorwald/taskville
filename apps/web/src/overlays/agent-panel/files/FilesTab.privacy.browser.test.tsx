import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { EvidenceResponse } from "../../../../../engine/src/feed/evidence.ts";
import type { ToolCallFrame } from "../../../../../engine/src/feed/subscriber.ts";
import { initialState } from "../../../data/domain.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../../../data/project.ts";
import { createDataStore } from "../../../data/store.ts";
import { SessionProvider } from "../../../pairing/session.tsx";
import { createAnchorSource } from "../../host/anchors.ts";
import type { OverlayProps } from "../../host/types.ts";
import { getSettingsStore } from "../../settings/store.ts";
import { AgentPanel } from "../shell/AgentPanel.tsx";
import { FilesTab } from "./FilesTab.tsx";
import recorded from "./recorded-feed.fixture.json";

// M5.09 red round 3, item 2: the Files tab hides code bodies under Hide code. Two pins, so that
// reverting either half of the fix fails a test: FilesTab honours its `privacy` prop (unit), and
// the connected tab feeds it from the settings store's `privacyMode` (production boundary).

const fixture: {
  frames: { id: number; data: ToolCallFrame }[];
  evidence: Record<string, EvidenceResponse>;
} = JSON.parse(JSON.stringify(recorded));
const edit = fixture.frames.find((f) => f.data.toolName === "Edit" && f.data.phase === "succeeded");
if (!edit) throw new Error("recorded Edit missing");
const A = edit.data.agentId;
const NOTES = "/tmp/spike-s2/proj/notes.txt";
const SECRET = "files-privacy-session";
const BODY = fixture.evidence[edit.data.evidence.input?.id ?? ""]?.text ?? "";

describe("FilesTab privacy prop", () => {
  it("shows recorded bodies when privacy is off (baseline)", async () => {
    const view = await render(
      <FilesTab agentId={A} frames={fixture.frames} evidence={fixture.evidence} privacy={false} />,
    );
    await view.getByTestId("file-row").filter({ hasText: NOTES }).click();
    await expect.element(page.getByTestId("file-edits")).toMatchTextContent("BETA");
  });

  it("hides every body and path, keeping edit counts, when privacy is on", async () => {
    const view = await render(
      <FilesTab agentId={A} frames={fixture.frames} evidence={fixture.evidence} privacy />,
    );
    // notes.txt was touched first.
    const row = view.getByTestId("file-row").filter({ hasText: "File 1" });
    await expect.element(row).toHaveAttribute("data-edit-count", "1");
    await row.click();
    const panel = page.getByTestId("file-edits");
    await expect.element(panel).toMatchTextContent("Code hidden by the privacy setting");
    expect(panel.element().textContent).not.toContain("BETA");
    expect(panel.element().querySelector("pre")).toBeNull();
    expect(view.container.innerHTML).not.toMatch(/notes|hello|\.txt|spike-s2/u);
    expect(BODY).toContain("BETA");
  });
});

// Breaks if a file's number under privacy moves while the tab is open: it is all that names it.
describe("FilesTab numbers under privacy", () => {
  /** `edits` edits of one file, told at `id` onwards. The count says which file a row is. */
  const touched = (path: string, id: number, edits: number) =>
    Array.from({ length: edits }, (_, n) => ({
      id: id + n,
      data: { ...edit.data, toolCallId: `${path}:${n}`, filePaths: [`/synthetic/${path}.ts`] },
    }));
  /** Each row as its number and its edit count. */
  const numbered = () =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="file-row"]')]
      .map((row) => `${row.dataset.filePath} ${row.dataset.editCount}`)
      .sort();
  const one = touched("one", 10, 1);
  const two = touched("two", 20, 2);

  it("keeps each file's number, and gives a late start one of its own", async () => {
    const view = await render(<FilesTab agentId={A} frames={[...one, ...two]} privacy />);
    await view.getByTestId("file-row").filter({ hasText: "File 2" }).click();
    expect(numbered()).toEqual(["file-1 1", "file-2 2"]);

    // Told late, of something before either.
    await view.rerender(
      <FilesTab agentId={A} frames={[...one, ...two, ...touched("early", 1, 3)]} privacy />,
    );
    expect(numbered()).toEqual(["file-1 1", "file-2 2", "file-3 3"]);
    await expect
      .element(page.getByTestId("file-edits"))
      .toHaveAttribute("data-file-path", "file-2");

    // The first has gone from what is held: nothing takes its number over.
    await view.rerender(<FilesTab agentId={A} frames={[...two]} privacy />);
    expect(numbered()).toEqual(["file-2 2"]);
    await view.rerender(
      <FilesTab agentId={A} frames={[...two, ...touched("new", 30, 4)]} privacy />,
    );
    expect(numbered()).toEqual(["file-2 2", "file-4 4"]);
  });
});

describe("ConnectedFilesTab privacy", () => {
  beforeEach(() => {
    selectProject("spike");
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), location.origin);
      if (/^\/v1\/agents\/[^/]+\/feed$/.test(url.pathname)) {
        const frames = fixture.frames.filter((f) => f.data.agentId === A);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const f of frames)
                controller.enqueue(
                  new TextEncoder().encode(
                    `id: ${f.id}\nevent: toolcall\ndata: ${JSON.stringify(f.data)}\n\n`,
                  ),
                );
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.pathname.startsWith("/v1/evidence/")) {
        const id = decodeURIComponent(url.pathname.slice("/v1/evidence/".length));
        const body = fixture.evidence[id];
        return body ? Response.json(body) : new Response(null, { status: 404 });
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    getSettingsStore().set("privacyMode", false);
    selectProject(DEFAULT_PROJECT_ID);
  });

  async function open(shown: string = NOTES) {
    const store = createDataStore();
    store.getState().reset("spike");
    store.getState().applySnapshotState({
      ...initialState("spike"),
      agents: {
        [A]: {
          id: A,
          sourceId: "claude-code",
          kind: "subagent" as const,
          registered: true,
          connection: "connected" as const,
          toolCallCount: 0,
          consecutiveToolFailures: 0,
          firstSeenAt: "2026-10-31T12:00:00Z",
          lastSeenAt: "2026-10-31T12:01:00Z",
        },
      },
    });
    store.getState().setConnection("live");
    const props: OverlayProps & { initialTab: "files" } = {
      initialTab: "files",
      mode: "live",
      surface: "browser",
      selectors: {
        counts: { subscribe: () => () => {}, getSnapshot: () => ({ active: 0, needsYou: 0 }) },
      },
      selection: { selectedId: A, select: () => {} },
      anchors: createAnchorSource(),
      intents: { available: true, run: () => {} },
      settings: { get: (_key, fallback) => fallback, set: () => {} },
    };
    await render(
      <SessionProvider value={SECRET}>
        <AgentPanel {...props} store={store} />
      </SessionProvider>,
    );
    await page.getByRole("tab", { name: "Files", exact: true }).click();
    const row = page.getByTestId("file-row").filter({ hasText: shown });
    await expect.element(row, { timeout: 2500 }).toHaveAttribute("data-edit-count", "1");
    await row.click();
  }

  it("shows bodies when Hide code is off", async () => {
    await open();
    await expect.element(page.getByTestId("file-edits")).toMatchTextContent("BETA");
  });

  it("hides bodies when Hide code is on, and keeps the file row", async () => {
    getSettingsStore().set("privacyMode", true);
    await open("File 1");
    expect(document.body.innerHTML).not.toMatch(/notes|hello|\.txt|spike-s2/u);
    const panel = page.getByTestId("file-edits");
    await expect.element(panel).toMatchTextContent("Code hidden by the privacy setting");
    expect(panel.element().textContent).not.toContain("BETA");
  });
});
