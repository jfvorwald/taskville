import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { at, eventLog } from "../../../../test/data/fake-city-engine.ts";
import type { Surface } from "../../../data/capabilities.ts";
import { initialState, reduce } from "../../../data/domain.ts";
import { localTime } from "../../../data/identity.ts";
import { createDataStore } from "../../../data/store.ts";
import "../../../styles/tokens.css";
import type { ProjectsSource } from "../../../wiring/agentWords.ts";
import { ListSource } from "../../agent-list/source.ts";
import { createAnchorSource } from "../../host/anchors.ts";
import type { OverlayProps } from "../../host/types.ts";
import { publishProjectNames } from "../../project-picker/registry.ts";
import { getSettingsStore } from "../../settings/store.ts";
import { AgentPanel } from "./AgentPanel.tsx";

// M11.36 (#654): the panel says where a session works, in the presenter's words and under its
// masks: two sessions of one user in one project are told apart by folder.

const FOLDER =
  "/synthetic/kite-fen/worktrees/a-rather-long-name-of-a-branch/packages/rendering/panels";
const FILE = `${FOLDER}/windward/canopy-layer.ts`;
const TITLE = "Mend the canopy";
/** Longer than a card's own limit for a folder, with a credential past it. */
const DEEP = `/synthetic/${"nested-worktree/".repeat(14)}`;
const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4)}`;
/** Folders with more than one space in a row, and what the panel may say of each. */
const SECRET = "a1B2c3D4e5".repeat(3);
const SPACED: Record<string, readonly [folder: string, shown: string]> = {
  Two: ["/synthetic/release  candidate", "/synthetic/release  candidate"],
  One: ["/synthetic/release candidate", "/synthetic/release candidate"],
  Key: [`/synthetic  x/bearer  ${SECRET}`, "/synthetic x/bearer [REDACTED:bearer-token]"],
  Odd: [`/synthetic  x/bearer \u200b ${SECRET}`, "/synthetic x/bearer [REDACTED:bearer-token]…"],
  Break: ["/synthetic  x/re\nlease", "/synthetic x/release"],
  Ends: [" /synthetic/release  candidate ", " /synthetic/release  candidate "],
  Below: ["/synthetic/release  candidate\n", "/synthetic/release candidate"],
  Beside: ["/synthetic/re \nlease", "/synthetic/re lease"],
  Tab: ["/synthetic/re \tlease", "/synthetic/re lease"],
  // Masked by the engine already: nothing here is hidden by the panel, so the spaces stay.
  Told: ["/synthetic  x/[REDACTED:bearer-token]", "/synthetic  x/[REDACTED:bearer-token]"],
};
const STARTED = localTime(at(1), Intl.DateTimeFormat().resolvedOptions().timeZone, true);

const emit = eventLog("p");
const member = (id: string, payload: Record<string, unknown>) =>
  emit(
    "agent.registered",
    { sourceAgentId: id, displayName: id, role: "main", ...payload },
    { agentId: id, sourceId: "claude-code" },
  );
const by = (agentId: string, sessionId: string) => ({
  agentId,
  sessionId,
  at: 1,
  sourceId: "claude-code",
});
const events = [
  member("Ada", { kind: "session" }),
  emit("session.started", { workingDirectory: FOLDER, title: TITLE }, by("Ada", "s1")),
  emit("activity.started", { activity: "implementing" }, by("Ada", "s1")),
  emit(
    "tool_call.started",
    { toolCallId: "c1", toolName: "Edit", filePaths: [FILE] },
    by("Ada", "s1"),
  ),
  member("scout", { kind: "subagent", parentAgentId: "Ada" }),
  emit("activity.started", { activity: "researching" }, by("scout", "s1")),
  emit("tool_call.started", { toolCallId: "c2", toolName: "Read" }, by("scout", "s1")),
  member("idle-scout", { kind: "subagent", parentAgentId: "Ada" }),
  member("Lin", { kind: "lead", teamId: "t1" }),
  emit("team.started", { teamId: "t1", leadAgentId: "Lin" }, by("Lin", "s2")),
  member("Bo", { kind: "teammate", teamId: "t1" }),
  member("Nil", { kind: "session" }),
  emit(
    "agent.registered",
    { sourceAgentId: "Old", displayName: "Old", role: "main", kind: "session" },
    { agentId: "Old", sourceId: "claude-code:transcript" },
  ),
  member("Deep", { kind: "session" }),
  emit("session.started", { workingDirectory: `${DEEP}${TOKEN}/end-one` }, by("Deep", "s3")),
  ...Object.entries(SPACED).flatMap(([id, [workingDirectory]]) => [
    member(id, { kind: "session" }),
    emit("session.started", { workingDirectory }, by(id, `s-${id}`)),
  ]),
];
const state = events.reduce(reduce, initialState("p"));

async function panel(
  agentId: string,
  surface: Surface = "browser",
  frame = { height: 700 },
  nameOf?: (projectId: string) => string | undefined,
) {
  const store = createDataStore({ now: () => Date.parse(at(30)) });
  store.setState({ projectId: "p", connection: "live", attention: [], state });
  const props: OverlayProps = {
    mode: "live",
    surface,
    selectors: {
      counts: { subscribe: () => () => {}, getSnapshot: () => ({ active: 0, needsYou: 0 }) },
    },
    selection: { selectedId: agentId, select: () => {} },
    anchors: createAnchorSource(),
    intents: { available: true, run: () => {} },
    settings: { get: (_k, f) => f, set: () => {} },
  };
  const listed = { all: () => [], nameOf } as unknown as ProjectsSource;
  return render(
    <ListSource.Provider value={nameOf === undefined ? null : { store, listed }}>
      <div style={{ position: "relative", width: "100%", height: frame.height }}>
        <AgentPanel {...props} store={store} renderTab={() => <p>feed</p>} />
      </div>
    </ListSource.Provider>,
  );
}

const part = (testid: string) =>
  document.querySelector<HTMLElement>(`[data-testid="agent-panel-${testid}"]`);
const said = (testid: string) => part(testid)?.textContent ?? null;
const PARTS = ["where", "folder", "title", "parent"] as const;
const all = () => PARTS.map(said);

const original = { width: window.innerWidth, height: window.innerHeight };
beforeEach(() => publishProjectNames([{ id: "p", name: "Kite Fen" }]));
afterEach(async () => {
  getSettingsStore().set("privacyMode", false);
  publishProjectNames([]);
  await page.viewport(original.width, original.height);
});

describe("where a session works", () => {
  it("says the project, runtime, start, folder and title of a session", async () => {
    await panel("Ada");
    expect(all()).toEqual([
      `Kite Fen · Claude Code · Started ${STARTED}`,
      FOLDER,
      `“${TITLE}”`,
      null,
    ]);
  });

  it("wraps a long folder and cuts none of it", async () => {
    await page.viewport(390, 844);
    await panel("Ada");
    const folder = part("folder") as HTMLElement;
    expect(folder.textContent).toBe(FOLDER);
    expect(folder.scrollWidth).toBeLessThanOrEqual(folder.clientWidth);
    const line = Number.parseFloat(getComputedStyle(folder).lineHeight);
    expect(folder.getBoundingClientRect().height).toBeGreaterThan(line * 1.5);
    expect(getComputedStyle(folder).direction).toBe("ltr");
  });

  it("cuts none of a folder longer than a card would say, and still masks it", async () => {
    await panel("Deep");
    const folder = said("folder") ?? "";
    expect(folder.startsWith(DEEP)).toBe(true);
    expect(folder.endsWith("/end-one")).toBe(true);
    expect(folder).not.toContain(TOKEN);
    expect(folder).not.toContain("a1B2c3");
  });

  it.each(Object.entries(SPACED))(
    "shows a folder's own spaces where nothing in it is hidden: %s",
    async (id, [, shown]) => {
      await panel(id);
      expect(part("folder")?.innerText).toBe(shown);
    },
  );

  it("names the runtime of a session read from its transcript", async () => {
    await panel("Old");
    expect(said("where")).toBe("Kite Fen · Claude Code");
  });

  it("says whose helper somebody is, and that the start is the session's", async () => {
    await panel("scout");
    expect(said("where")).toBe(`Kite Fen · Claude Code · Session started ${STARTED}`);
    expect(said("folder")).toBe(FOLDER);
    expect(said("parent")).toMatch(/^Helper of Ada\b/u);
  });

  it("names no folder for a helper that has run nothing yet", async () => {
    await panel("idle-scout");
    expect(said("folder")).toBeNull();
    expect(said("parent")).toMatch(/^Helper of Ada\b/u);
  });

  it("says whose teammate somebody is", async () => {
    await panel("Bo");
    expect(said("parent")).toMatch(/^Teammate of Lin\b/u);
  });

  it("has no line for what is not recorded", async () => {
    await panel("Nil");
    expect(all()).toEqual(["Kite Fen · Claude Code", null, null, null]);
  });

  it("has no project where its name has not been read", async () => {
    publishProjectNames([]);
    await panel("Nil");
    expect(said("where")).toBe("Claude Code");
  });

  it("takes the project's name from the city where the list of projects was not read", async () => {
    publishProjectNames([]);
    await panel("Nil", "browser", { height: 700 }, (id) => (id === "p" ? "Kite Fen" : undefined));
    expect(said("where")).toBe("Kite Fen · Claude Code");
  });

  it.each([
    ["under privacy", "browser" as const, true],
    ["on a watch", "watch" as const, false],
  ])("adds nothing %s", async (_, surface, privacy) => {
    getSettingsStore().set("privacyMode", privacy);
    for (const id of ["Ada", "scout", "Bo"]) {
      const view = await panel(id, surface);
      expect(all()).toEqual([null, null, null, null]);
      for (const hidden of ["synthetic", "canopy", "Kite Fen", STARTED, "Claude Code"]) {
        expect(view.container.innerHTML).not.toContain(hidden);
      }
      expect(part("file")?.getAttribute("tabindex") ?? null).toBeNull();
      await view.unmount();
    }
  });

  it("shows the whole of a file path on focus, and its end otherwise", async () => {
    await page.viewport(390, 844);
    await panel("Ada");
    const file = part("file") as HTMLElement;
    expect(file.textContent).toBe(FILE);
    expect(file.title).toBe(FILE);
    expect(file.scrollWidth).toBeGreaterThan(file.clientWidth);
    file.focus();
    expect(document.activeElement).toBe(file);
    expect(file.scrollWidth).toBeLessThanOrEqual(file.clientWidth);
    expect(getComputedStyle(file).whiteSpace).not.toBe("nowrap");
  });

  it.each([
    [1024, 768],
    [390, 844],
  ])("leaves the Live tab its room at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    // The room under the header, as the sidebar slot or the phone's sheet leaves it.
    await panel("scout", "browser", { height: Math.round(height * 0.6) });
    const slot = part("tab-slot") as HTMLElement;
    expect(slot.getBoundingClientRect().height).toBeGreaterThanOrEqual(120);
    const box = (part("live") ?? slot).getBoundingClientRect();
    const frame = (part("name") as HTMLElement).closest('[data-testid="agent-panel"]');
    expect(box.bottom).toBeLessThanOrEqual(
      (frame as HTMLElement).getBoundingClientRect().bottom + 1,
    );
  });
});
