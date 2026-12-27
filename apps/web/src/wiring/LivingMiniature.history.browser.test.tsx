import { Canvas } from "@react-three/fiber";
import { act } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import { eventLog, SECRET } from "../../test/data/fake-city-engine.ts";
import type { AgentView } from "../city/agents/types.ts";
import { crewAttribution } from "../city/crew/attention/attribution.ts";
import { TeamDecorations } from "../city/crew/teams/TeamDecorations.tsx";
import { selectionStore } from "../city/interaction/selection.ts";
import { filterProject, projectSelection } from "../data/project.ts";
import { forgetNumbers } from "../overlays/miniature/list.ts";
import "../styles/tokens.css";
import { createLiveCity } from "./liveCity.ts";
import {
  ALPHAS,
  ARCHIVE,
  ARCHIVE_LABEL,
  apart,
  appEngine,
  asks,
  BETAS,
  backToLive,
  box,
  card,
  cardsAsking,
  chosenFilters,
  closeList,
  filterButton,
  footLine,
  listed,
  livingPage,
  member,
  mount,
  neighbours,
  openHistory,
  openList,
  panelName,
  projectList,
  reachable,
  recording,
  remembered,
  row,
  rows,
  team,
  told,
  WAIT,
  withArchive,
} from "./livingMiniature.fixture.tsx";

// M11.19: History of one project, from the city of all.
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

