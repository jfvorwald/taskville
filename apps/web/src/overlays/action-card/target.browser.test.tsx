import { act } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createDataStore } from "../../data/store.ts";
import { getSettingsStore } from "../settings/store.ts";
import { useCardTarget } from "./target.ts";

// M11.18: a numbered card's request stays the card's after it leaves attention, with its own
// final state. Only choosing the agent falls back to another of its requests.

const record = (requestId: string) => ({
  agentId: "a1",
  level: "needs_you" as const,
  kind: "permission" as const,
  since: "2026-11-01T11:55:00.000Z",
  requestId,
  heuristic: false,
});
const request = (state: string) => ({
  agentId: "a1",
  openedAt: "2026-11-01T11:55:00.000Z",
  sessionId: "s1",
  kind: "permission",
  toolName: "Bash",
  answerable: true,
  state,
});

function storeWith(...ids: string[]) {
  const store = createDataStore();
  const show = (
    open: string[],
    states: Record<string, string>,
    merged: Record<string, string[]> = {},
  ) =>
    store.setState({
      projectId: "p1",
      attention: open.map(record),
      state: {
        agents: {},
        requests: Object.fromEntries(
          Object.entries(states).map(([id, s]) => [
            id,
            { ...request(s), mergedRequestIds: merged[id] ?? [] },
          ]),
        ),
      } as never,
    });
  show(ids, Object.fromEntries(ids.map((id) => [id, "open"])));
  return { store, show };
}

function Card({ store, asked }: { store: ReturnType<typeof createDataStore>; asked?: string }) {
  const target = useCardTarget(store, "a1", asked);
  return <p>{target === null ? "none" : `${target.requestId} ${target.requestState}`}</p>;
}

function Facts({ store }: { store: ReturnType<typeof createDataStore> }) {
  const target = useCardTarget(store, "a1", "notice");
  return (
    <p>
      {target === null
        ? "none"
        : `${target.requestId} ${target.requestState} ${target.toolName ?? "no tool"} ${target.inputPreview ?? "no input"} ${target.answerable}`}
    </p>
  );
}

function Guess({ store }: { store: ReturnType<typeof createDataStore> }) {
  const target = useCardTarget(store, "a1", "r1");
  return <p>{target === null ? "none" : target.heuristic === true ? "a guess" : "sure"}</p>;
}

describe("useCardTarget", () => {
  it("keeps the numbered request and its final state while another is still open", async () => {
    const { store, show } = storeWith("older", "newer");
    await render(<Card store={store} asked="newer" />);
    await expect.element(page.getByText("newer open")).toBeVisible();
    show(["older"], { older: "open", newer: "sent_unconfirmed" });
    await expect.element(page.getByText("newer sent_unconfirmed")).toBeVisible();
  });

  it("moves on to the next open request when the agent was chosen", async () => {
    const { store, show } = storeWith("older", "newer");
    await render(<Card store={store} />);
    await expect.element(page.getByText("older open")).toBeVisible();
    show(["newer"], { older: "sent_unconfirmed", newer: "open" });
    await expect.element(page.getByText("newer open")).toBeVisible();
  });

  it("does not show one numbered request's card for another that is gone", async () => {
    const { store } = storeWith("older");
    const view = await render(<Card store={store} asked="older" />);
    await expect.element(page.getByText("older open")).toBeVisible();
    await view.rerender(<Card store={store} asked="gone" />);
    await expect.element(page.getByText("none")).toBeVisible();
  });

  it("stays on the numbered request through its merge into the hold, to its final state", async () => {
    const { store, show } = storeWith("first", "other");
    await render(<Card store={store} asked="first" />);
    await expect.element(page.getByText("first open")).toBeVisible();
    show(["other", "hold"], { hold: "open", other: "open" }, { hold: ["first"] });
    await expect.element(page.getByText("hold open")).toBeVisible();
    show(["other"], { hold: "allowed", other: "open" }, { hold: ["first"] });
    await expect.element(page.getByText("hold allowed")).toBeVisible();
  });

  it("finds the final state where the merge and the answer came together", async () => {
    const { store, show } = storeWith("first", "other");
    await render(<Card store={store} asked="first" />);
    await expect.element(page.getByText("first open")).toBeVisible();
    show(["other"], { hold: "expired", other: "open" }, { hold: ["first"] });
    await expect.element(page.getByText("hold expired")).toBeVisible();
  });

  it("says a closed numbered request's final state to a card that did not see it close", async () => {
    const { store, show } = storeWith("older", "newer");
    show(["older"], { older: "open", newer: "allowed" });
    await render(<Card store={store} asked="newer" />);
    await expect.element(page.getByText("newer allowed")).toBeVisible();
  });

  // Breaks if a card kept from before goes on showing a request that has since become a guess
  // about somebody else (review 483).
  it("lets go of a kept card once its request is a guess, under strict attribution", async () => {
    getSettingsStore().set("strictAttribution", true);
    onTestFinished(() => getSettingsStore().set("strictAttribution", false));
    const { store } = storeWith("notice");
    await render(<Card store={store} asked="notice" />);
    await expect.element(page.getByText("notice open")).toBeVisible();
    const worker = { ...request("open"), agentId: "w1", heuristic: true };
    act(() =>
      store.setState({
        attention: [{ ...record("worker"), agentId: "w1", heuristic: true }],
        state: {
          agents: {},
          requests: { worker: { ...worker, mergedRequestIds: ["notice"] } },
        } as never,
      }),
    );
    await expect.element(page.getByText("none")).toBeVisible();
  });

  // Breaks if a kept card goes by what was known of its request when it was last open.
  it.each([
    [true, "a guess", false, "sure"],
    [false, "sure", true, "a guess"],
  ])(
    "says a request first known as %s (%s) as it is recorded now",
    async (before, _, after, said) => {
      const { store } = storeWith("r1");
      const show = (heuristic: boolean, state: string) =>
        act(() =>
          store.setState({
            attention: state === "open" ? [{ ...record("r1"), heuristic }] : [],
            state: {
              agents: {},
              requests: { r1: { ...request(state), heuristic, mergedRequestIds: [] } },
            } as never,
          }),
        );
      show(before, "open");
      await render(<Guess store={store} />);
      await expect.element(page.getByText(before ? "a guess" : "sure")).toBeVisible();
      show(after, "allowed");
      await expect.element(page.getByText(said)).toBeVisible();
    },
  );

  it("says the closed hold's facts for a notice that named nothing and merged into it", async () => {
    const { store } = storeWith("notice");
    const notice = { ...request("open"), toolName: undefined, inputPreview: undefined };
    store.setState({ state: { agents: {}, requests: { notice } } as never });
    await render(<Facts store={store} />);
    await expect.element(page.getByText("notice open no tool no input true")).toBeVisible();
    // A reconnect: the hold arrives already answered, with the notice folded into it.
    const hold = { ...request("allowed"), inputPreview: "ls", mergedRequestIds: ["notice"] };
    store.setState({ attention: [], state: { agents: {}, requests: { hold } } as never });
    await expect.element(page.getByText("hold allowed Bash ls false")).toBeVisible();
  });
});
