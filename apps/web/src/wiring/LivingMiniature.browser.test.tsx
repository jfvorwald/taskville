import { act } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page } from "vitest/browser";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import { clickRow } from "../../test/clickRow.ts";
import { eventLog, isSnapshot } from "../../test/data/fake-city-engine.ts";
import { dataStore } from "../data/store.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import "../styles/tokens.css";
import {
  ARCHIVE,
  allProjects,
  appEngine,
  backToLive,
  card,
  cardsAsking,
  cityCard,
  closeList,
  decisions,
  everydayEngine,
  filterButton,
  leaks,
  livingPage,
  marked,
  member,
  mount,
  openCity,
  openHistory,
  openList,
  panelName,
  projectOfAgent,
  recording,
  row,
  rowName,
  rows,
  runtimes,
  told,
  twin,
  twins,
  WAIT,
  watchingInputs,
  withArchive,
} from "./livingMiniature.fixture.tsx";
import { pairing } from "./livingMiniature.mocks.tsx";

// M11.19: the city of all projects is the live view. One run through every state, and the rules
// that hold in all of them. The subjects are in the LivingMiniature.*.browser.test.tsx files.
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

describe("the city's hard rules", () => {
  it("leaves History for a live alert of another project and resolves it before any answer", async () => {
    const harness = appEngine();
    // Both projects call their agent "lead" and their request "r1"; alpha's was answered.
    const alpha = twin("alpha");
    const beta = eventLog("beta");
    harness.engine.add("alpha", [
      ...alpha.events,
      alpha.emit(
        "request.resolved",
        { requestId: "r1", resolution: "answered_elsewhere" },
        { ...alpha.ids, sourceId: BRIDGE_SOURCE_ID },
      ),
    ]);
    harness.engine.add("beta", [
      member(beta, "lead", "beta lead"),
      beta("session.started", {}, { agentId: "lead", sessionId: "s1" }),
    ]);
    harness.hold("alpha", "r1", "echo exact-alpha");
    harness.hold("beta", "r1", "echo exact-beta");
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/alpha lead/).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();
    await expect.poll(() => rows().length, WAIT).toBe(1);

    const release = harness.holdInputs();
    act(() =>
      harness.engine.publish(
        beta(
          "request.opened",
          {
            requestId: "r1",
            kind: "permission",
            toolName: "Bash",
            inputPreview: JSON.stringify({ command: "echo beta" }),
          },
          { agentId: "lead", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID },
        ),
      ),
    );
    await page.getByRole("button", { name: "Live: 1 needs you" }).click(WAIT);

    // Out of the recording, on beta's own request, with nothing to answer until its input shows.
    await expect.poll(() => document.querySelector('[title^="HISTORY"]'), WAIT).toBeNull();
    await expect.poll(() => card()?.textContent, WAIT).toContain("beta lead");
    expect(card()?.getAttribute("data-readonly")).not.toBe("true");
    const answers = () =>
      page
        .getByRole("button", { name: /^(Allow once|Deny)$/ })
        .elements()
        .filter((button) => !(button as HTMLButtonElement).disabled);
    expect(answers()).toEqual([]);
    expect(card()?.textContent).not.toContain("alpha");

    release();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(card()?.textContent).not.toContain("alpha");
    await expect.poll(() => answers().length, WAIT).toBeGreaterThan(0);
    expect(harness.commands).toEqual([]);
    // Nothing was chosen in the header, so the engine was told of no project.
    expect(harness.cityUrls().filter((url) => url.includes("selected="))).toEqual([]);
    expect(harness.peak()).toBe(1);
  });

  it("selects and answers by project and ID when every ID repeats", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    expect(new Set(rows().map((r) => r.dataset.agentId)).size).toBe(2);

    await row(/beta lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(card()?.textContent).not.toContain("alpha");
    expect(harness.cityUrls().filter((u) => u.includes("selected="))).toEqual([]);

    const allow = page.getByRole("button", { name: "Allow once" });
    await expect.element(allow, WAIT).toBeEnabled();
    await allow.click();
    await expect.poll(() => card()?.getAttribute("data-state"), WAIT).toBe("sent");
    expect(harness.commands).toMatchObject([
      { type: "permission.decide", projectId: "beta", requestId: "r1" },
    ]);

    await row(/alpha lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-alpha");
    expect(card()?.getAttribute("data-state")).toBe("open");
    expect(card()?.textContent).not.toContain("beta");

    // What the card was told stays with its project.
    await row(/beta lead/).click();
    await expect.poll(() => card()?.getAttribute("data-state"), WAIT).toBe("sent");
    expect(harness.commands).toHaveLength(1);
    expect(harness.peak()).toBe(1);
    for (const bubble of document.querySelectorAll('[data-testid="quip-bubble"]')) {
      expect(bubble.textContent).not.toContain("echo");
    }
  });
});