describe("History of one project", () => {
  it("opens the filtered project's recording, whoever is open", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("alpha").click();
    await openList();
    await row(/^asker,/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");

    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await expect.poll(listed, WAIT).toEqual(ALPHAS);
    expect(chosenFilters()).toEqual(["Project alpha"]);
  });

  it("opens the recording of whoever is open where no filter is on", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await row(/^beta lead,/).click();
    await expect.poll(panelName, WAIT).toBe("beta lead");
    await openHistory();
    await expect.poll(listed, WAIT).toEqual(BETAS);
    expect(chosenFilters()).toEqual(["Project beta"]);
  });

  it.each(["alpha", "beta"])(
    "opens the project that changed last where nothing is chosen: %s",
    async (last) => {
      const harness = neighbours();
      await mount(harness);
      await expect.poll(() => rows().length, WAIT).toBe(5);
      const emit = last === "alpha" ? harness.alpha : harness.beta;
      act(() =>
        harness.engine.publish(
          emit("test.result", { passed: 1, failed: 0, skipped: 0 }, { agentId: "lead", at: 20 }),
        ),
      );
      await expect.poll(footLine, WAIT).toContain(`Project ${last}`);
      await openHistory();
      await expect.poll(listed, WAIT).toEqual(last === "alpha" ? ALPHAS : BETAS);
    },
  );

  it("changes whose recording it is from the header, and gives the live filter back", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("alpha").click();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await expect.poll(listed, WAIT).toEqual(ALPHAS);

    await closeList();
    await filterButton("beta").click();
    await openList();
    await expect.poll(listed, WAIT).toEqual(BETAS);
    expect(recording()).toBe(true);
    expect(chosenFilters()).toEqual(["Project beta"]);
    // The live filter is what it was: the recording's choice is its own.
    expect(remembered()).toBe("alpha");

    await backToLive().click();
    await expect.poll(recording, WAIT).toBe(false);
    await expect.poll(() => chosenFilters(), WAIT).toEqual(["Project alpha"]);
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
    await expect.poll(() => rows().length, WAIT).toBe(5);
    expect(harness.peak()).toBe(1);
  });

  // Breaks if the picker applies the default project each time it is mounted.
  it("reads the same project and keeps its recording across the desktop width", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    const read = () => projectSelection.getState().projectId;
    await expect.poll(read, WAIT).not.toBe("unsorted");
    const first = read();
    const other = first === "alpha" ? harness.beta : harness.alpha;
    // The other one now has the longer log, so the default would be another project by now.
    const busy = Array.from({ length: 30 }, (_, n) =>
      other("test.result", { passed: 1, failed: 0, skipped: 0 }, { agentId: "lead", at: 20 + n }),
    );
    act(() => harness.engine.publish(...busy));
    const crossed = async () => {
      for (const [width, height] of [
        [390, 844],
        [1440, 900],
      ] as const) {
        await page.viewport(width, height);
        await expect
          .element(
            page.getByRole(width < 1000 ? "combobox" : "group", { name: /^Projects?$/u }),
            WAIT,
          )
          .toBeInTheDocument();
        // Long enough for a list to be read and a default to be applied.
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    };
    await crossed();
    expect(read()).toBe(first);

    const own = first === "alpha" ? harness.alpha : harness.beta;
    act(() =>
      harness.engine.publish(
        own("test.result", { passed: 1, failed: 0, skipped: 0 }, { agentId: "lead", at: 60 }),
      ),
    );
    await expect.poll(footLine, WAIT).toContain(`Project ${first}`);
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await crossed();
    expect(read()).toBe(first);
    expect(recording()).toBe(true);
  });

  // Breaks if a first project list that answers late applies its default over a recording that
  // was asked for: History of the project already selected changes no selection by itself.
  it.each(["open", "loading"])(
    "keeps the recording of the selected project when the first list arrives, %s",
    async (state) => {
      const harness = appEngine();
      const stray = eventLog("unsorted");
      harness.engine.add("unsorted", [member(stray, "lead", "stray lead")], true);
      harness.engine.add("alpha", [member(eventLog("alpha"), "lead", "alpha lead")]);
      // Later than any time an earlier test's list left the page: History takes this project.
      act(() =>
        harness.engine.append(
          stray("test.result", { passed: 1, failed: 0, skipped: 0 }, { at: 90_000 }),
        ),
      );
      const list = harness.engine.hold((url) => url.endsWith("/v1/projects"));
      await mount(harness, { list: false });
      await openList();
      await expect.poll(() => rows().length, WAIT).toBe(2);
      await closeList();
      expect(list.held()).toBeGreaterThan(0);
      const events =
        state === "loading"
          ? harness.engine.hold((url) => url.includes("live%3Aunsorted/events"))
          : undefined;
      await openHistory();
      if (events === undefined) await expect.poll(recording, WAIT).toBe(true);
      else await expect.poll(() => events.held(), WAIT).toBeGreaterThan(0);
      list.release();
      // Long enough for the list to be read and a default to be applied.
      await new Promise((resolve) => setTimeout(resolve, 500));
      events?.release();
      await expect.poll(recording, WAIT).toBe(true);
      expect(projectSelection.getState().projectId).toBe("unsorted");
    },
  );

  it("has one way back to live, which says how many need you", async () => {
    const harness = neighbours();
    await mount(harness, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await expect.element(backToLive(), WAIT).toHaveTextContent("Back to live · 1 needs you");
    expect(page.getByRole("button", { name: /return live/i }).elements()).toEqual([]);
    act(() => harness.engine.publish(...asks(harness.alpha, "second", "r2")));
    await expect.element(backToLive(), WAIT).toHaveTextContent("Back to live · 2 need you");
  });

  it.each([
    [390, 844],
    [320, 640],
    [480, 360],
    [768, 1024],
  ])("keeps one calm row over the recording at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = neighbours();
    await mount(harness, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await expect.element(backToLive(), WAIT).toBeVisible();
    // No column of chips: the bell counts what other projects need.
    expect(
      page.getByRole("button", { name: /Back to Unsorted|^Project \w+: \d/u }).elements(),
    ).toEqual([]);
    await expect
      .element(page.getByRole("button", { name: "Live: 1 needs you" }), WAIT)
      .toBeVisible();
    // The list says whose recording it is, and offers no view of all of them.
    const list = () => projectList().element() as HTMLSelectElement;
    await expect
      .poll(() => [...list().options].map((o) => o.value), WAIT)
      .toEqual(["alpha", "beta"]);
    // The time and the way back stand on one row, under the header, clear of each other.
    const time = () => document.querySelector('[title^="HISTORY"]') as HTMLElement;
    const back = () => backToLive().element() as HTMLElement;
    await expect
      .poll(
        () => box(back()).top < box(time()).bottom && box(time()).top < box(back()).bottom,
        WAIT,
      )
      .toBe(true);
    expect(box(time()).right).toBeLessThanOrEqual(box(back()).left);
    expect(box(back()).right).toBeLessThanOrEqual(width);
    expect(box(back()).height).toBeGreaterThanOrEqual(44);
    expect(time().scrollWidth, "the time is whole").toBeLessThanOrEqual(time().clientWidth);
    expect(time().scrollHeight, "the time is whole").toBeLessThanOrEqual(time().clientHeight);
    // One line or two, it stands in the middle of its box.
    const words = document.createRange();
    words.selectNodeContents(time());
    const above = words.getBoundingClientRect().top - box(time()).top;
    const below = box(time()).bottom - words.getBoundingClientRect().bottom;
    expect(Math.abs(above - below), "the time is centred").toBeLessThanOrEqual(3);
    // The recording is of another day, which is said with its time.
    expect(time().textContent).toContain(new Date("2026-10-30T10:00:00Z").toLocaleDateString());
    // And nothing stands empty between the list and the recording's controls.
    const under = () => document.querySelector("#history-time")?.parentElement as HTMLElement;
    const reading = () => document.querySelector('[data-testid="reading-list"]');
    if (height >= 540) {
      await expect
        .poll(() => box(under()).top - box(reading() as Element).bottom, WAIT)
        .toBeLessThanOrEqual(8);
      expect(box(under()).top - box(reading() as Element).bottom).toBeGreaterThanOrEqual(0);
    }
  });

  it("says a moment of today by its time of day alone on a phone (M11.19)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-30T18:00:00Z"));
    try {
      await page.viewport(390, 844);
      await mount(neighbours(), { list: false });
      await openHistory();
      const time = () => document.querySelector('[title^="HISTORY"]') as HTMLElement;
      await expect.poll(() => time()?.textContent, WAIT).toMatch(/^HISTORY/);
      const day = new Date("2026-10-30T10:00:00Z").toLocaleDateString();
      expect(time().textContent).not.toContain(day);
      expect(time().title).toContain(day);
    } finally {
      vi.useRealTimers();
    }
  });
});
describe("History across projects", () => {
  /** Every text drawn on a canvas from now on: the city's words are sprites. */
  function drawnText() {
    const texts: string[] = [];
    const real = CanvasRenderingContext2D.prototype.fillText;
    const spy = vi.spyOn(CanvasRenderingContext2D.prototype, "fillText");
    onTestFinished(() => spy.mockRestore());
    spy.mockImplementation(function (
      this: CanvasRenderingContext2D,
      ...args: Parameters<typeof real>
    ) {
      texts.push(args[0]);
      real.apply(this, args);
    });
    return texts;
  }

  it("keeps the team of whoever a filter draws, and only its project's queues at Dispatch", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const mate = { agentId: "mate", sessionId: "s2" };
    harness.engine.add("alpha", [
      ...team("alpha", 2, alpha),
      alpha("session.started", { workingDirectory: "/synthetic/alpha" }, mate),
      alpha("request.opened", { requestId: "r2", kind: "permission", toolName: "Bash" }, mate),
    ]);
    harness.engine.add("beta", team("beta", 2));
    vi.stubGlobal("fetch", harness.fetch);
    const texts = drawnText();
    filterProject("beta");
    const city = createLiveCity("browser");
    const stop = city.start(
      SECRET,
      () => {},
      () => {},
    );
    try {
      const sceneId = (id: string) =>
        Object.keys(city.scene.getState().state?.agents ?? {}).find((key) => {
          const ref = city.ref(key);
          return ref?.projectId === "alpha" && ref.id === id;
        });
      await expect.poll(() => sceneId("lead"), WAIT).toBeDefined();
      const lead = sceneId("lead") as string;
      // The teammate asks, so is drawn; their lead is drawn once opened.
      selectionStore.select(lead);
      const dots = () => {
        const { state, attention } = city.drawn.getState();
        if (state === null) return undefined;
        const { agents, teams } = state;
        return crewAttribution({ agents, teams, attention }).dots[lead];
      };
      await expect.poll(dots, WAIT).toEqual([sceneId("mate")]);

      const views: AgentView[] = Object.values(city.drawn.getState().state?.agents ?? {}).map(
        (agent) => ({
          id: agent.id,
          kind: agent.kind,
          ...(agent.teamId === undefined ? {} : { teamId: agent.teamId }),
          activity: "idle",
          placement: { x: 0, y: 0, z: 0, heading: 0 },
        }),
      );
      const canvas = await render(
        <div style={{ width: 320, height: 240 }}>
          <Canvas frameloop="never">
            <TeamDecorations surface="browser" views={views} store={city.drawn} />
          </Canvas>
        </div>,
      );
      await expect.poll(() => texts, WAIT).toContain("beta secret errand 1");
      expect(texts.filter((text) => /alpha (secret|harbour)/u.test(text))).toEqual([]);
      await canvas.unmount();
    } finally {
      stop();
      vi.restoreAllMocks();
    }
  });

  const choose = async (project: string) => {
    if (window.innerWidth >= 1190) await filterButton(project).click(WAIT);
    else await userEvent.selectOptions(projectList(), project);
  };
  const cannotRead = () => new Response("{}", { status: 503 });
  const failed = () => page.getByText("Could not load this recording.");

  it.each([
    [1440, 900],
    [390, 844],
    [320, 640],
  ])(
    "stays in History when the next project's recording cannot be read, at %i x %i",
    async (width, height) => {
      await page.viewport(width, height);
      const harness = neighbours();
      await mount(harness, { list: false });
      await expect.element(backToLive()).not.toBeInTheDocument();
      await expect.poll(() => harness.open(), WAIT).toBe(1);
      await choose("alpha");
      await openHistory();
      await expect.poll(recording, WAIT).toBe(true);

      harness.engine.fail((url) => url.includes("live%3Abeta/events"), cannotRead, 1);
      await choose("beta");
      await expect.element(failed(), WAIT).toBeVisible();
      // Still in History, with nothing of the last recording under the new name.
      expect(recording()).toBe(false);
      expect(harness.cityUrls().at(-1)).toContain("observer=true");
      await expect.element(backToLive()).toBeVisible();
      expect(document.body.textContent).not.toContain("alpha lead");
      expect(rows()).toEqual([]);
      const again = page.getByRole("button", { name: "Try again" });
      for (const one of [failed().element(), again.element()]) {
        expect(apart(one, backToLive().element()), one.textContent ?? "").toBe(true);
      }
      expect(reachable(again.element())).toBe(true);
      expect(reachable(backToLive().element())).toBe(true);

      await again.click();
      await expect.poll(recording, WAIT).toBe(true);
      await openList();
      await expect.poll(listed, WAIT).toEqual(BETAS);
    },
  );

  it("can choose another recording after one could not be read", async () => {
    const harness = neighbours();
    await mount(harness, { list: false });
    await choose("alpha");
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    harness.engine.fail((url) => url.includes("live%3Abeta/events"), cannotRead, 1);
    await choose("beta");
    await expect.element(failed(), WAIT).toBeVisible();
    await choose("alpha");
    await expect.poll(recording, WAIT).toBe(true);
    await expect.element(failed()).not.toBeInTheDocument();
    await openList();
    await expect.poll(listed, WAIT).toEqual(ALPHAS);
  });

  it("stays live when the first recording cannot be read, also another project's", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await row(/^beta lead,/).click();
    await row(/^beta lead,/).click();
    act(() => selectionStore.select(null));
    act(() =>
      harness.engine.publish(
        harness.alpha("test.result", { passed: 1, failed: 0, skipped: 0 }, { at: 20 }),
      ),
    );
    await closeList();
    harness.engine.fail((url) => url.includes("live%3Aalpha/events"), cannotRead, 1);
    await openHistory();
    await expect.element(page.getByText("Could not load recording."), WAIT).toBeVisible();
    expect(recording()).toBe(false);
    await expect.element(backToLive()).not.toBeInTheDocument();
    await expect.poll(() => harness.cityUrls().at(-1), WAIT).not.toContain("observer=true");
  });

  // A source's clock can be far ahead: only the engine's own times order the projects.
  it.each(["read", "not read"])(
    "opens the project the engine heard last, with its latest events %s",
    async (tail) => {
      const harness = appEngine();
      const alpha = eventLog("alpha");
      const beta = eventLog("beta");
      const joins = { sourceAgentId: "lead", role: "dev", kind: "session" } as const;
      harness.engine.add("alpha", [
        alpha(
          "agent.registered",
          { ...joins, displayName: "alpha lead" },
          { agentId: "lead", at: 5, occurred: 100_000 },
        ),
      ]);
      harness.engine.add("beta", [
        beta(
          "agent.registered",
          { ...joins, displayName: "beta lead" },
          { agentId: "lead", at: 20 },
        ),
      ]);
      const held =
        tail === "not read"
          ? harness.engine.hold((url) => url.includes("/events?") && url.includes("limit="))
          : undefined;
      await mount(harness, { list: false });
      await openList();
      await expect.poll(() => rows().length, WAIT).toBe(2);
      await closeList();
      await openHistory();
      await expect.poll(recording, WAIT).toBe(true);
      await openList();
      await expect.poll(listed, WAIT).toEqual(["beta lead"]);
      held?.release();
    },
  );

  it.each([
    [1440, 900],
    [390, 844],
  ])(
    "offers a project the city holds though the list cannot be read again, at %i x %i",
    async (width, height) => {
      await page.viewport(width, height);
      const harness = appEngine();
      harness.engine.add("unsorted", [], true);
      await mount(harness, { list: false });
      await expect.poll(() => harness.open(), WAIT).toBe(1);
      await expect
        .element(page.getByRole("status", { name: /agents? active/ }), WAIT)
        .toBeInTheDocument();
      harness.engine.fail((url) => url.endsWith("/v1/projects"), cannotRead, 1_000);
      act(() => harness.engine.create("alpha", [member(eventLog("alpha"), "lead", "alpha lead")]));
      if (width < 1190) await expect.element(projectList(), WAIT).toBeVisible();
      await choose("alpha");
      await expect.poll(() => told(harness), WAIT).toBe("alpha");
    },
  );

  it.each([
    [768, 1024],
    [390, 844],
    [360, 740],
    [320, 640],
  ])("keeps the timeline choice and Back to live apart at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = appEngine();
    harness.engine.add("alpha", asks(eventLog("alpha"), "lead", "r1"));
    await mount({ ...harness, fetch: withArchive(harness.fetch, "alpha") }, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    const choice = page.getByLabelText("Timeline", { exact: true });
    await choice.selectOptions(ARCHIVE);
    const chip = () => document.querySelector('span[title^="HISTORY"]') as HTMLElement;
    await expect.poll(() => chip()?.title, WAIT).toContain(ARCHIVE_LABEL);
    const back = () => backToLive().element();
    await expect.poll(() => apart(choice.element(), back()), WAIT).toBe(true);
    expect(apart(chip(), back()), "the time").toBe(true);
    expect(reachable(choice.element()), "the choice").toBe(true);
    expect(reachable(back()), "the way back").toBe(true);
    await choice.click();
    await userEvent.keyboard("{Escape}");
    await expect.poll(recording, WAIT).toBe(true);
    await backToLive().click();
    await expect.poll(recording, WAIT).toBe(false);
  });
});
describe("a watch's card of a recorded request", () => {
  // Breaks if the project's name waits for that project's snapshot, which the city does not.
  it("says the project's name while its snapshot is still to come and no list is read", async () => {
    const harness = appEngine();
    harness.engine.add("crane", asks(eventLog("crane"), "stray", "r1"));
    harness.engine.add("heron", [member(eventLog("heron"), "lead", "heron lead")]);
    harness.engine.fail(
      (url) => url.endsWith("/v1/projects"),
      () => new Response("{}", { status: 503 }),
      1_000,
    );
    const snapshot = harness.engine.hold((url) => url.endsWith("/crane/snapshot"));
    // The filter left from before names the project: it has no button until its snapshot is in.
    window.localStorage.setItem("taskville.filter", "crane");
    await mount(harness, { list: false, surface: "watch" });
    await expect.poll(() => snapshot.held(), WAIT).toBeGreaterThan(0);
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await row(/^stray,/).click(WAIT);
    const facts = () => [...(card()?.querySelectorAll("dt, dd") ?? [])].map((e) => e.textContent);
    await expect.poll(() => facts().slice(0, 2), WAIT).toEqual(["Project", "Project crane"]);
    snapshot.release();
  });
});

