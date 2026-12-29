import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import { storedEnvelopeSchemas } from "../../../../packages/protocol/src/index.ts";
import { at, eventLog } from "../../test/data/fake-city-engine.ts";
import { getSoundscape } from "../audio/index.ts";
import { feedFocus } from "../city/crew/envelopes/feedFocus.ts";
import { fileScreenStore } from "../city/crew/file-screen/fileScreenStore.ts";
import { selectionStore } from "../city/interaction/selection.ts";
import type { StoredEnvelope } from "../data/domain.ts";
import { filterProject } from "../data/project.ts";
import { dataStore } from "../data/store.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import { pickQuip } from "../quips/index.ts";
import "../styles/tokens.css";
import {
  ARCHIVE,
  ARCHIVE_LABEL,
  appEngine,
  asks,
  card,
  controls,
  crew,
  everydayEngine,
  highlight,
  livingPage,
  member,
  mount,
  panelCost,
  panelName,
  panelTab,
  projectsShown,
  row,
  rowName,
  rows,
  twin,
  twins,
  WAIT,
  withArchive,
} from "./livingMiniature.fixture.tsx";
import { audio, pairing } from "./livingMiniature.mocks.tsx";

// M11.19: what the live city of all projects shows.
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

describe("the all-project city", () => {
  it("shows both projects and six agents over one subscription, also after a remount", async () => {
    const harness = everydayEngine();
    await mount(harness);

    await expect
      .poll(() => [projectsShown(), rows().length, harness.open()], WAIT)
      .toEqual([2, 6, 1]);

    expect(harness.peak()).toBe(1);
    expect(harness.urls().filter((u) => u.includes("/events?after="))).toEqual([]);
    expect(harness.urls().filter((u) => u === "/v1/attention/events")).toEqual([]);
    await expect
      .element(page.getByRole("status", { name: /agents? active, 2 need you/ }), WAIT)
      .toBeVisible();
    expect(document.title).toBe("(2) Taskville");
  });

  it("says one set of described words on labels, rows and row names, and hides them at once", async () => {
    // A walk shows only for agents who arrive after the first were placed, so one project is late.
    const harness = everydayEngine();
    const late = harness.engine.hold((url) => url.includes("lantern-shoal/snapshot"));
    await mount(harness);
    await expect.poll(() => [rows().length > 0, late.held() > 0], WAIT).toEqual([true, true]);
    late.release();
    const list = () => rows().map((r) => r.getAttribute("aria-label") ?? r.textContent ?? "");
    const text = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="agent-label"], [data-testid="agent-list"] [role="row"]',
        ),
      ]
        .map((el) => `${el.getAttribute("aria-label") ?? ""} ${el.textContent}`)
        .join("\n");
    await expect.poll(projectsShown, WAIT).toBe(2);
    // Namesakes of both projects are told apart, and a guess stays a guess.
    await expect.poll(text, WAIT).toMatch(/Permission needed · Run “pnpm test -- canopy”/);
    // Start times are shown in the viewer's own time zone.
    expect(text()).toMatch(/Brindlefin \d\d:52/);
    // The fixture's times are long past, so most of them read as gone quiet.
    await expect.poll(text, WAIT).toMatch(/Possibly toward Test Lab · Possibly gone quiet/);
    expect(list()).toHaveLength(6);

    try {
      act(() => getSettingsStore().set("privacyMode", true));
      const panel = () =>
        [...document.querySelectorAll('[data-testid="agent-list"] [data-agent-id]')]
          .map((el) => el.textContent)
          .join("\n") +
        [...document.querySelectorAll('[data-testid="agent-label"]')]
          .map((el) => el.textContent)
          .join("\n");
      expect(panel()).toMatch(/Session \d/);
      expect(panel()).not.toMatch(/Brindlefin|index-scout|canopy|ridge|tidepool|windward|“/);
      await expect.element(row(/Session \d, Permission needed/).first(), WAIT).toBeVisible();
    } finally {
      act(() => getSettingsStore().set("privacyMode", false));
    }
    await expect.poll(text, WAIT).toMatch(/Brindlefin \d\d:52/);
  });

  it("keeps names hidden in History under privacy", async () => {
    await mount(everydayEngine());
    await expect.poll(projectsShown, WAIT).toBe(2);
    try {
      act(() => getSettingsStore().set("privacyMode", true));
      await page.getByRole("button", { name: "History", exact: true }).click();
      await expect.poll(() => rows().length, WAIT).toBeGreaterThan(0);
      const heard = () =>
        rows()
          .map((r) => r.textContent)
          .join("\n");
      await expect.poll(heard, WAIT).toMatch(/Session \d/);
      expect(heard()).not.toMatch(/Brindlefin|index-scout|canopy|ridge|tidepool|windward|“/);
    } finally {
      act(() => getSettingsStore().set("privacyMode", false));
    }
  });

  it("adds a failed turn's reason when the recent events arrive late", async () => {
    const harness = appEngine();
    const emit = eventLog("alpha");
    const ids = { agentId: "lead", sessionId: "s1" };
    const reason = { text: "API error: overloaded", masked: false, truncated: false };
    harness.engine.add("alpha", [
      member(emit, "lead", "alpha lead"),
      emit("session.started", {}, ids),
      emit("session.turn_failed", { reason }, ids),
    ]);
    // The recent events are read after the snapshot, and here they wait.
    const tail = harness.engine.hold((url) => url.includes("/timelines/"));
    await mount(harness);
    const heard = () =>
      rows()
        .map((r) => r.textContent)
        .join("\n");
    await expect.poll(heard, WAIT).toContain("Turn failed");
    await expect.poll(() => tail.held(), WAIT).toBeGreaterThan(0);
    expect(heard()).not.toContain("overloaded");

    tail.release();
    await expect.poll(heard, { timeout: 5_000 }).toContain("Turn failed · “API error: overloaded”");
  });

  it("never puts live words on a recording", async () => {
    const harness = appEngine();
    const logs = ["alpha", "beta"].map((name) => ({ name, emit: eventLog(name) }));
    for (const { name } of logs) harness.engine.add(name, crew(name));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(4);
    const heard = () =>
      rows()
        .map((r) => r.textContent)
        .join("\n");
    await page.getByRole("button", { name: "History", exact: true }).click();
    // The recording is up: the live rows say `notes.md` too.
    await expect.poll(() => document.querySelector('[title^="HISTORY"]'), WAIT).not.toBeNull();
    await expect.poll(heard, WAIT).toMatch(/notes\.md/);

    // Something new happens live, in both projects, while the recording is on screen.
    act(() => {
      for (const { name, emit } of logs) {
        // The log's numbering goes on from the events the engine holds.
        for (const _ of crew(name)) emit("agent.connected", {}, { agentId: "lead" });
        harness.engine.publish(
          emit(
            "tool_call.started",
            { toolCallId: "t2", toolName: "Edit", filePaths: [`/synthetic/${name}/later.ts`] },
            { agentId: "lead", sessionId: "s1" },
          ),
          ...asks(emit, "new", "r9"),
        );
      }
    });
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    // A privacy change says every label's words again.
    act(() => getSettingsStore().set("privacyMode", true));
    act(() => getSettingsStore().set("privacyMode", false));
    expect(heard()).toMatch(/notes\.md/);
    expect(heard()).not.toMatch(/later\.ts/);
  });

  it("says a live wait as its recording would, where projects share the IDs (M11.18)", async () => {
    await page.viewport(1440, 900);
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await page.getByRole("button", { name: "Close the agent list" }).click();
    // The city keeps the plain ID for one project's "lead" and tells the other's apart.
    const scoped = () => rows().find((r) => r.dataset.agentId !== "lead")?.dataset.agentId ?? "";
    const own = scoped().includes("alpha") ? harness.projects.alpha : harness.projects.beta;
    expect(scoped()).not.toBe("");
    // A request ID whose line differs under the city's own ID, so that the two can be told apart.
    const quip = (agentId: string, eventId: string) =>
      pickQuip({ agentId, eventId, level: "needs_you", theme: "cyberpunk" });
    const id = Array.from({ length: 20 }, (_, i) => `fresh${i}`).find(
      (one) => quip("lead", one) !== quip(scoped(), one),
    ) as string;
    // A request that opens now, so that its quip is due.
    const now = (Date.now() - Date.parse(at(0))) / 1000;
    act(() =>
      harness.engine.publish(
        own.emit(
          "request.opened",
          { requestId: id, kind: "permission", toolName: "Bash" },
          { ...own.ids, sourceId: BRIDGE_SOURCE_ID, at: now },
        ),
      ),
    );
    const line = quip("lead", id);
    const said = () => document.querySelector('[data-testid="quip-bubble"]')?.textContent ?? "";
    await expect.poll(said, { timeout: 10_000 }).toContain(line);
  });

  it("chimes once for a new live request, and once for one missed while disconnected", async () => {
    const harness = twins();
    const { alpha, beta } = harness.projects;
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await getSoundscape().enable();
    // Reading what was already open makes no sound.
    await row(/beta lead/).click();
    await expect.poll(() => dataStore.getState().state?.projectId, WAIT).toBe("beta");
    await expect.poll(() => harness.open(), WAIT).toBe(1);
    expect(audio.cues).toEqual([]);

    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => audio.cues, WAIT).toEqual(["chime"]);

    // Missed while disconnected: read from the timeline, and announced once (M11.31).
    const reads = () => harness.engine.timelineUrls.length;
    const before = reads();
    act(() => {
      harness.engine.drop();
      harness.engine.append(...asks(beta.emit, "third", "r3"));
    });
    await expect.poll(() => rows().length, WAIT).toBe(4);
    expect(reads()).toBeGreaterThan(before);
    await expect.poll(() => document.title, WAIT).toBe("(4) Taskville");
    await expect.poll(() => audio.cues, WAIT).toEqual(["chime", "chime"]);

    // The sounds of the project in the header work as today.
    const done = (taskId: string) =>
      storedEnvelopeSchemas["task.status_changed"].parse({
        ...beta.emit("agent.connected", {}, { agentId: "lead" }),
        type: "task.status_changed",
        payload: { status: "completed" },
        taskId,
      }) as StoredEnvelope;
    act(() => harness.engine.publish(done("k1")));
    await expect.poll(() => audio.cues, WAIT).toEqual(["chime", "chime", "tick"]);
    const read = reads();
    act(() => {
      harness.engine.drop();
      harness.engine.append(done("k2"));
    });
    await expect.poll(() => reads(), WAIT).toBeGreaterThan(read);
    await expect.poll(() => dataStore.getState().state?.tasks.k2?.status, WAIT).toBe("completed");
    expect(audio.cues).toEqual(["chime", "chime", "tick"]);
    expect(harness.peak()).toBe(1);
  });

  it("points the city's highlight, file screen and feed link at the right project", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", crew("alpha"));
    harness.engine.add("beta", crew("beta"));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(4);
    // The project that did not get the plain ID.
    const scoped = rows().find((r) => r.dataset.agentId !== "lead" && rowName(r).includes("lead"));
    const sceneId = scoped?.dataset.agentId ?? "";
    const name = scoped && rowName(scoped).includes("beta") ? "beta" : "alpha";

    await row(new RegExp(`^${name} lead,`)).click();
    await expect
      .poll(() => fileScreenStore.getSnapshot(), WAIT)
      .toEqual({ agentId: sceneId, path: `/synthetic/${name}/notes.md` });

    await page.getByRole("tab", { name: "Crew" }).click();
    await expect.poll(() => highlight()?.parentId, WAIT).toBe(sceneId);
    expect(highlight()?.familyIds).toHaveLength(2);
    for (const id of highlight()?.familyIds ?? []) expect(id).toContain(name);

    // What a clicked envelope asks for, in the city's IDs.
    act(() => feedFocus.request(sceneId, "envelope-1"));
    await expect.poll(panelTab, WAIT).toBe("live");
  });

  it("moves the crew highlight to the next project's agent of the same ID", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", crew("alpha"));
    harness.engine.add("beta", crew("beta"));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(4);
    const leads = rows().filter((r) => rowName(r).includes("lead"));
    const nameOf = (r: HTMLElement) => (rowName(r).includes("beta") ? "beta" : "alpha");
    // First the one that kept the plain ID.
    leads.sort((r) => (r.dataset.agentId === "lead" ? -1 : 1));
    for (const lead of leads.map((r) => ({ id: r.dataset.agentId, name: nameOf(r) }))) {
      await row(new RegExp(`^${lead.name} lead,`)).click();
      await expect.poll(panelName, WAIT).toBe(`${lead.name} lead`);
      await page.getByRole("tab", { name: "Crew" }).click();
      await expect.poll(() => highlight()?.parentId, WAIT).toBe(lead.id);
      act(() => selectionStore.select(null));
      await expect.poll(panelName, WAIT).toBeNull();
    }
  });

  it("keeps a raw ID that looks like a city ID apart, and names the holder of a request", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    // What the city would call beta's lead, if it did not mind.
    const odd = JSON.stringify(["beta", "lead"]);
    harness.engine.add("alpha", [
      member(alpha, "lead", "alpha lead"),
      member(alpha, odd, "impostor"),
    ]);
    harness.engine.add("beta", twin("beta").events);
    harness.hold("beta", "r1", "echo exact-beta");
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(3);
    expect(new Set(rows().map((r) => r.dataset.agentId)).size).toBe(3);

    await row(/beta lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(card()?.textContent).toContain("beta lead");
    expect(card()?.textContent).not.toContain("impostor");
    const allow = page.getByRole("button", { name: "Allow once" });
    await expect.element(allow, WAIT).toBeEnabled();
    await allow.click();
    await expect.poll(() => harness.commands, WAIT).toMatchObject([{ projectId: "beta" }]);

    for (const name of ["impostor", "alpha lead"]) {
      await row(new RegExp(`^${name},`)).click();
      await expect.poll(panelName, WAIT).toBe(name);
      await expect.poll(() => dataStore.getState().projectId, WAIT).toBe("alpha");
    }
  });

  it("keeps a clicked envelope's feed link for its own sender", async () => {
    const harness = appEngine();
    const alpha = twin("alpha");
    harness.engine.add("alpha", alpha.events);
    harness.engine.add("beta", [member(eventLog("beta"), "lead", "beta lead")]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/alpha lead/).click();
    await expect.poll(card, WAIT).not.toBeNull();
    const sender = selectionStore.getSnapshot() ?? "";

    // The card has the sidebar, so no panel is there to take the link yet.
    act(() => feedFocus.request(sender, "envelope-1", "call-1"));
    await row(/beta lead/).click();
    await expect.poll(panelName, WAIT).toBe("beta lead");
    expect(feedFocus.getSnapshot()?.agentId).toBe(sender);

    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.resolved",
          { requestId: "r1", resolution: "answered_elsewhere" },
          { ...alpha.ids, sourceId: BRIDGE_SOURCE_ID },
        ),
      ),
    );
    await row(/alpha lead/).click();
    await expect.poll(panelName, WAIT).toBe("alpha lead");
    await expect.poll(() => feedFocus.getSnapshot(), WAIT).toBeNull();
    expect(panelTab()).toBe("live");

    // A link made live means nothing to a recording.
    await page.getByRole("button", { name: "Settings" }).click();
    act(() => feedFocus.request(sender, "envelope-2"));
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();
    expect(feedFocus.getSnapshot()).toBeNull();
  });

  it("chimes for a project that is loaded while another is still being read", async () => {
    const harness = twins();
    const slow = harness.engine.hold((url) => url.includes("/projects/beta/snapshot"));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(1);
    await getSoundscape().enable();
    expect(audio.cues).toEqual([]);

    act(() => harness.engine.publish(...asks(harness.projects.alpha.emit, "second", "r2")));
    await expect.poll(() => audio.cues, WAIT).toEqual(["chime"]);

    // What beta was already waiting for is not news.
    act(() => slow.release());
    await expect.poll(() => rows().length, WAIT).toBe(3);
    await expect.poll(() => document.title, WAIT).toBe("(3) Taskville");
    expect(audio.cues).toEqual(["chime"]);
  });

  it("shows a cost only where the agent ID is one project's", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    harness.engine.add("alpha", [member(alpha, "lead", "alpha lead")]);
    harness.engine.add("beta", [member(beta, "other", "beta other")]);
    const slow = harness.engine.hold((url) => url.includes("/projects/beta/snapshot"));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(1);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

    // Until every project is read, the ID may be in two of them.
    await row(/alpha lead/).click();
    await expect.poll(panelName, WAIT).toBe("alpha lead");
    await settle();
    expect(panelCost()).toBeNull();

    act(() => slow.release());
    await expect.poll(panelCost, WAIT).not.toBeNull();

    act(() => harness.engine.publish(member(beta, "lead", "beta lead")));
    await expect.poll(() => rows().length, WAIT).toBe(3);
    await expect.poll(panelCost, WAIT).toBeNull();
    const asked = harness.costs.length;
    await row(/beta lead/).click();
    await expect.poll(panelName, WAIT).toBe("beta lead");
    await settle();
    expect(panelCost()).toBeNull();
    expect(harness.costs).toHaveLength(asked);
    await row(/beta other/).click();
    await expect.poll(panelCost, WAIT).not.toBeNull();
  });

  it("takes a cost away while a new project that may hold the ID is read", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", [member(eventLog("alpha"), "lead", "alpha lead")]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(1);
    await row(/alpha lead/).click();
    await expect.poll(panelCost, WAIT).not.toBeNull();

    const slow = harness.engine.hold((url) => url.includes("/projects/beta/snapshot"));
    act(() => harness.engine.create("beta", [member(eventLog("beta"), "other", "beta other")]));
    await expect.poll(() => slow.held(), WAIT).toBeGreaterThan(0);
    await expect.poll(panelCost, WAIT).toBeNull();
    act(() => slow.release());
    await expect.poll(panelCost, WAIT).not.toBeNull();
  });

  it("watches History as an observer, with no way to answer", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/beta lead/).click();
    await expect.element(page.getByRole("button", { name: "Allow once" }), WAIT).toBeVisible();

    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();
    await expect.poll(() => harness.cityUrls().at(-1), WAIT).toContain("observer=true");
    await expect.poll(() => harness.open(), WAIT).toBe(1);
    // The recording is the selected agent's project, with its agent still selected.
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).toContain("echo beta");
    expect(rows().map((r) => r.dataset.agentId)).toEqual(["lead"]);
    for (const name of ["Allow once", "Deny", "Open session"]) {
      expect(page.getByRole("button", { name }).elements()).toEqual([]);
    }

    await page.getByRole("button", { name: /^Back to live/ }).click();
    await expect.poll(() => harness.cityUrls().at(-1), WAIT).not.toContain("observer=true");
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(harness.peak()).toBe(1);
  });

  it("carries the numbered request into History and back, by its own project (M11.18)", async () => {
    // Alpha is read first and keeps the ID both use, so beta's agent goes by project and ID.
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = twin("beta");
    const second = beta.emit(
      "request.opened",
      {
        requestId: "r2",
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: "echo second" }),
      },
      { ...beta.ids, sourceId: BRIDGE_SOURCE_ID },
    );
    harness.engine.add("alpha", [member(alpha, "lead", "alpha lead")]);
    harness.engine.add("beta", [...beta.events, second]);
    harness.hold("beta", "r1", "echo beta");
    harness.hold("beta", "r2", "echo second");
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    const scoped = JSON.stringify(["beta", "lead"]);
    // What a numbered card's click does: the older of the two.
    act(() => selectionStore.select(scoped, "r1"));
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo beta");

    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).toContain("echo beta");
    expect(card()?.textContent).not.toContain("echo second");

    act(() => selectionStore.select(null));
    // Its two requests are two decisions (M11.59).
    await page.getByRole("button", { name: "Live: 2 need you" }).click(WAIT);
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo beta");
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).not.toBe("true");
    expect(selectionStore.getSnapshot()).toBe(scoped);
    expect(selectionStore.getRequest()).toBe("r1");
  });

  it("keeps a closed numbered request's final state through History and back (M11.18)", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = twin("beta");
    const second = beta.emit(
      "request.opened",
      {
        requestId: "r2",
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: "echo second" }),
      },
      { ...beta.ids, sourceId: BRIDGE_SOURCE_ID },
    );
    // Both projects call their agent "lead" and their first request "r1".
    harness.engine.add("alpha", asks(alpha, "lead", "r1"));
    harness.engine.add("beta", [...beta.events, second]);
    harness.hold("beta", "r1", "echo beta");
    harness.hold("beta", "r2", "echo second");
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    const scoped = JSON.stringify(["beta", "lead"]);
    act(() => selectionStore.select(scoped, "r1"));
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo beta");
    const closed = "Answered in the terminal, or its turn ended.";
    act(() =>
      harness.engine.publish(
        beta.emit(
          "request.resolved",
          { requestId: "r1", resolution: "answered_elsewhere" },
          { ...beta.ids, sourceId: BRIDGE_SOURCE_ID },
        ),
      ),
    );
    await expect.poll(() => card()?.textContent, WAIT).toContain(closed);

    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).toContain("echo beta");
    await page.getByRole("button", { name: /^Back to live/ }).click(WAIT);

    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).not.toBe("true");
    await expect.poll(() => card()?.textContent, WAIT).toContain(closed);
    expect(card()?.textContent).not.toContain("echo second");
  });

  it("keeps the recorded requests in sight in History at 480 x 360 (M11.18)", async () => {
    await page.viewport(480, 360);
    const harness = appEngine();
    const alpha = eventLog("alpha");
    harness.engine.add("alpha", [...asks(alpha, "lead", "r1"), ...asks(alpha, "mate", "r2")]);
    harness.hold("alpha", "r1", "echo one");
    harness.hold("alpha", "r2", "echo two");
    await mount(harness);
    const slots = () => [
      ...document.querySelectorAll<HTMLElement>('[data-testid="compact-slots"] [data-request]'),
    ];
    await expect.poll(() => slots().length, WAIT).toBe(2);
    await page.getByRole("button", { name: "Close the agent list" }).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    const back = page.getByRole("button", { name: /^Back to live/ });
    await expect.element(back, WAIT).toBeVisible();
    await expect.poll(() => slots().length, WAIT).toBe(2);
    const region = document.querySelector('[data-testid="compact-slots"]') as HTMLElement;
    const timeline = document.querySelector('input[type="range"]')?.parentElement as HTMLElement;
    const box = region.getBoundingClientRect();
    // Room for a request at a time, the rest by scrolling, and clear of the recording's controls.
    expect(box.height).toBeGreaterThanOrEqual(80);
    expect(box.bottom).toBeLessThanOrEqual(timeline.getBoundingClientRect().top + 1);
    for (const slot of slots()) {
      slot.scrollIntoView({ block: "nearest" });
      const at = slot.getBoundingClientRect();
      const hit = document.elementFromPoint(at.left + at.width / 2, at.top + 20);
      expect(slot.contains(hit), slot.textContent ?? "").toBe(true);
    }
    expect(timeline.getBoundingClientRect().bottom).toBeLessThanOrEqual(360);
  });

  it("reads a number in the recording, leaves it for N, and closes what is on top first (M11.18)", async () => {
    await page.viewport(1440, 900);
    const harness = appEngine();
    // A request its card can open: it names its tool, and the bridge holds it.
    harness.engine.add("alpha", twin("alpha").events);
    harness.hold("alpha", "r1", "echo one");
    await mount(harness);
    await page.getByRole("button", { name: "Close the agent list" }).click();
    const recording = () => document.querySelector('[title^="HISTORY"]');
    const listed = () =>
      document.querySelector('[data-testid="agent-list"]')?.getClientRects().length ?? 0;
    const request = () => document.querySelector('[data-testid="agent-label"][data-request]');
    await expect.poll(request, WAIT).not.toBeNull();

    await userEvent.keyboard("h");
    await expect.poll(recording, WAIT).not.toBeNull();
    await userEvent.keyboard("l");
    await expect.poll(listed, WAIT).toBeGreaterThan(0);
    await userEvent.keyboard("{Escape}");
    await expect.poll(listed, WAIT).toBe(0);
    expect(recording()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(recording, WAIT).toBeNull();

    await userEvent.keyboard("h");
    await expect.poll(recording, WAIT).not.toBeNull();
    await expect.poll(request, WAIT).not.toBeNull();
    await userEvent.keyboard("1");
    // The recorded card is read where it is: still in the recording, and nothing to answer.
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(recording()).not.toBeNull();

    await userEvent.keyboard("n");
    // Out of the recording, and the request looked up as it is now.
    await expect.poll(recording, WAIT).toBeNull();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo one");
    expect(card()?.getAttribute("data-readonly")).not.toBe("true");
  });

  it.each([
    [1190, 705, false, 1],
    [1190, 705, true, 1],
    [1440, 900, false, 4],
    [1440, 900, true, 4],
  ])(
    "fits five projects and long names in the header at %i x %i, one chosen: %s, long: %i (M11.18)",
    async (width, height, chosen, long) => {
      await page.viewport(width, height);
      const harness = appEngine();
      const names = [
        "Harbour Restoration and Lighthouse Maintenance Cooperative",
        "Kite Fen",
        "Orchard",
        "Quartz Yard",
        "Meadowlark",
      ];
      for (let i = 1; i < long; i++) names[i] = `${names[i]} Reclamation and Survey Works`;
      names.forEach((name, i) => {
        const id = `p${i}`;
        const emit = eventLog(id);
        harness.engine.add(id, asks(emit, "lead", `r${i}`));
        const held = harness.engine.projects.get(id);
        if (held) held.name = name;
      });
      await mount(harness);
      await expect.element(page.getByRole("button", { name: /^5 need you$/ }), WAIT).toBeVisible();
      await expect.poll(() => controls().length, WAIT).toBeGreaterThan(6);
      if (chosen) {
        await page.getByRole("button", { name: /^Harbour / }).click();
        await expect
          .element(page.getByRole("button", { name: "All projects" }), WAIT)
          .toBeVisible();
      }
      const shown = controls();
      for (const name of document.querySelectorAll<HTMLElement>('[data-slot="header"] bdi')) {
        // Only a long name may be shortened, and it says itself in full when pointed at.
        if ((name.textContent ?? "").length <= 10) {
          expect(name.scrollWidth, `${name.textContent} whole`).toBeLessThanOrEqual(
            name.clientWidth,
          );
        } else expect(name.closest("button")?.title).toBe(name.textContent);
      }
      for (const [i, one] of shown.entries()) {
        const a = one.getBoundingClientRect();
        const what = one.getAttribute("aria-label") ?? one.textContent;
        expect(a.left, `${what} inside`).toBeGreaterThanOrEqual(0);
        expect(a.right, `${what} inside`).toBeLessThanOrEqual(width);
        expect(a.width, `${what} wide`).toBeGreaterThanOrEqual(44);
        // A filter's name may be shortened; nothing else is cut.
        if (one.querySelector("bdi") === null) {
          expect(one.scrollWidth, `${what} whole`).toBeLessThanOrEqual(one.clientWidth);
        }
        for (const two of shown.slice(i + 1)) {
          const b = two.getBoundingClientRect();
          const apart =
            a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          expect(apart, `${what} over ${two.getAttribute("aria-label") ?? two.textContent}`).toBe(
            true,
          );
        }
      }
    },
  );

  it.each([true, false])(
    "overlaps nothing at 1190 px with an open request in History, a long archive: %s (M11.18)",
    async (kept) => {
      await page.viewport(1190, 705);
      const harness = appEngine();
      const names = [
        "Harbour Restoration and Lighthouse Maintenance Cooperative",
        "Kite Fen",
        "Orchard",
        "Quartz Yard",
        "Meadowlark",
      ];
      names.forEach((name, i) => {
        const id = `p${i}`;
        const emit = eventLog(id);
        harness.engine.add(id, asks(emit, "lead", `r${i}`));
        const held = harness.engine.projects.get(id);
        if (held) held.name = name;
      });
      const archived = withArchive(harness.fetch, "p0");
      await mount({ ...harness, fetch: kept ? archived : harness.fetch });
      await expect.element(page.getByRole("button", { name: /^5 need you$/ }), WAIT).toBeVisible();
      await page.getByRole("button", { name: /^5 need you$/ }).click();
      await expect.poll(card, WAIT).not.toBeNull();
      await page.getByRole("button", { name: "History", exact: true }).click();
      const chip = () => document.querySelector<HTMLElement>('span[title^="HISTORY"]');
      if (kept) {
        await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
        await expect.poll(() => chip()?.title, WAIT).toContain(ARCHIVE_LABEL);
      } else await expect.poll(chip, WAIT).not.toBeNull();
      await expect.poll(card, WAIT).not.toBeNull();
      await new Promise((done) => setTimeout(done, 300));

      const shown = [
        ...document.querySelectorAll<HTMLElement>(
          "button, select, label, span[title^='HISTORY'], [data-testid='recorded-needs']",
        ),
        card() as HTMLElement,
      ].filter((element) => {
        const box = element.getBoundingClientRect();
        return box.height > 0 && box.top < 160 && !card()?.contains(element.parentElement);
      });
      const what = (e: HTMLElement) =>
        (e.getAttribute("aria-label") ?? e.getAttribute("title") ?? e.textContent ?? "").slice(
          0,
          40,
        );
      expect(shown.length).toBeGreaterThan(8);
      for (const [i, one] of shown.entries()) {
        const a = one.getBoundingClientRect();
        expect(a.left, `${what(one)} inside`).toBeGreaterThanOrEqual(0);
        expect(a.right, `${what(one)} inside`).toBeLessThanOrEqual(1190);
        for (const two of shown.slice(i + 1)) {
          if (one.contains(two) || two.contains(one)) continue;
          // Its own Close lies on the card, which keeps room for it.
          if (two === card() && what(one) === "Close") continue;
          const b = two.getBoundingClientRect();
          const apart =
            a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          expect(apart, `${what(one)} over ${what(two)}`).toBe(true);
        }
      }
    },
  );

  it.each([
    ["its number", "beta", "alpha"],
    ["a click on its figure", "alpha", "beta"],
  ])("goes on with N from the recorded request opened by %s (M11.18)", async (way, of, next) => {
    await page.viewport(1440, 900);
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await page.getByRole("button", { name: "Close the agent list" }).click();
    // The filter says whose recording H opens (M11.19).
    act(() => filterProject(of));
    await userEvent.keyboard("h");
    await expect.poll(() => document.querySelector('[title^="HISTORY"]'), WAIT).not.toBeNull();
    // Both projects call their agent "lead" and their request "r1".
    await expect
      .poll(() => document.querySelector('[data-testid="agent-label"][data-request]'), WAIT)
      .not.toBeNull();
    if (way === "its number") await userEvent.keyboard("1");
    // The canvas names the person only, not a request.
    else act(() => selectionStore.select("lead"));
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).toContain(`echo ${of}`);

    await userEvent.keyboard("n");
    await expect.poll(() => card()?.textContent, WAIT).toContain(`echo exact-${next}`);
  });

  it.each([
    [480, 360],
    [390, 500],
    [320, 500],
    [900, 500],
  ])("keeps a long archive title clear of Back to live at %i x %i (M11.18)", async (...size) => {
    await page.viewport(...size);
    const harness = appEngine();
    harness.engine.add("alpha", asks(eventLog("alpha"), "lead", "r1"));
    await mount({ ...harness, fetch: withArchive(harness.fetch, "alpha") });
    await page.getByRole("button", { name: "Close the agent list" }).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    const chip = () => document.querySelector<HTMLElement>('span[title^="HISTORY"]');
    await expect.poll(chip, WAIT).not.toBeNull();
    const choice = page.getByLabelText("Timeline", { exact: true });
    await choice.selectOptions(ARCHIVE);
    await expect.poll(() => chip()?.title, WAIT).toContain(ARCHIVE_LABEL);
    await new Promise((done) => setTimeout(done, 300));
    const back = page.getByRole("button", { name: /^Back to live/ }).element();
    const pill = back.getBoundingClientRect();
    const beside = document.querySelectorAll<HTMLElement>(
      "[data-history-bar] > :not(button, label)",
    );
    for (const other of beside) {
      const box = other.getBoundingClientRect();
      // Given up where it does not fit; the choice says it too.
      if (box.width <= 1) continue;
      const apart =
        box.right <= pill.left ||
        pill.right <= box.left ||
        box.bottom <= pill.top ||
        pill.bottom <= box.top;
      expect(apart, `${other.outerHTML.slice(0, 60)} ${box.right} ${pill.left}`).toBe(true);
      expect(box.left).toBeGreaterThanOrEqual(0);
    }
    expect(choice.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
    // The whole of the moment shown is read in the controls: the row above cuts it short.
    const now = document.querySelector<HTMLElement>("[data-history-now]") as HTMLElement;
    const moment = document.querySelector<HTMLInputElement>("#history-time");
    expect(now.textContent).toBe(moment?.getAttribute("aria-valuetext"));
    expect(now.getBoundingClientRect().width).toBeGreaterThan(100);
    expect(now.scrollWidth).toBeLessThanOrEqual(now.clientWidth);
    const said = now.getBoundingClientRect();
    expect(now.contains(document.elementFromPoint(said.left + 4, said.top + 4))).toBe(true);
    expect(back.contains(document.elementFromPoint(pill.left + 12, pill.top + 12))).toBe(true);
  });

  it("opens Settings over the recording's row at desktop size (M11.18)", async () => {
    await page.viewport(1440, 900);
    const harness = appEngine();
    harness.engine.add("alpha", asks(eventLog("alpha"), "lead", "r1"));
    await mount({ ...harness, fetch: withArchive(harness.fetch, "alpha") });
    await page.getByRole("button", { name: "Close the agent list" }).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const panel = () => document.querySelector<HTMLElement>("#settings-panel-body");
    await expect.poll(panel, WAIT).not.toBeNull();
    const box = (panel() as HTMLElement).getBoundingClientRect();
    const under: string[] = [];
    for (let x = box.left + 6; x < box.right - 6; x += 12) {
      for (let y = box.top + 6; y < Math.min(box.bottom, 300); y += 12) {
        const hit = document.elementFromPoint(x, y);
        if (panel()?.contains(hit) !== true) under.push(`${x},${y} ${hit?.outerHTML.slice(0, 60)}`);
      }
    }
    expect(under).toEqual([]);
    // What stands in the header's row beside the open panel is still reached.
    for (const name of [/^Agents \d+$/, /^Settings$/]) {
      const at = page.getByRole("button", { name }).element();
      const { left, top, width, height } = at.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      expect(at.contains(hit), `${name}`).toBe(true);
    }
  });

  it("says so on an engine without the city view, and opens no second viewer", async () => {
    const harness = twins();
    harness.engine.old = true;
    await mount(harness, { list: false });

    await expect.element(page.getByText(/too old to show the city/), WAIT).toBeVisible();
    await expect.poll(() => harness.open(), WAIT).toBe(0);
    const asked = harness.urls();
    expect(asked.filter((u) => u.includes("/events?after="))).toEqual([]);
    expect(asked.filter((u) => u === "/v1/attention/events")).toEqual([]);
    expect(asked.filter((u) => u.includes("/snapshot"))).toEqual([]);
    expect(card()).toBeNull();
    expect(page.getByRole("button", { name: /^(Allow once|Deny)$/ }).elements()).toEqual([]);
  });

  it("closes the stream and empties what it held on unpair", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/beta lead/).click();
    await expect.poll(() => harness.open(), WAIT).toBe(1);

    act(() => pairing.set({ status: "unpaired" }));
    await expect.element(page.getByText("Not paired")).toBeVisible();
    await expect.poll(() => harness.open(), WAIT).toBe(0);
    expect(dataStore.getState().state).toBeNull();
    expect(attentionStore.getState().feed).toEqual({});
    expect(selectionStore.getSnapshot()).toBeNull();
    expect(document.title).toBe("Taskville");
  });

  it("empties what it held when the session is revoked", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/beta lead/).click();
    await expect.poll(() => card(), WAIT).not.toBeNull();

    act(() => {
      harness.engine.revoked = true;
      harness.engine.drop();
    });
    await expect.poll(() => [rows().length, card()], WAIT).toEqual([0, null]);
    expect(attentionStore.getState().feed).toEqual({});
    expect(dataStore.getState().state).toBeNull();
    expect(harness.open()).toBe(0);
  });
});