describe("a watch surface", () => {
  /** Where code, commands and the exact input are read or sent (ARCHITECTURE section 5). */
  const LOCAL_ONLY = /\/v1\/(requests|commands|evidence)\b|\/v1\/agents\/[^/]+\/feed\b/u;

  async function opened(surface?: "watch") {
    const harness = appEngine();
    harness.engine.add("alpha", marked());
    harness.hold("alpha", "r1", "MKCOMMAND", "s2");
    const asked: string[] = [];
    const fetcher: typeof fetch = (input, init) => {
      asked.push(String(input));
      return harness.fetch(input, init);
    };
    await mount({ fetch: fetcher }, { list: false, ...(surface ? { surface } : {}) });
    await expect.poll(() => asking(), WAIT).toBeDefined();
    return { harness, local: () => asked.filter((url) => LOCAL_ONLY.test(url)) };
  }
  const asking = () =>
    [...document.querySelectorAll<HTMLElement>("[data-card]")].find((one) =>
      one.textContent?.includes("MKNAME-mate"),
    );
  const cardsText = () =>
    [...document.querySelectorAll("[data-card]")].map((one) => one.textContent).join(" ");
  const buttonsOf = (element: Element | null) =>
    [...(element?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
  const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
  const later = () => new Promise((resolve) => setTimeout(resolve, 600));
  async function openAgent(name: string) {
    // The list stays open beside a panel; its button would close it.
    if (!(await row(new RegExp(`^${name},`)).query())?.checkVisibility()) await openList();
    await row(new RegExp(`^${name},`)).click(WAIT);
    await expect.poll(panelName, WAIT).toBe(name);
    await later();
  }

  it("is what the browser's surface offers, for comparison", async () => {
    const { local } = await opened();
    expect(cardsText()).toContain("Review here");
    await clickRow(asking);
    await expect.poll(() => buttonsOf(card()), WAIT).toContain("Open session");
    expect(buttonsOf(card())).toContain("Allow once");
    await openAgent("MKNAME-lead");
    expect(tabs()).toEqual(["Live", "Files", "Crew"]);
    expect(local().some((url) => url.includes("/v1/requests/"))).toBe(true);
    expect(local().some((url) => url.includes("/feed"))).toBe(true);
  });

  it("creates no input, answer, launcher or local read in the city, card and panel", async () => {
    const { harness, local } = await opened("watch");
    expect(cardsText()).not.toMatch(/Review here|Open session|Answer in terminal/u);
    // An observer is never asked to hold anybody's request.
    expect(harness.cityUrls().at(-1)).toContain("observer=");
    await clickRow(asking);
    await expect.poll(() => card(), WAIT).not.toBeNull();
    await later();
    expect(card()?.querySelectorAll("pre, textarea, input")).toHaveLength(0);
    expect(card()?.textContent).not.toContain("MKCOMMAND");
    expect(buttonsOf(card()).join()).not.toMatch(/Allow|Deny|Open session|Try again/u);
    // A lead has its crew to show, and no live or file view.
    await openAgent("MKNAME-lead");
    expect(tabs()).toEqual(["Crew"]);
    // Somebody with no crew has no view at all, not an empty one.
    await openAgent("MKNAME-helper");
    expect(tabs()).toEqual([]);
    expect(document.querySelector('[data-testid="agent-panel-tab-slot"]')).toBeNull();
    expect(local()).toEqual([]);
    expect(harness.commands).toEqual([]);
    expect(harness.panelFeeds).toEqual([]);
  });

  /** `marked`, with a file at work, and two of one name in two folders. */
  function told(emit = eventLog("alpha")) {
    const twin = (id: string, folder: string) => [
      emit(
        "agent.registered",
        { sourceAgentId: id, displayName: "MKNAME-twin", role: "MKROLE", kind: "session" },
        { agentId: id },
      ),
      emit(
        "session.started",
        { workingDirectory: `/synthetic/${folder}`, title: "MKTITLE" },
        { agentId: id, sessionId: `s-${id}` },
      ),
    ];
    return [
      ...marked(emit),
      emit(
        "tool_call.started",
        { toolCallId: "t2", toolName: "Read", filePaths: ["/synthetic/MKFOLDER/MKFILE.ts"] },
        { agentId: "helper", sessionId: "s1" },
      ),
      ...twin("west", "MKWEST"),
      ...twin("east", "MKEAST"),
    ];
  }
  /** What is left once names and roles are set aside: nothing else may be read on a watch. */
  const content = () => leaks().filter((found) => !/^(MKNAME|MKROLE|MKTEAM) /u.test(found));
  const rowsText = () =>
    rows()
      .map((one) => one.textContent)
      .join(" ");

  it.each(["browser", "watch"] as const)(
    "%s: a title, a prompt, a command and a path are read or not",
    async (surface) => {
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
      const harness = appEngine();
      harness.engine.add("alpha", told());
      harness.hold("alpha", "r1", "MKCOMMAND", "s2");
      await mount(
        { fetch: withArchive(harness.fetch, "alpha", "MKARCHIVE") },
        { list: false, ...(surface === "watch" ? { surface } : {}) },
      );
      await expect.poll(() => asking(), WAIT).toBeDefined();
      await openList();
      await expect.poll(() => rows().length, WAIT).toBeGreaterThanOrEqual(5);
      await later();
      if (surface !== "watch") {
        const read = leaks().join();
        for (const word of ["MKCOMMAND", "MKSUMMARY", "MKFILE", "MKWEST"]) {
          expect(read).toContain(word);
        }
        return;
      }
      // Names stay, and each says what kind of thing it does.
      for (const words of ["Permission needed", "Running a command", "Reading a file"]) {
        expect(rowsText()).toContain(words);
      }
      expect(content()).toEqual([]);
      await clickRow(asking);
      await expect.poll(() => card(), WAIT).not.toBeNull();
      await later();
      expect(content()).toEqual([]);
      for (const name of ["MKNAME-lead", "MKNAME-helper"]) {
        await openAgent(name);
        expect(content()).toEqual([]);
      }
      await openHistory();
      await expect.poll(recording, WAIT).toBe(true);
      await later();
      expect(content()).toEqual([]);
      await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
      await later();
      expect(content()).toEqual([]);
      if (!rows().some((one) => one.checkVisibility())) await openList();
      await expect.poll(() => rows().length, WAIT).toBeGreaterThan(0);
      await later();
      expect(content()).toEqual([]);
      expect(
        drawn
          .join(" ")
          .match(/MK[A-Z]+/gu)
          ?.filter((w) => !/^MK(NAME|ROLE|TEAM)$/u.test(w)) ?? [],
      ).toEqual([]);
    },
  );

  it("creates none in a recording", async () => {
    const { local } = await opened("watch");
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await expect.poll(() => asking(), WAIT).toBeDefined();
    await clickRow(asking);
    await expect.poll(() => card()?.textContent, WAIT).toContain("Recorded preview unavailable");
    expect(card()?.querySelectorAll("pre, textarea, input")).toHaveLength(0);
    expect(local()).toEqual([]);
  });
});
describe("one run through every state", () => {
  afterEach(() => getSettingsStore().set("privacyMode", false));

  const KITE_REQUEST = "bridge:request:f1100002-0000-4000-8000-000000000001";
  const KITE_ASKER = "f1100000-0000-4000-8000-000000000001";
  const agentIds = () => rows().map((r) => r.dataset.agentId ?? "");
  const inProjects = () =>
    agentIds()
      .map((id) => projectOfAgent.get(id))
      .sort();
  const askers = () =>
    cardsAsking(true)
      .map((one) => one.dataset.project)
      .sort();
  const KITE = Array<string>(4).fill("kite-fen");
  const LANTERN = Array<string>(2).fill("lantern-shoal");
  const ALL = [...KITE, ...LANTERN];
  const BOTH = ["kite-fen", "lantern-shoal"];

  // Breaks if any state loses or invents an agent or a request, offers a decision it must not,
  // or sends anything by itself.
  it("keeps all six agents and both requests, live, recorded, private, offline, resumed, late and unpaired", async () => {
    const harness = everydayEngine();
    harness.hold("kite-fen", KITE_REQUEST, "echo held-in-kite", KITE_ASKER);
    await mount({ fetch: withArchive(harness.fetch, "kite-fen", "Before the storm") });

    // Live.
    await expect.poll(inProjects, WAIT).toEqual(ALL);
    await expect.poll(askers, WAIT).toEqual(BOTH);
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    await openCity("kite-fen");
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo held-in-kite");
    await expect.poll(() => decisions().length, WAIT).toBe(2);
    await openCity("lantern-shoal");
    await expect.poll(() => card()?.textContent, WAIT).toContain("not held by Taskville");
    expect(decisions()).toEqual([]);

    // Recorded: each project's own, then an archive of one. Nothing can be answered.
    const choose = (name: string) =>
      page
        .getByRole("group", { name: "Projects" })
        .getByRole("button", { name: new RegExp(`^${name}(:|$)`) })
        .click(WAIT);
    for (const [project, name, members] of [
      ["kite-fen", "Kite Fen", KITE],
      ["lantern-shoal", "Lantern Shoal", LANTERN],
    ] as const) {
      await closeList();
      await choose(name);
      await openList();
      await openHistory();
      await expect.poll(recording, WAIT).toBe(true);
      await expect.poll(inProjects, WAIT).toEqual(members);
      await expect.poll(askers, WAIT).toEqual([project]);
      await openCity(project);
      await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
      expect(decisions()).toEqual([]);
      if (project === "kite-fen") {
        await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
        await expect
          .poll(() => document.querySelector('span[title^="HISTORY"]')?.getAttribute("title"), WAIT)
          .toContain("Before the storm");
        await expect.poll(inProjects, WAIT).toEqual(members);
        expect(decisions()).toEqual([]);
      }
      await backToLive().click();
      await expect.poll(recording, WAIT).toBe(false);
    }
    await closeList();
    await allProjects().click();
    await openList();
    await expect.poll(inProjects, WAIT).toEqual(ALL);
    await expect.poll(askers, WAIT).toEqual(BOTH);

    // Private: the same people and requests, by number.
    const words = () => [...rows(), ...cardsAsking(true)].map((one) => one.textContent).join("\n");
    act(() => getSettingsStore().set("privacyMode", true));
    await expect.poll(words, WAIT).toMatch(/Session \d/);
    expect(words()).not.toMatch(/Brindlefin|index-scout|canopy|tidepool|held-in-kite/);
    expect(inProjects()).toEqual(ALL);
    expect(askers()).toEqual(BOTH);
    expect(document.title).toBe("(2) Taskville");
    expect(decisions()).toEqual([]);
    act(() => getSettingsStore().set("privacyMode", false));
    await expect.poll(words, WAIT).toMatch(/Brindlefin/);

    // One project offline: it keeps its people and requests, and only the other can be answered.
    let down = true;
    harness.engine.fail(
      (url) => down && isSnapshot(url) && url.includes("/lantern-shoal/"),
      () => new Response("{}", { status: 503 }),
      1_000,
    );
    act(() => harness.engine.gap("lantern-shoal"));
    await openCity("lantern-shoal");
    await expect.poll(() => card()?.textContent, WAIT).toContain("Not connected to Taskville");
    expect(inProjects()).toEqual(ALL);
    expect(askers()).toEqual(BOTH);
    await openCity("kite-fen");
    await expect.poll(() => decisions().length, WAIT).toBe(2);
    down = false;
    await openCity("lantern-shoal");
    await expect.poll(() => card()?.textContent, WAIT).not.toContain("Not connected");

    // Hidden and resumed: what happened meanwhile arrives, once, over one stream.
    const lantern = eventLog("lantern-shoal");
    for (const _ of harness.engine.log("lantern-shoal")) {
      lantern("agent.connected", {}, { agentId: "unused" });
    }
    const codex = {
      agentId: "codex:f1100000-0000-4000-8000-000000000004",
      sessionId: "f1100000-0000-4000-8000-000000000004",
      sourceId: "codex",
    };
    let visibility = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    onTestFinished(() => {
      Reflect.deleteProperty(document, "visibilityState");
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      harness.engine.drop();
      harness.engine.append({
        ...lantern(
          "tool_call.started",
          { toolCallId: "meanwhile", toolName: "Edit", filePaths: ["/synthetic/meanwhile.ts"] },
          codex,
        ),
        // Just now: of an old call the row says before long that it has possibly gone quiet.
        occurredAt: new Date().toISOString(),
      });
    });
    visibility = "visible";
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(words, WAIT).toMatch(/meanwhile\.ts/);
    expect(inProjects()).toEqual(ALL);
    expect(askers()).toEqual(BOTH);
    await expect.poll(() => harness.open(), WAIT).toBe(1);

    // Late data: a request that arrives after the fact counts as expired, wherever it is said.
    const kite = eventLog("kite-fen");
    for (const _ of harness.engine.log("kite-fen")) kite("agent.connected", {}, { agentId: "no" });
    const second = {
      agentId: "claude-code:f1100000-0000-4000-8000-000000000002",
      sessionId: "f1100000-0000-4000-8000-000000000002",
    };
    act(() =>
      harness.engine.publish(
        kite(
          "request.opened",
          { requestId: "late", kind: "permission", toolName: "Bash" },
          { ...second, sourceId: BRIDGE_SOURCE_ID, late: true },
        ),
        // And something after it, which shows when both have arrived.
        lantern(
          "agent.registered",
          {
            sourceAgentId: codex.sessionId,
            displayName: "Latecomer",
            role: "dev",
            kind: "session",
          },
          codex,
        ),
      ),
    );
    await expect.poll(words, WAIT).toMatch(/Latecomer/);
    expect(inProjects()).toEqual(ALL);
    expect(askers()).toEqual(BOTH);
    expect(document.title).toBe("(2) Taskville");

    // Unpaired: nothing is left, and the whole run sent nothing.
    act(() => pairing.set({ status: "unpaired" }));
    await expect.element(page.getByText("Not paired")).toBeVisible();
    await expect.poll(() => harness.open(), WAIT).toBe(0);
    expect([rows().length, cardsAsking(true).length, card()]).toEqual([0, 0, null]);
    expect(dataStore.getState().state).toBeNull();
    expect(attentionStore.getState().feed).toEqual({});
    expect(document.title).toBe("Taskville");
    expect(harness.commands).toEqual([]);
    expect(harness.peak()).toBe(1);
  });
});
describe("#589 D1, whose hold can be answered", () => {
  const UNHELD = "taskville:bridge-unheld";

  // Breaks if opening the request, or choosing its agent or project, makes it answerable here.
  it("never offers a decision on a Codex request that arrived under All projects", async () => {
    const harness = runtimes(UNHELD, ["lantern", "harbour"]);
    const { inputs, fetch } = watchingInputs(harness.fetch);
    await mount({ fetch });
    await expect.poll(() => cityCard("lantern")?.textContent, WAIT).toContain("Answer in terminal");
    expect(cityCard("harbour")?.textContent).toContain("Review here");
    const unanswerable = async () => {
      await expect.poll(() => card()?.textContent, WAIT).toContain("not held by Taskville");
      expect(card()?.textContent).toContain("lantern lead");
      expect(decisions()).toEqual([]);
      expect(cityCard("lantern")?.textContent).toContain("Answer in terminal");
    };

    await openCity("lantern");
    await unanswerable();
    await row(/harbour lead/).click();
    await row(/lantern lead/).click();
    await unanswerable();
    expect(told(harness)).toBeNull();

    await closeList();
    await filterButton("lantern").click();
    await expect.poll(() => told(harness), WAIT).toBe("lantern");
    await openCity("lantern");
    await unanswerable();
    expect(inputs.filter((asked) => asked.startsWith("lantern "))).toEqual([]);
    expect(harness.commands).toEqual([]);
  });

  // Breaks if a filter keeps a Codex hold from being answered, or takes the other project's
  // Claude Code hold out of reach, or sends an answer to the wrong project.
  it("offers a Codex hold in the chosen project and a Claude Code hold in another, at once", async () => {
    const harness = runtimes(BRIDGE_SOURCE_ID, ["lantern", "harbour"]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await closeList();
    await filterButton("lantern").click();
    await expect.poll(() => told(harness), WAIT).toBe("lantern");
    for (const project of ["harbour", "lantern"]) {
      await openCity(project);
      await expect.poll(() => card()?.textContent, WAIT).toContain(`echo exact-${project}`);
      await expect.poll(() => decisions().length, WAIT).toBe(2);
    }
    await page.getByRole("button", { name: "Allow once" }).click();
    await expect.poll(() => harness.commands.length, WAIT).toBe(1);
    expect(harness.commands[0]).toMatchObject({ projectId: "lantern", requestId: "r1" });
  });

  // Breaks if a decision waits for a choice where there is nothing to choose between.
  it("offers a Codex hold in the only project, with none chosen", async () => {
    const harness = runtimes(BRIDGE_SOURCE_ID, ["lantern"]);
    await mount(harness);
    await openCity("lantern");
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-lantern");
    await expect.poll(() => decisions().length, WAIT).toBe(2);
    expect(harness.cityUrls().filter((url) => url.includes("selected="))).toEqual([]);
  });
});
describe("an archive of another project", () => {
  // Breaks if a recording of one project can act on, or be answered for, the project that was
  // open before it, though every ID is the same in both.
  it("shows that archive alone, answers nothing, and goes back to the live request that calls", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    const { inputs, fetch } = watchingInputs(withArchive(harness.fetch, "beta", "Beta's archive"));
    await mount({ fetch });
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/alpha lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-alpha");

    await closeList();
    await filterButton("beta").click();
    await openList();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
    await expect
      .poll(() => rows().map(rowName), WAIT)
      .toEqual([expect.stringContaining("beta lead")]);
    await row(/beta lead/).click();
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).not.toContain("alpha");
    expect(decisions()).toEqual([]);
    // Nothing was read for the recorded request.
    expect(inputs).not.toContain("beta r1");

    // Both live requests are answered elsewhere, and a new one comes from alpha.
    const release = harness.holdInputs();
    harness.hold("alpha", "r2", "echo alpha-again", "s2");
    const answered = (of: ReturnType<typeof twin>) =>
      of.emit(
        "request.resolved",
        { requestId: "r1", resolution: "answered_elsewhere" },
        { ...of.ids, sourceId: BRIDGE_SOURCE_ID },
      );
    act(() =>
      harness.engine.publish(
        answered(alpha),
        answered(harness.projects.beta),
        member(alpha.emit, "second", "second"),
        alpha.emit("session.started", {}, { agentId: "second", sessionId: "s2" }),
        alpha.emit(
          "request.opened",
          { requestId: "r2", kind: "permission", toolName: "Bash" },
          { agentId: "second", sessionId: "s2", sourceId: BRIDGE_SOURCE_ID },
        ),
      ),
    );
    await page.getByRole("button", { name: "Live: 1 needs you" }).click(WAIT);
    await expect.poll(recording, WAIT).toBe(false);
    await expect.poll(() => card()?.textContent, WAIT).toContain("second");
    expect(card()?.textContent).not.toContain("beta");
    expect(decisions()).toEqual([]);
    release();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo alpha-again");
    await expect.poll(() => decisions().length, WAIT).toBe(2);
    expect(inputs).not.toContain("beta r1");
    expect(harness.commands).toEqual([]);
  });
});
