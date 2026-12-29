import { act } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { getSettingsStore } from "../../settings/store.ts";
import { AGENT, type CallSpec, constrained, paint, seedStore } from "./liveKit.tsx";

// M10.04 (#489) item 2, red first. A pending permission request records its tool name, not a
// call. Contract: whenever no single running call of that tool can be identified, the request is
// its own last entry "Needs you: <Tool>" and no call is marked. That includes a tool with no
// running call at all (the M10.02 limitation: it showed no entry). One running call still takes
// the node itself (covered in LiveLogbookReview.browser.test.tsx).

const entries = () => page.getByTestId("logbook-entry");
const states = () =>
  entries()
    .elements()
    .map((el) => ({
      state: el.querySelector("[data-testid=entry-status]")?.getAttribute("data-state"),
      sentence: el.querySelector("[data-testid=entry-sentence]")?.textContent?.trim(),
    }));

describe("a pending permission request with no identifiable running call", () => {
  const SINCE = "2026-11-08T12:00:00Z";
  function pending(tool: string | undefined, guess = false, restarted = false) {
    const store = seedStore();
    const state = store.getState().state;
    if (!state) throw new Error("seed state absent");
    store.getState().applySnapshotState({
      ...state,
      sessions: {
        "nm-session": {
          id: "nm-session",
          agentId: AGENT,
          sourceId: "claude-code",
          provenance: "live",
          firstSeenAt: SINCE,
          startedAt: SINCE,
          startSeq: 1,
          workingDirectory: "/r",
          activity: { activity: "unknown", heuristic: false, since: SINCE },
        },
      },
      requests: {
        "nm-request": {
          id: "nm-request",
          agentId: AGENT,
          sessionId: "nm-session",
          kind: "permission",
          ...(tool === undefined ? {} : { toolName: tool }),
          answerable: true,
          openedAt: SINCE,
          state: "open",
          late: false,
          mergedRequestIds: [],
          ...(guess ? { heuristic: true as const } : {}),
          ...(restarted ? { restartedAt: SINCE } : {}),
        },
      },
    });
    store.setState({
      attention: [
        {
          agentId: AGENT,
          level: "needs_you",
          kind: "permission",
          since: SINCE,
          requestId: "nm-request",
          heuristic: guess,
        },
      ],
    });
    return store;
  }
  async function showPending(tool: string | undefined, specs: readonly CallSpec[]) {
    await render(constrained(specs, pending(tool), 1200));
    await paint();
    await expect.poll(() => entries().elements().length).toBeGreaterThan(0);
  }
  const done = (id: string, tool = "Bash"): CallSpec => ({
    id,
    tool,
    input: tool === "Bash" ? { command: `run ${id}` } : { file_path: `/r/${id}.ts` },
    filePaths: tool === "Bash" ? [] : [`/r/${id}.ts`],
    output: tool === "Bash" ? { stdout: "", stderr: "", interrupted: false } : undefined,
    durationMs: 4,
  });

  it("adds a last Needs you entry when the tool has no running call", async () => {
    await showPending("Bash", [done("nm-a"), done("nm-b")]);
    const all = states();
    expect(all.filter((s) => s.state === "needs-you")).toEqual([
      { state: "needs-you", sentence: "Needs you: Bash" },
    ]);
    expect(all.at(-1)?.sentence).toBe("Needs you: Bash");
    expect(all.filter((s) => s.state === "running")).toHaveLength(0);
  });

  it("adds it when the only running call is of a different tool", async () => {
    await showPending("Bash", [
      done("nm-c"),
      { id: "nm-run", tool: "Edit", input: { file_path: "/r/x.ts" }, phase: "running" },
    ]);
    const all = states();
    expect(all.filter((s) => s.state === "needs-you")).toEqual([
      { state: "needs-you", sentence: "Needs you: Bash" },
    ]);
    expect(all.filter((s) => s.state === "running")).toHaveLength(1);
  });

  // Finding 2 of roborev job 7699: a request without a tool name (for example a teammate
  // permission notification) still needs the user. Neutral label: plain "Needs you" (roborev 7713: the request may be an elicitation, not a permission).
  it("adds a neutral last Needs you entry when the request names no tool", async () => {
    await showPending(undefined, [done("nm-d"), done("nm-e")]);
    const all = states();
    expect(all.filter((s) => s.state === "needs-you")).toEqual([
      { state: "needs-you", sentence: "Needs you" },
    ]);
    expect(all.at(-1)?.sentence).toBe("Needs you");
    expect(all.filter((s) => s.state === "running")).toHaveLength(0);
  });

  // M11.58 (#789): kept over a restart of the engine it may have been answered since. That is a
  // guess about the wait, not about who asks, so strict attribution does not set it aside.
  it("says a request kept over a restart is only possibly waiting, under strict too", async () => {
    onTestFinished(() => getSettingsStore().set("strictAttribution", false));
    act(() => getSettingsStore().set("strictAttribution", true));
    await render(constrained([done("nm-h")], pending("Bash", false, true), 1200));
    await paint();
    const waiting = () =>
      page
        .getByText(/needs you/i)
        .elements()
        .map((el) => el.textContent);
    await expect.poll(() => waiting().length).toBeGreaterThan(0);
    for (const said of waiting()) expect(said).toMatch(/^Possibly needs you/);
  });

  // Breaks if the feed states a guess as a fact, or shows one that strict attribution sets aside
  // (review 483).
  it.each([
    ["as an entry of its own", [done("nm-f")]],
    ["on the running call", [{ ...done("nm-g"), phase: "running" as const }]],
  ])("says a guess is only possibly waiting, %s, and nothing under strict", async (_, specs) => {
    onTestFinished(() => getSettingsStore().set("strictAttribution", false));
    await render(constrained(specs, pending("Bash", true), 1200));
    await paint();
    const waiting = () =>
      page
        .getByText(/needs you/i)
        .elements()
        .map((el) => el.textContent);
    await expect.poll(() => waiting().length).toBeGreaterThan(1);
    for (const said of waiting()) expect(said).toMatch(/^Possibly needs you/);
    // On the row itself too: the banner above may be scrolled away, and its mark is the same as
    // that of a request known to be this agent's (review 486).
    const row = page.getByTestId("logbook-entry").filter({ hasText: /needs you/i });
    const seen = [...row.element().querySelectorAll("*")].filter(
      (el) =>
        el.childElementCount === 0 &&
        el.textContent?.startsWith("Possibly needs you") &&
        el.getBoundingClientRect().width > 1,
    );
    expect(seen).toHaveLength(1);
    act(() => getSettingsStore().set("strictAttribution", true));
    await expect.poll(waiting).toEqual([]);
    await expect.element(page.getByText("Open request action card")).not.toBeInTheDocument();
  });
});