describe("who History's picker and markers name", () => {
  // Breaks if an ID stands where a name is missing or blank, or two nobody's cannot be told apart.
  it("says Unknown, each told apart as the cards tell them, and keeps the ID as the key", async () => {
    const harness = appEngine();
    const emit = eventLog("alpha");
    const joins = (agentId: string, displayName: string, kind: string, parent?: string) =>
      emit(
        "agent.registered",
        {
          sourceAgentId: agentId,
          displayName,
          role: "dev",
          kind,
          ...(parent === undefined ? {} : { parentAgentId: parent }),
        },
        { agentId },
      );
    const asked = (agentId: string, requestId: string) =>
      emit(
        "request.opened",
        { requestId, kind: "permission", toolName: "Bash" },
        { agentId, sessionId: `s-${agentId}`, sourceId: BRIDGE_SOURCE_ID },
      );
    harness.engine.add("alpha", [
      joins("id-lead", "kite keeper", "session"),
      joins("id-blank", "   ", "subagent", "id-lead"),
      // Heard of by a request and never registered.
      asked("id-ghost-one", "r1"),
      asked("id-ghost-two", "r2"),
    ]);
    await mount(harness, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);

    const picker = () => page.getByRole("combobox", { name: "Agent", exact: true });
    const options = () =>
      [...(picker().element() as HTMLSelectElement).options]
        .slice(1)
        .map((o) => ({ id: o.value, name: o.textContent ?? "" }));
    await expect.poll(() => options().length, WAIT).toBe(4);
    expect(
      options()
        .map((o) => o.id)
        .sort(),
    ).toEqual(["id-blank", "id-ghost-one", "id-ghost-two", "id-lead"]);
    const names = () => options().map((o) => o.name);
    await expect.poll(() => new Set(names()).size, WAIT).toBe(4);
    expect(names().filter((name) => /^Unknown \S/u.test(name))).toHaveLength(3);
    expect(names().join()).not.toContain("id-");

    const labels = (selector: string) =>
      [...document.querySelectorAll(selector)].map((e) => e.getAttribute("aria-label") ?? "");
    const marked = () => labels("button[data-marker]");
    await expect.poll(() => marked().length, WAIT).toBeGreaterThan(0);
    expect(marked().join()).toContain("Unknown ");
    expect(marked().join()).not.toContain("id-");
    const bars = () => labels('[aria-label="Subagent runs"] [role="img"]');
    await expect.poll(() => bars().length, WAIT).toBe(1);
    const blank = options().find((o) => o.id === "id-blank")?.name ?? "";
    expect(bars()[0]).toContain(`${blank} · `);
    expect(bars()[0]).not.toContain("id-");
  });

  // Breaks if the city's earlier names leave two people reading as one where the recording
  // names them the same.
  it("tells apart two the recording names the same, known earlier by different names", async () => {
    const harness = appEngine();
    const emit = eventLog("alpha");
    const joins = (agentId: string, displayName: string) =>
      emit(
        "agent.registered",
        { sourceAgentId: agentId, displayName, role: "dev", kind: "session" },
        { agentId },
      );
    harness.engine.add("alpha", [
      joins("id-tern", "tern warden"),
      joins("id-gull", "gull warden"),
      joins("id-tern", "puffin warden"),
      joins("id-gull", "puffin warden"),
      // Each asks once, so that each has a marker.
      ...["id-tern", "id-gull"].map((agentId) =>
        emit(
          "request.opened",
          { requestId: `r-${agentId}`, kind: "permission", toolName: "Bash" },
          { agentId, sessionId: `s-${agentId}`, sourceId: BRIDGE_SOURCE_ID },
        ),
      ),
    ]);
    await mount(harness, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    // To where the city knows the two by their first names, and the cards say so.
    (page.getByRole("slider", { name: "Timeline time" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Home}");
    await openList();
    await expect.poll(listed, WAIT).toEqual(["tern warden"]);
    await closeList();
    (page.getByRole("slider", { name: "Timeline time" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    await openList();
    await expect.poll(listed, WAIT).toEqual(["gull warden", "tern warden"]);
    await closeList();

    const picker = () => page.getByRole("combobox", { name: "Agent", exact: true });
    const names = () =>
      [...(picker().element() as HTMLSelectElement).options]
        .slice(1)
        .map((o) => o.textContent ?? "");
    await expect.poll(() => names().length, WAIT).toBe(2);
    for (const name of names()) expect(name).toMatch(/^puffin warden \S/u);
    expect(new Set(names()).size).toBe(2);
    const marked = [...document.querySelectorAll("button[data-marker]")].map(
      (e) => e.getAttribute("aria-label") ?? "",
    );
    for (const name of names()) expect(marked.join()).toContain(name);
  });
});

describe("which project History opens", () => {
  const joins = { role: "dev", kind: "session" } as const;

  /**
   * Two projects: `more` holds more, `later` changed later. The names a list has told stay with
   * the page, so a test that goes by what the page knows names projects of its own.
   */
  const cranes = ({ later = "crane", more = "heron", asking = false } = {}) => {
    const harness = appEngine();
    const crane = eventLog(later);
    const heron = eventLog(more);
    const lead = (emit: typeof crane, name: string, at: number) =>
      emit(
        "agent.registered",
        { ...joins, sourceAgentId: "lead", displayName: `${name} lead` },
        { agentId: "lead", at },
      );
    if (asking) harness.engine.add("unsorted", asks(eventLog("unsorted"), "stray", "r1"), true);
    harness.engine.add(later, [lead(crane, later, 30)]);
    harness.engine.add(more, [
      lead(heron, more, 10),
      ...[11, 12, 13].map((at) =>
        heron("test.result", { passed: 1, failed: 0, skipped: 0 }, { agentId: "lead", at }),
      ),
    ]);
    const asked: string[] = [];
    const fetcher: typeof fetch = (input, init) => {
      asked.push(String(input));
      return harness.fetch(input, init);
    };
    const listReads = () => asked.filter((url) => url.endsWith("/v1/projects")).length;
    const timelineLists = () => asked.filter((url) => url.endsWith("/timelines")).length;
    return { ...harness, fetch: fetcher, listReads, timelineLists, crane };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
  const historyButton = () => page.getByRole("button", { name: "History", exact: true });
  /** The city with its snapshots, neither a list nor a tail answered yet. */
  const unanswered = async (harness: ReturnType<typeof cranes>, agents = 2) => {
    const list = harness.engine.hold((url) => url.endsWith("/v1/projects"));
    const tails = harness.engine.hold((url) => url.includes("/events?") && url.includes("limit="));
    await mount(harness, { list: false });
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(agents);
    await closeList();
    return { list, tails };
  };

  // Breaks if History chooses before anything has said which project changed last.
  it("asks which project changed last, where nothing has said so yet", async () => {
    const harness = cranes();
    const held = await unanswered(harness);
    await openHistory();
    await settle();
    held.list.release();
    await settle();
    // The recording is read by the same address as the tails.
    held.tails.release();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await expect.poll(listed, WAIT).toEqual(["crane lead"]);
  });

  // Breaks if a slow list holds History for longer than 5 s, or is not waited for at all.
  it("goes by what the page knows where the list takes over 5 s", async () => {
    const harness = cranes();
    const held = await unanswered(harness);
    await openHistory();
    const from = performance.now();
    await settle();
    expect(recording()).toBe(false);
    held.tails.release();
    await expect.poll(recording, WAIT).toBe(true);
    const waited = performance.now() - from;
    expect(waited).toBeGreaterThan(4_500);
    expect(waited).toBeLessThan(15_000);
    held.list.release();
  });

  // Breaks if History forgets what the page heard when the engine cannot say.
  it("goes by what the page knows where the list cannot be read", async () => {
    const harness = cranes({ later: "wren", more: "gannet" });
    harness.engine.fail(
      (url) => url.endsWith("/v1/projects"),
      () => new Response("{}", { status: 503 }),
      1_000,
    );
    const tails = harness.engine.hold((url) => url.includes("/events?") && url.includes("limit="));
    await mount(harness, { list: false });
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(2);
    act(() =>
      harness.engine.publish(
        harness.crane(
          "tool_call.started",
          { toolCallId: "t9", toolName: "Bash", summary: "weigh the kites" },
          { agentId: "lead", sessionId: "s1", at: 40 },
        ),
      ),
    );
    const said = () =>
      rows()
        .map((r) => r.textContent)
        .join();
    await expect.poll(said, WAIT).toContain("kites");
    await closeList();
    await openHistory();
    await settle();
    tails.release();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await expect.poll(listed, WAIT).toEqual(["wren lead"]);
  });

  // Breaks if a choice already made waits for the engine, or asks it anything.
  it.each(["a filter", "somebody open"])("opens at once with %s, asking nothing", async (made) => {
    const harness = cranes();
    await mount(harness, { list: false });
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(2);
    if (made === "somebody open") await row(/^heron lead,/).click();
    await closeList();
    if (made === "a filter") await filterButton("heron").click();
    await settle();
    const reads = harness.listReads();
    const list = harness.engine.hold((url) => url.endsWith("/v1/projects"));
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    expect(harness.listReads()).toBe(reads);
    await openList();
    await expect.poll(listed, WAIT).toEqual(["heron lead"]);
    list.release();
  });

  // Breaks if the late answer moves somebody who has done something else by then.
  it.each([
    "opens a live request in the selected project",
    "opens a person",
    "chooses a project",
    "chooses the selected project",
    "presses History again",
    "presses H again",
    "leaves by Escape",
  ])("gives up the wait for the list when the viewer %s", async (does) => {
    const harness = cranes({ asking: true });
    const held = await unanswered(harness, 3);
    held.tails.release();
    expect(projectSelection.getState().projectId).toBe("unsorted");
    await openHistory();
    await settle();
    expect(recording()).toBe(false);
    if (does === "opens a live request in the selected project") {
      await page.getByRole("button", { name: /^1 needs you$/u }).click({ timeout: 5_000 });
    } else if (does === "opens a person") {
      await openList();
      await row(/^heron lead,/).click();
    } else if (does === "chooses a project") await filterButton("heron").click();
    else if (does === "chooses the selected project") await filterButton("unsorted").click();
    else if (does === "presses History again") await historyButton().click({ timeout: 3_000 });
    else await userEvent.keyboard(does === "presses H again" ? "h" : "{Escape}");
    held.list.release();
    await settle();
    await settle();
    expect(recording()).toBe(false);
    // No recording was so much as asked for.
    expect(harness.timelineLists()).toBe(0);
    if (does === "opens a live request in the selected project") {
      expect(projectSelection.getState().projectId).toBe("unsorted");
      expect(card()?.textContent).toContain("Bash");
    }
    // Asked again, History answers.
    if (does.startsWith("presses") || does.startsWith("leaves")) {
      await openHistory();
      await expect.poll(recording, WAIT).toBe(true);
    }
  });

  // Breaks if the recording, read for the project already selected, lands on top of a live
  // request opened while it was on its way (review 450 of #586).
  it.each([
    ["presses the header's count", false],
    ["presses N", false],
    ["presses the request's number", false],
    ["clicks the request's card", false],
    ["presses the header's count", true],
    ["presses N", true],
  ])(
    "stays live when the viewer %s while the recording loads, open already: %s",
    async (does, open) => {
      // Numbers last as long as the page does, and one of the keys below is number 1.
      forgetNumbers();
      const harness = cranes({ asking: true });
      await mount(harness, { list: false });
      await filterButton("unsorted").click(WAIT);
      const count = page.getByRole("button", { name: /^1 needs you$/u });
      if (open) {
        await count.click(WAIT);
        await expect.poll(card, WAIT).not.toBeNull();
      } else await expect.element(count, WAIT).toBeVisible();
      await expect.poll(() => cardsAsking(true).length, WAIT).toBeGreaterThan(0);
      // The city has its tail already: what is held now is the recording's own read.
      await settle();
      const events = harness.engine.hold((url) => url.includes("live%3Aunsorted/events"));
      await openHistory();
      await expect.poll(() => events.held(), WAIT).toBeGreaterThan(0);
      if (does === "presses the header's count") await count.click({ timeout: 5_000 });
      else if (does === "clicks the request's card")
        await page.elementLocator(cardsAsking(true)[0] as HTMLElement).click({ timeout: 5_000 });
      else await userEvent.keyboard(does === "presses N" ? "n" : "1");
      events.release();
      await settle();
      await settle();
      expect(recording()).toBe(false);
      expect(card()?.textContent).toContain("Bash");
    },
  );

  // Breaks if a watch, which reads no tail, forgets when a project whose events it missed
  // last did anything.
  it("opens on a watch the project whose missed events a snapshot replaced", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    const lead = (emit: typeof alpha, id: string, at: number) =>
      emit(
        "agent.registered",
        { ...joins, sourceAgentId: "lead", displayName: `${id} lead` },
        { agentId: "lead", at },
      );
    harness.engine.add("alpha", [lead(alpha, "alpha", 5)]);
    harness.engine.add("beta", [lead(beta, "beta", 20)]);
    const asked: string[] = [];
    const fetcher: typeof fetch = (input, init) => {
      asked.push(String(input));
      return harness.fetch(input, init);
    };
    await mount({ fetch: fetcher }, { list: false, surface: "watch" });
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await closeList();
    const of = (end: string) => asked.filter((url) => url.endsWith(end)).length;
    const snapshots = of("/alpha/snapshot");

    act(() => {
      harness.engine.append(
        alpha(
          "tool_call.started",
          { toolCallId: "t9", toolName: "Bash", summary: "weigh the kites" },
          { agentId: "lead", sessionId: "s1", at: 40 },
        ),
      );
      harness.engine.gap("alpha");
    });
    await expect.poll(() => of("/alpha/snapshot"), WAIT).toBe(snapshots + 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // A watch reads no tail for this.
    expect(asked.filter((url) => url.includes("/v1/timelines/"))).toEqual([]);

    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await expect.poll(listed, WAIT).toEqual(["alpha lead"]);
  });

  // Breaks if History chooses by the old times while what would give the new ones is still on
  // its way: a paired window's tail, which may also never come, or the list.
  it.each(["on its way", "not to be had", "never read, on a watch"])(
    "opens the project a snapshot brought up to date, its tail %s",
    async (tail) => {
      const harness = appEngine();
      const alpha = eventLog("alpha");
      const beta = eventLog("beta");
      const lead = (emit: typeof alpha, id: string, at: number) =>
        emit(
          "agent.registered",
          { ...joins, sourceAgentId: "lead", displayName: `${id} lead` },
          { agentId: "lead", at },
        );
      // Later than any time an earlier test's list left the page.
      harness.engine.add("alpha", [lead(alpha, "alpha", 95_000)]);
      harness.engine.add("beta", [lead(beta, "beta", 96_000)]);
      const asked: string[] = [];
      const fetcher: typeof fetch = (input, init) => {
        asked.push(String(input));
        return harness.fetch(input, init);
      };
      const watch = tail === "never read, on a watch" ? { surface: "watch" as const } : {};
      await mount({ fetch: fetcher }, { list: false, ...watch });
      await openList();
      await expect.poll(() => rows().length, WAIT).toBe(2);
      await closeList();
      const of = (end: string) => asked.filter((url) => url.endsWith(end)).length;
      const snapshots = of("/alpha/snapshot");
      // Long enough for the lists the page reads at the start.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const lists = harness.engine.hold((url) => url.endsWith("/v1/projects"));
      const isTail = (url: string) => url.includes("live%3Aalpha/events");
      const held = tail === "on its way" ? harness.engine.hold(isTail) : undefined;
      const unread = () => new Response("{}", { status: 503 });
      let down = tail === "not to be had";
      harness.engine.fail((url) => down && isTail(url), unread, 1_000);

      act(() => {
        harness.engine.append(
          alpha(
            "tool_call.started",
            { toolCallId: "t9", toolName: "Bash", summary: "weigh the kites" },
            { agentId: "lead", sessionId: "s1", at: 97_000 },
          ),
        );
        harness.engine.gap("alpha");
      });
      await expect.poll(() => of("/alpha/snapshot"), WAIT).toBe(snapshots + 1);
      // Long enough for the snapshot to be taken up.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await openHistory();
      await new Promise((resolve) => setTimeout(resolve, 300));
      // Up again for the recording alone, which is chosen once the list is read.
      down = false;
      lists.release();
      await new Promise((resolve) => setTimeout(resolve, 300));
      // The recording is read by the same address as the tail.
      held?.release();
      await expect.poll(recording, WAIT).toBe(true);
      await openList();
      await expect.poll(listed, WAIT).toEqual(["alpha lead"]);
    },
  );

  it("opens the project whose event the city applied last, its recent events not read", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    harness.engine.add("alpha", [
      alpha(
        "agent.registered",
        { ...joins, sourceAgentId: "lead", displayName: "alpha lead" },
        { agentId: "lead", at: 5 },
      ),
    ]);
    harness.engine.add("beta", [
      beta(
        "agent.registered",
        { ...joins, sourceAgentId: "lead", displayName: "beta lead" },
        { agentId: "lead", at: 20 },
      ),
    ]);
    const held = harness.engine.hold((url) => url.includes("/events?") && url.includes("limit="));
    await mount(harness, { list: false });
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(2);
    // Heard by the city after the list was read, and after beta's.
    act(() =>
      harness.engine.publish(
        alpha(
          "tool_call.started",
          { toolCallId: "t9", toolName: "Bash", summary: "weigh the kites" },
          { agentId: "lead", sessionId: "s1", at: 40 },
        ),
      ),
    );
    await expect
      .poll(
        () =>
          rows()
            .map((r) => r.textContent)
            .join(),
        WAIT,
      )
      .toContain("kites");
    await closeList();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await expect.poll(listed, WAIT).toEqual(["alpha lead"]);
    held.release();
  });

  it.each([
    [1440, 900, true],
    [1440, 900, false],
  ])(
    "offers an Unsorted that has said something, the list never read (%i x %i, %s)",
    async (width, height, active) => {
      await page.viewport(width, height);
      const harness = appEngine();
      const stray = eventLog("unsorted");
      harness.engine.add(
        "unsorted",
        active
          ? [member(stray, "lead", "stray lead"), stray("agent.connected", {}, { agentId: "lead" })]
          : [],
        true,
      );
      harness.engine.add("alpha", [member(eventLog("alpha"), "lead", "alpha lead")]);
      harness.engine.add("beta", [member(eventLog("beta"), "lead", "beta lead")]);
      harness.engine.fail(
        (url) => url.endsWith("/v1/projects"),
        () => new Response("{}", { status: 503 }),
        1_000,
      );
      await mount(harness, { list: false });
      await expect.element(filterButton("alpha"), WAIT).toBeVisible();
      await expect.element(filterButton("beta"), WAIT).toBeVisible();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(filterButton("unsorted").query() !== null).toBe(active);
    },
  );
});
describe("History at every size", () => {
  const COMMAND = "pnpm test -- canopy";
  const NAME = "Brindlefin the cartographer";
  /** A lead with a request whose command the city can say. */
  function waiting() {
    const harness = appEngine();
    const emit = eventLog("kite-fen");
    // Namesakes, so that the card says which one by its start time.
    harness.engine.add("kite-fen", [
      // A long name and a namesake: who, where and how long take two lines of the card.
      member(emit, "lead", NAME),
      member(emit, "second", NAME),
      emit(
        "request.opened",
        {
          requestId: "r1",
          kind: "permission",
          toolName: "Bash",
          inputPreview: JSON.stringify({ command: COMMAND }),
        },
        { agentId: "lead", sourceId: BRIDGE_SOURCE_ID },
      ),
    ]);
    return harness;
  }
  const chip = () => document.querySelector('span[title^="HISTORY"]') as HTMLElement;
  async function recorded(harness: ReturnType<typeof appEngine>) {
    await mount(harness, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
  }

  it.each([
    [480, 360],
    [667, 375],
    [320, 480],
  ])("shows a recorded request's words whole at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    await recorded(waiting());
    const slots = () => document.querySelector('[data-testid="compact-slots"]') as HTMLElement;
    const card = () => slots()?.querySelector("[data-card]") as HTMLElement;
    await expect.poll(() => card()?.textContent, WAIT).toContain(COMMAND);
    /** How far what the card says reaches past the card, or the card past its row. */
    const cut = () =>
      Math.max(
        card().scrollHeight - card().clientHeight,
        box(card()).bottom - box(slots()).bottom,
        // A line that is squeezed holds more than it shows. The text for readers alone is 1 px.
        ...[...card().querySelectorAll<HTMLElement>("*")].flatMap((part) => [
          box(part).bottom - box(card()).bottom,
          part.clientHeight > 1 ? part.scrollHeight - part.clientHeight : 0,
        ]),
      );
    // Measured once the recording's controls have taken their room at the foot.
    const foot = () => document.querySelector('input[type="range"]')?.parentElement as HTMLElement;
    await expect.poll(() => box(slots()).bottom <= box(foot()).top, WAIT).toBe(true);
    await expect.poll(() => card().textContent, WAIT).toContain(" #");
    await document.fonts.ready;
    expect(cut()).toBeLessThanOrEqual(1);
    expect(cut()).toBeLessThanOrEqual(1);
  });

  it.each([
    [390, 844],
    [480, 360],
    [768, 1024],
  ])("keeps the recording's time off the edge of its box at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    await recorded(waiting());
    const inset = () => {
      const range = document.createRange();
      range.selectNodeContents(chip());
      return range.getBoundingClientRect().left - box(chip()).left;
    };
    await expect.poll(inset, WAIT).toBeGreaterThanOrEqual(8);
  });

  async function recordedWithArchive(width: number, height: number) {
    await page.viewport(width, height);
    const harness = waiting();
    await recorded({ ...harness, fetch: withArchive(harness.fetch, "kite-fen") });
    await expect.poll(() => document.querySelector("#history-speed"), WAIT).not.toBeNull();
    await document.fonts.ready;
  }

  // Both rows under the header end where "Back to live" does.
  it.each([
    [768, 1024],
    [390, 844],
  ])("ends the recording's choice where the row above ends at %i x %i", async (width, height) => {
    await recordedWithArchive(width, height);
    const choice = () => page.getByLabelText("Timeline", { exact: true }).element();
    const back = () => page.getByRole("button", { name: /^Back to live/u }).element();
    await expect.poll(() => Math.round(box(choice()).right - box(back()).right), WAIT).toBe(0);
  });

  it("keeps playback speed beside its list at every width", async () => {
    await recordedWithArchive(768, 1024);
    const middle = (element: Element) => (box(element).top + box(element).bottom) / 2;
    const list = () => document.querySelector("#history-speed") as Element;
    const label = () => document.querySelector('label[for="history-speed"]') as Element;
    const apart: number[] = [];
    // A row of controls is full at one width or another, whatever stands in it.
    for (let width = 320; width <= 1180; width += 20) {
      await page.viewport(width, 1024);
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      if (Math.abs(middle(list()) - middle(label())) > 2) apart.push(width);
    }
    expect(apart).toEqual([]);
  });

  it.each([
    [1440, 900],
    [1190, 720],
  ])("keeps the camera and the recording's box apart at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    await recorded(waiting());
    const camera = () => page.getByRole("group", { name: "Camera" }).element();
    const controlsBox = () =>
      document.querySelector('input[type="range"]')?.parentElement as HTMLElement;
    await expect.poll(() => apart(camera(), controlsBox()), WAIT).toBe(true);
    expect(box(camera()).top).toBeGreaterThan(0);
    for (const name of ["Zoom in", "Play"]) {
      const button = page.getByRole("button", { name, exact: true });
      expect(reachable(button.element()), name).toBe(true);
    }
    await page.getByRole("button", { name: "Zoom in" }).click(WAIT);
    await page.getByRole("button", { name: "Play", exact: true }).click(WAIT);
    // The header keeps its parts apart with both counts in it.
    const counts = [
      page.getByTestId("recorded-needs").element(),
      page.getByRole("group", { name: "Live" }).element(),
      ...page.getByRole("group", { name: "Projects" }).element().querySelectorAll("button"),
    ];
    for (const [i, one] of counts.entries()) {
      expect(box(one).right, one.textContent ?? "").toBeLessThanOrEqual(width);
      for (const other of counts.slice(i + 1)) {
        if (one.contains(other) || other.contains(one)) continue;
        expect(apart(one, other), `${one.textContent} over ${other.textContent}`).toBe(true);
      }
    }
    await expect
      .element(page.getByTestId("recorded-needs"))
      .toHaveTextContent("Recorded: 1 needs you");
  });
});
