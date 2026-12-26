import { act } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import { eventLog } from "../../test/data/fake-city-engine.ts";
import { selectionStore } from "../city/interaction/selection.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import "../styles/tokens.css";
import {
  ARCHIVE,
  appEngine,
  backToLive,
  card,
  closeList,
  filterButton,
  hide,
  leaks,
  livingPage,
  MARKED_FILE,
  marked,
  member,
  mount,
  neighbours,
  openHistory,
  openList,
  panelName,
  panelTab,
  recording,
  row,
  rowName,
  rows,
  WAIT,
  withArchive,
} from "./livingMiniature.fixture.tsx";

// M11.19: privacy, namesakes and strict attribution.
// The engine is scripted; all data is synthetic.
vi.mock(
  "../audio/backend.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).audioBackend,
);
vi.mock("../audio/loops.ts", async () => (await import("./livingMiniature.mocks.tsx")).audioLoops);
vi.mock(
  "../../../engine/src/sources/git/watcher.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).watcher,
);
vi.mock(
  "../pairing/PairingNotice.tsx",
  async () => (await import("./livingMiniature.mocks.tsx")).pairingNotice,
);
vi.mock("../pairing/session.tsx", async (original) =>
  (await import("./livingMiniature.mocks.tsx")).pairingSession(await original()),
);

livingPage();

