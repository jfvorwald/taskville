import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createDataStore } from "../../data/store.ts";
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
  sessionId: "s1",
  kind: "permission",
  toolName: "Bash",
  answerable: true,
  state,
});

function storeWith(...ids: string[]) {
  const store = createDataStore();
  const show = (open: string[], states: Record<string, string>) =>
    store.setState({
      projectId: "p1",
      attention: open.map(record),
      state: {
        agents: {},
        requests: Object.fromEntries(Object.entries(states).map(([id, s]) => [id, request(s)])),
      } as never,
    });
  show(ids, Object.fromEntries(ids.map((id) => [id, "open"])));
  return { store, show };
}

function Card({ store, asked }: { store: ReturnType<typeof createDataStore>; asked?: string }) {
  const target = useCardTarget(store, "a1", asked);
  return <p>{target === null ? "none" : `${target.requestId} ${target.requestState}`}</p>;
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
});
