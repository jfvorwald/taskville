import { describe, expect, it, vi } from "vitest";
import type { MovementLabel } from "../../../src/city/movement/labels.ts";
import { initialState, reduce } from "../../../src/data/domain.ts";
import { identify } from "../../../src/data/identity.ts";
import { createCardModel, type ModelInput } from "../../../src/overlays/miniature/model.ts";
import type { DescribedProject } from "../../../src/wiring/agentWords.ts";
import { at, eventLog, register } from "../../data/fake-city-engine.ts";

// M11.18: what the cards say. The cards are drawn again on every step of a walk and every move
// of the camera, so they are built only when what they say can have changed.

vi.mock("../../../src/data/identity.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/data/identity.ts")>();
  return { ...actual, identify: vi.fn(actual.identify) };
});

const project = (...ids: string[]): DescribedProject => {
  const emit = eventLog("p");
  const state = ids.map((id) => register(emit, id)).reduce(reduce, initialState("p"));
  return { projectId: "p", name: "Kite Fen", state, attention: [] };
};

const rows: readonly MovementLabel[] = [
  { id: "a", name: "a", status: "Unknown", onTheWay: false, state: "idle", urgent: false },
];

const input = (over: Partial<ModelInput> = {}): ModelInput => ({
  rows,
  projects: [],
  selectedId: null,
  privacy: false,
  strict: false,
  history: false,
  now: Date.parse(at(30)),
  timeZone: "UTC",
  ...over,
});

describe("createCardModel", () => {
  it("builds the cards again only when what they say can have changed", () => {
    const cards = createCardModel();
    const first = project("a");
    const projects = [first];
    const now = Date.parse(at(30));
    const made = cards(input({ projects }));
    expect(made[0]).toMatchObject({ name: "a", project: "Kite Fen", action: "Unknown" });

    // A step of a walk: the same rows and the same projects, a moment later.
    expect(cards(input({ projects: [first], now: now + 50 }))).toBe(made);
    // Another second: what is said about time may have moved on.
    expect(cards(input({ projects, now: now + 1_000 }))).not.toBe(made);
    // Nobody came or went, so nobody was told apart again.
    expect(vi.mocked(identify)).toHaveBeenCalledTimes(1);

    const renamed = cards(
      input({ projects, rows: [{ ...(rows[0] as MovementLabel), status: "Editing" }] }),
    );
    expect(renamed[0]?.action).toBe("Editing");
    const hidden = cards(input({ projects, privacy: true }));
    expect(hidden[0]?.project).not.toBe("Kite Fen");

    cards(input({ projects: [project("a", "b")] }));
    expect(vi.mocked(identify)).toHaveBeenCalledTimes(2);
  });
});
