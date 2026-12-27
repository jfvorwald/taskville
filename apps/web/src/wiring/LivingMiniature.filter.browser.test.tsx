import { act } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { eventLog, SECRET } from "../../test/data/fake-city-engine.ts";
import { dispatchQueue } from "../city/crew/teams/queue.ts";
import { movementLabels } from "../city/movement/labels.ts";
import { filterProject } from "../data/project.ts";
import { type DataStore, dataStore } from "../data/store.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import "../styles/tokens.css";
import { createLiveCity } from "./liveCity.ts";
import {
  ALPHA_ONLY,
  allProjects,
  appEngine,
  BETA_ONLY,
  card,
  chosenFilters,
  closeList,
  drawnCards,
  EVERYONE,
  filterButton,
  footLine,
  livingPage,
  member,
  mount,
  neighbours,
  openList,
  optionFits,
  Pager,
  panelName,
  projectList,
  remembered,
  row,
  rowName,
  rows,
  team,
  told,
  WAIT,
} from "./livingMiniature.fixture.tsx";

// M11.19: the header's project filter, also at the small sizes.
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

describe("the project filter", () => {
  it("limits ordinary work to one project, and keeps requests, numbers and the list", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(chosenFilters()).toEqual([]);
    expect(allProjects().elements()).toEqual([]);
    // Beta's request is the latest of all, and the foot's line tells it.
    await expect.poll(footLine, WAIT).toContain("Project beta");

    await filterButton("alpha").click();
    await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
    expect(chosenFilters()).toEqual(["Project alpha"]);
    await expect.element(allProjects(), WAIT).toBeVisible();
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
    // The foot's line tells what is shown.
    await expect.poll(footLine, WAIT).toContain("Project alpha");
    // The list still holds everyone, and the header counts them all.
    await openList();
    await expect.element(page.getByRole("button", { name: "Agents 5" }), WAIT).toBeVisible();
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();

    // A second click goes back.
    await filterButton("alpha").click();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(chosenFilters()).toEqual([]);
    expect(allProjects().elements()).toEqual([]);
    await expect.poll(() => told(harness), WAIT).toBeNull();

    // And so does "All projects".
    await filterButton("beta").click();
    await expect.poll(drawnCards, WAIT).toEqual(BETA_ONLY);
    await allProjects().click();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(chosenFilters()).toEqual([]);
    expect(harness.peak()).toBe(1);
  });

  it("changes only when the header changes it, whoever is chosen", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await row(/^alpha lead,/).click();
    await expect.poll(panelName, WAIT).toBe("alpha lead");
    await row(/^asker,/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(harness.cityUrls().filter((u) => u.includes("selected="))).toEqual([]);
    expect(chosenFilters()).toEqual([]);

    await closeList();
    await filterButton("alpha").click();
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
    const streams = harness.cityUrls().length;
    // Another project's person, from the whole list: their own project is read.
    await openList();
    await row(/^beta lead,/).click();
    await expect.poll(panelName, WAIT).toBe("beta lead");
    await expect.poll(() => dataStore.getState().state?.projectId, WAIT).toBe("beta");
    expect(chosenFilters()).toEqual(["Project alpha"]);

    // And another project's request is answered in that project, from here.
    await row(/^asker,/).click();
    const allow = page.getByRole("button", { name: "Allow once" });
    await expect.element(allow, WAIT).toBeEnabled();
    await allow.click();
    await expect.poll(() => harness.commands.length, WAIT).toBe(1);
    expect(harness.commands).toMatchObject([{ projectId: "beta", requestId: "r1" }]);
    expect(harness.cityUrls()).toHaveLength(streams);
    expect(chosenFilters()).toEqual(["Project alpha"]);
  });

  it("brings a remembered filter back, told to the engine from the first stream", async () => {
    window.localStorage.setItem("taskville.filter", "beta");
    const harness = neighbours();
    await mount(harness);
    await closeList();
    await expect.poll(drawnCards, WAIT).toEqual(BETA_ONLY);
    expect(chosenFilters()).toEqual(["Project beta"]);
    expect(harness.cityUrls()[0]).toContain("selected=beta");

    await allProjects().click();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(remembered()).toBeNull();
    await filterButton("alpha").click();
    await expect.poll(remembered, WAIT).toBe("alpha");
  });

  it("forgets a remembered filter whose project is not there", async () => {
    window.localStorage.setItem("taskville.filter", "gone");
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(chosenFilters()).toEqual([]);
    expect(allProjects().elements()).toEqual([]);
    await expect.poll(remembered, WAIT).toBeNull();
    await expect.poll(() => told(harness), WAIT).toBeNull();
    expect(harness.open()).toBe(1);
  });

  it("lets go of a filter whose project is removed while it is chosen", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("beta").click();
    await expect.poll(() => told(harness), WAIT).toBe("beta");
    act(() => {
      harness.engine.projects.delete("beta");
      harness.engine.drop();
    });
    await expect.poll(drawnCards, WAIT).toEqual({ ordinary: ["alpha"], asking: [] });
    expect(allProjects().elements()).toEqual([]);
    expect(remembered()).toBeNull();
  });

  it.each([
    [390, 844],
    [320, 700],
  ])("works the same on a phone, %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = neighbours();
    await mount(harness, { list: false });
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    const list = page.getByRole("combobox", { name: "Project" });
    await expect.element(list, WAIT).toHaveValue("");

    await userEvent.selectOptions(list, "alpha");
    await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
    // Every list of rows the city writes while it goes back.
    const written: string[][] = [];
    const off = movementLabels.subscribe(() =>
      written.push(movementLabels.getSnapshot().map((row) => row.name)),
    );
    // The list's first choice is the way back.
    await userEvent.selectOptions(list, "");
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    off();
    // The city that was taken away says nothing after the one that replaced it.
    const since = written.findIndex((names) => names.includes("beta scout"));
    expect(since).toBeGreaterThanOrEqual(0);
    const stale = written
      .slice(since)
      .filter((names) => names.length > 0 && !names.includes("beta scout"));
    expect(stale).toEqual([]);
  });

  it("works the same where the city cannot be drawn", async () => {
    const real = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof real>
    ) {
      return args[0] === "webgl2" ? null : real.apply(this, args);
    } as typeof real);
    try {
      const harness = neighbours();
      await mount(harness, { list: false });
      await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
      expect(document.querySelector("canvas")).toBeNull();
      await filterButton("alpha").click();
      await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
      await expect.element(page.getByRole("button", { name: "Agents 5" }), WAIT).toBeVisible();
      await openList();
      await expect.poll(() => rows().length, WAIT).toBe(5);
      await closeList();
      await allProjects().click();
      await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
describe("review 396 and the small sizes", () => {
  it.each([
    [1440, 900],
    [390, 844],
  ])("offers a project made while the page is open at once, at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = appEngine();
    // Nothing but the unused built-in project: no filter and no list yet.
    harness.engine.add("unsorted", [], true);
    await mount(harness, { list: false });
    await expect.poll(() => harness.open(), WAIT).toBe(1);
    await expect
      .element(page.getByRole("status", { name: /agents? active/ }), WAIT)
      .toBeInTheDocument();
    act(() => harness.engine.create("alpha", [member(eventLog("alpha"), "lead", "alpha lead")]));
    if (width >= 1190) {
      await filterButton("alpha").click(WAIT);
    } else {
      await expect.element(projectList(), WAIT).toBeVisible();
      await userEvent.selectOptions(projectList(), "alpha");
    }
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
  });

  it("gives the city's task queue to the filtered project, one page with the list", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", team("alpha", 8));
    harness.engine.add("beta", team("beta", 8));
    vi.stubGlobal("fetch", harness.fetch);
    const city = createLiveCity("browser");
    const stop = city.start(
      SECRET,
      () => {},
      () => {},
    );
    const queues = (store: DataStore) => {
      const state = store.getState().state;
      return Object.keys(state?.teams ?? {}).map(
        (id) => state && dispatchQueue(state, id)[0]?.title,
      );
    };
    try {
      await expect
        .poll(() => queues(city.scene), WAIT)
        .toEqual(["alpha secret errand 1", "beta secret errand 1"]);
      await expect.poll(() => queues(city.drawn), WAIT).toEqual(queues(city.scene));
      filterProject("beta");
      expect(queues(city.drawn)).toEqual(["beta secret errand 1"]);
      expect(queues(city.scene)).toHaveLength(2);

      const id = Object.keys(city.drawn.getState().state?.teams ?? {})[0] ?? "";
      const pagers = await render(
        <>
          <Pager store={city.scene} id={id} name="list" />
          <Pager store={city.drawn} id={id} name="city" />
        </>,
      );
      await page.getByRole("button", { name: "list 0" }).click();
      await expect.element(page.getByRole("button", { name: "city 1" }), WAIT).toBeVisible();
      await pagers.unmount();
    } finally {
      stop();
    }
  });

  // Breaks if one project's team takes another's unassigned tasks, or loses its own, because both
  // go by one name (review 477).
  it("keeps the tasks of two teams of one name apart", async () => {
    const teamId = "claude-code:team:crew";
    /** A team nobody is assigned a task of, so only the task's ID says whose it is. */
    const harbour = (name: string, tasks: readonly number[]) => {
      const emit = eventLog(name);
      return [
        emit(
          "agent.registered",
          {
            sourceAgentId: "lead",
            displayName: `${name} lead`,
            role: "dev",
            kind: "lead",
            teamId,
          },
          { agentId: "lead" },
        ),
        emit("team.started", { teamId, leadAgentId: "lead", name: "crew" }),
        ...tasks.map((n) =>
          emit(
            "task.created",
            { title: `${name} errand ${n}` },
            { agentId: "lead", taskId: `claude-code:task:crew:${n}`, at: n },
          ),
        ),
      ];
    };
    const harness = appEngine();
    harness.engine.add("alpha", harbour("alpha", [1, 2]));
    harness.engine.add("beta", harbour("beta", [1, 2, 5]));
    vi.stubGlobal("fetch", harness.fetch);
    const city = createLiveCity("browser");
    const stop = city.start(
      SECRET,
      () => {},
      () => {},
    );
    const queues = (store: DataStore) => {
      const state = store.getState().state;
      return Object.keys(state?.teams ?? {}).map(
        (id) => state && dispatchQueue(state, id).map((task) => task.title),
      );
    };
    const both = [
      ["alpha errand 1", "alpha errand 2"],
      ["beta errand 1", "beta errand 2", "beta errand 5"],
    ];
    try {
      await expect.poll(() => queues(city.scene), WAIT).toEqual(both);
      await expect.poll(() => queues(city.drawn), WAIT).toEqual(both);
      filterProject("beta");
      expect(queues(city.drawn)).toEqual(both.slice(1));
    } finally {
      stop();
    }
  });

  // Breaks if a count over every project is shown as whole while one of them, or the city's own
  // stream, is behind or not read yet (review 477).
  // Breaks if whoever asks before the engine has listed anything is told the counts are whole, or
  // is not told at all once the city has started.
  it("is behind before it starts, and says so to whoever listens as it does", () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const live = createLiveCity("browser");
    expect(live.behind()).toBe(true);
    const said: boolean[] = [];
    onTestFinished(live.subscribe(() => said.push(live.behind())));
    onTestFinished(
      live.start(
        SECRET,
        () => {},
        () => {},
      ),
    );
    expect(said.at(-1)).toBe(true);
  });

  // Breaks if a header that has heard nothing yet shows its empty counts as the whole (review 483).
  it("marks the header's totals partial before the first list of projects is in", async () => {
    const harness = neighbours();
    const partial = () => page.getByRole("img", { name: "Totals are partial" }).elements().length;
    const stream = harness.engine.hold((url) => url.includes("view=city"));
    await mount(harness, { list: false });
    await expect.poll(() => stream.held(), WAIT).toBe(1);
    await expect.poll(partial, WAIT).toBe(1);
    stream.release();
    await expect.poll(partial, WAIT).toBe(0);
  });

  it("marks the header's totals partial while any project is behind or still loading", async () => {
    const harness = neighbours();
    const partial = () => page.getByRole("img", { name: "Totals are partial" }).elements().length;
    const beta = harness.engine.hold((url) => url.includes("/projects/beta/snapshot"));
    await mount(harness, { list: false });
    await expect.poll(() => beta.held(), WAIT).toBe(1);
    await expect.poll(partial, WAIT).toBe(1);
    beta.release();
    await expect.poll(partial, WAIT).toBe(0);

    // One project behind, also while the filter shows a live one: the counts are of them all.
    const alpha = harness.engine.hold((url) => url.includes("/projects/alpha/snapshot"));
    act(() => harness.engine.gap("alpha"));
    await expect.poll(partial, WAIT).toBe(1);
    await filterButton("beta").click(WAIT);
    await expect.poll(() => told(harness), WAIT).toBe("beta");
    expect(partial()).toBe(1);
    alpha.release();
    await expect.poll(partial, WAIT).toBe(0);

    // The city's own stream is the engine itself: that is said instead, and "partial" adds nothing.
    await expect.poll(() => harness.engine.openStreams, WAIT).toBe(1);
    const offline = () => page.getByText(/^Engine offline\./).elements().length;
    const stream = harness.engine.hold((url) => url.includes("view=city"));
    act(() => harness.engine.drop());
    await expect.poll(offline, WAIT).toBe(1);
    expect(partial()).toBe(0);
    stream.release();
    await expect.poll(offline, WAIT).toBe(0);
  });

  it("keeps the live row of whoever a filter still draws, one row each", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("alpha").click();
    await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(5);
    // A walk is told by the drawn city alone.
    // Someone who arrives now walks in: only the drawn city can say so.
    const arrives = [
      member(harness.alpha, "late", "late tester"),
      harness.alpha("activity.started", { activity: "testing" }, { agentId: "late" }),
    ];
    act(() => harness.engine.publish(...arrives));
    const late = () => rows().find((r) => rowName(r) === "late tester")?.textContent ?? "";
    await expect.poll(late, WAIT).toMatch(/Toward Test Lab/);
    const ids = rows().map((r) => r.dataset.agentId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(6);
  });

  it("starts the recent line afresh when the filter changes", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    const tested = (emit: typeof alpha, at = 5) =>
      emit("test.result", { passed: 1, failed: 0, skipped: 0 }, { agentId: "lead", at });
    harness.engine.add("alpha", [member(alpha, "lead", "alpha lead")]);
    harness.engine.add("beta", [member(beta, "lead", "beta lead"), tested(beta)]);
    await mount(harness, { list: false });
    await expect.poll(footLine, WAIT).toContain("Project beta");

    // What was said while the sentence was held must not stand under another filter.
    const said: string[] = [];
    const watch = new MutationObserver(() => said.push(footLine()));
    act(() => harness.engine.publish(tested(alpha, 9)));
    await expect.poll(footLine, WAIT).toContain("Project alpha");
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    await filterButton("beta").click();
    await expect.poll(footLine, WAIT).toContain("Project beta");
    watch.disconnect();
    expect(footLine()).not.toContain("alpha");
    expect(said.filter((text) => text.includes("alpha"))).toEqual([]);
  });

  it("shows no task title or team name in the list's queues under privacy", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", team("alpha", 8));
    await mount(harness);
    const queue = () => page.getByRole("region", { name: /^Team tasks/ });
    await expect.poll(() => queue().element().textContent, WAIT).toContain("alpha secret errand 1");
    act(() => getSettingsStore().set("privacyMode", true));
    try {
      const told = () =>
        [queue().element(), ...queue().element().querySelectorAll("*")]
          .map(
            (el) =>
              `${el.textContent} ${el.getAttribute("aria-label")} ${el.getAttribute("title")}`,
          )
          .join("\n");
      await expect.poll(told, WAIT).not.toContain("secret errand");
      expect(told()).not.toContain("harbour squad");
      expect(told()).not.toContain("task-0");
      // Status, count and paging stay.
      expect(queue().element().textContent).toContain("(claimed)");
      expect(queue().element().textContent).toContain("Page 1 of 2");
      await queue().getByRole("button", { name: "Next" }).click();
      expect(queue().element().textContent).toContain("Page 2 of 2");
      expect(told()).not.toContain("secret errand");
    } finally {
      getSettingsStore().set("privacyMode", false);
    }
  });

  // Breaks if the name beside it leaves the list too little room to say what is chosen.
  it.each([
    [440, 700, "All"],
    [480, 360, "All"],
    [500, 360, "All projects"],
    [540, 700, "All projects"],
  ])("says what is chosen whole in a narrow window, %i x %i: %s", async (width, height, said) => {
    await page.viewport(width, height);
    const harness = neighbours();
    await mount(harness, { list: false });
    // A compact city draws the requests alone, so the header is what is waited for.
    await expect.element(page.getByRole("button", { name: /^1 needs? you$/ }), WAIT).toBeVisible();
    const list = () => projectList().element() as HTMLSelectElement;
    expect(list().options[0]?.textContent).toBe(said);
    const { needs, has } = optionFits(list());
    expect(needs).toBeLessThanOrEqual(has);
  });

  it.each([
    [390, 844],
    [320, 640],
  ])("says the filter in the phone's list alone, %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = neighbours();
    await mount(harness, { list: false });
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    const camera = () => [...document.querySelectorAll('[aria-label="Camera"] button')];
    await expect.poll(() => camera().length, WAIT).toBeGreaterThan(3);
    const tops = () => Math.min(...camera().map((b) => b.getBoundingClientRect().top));
    const before = tops();
    const list = () => projectList().element() as HTMLSelectElement;
    // The first choice is all of them, readable in full.
    expect(list().options[0]?.textContent).toBe(width >= 390 ? "All projects" : "All");
    const fit = optionFits(list());
    expect(fit.has, "all projects readable").toBeGreaterThanOrEqual(fit.needs);

    await userEvent.selectOptions(projectList(), "alpha");
    await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
    await expect.element(projectList(), WAIT).toHaveValue("alpha");
    // No button over the city, and the camera keeps its corners.
    expect(allProjects().elements()).toEqual([]);
    expect(tops()).toBe(before);

    // With the connection lost the header says so, and the camera stands clear of it.
    act(() => {
      harness.engine.down = true;
      harness.engine.drop();
    });
    const banner = page.getByText(
      /^Engine offline|^Not up to date\. This|^Taskville cannot be reached/,
    );
    await expect.element(banner, WAIT).toBeVisible();
    await expect
      .poll(() => tops() - banner.element().getBoundingClientRect().bottom, WAIT)
      .toBeGreaterThanOrEqual(0);

    await userEvent.selectOptions(projectList(), "");
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
  });
});