describe("privacy, everywhere and at once", () => {
  afterEach(() => getSettingsStore().set("privacyMode", false));

  async function opened(emit = eventLog("alpha")) {
    const harness = appEngine();
    harness.engine.add("alpha", marked(emit));
    harness.hold("alpha", "r1", "MKCOMMAND", "s2");
    const edit = { file_path: MARKED_FILE, old_string: "MKOLD", new_string: "MKNEW" };
    harness.told("lead", "f1", "Edit", MARKED_FILE, edit);
    harness.told("lead", "f2", "Read", "MKBARE.MKEXT", { file_path: "MKBARE.MKEXT" });
    // The list of projects says their roots.
    const served: typeof fetch = async (input, init) => {
      const response = await harness.fetch(input, init);
      if (new URL(String(input), location.origin).pathname !== "/v1/projects") return response;
      const { projects } = (await response.json()) as { projects: object[] };
      return Response.json({
        projects: projects.map((one) => ({ ...one, roots: ["/synthetic/MKROOT"] })),
      });
    };
    await mount(
      { ...harness, fetch: withArchive(served, "alpha", "MKARCHIVE") },
      {
        list: false,
      },
    );
    await expect.poll(() => leaks().join(), WAIT).toContain("MKNAME");
    return harness;
  }
  /** The whole page the moment privacy goes on, and no other moment. */
  async function hidden() {
    await hide(true);
    expect(leaks()).toEqual([]);
  }

  it("leaves no recorded word in the city, its cards or the agent list", async () => {
    const drawn: string[] = [];
    const real = CanvasRenderingContext2D.prototype.fillText;
    const spy = vi.spyOn(CanvasRenderingContext2D.prototype, "fillText");
    onTestFinished(() => spy.mockRestore());
    spy.mockImplementation(function (
      this: CanvasRenderingContext2D,
      ...args: Parameters<typeof real>
    ) {
      drawn.push(args[0]);
      real.apply(this, args);
    });
    const emit = eventLog("alpha");
    const harness = await opened(emit);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBeGreaterThanOrEqual(3);
    await hidden();
    // And what is drawn from then on, with what arrives after.
    drawn.length = 0;
    act(() =>
      harness.engine.publish(
        emit(
          "agent.registered",
          { sourceAgentId: "late", displayName: "MKLATE", role: "MKROLE", kind: "session" },
          { agentId: "late", at: 40 },
        ),
        emit("session.started", {}, { agentId: "late", sessionId: "s9", at: 40 }),
      ),
    );
    await expect.poll(() => rows().length, WAIT).toBeGreaterThanOrEqual(4);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(leaks()).toEqual([]);
    expect(drawn.join(" ")).not.toContain("MK");
  });

  it("leaves none once privacy is chosen in the settings", async () => {
    await opened();
    await openList();
    await row(/^MKNAME-lead,/).click(WAIT);
    await page.getByRole("button", { name: "Settings", exact: true }).click(WAIT);
    await page.getByRole("switch", { name: "Hide code in the city" }).click(WAIT);
    expect(getSettingsStore().getSnapshot().privacyMode).toBe(true);
    expect(leaks()).toEqual([]);
  });

  it("leaves none in the review card", async () => {
    await opened();
    const asking = () =>
      [...document.querySelectorAll<HTMLElement>("[data-card]")].find((one) =>
        one.textContent?.includes("MKCOMMAND"),
      );
    await expect.poll(asking, WAIT).toBeDefined();
    await userEvent.click(asking() as HTMLElement);
    await expect.poll(() => card()?.textContent, WAIT).toContain("MKCOMMAND");
    await hidden();
  });

  it.each(["Live", "Crew", "Files"])("leaves none in the panel's %s tab", async (tab) => {
    await opened();
    await openList();
    await row(/^MKNAME-lead,/).click(WAIT);
    await expect.poll(panelName, WAIT).toBe("MKNAME-lead");
    await page.getByRole("tab", { name: tab, exact: true }).click(WAIT);
    await expect.poll(panelTab, WAIT).toBe(tab.toLowerCase());
    if (tab === "Files") await page.getByTestId("file-row").first().click(WAIT);
    // What there is to hide is on the screen first: the file in Live and Files.
    if (tab !== "Crew") await expect.poll(() => leaks().join(), WAIT).toContain("MKFILE");
    await new Promise((resolve) => setTimeout(resolve, 500));
    await hidden();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(leaks()).toEqual([]);
  });

  it("leaves none in a recording", async () => {
    await opened();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
    await expect.poll(() => leaks().join(), WAIT).toContain("MKARCHIVE");
    await openList();
    await expect.poll(() => rows().length, WAIT).toBeGreaterThan(0);
    await hidden();
  });
});
describe("the same names under privacy", () => {
  afterEach(() => getSettingsStore().set("privacyMode", false));

  const heading = () => card()?.querySelector("h2")?.textContent ?? "";
  /** What each row calls its person, by whom it stands for. */
  const rowNames = () =>
    Object.fromEntries(rows().map((r) => [r.dataset.agentId as string, rowName(r)]));
  const face = (command: string) =>
    [...document.querySelectorAll<HTMLElement>("[data-card]")].find((one) =>
      one.textContent?.includes(command),
    );

  it("gives one person one name on the row, the review card, the panel and afterwards", async () => {
    getSettingsStore().set("privacyMode", true);
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    const before = rowNames();
    // A helper's row says what kind it is after its number.
    for (const name of Object.values(before)) {
      expect(name).toMatch(/^(Session \d+|Helper \d+( subagent)?)$/u);
    }
    expect(new Set(Object.values(before)).size).toBe(5);

    const asker = rows().find((r) => /Permission needed/u.test(r.textContent ?? ""));
    const asked = rowName(asker as HTMLElement);
    await userEvent.click(asker as HTMLElement);
    await expect.poll(heading, WAIT).toMatch(new RegExp(`^Project \\d+ · ${asked} · `, "u"));
    const project = heading().split(" · ")[0];

    const quiet = rows().find((r) => r !== asker && rowName(r).startsWith("Session"));
    const who = rowName(quiet as HTMLElement);
    await userEvent.click(quiet as HTMLElement);
    await expect.poll(panelName, WAIT).toMatch(new RegExp(`^Project \\d+ · ${who}$`, "u"));
    expect(project).toMatch(/^Project \d+$/u);

    await closeList();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBeGreaterThan(0);
    // A recording has its project's own IDs, so its people are matched by what they are called.
    for (const name of Object.values(rowNames())) expect(Object.values(before)).toContain(name);
    await closeList();
    await backToLive().click();
    await expect.poll(recording, WAIT).toBe(false);
    await openList();
    await expect.poll(rowNames, WAIT).toEqual(before);
  });

  it("says which namesake in the headings as the cards do", async () => {
    const harness = appEngine();
    const emit = eventLog("alpha");
    harness.engine.add("alpha", [
      member(emit, "one", "Scout"),
      member(emit, "two", "Scout"),
      emit("session.started", {}, { agentId: "one", sessionId: "s1", at: 0 }),
      emit("session.started", {}, { agentId: "two", sessionId: "s2", at: 300 }),
      emit(
        "request.opened",
        {
          requestId: "r1",
          kind: "permission",
          toolName: "Bash",
          inputPreview: JSON.stringify({ command: "pnpm lint" }),
        },
        { agentId: "one", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID },
      ),
    ]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    const names = rows().map(rowName);
    for (const name of names) expect(name).toMatch(/^Scout \d\d:\d\d$/u);
    const byAsking = (asks: boolean) =>
      rows().find((r) => /Permission needed/u.test(r.textContent ?? "") === asks) as HTMLElement;
    const asking = rowName(byAsking(true));
    const other = rowName(byAsking(false));
    await userEvent.click(byAsking(true));
    await expect.poll(heading, WAIT).toBe(asking);
    await userEvent.click(byAsking(false));
    await expect.poll(panelName, WAIT).toBe(other);
    expect(face("pnpm lint")?.textContent).toContain(asking.split(" ")[1]);
  });
});
describe("strict attribution", () => {
  it("is one rule for the count, what it opens, the page title and N", async () => {
    const harness = appEngine();
    const ask = (name: string, at: number, heuristic: boolean) => {
      const emit = eventLog(name);
      return [
        member(emit, "lead", `${name} lead`),
        emit("session.started", {}, { agentId: "lead", sessionId: "s1" }),
        emit(
          "request.opened",
          {
            requestId: "r1",
            kind: "permission",
            toolName: "Bash",
            ...(heuristic ? { heuristic: true } : {}),
          },
          { agentId: "lead", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID, at },
        ),
      ];
    };
    // Beta's is the older one, and only a guess says it is that agent's.
    harness.engine.add("alpha", ask("alpha", 20, false));
    harness.engine.add("beta", ask("beta", 10, true));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await closeList();
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    const need = () => page.getByRole("button", { name: /^\d+ needs? you$/ });
    await expect.element(need(), WAIT).toHaveTextContent("2 need you");

    try {
      act(() => getSettingsStore().set("strictAttribution", true));
      await expect.poll(() => document.title, WAIT).toBe("(1) Taskville");
      await expect.element(need(), WAIT).toHaveTextContent("1 needs you");
      await expect
        .element(page.getByRole("status", { name: /, 1 need(s)? you/ }), WAIT)
        .toBeInTheDocument();
      await expect
        .poll(() => filterButton("beta").element().textContent, WAIT)
        .toBe("Project beta");

      await need().click();
      await expect.poll(() => card()?.textContent, WAIT).toContain("alpha lead");
      act(() => selectionStore.select(null));
      for (let press = 0; press < 2; press++) {
        await userEvent.keyboard("n");
        await expect.poll(() => card()?.textContent, WAIT).toContain("alpha lead");
        expect(card()?.textContent).not.toContain("beta lead");
      }
    } finally {
      act(() => getSettingsStore().set("strictAttribution", false));
    }
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    await expect.element(need(), WAIT).toHaveTextContent("2 need you");
  });
});
