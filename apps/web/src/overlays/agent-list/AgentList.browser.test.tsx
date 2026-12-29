import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { movementLabels } from "../../city/movement/labels.ts";
import { createAnchorSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import { AgentList } from "./AgentList.tsx";
import { drawer } from "./drawer.ts";

// M3.14 code-review fix (S5): the selected row must carry an accessible state, not only a
// styling hook, so a screen reader user hears which agent is selected. React Aria's GridListItem
// filters out aria-current, so the list uses GridList single selection (aria-selected) bound to
// the M3.11 selection.

const rows = [
  {
    id: "a1",
    name: "Ada",
    status: "Testing",
    onTheWay: false,
    state: "working" as const,
    urgent: false,
  },
  {
    id: "b2",
    name: "Brook",
    status: "Idle",
    onTheWay: false,
    state: "idle" as const,
    urgent: false,
  },
];

function props(selectedId: string | null): OverlayProps {
  return {
    mode: "live",
    surface: "browser",
    selectors: {
      counts: { subscribe: () => () => {}, getSnapshot: () => ({ active: 0, needsYou: 0 }) },
    },
    selection: { selectedId, select: () => {} },
    anchors: createAnchorSource(),
    intents: { available: true, run: () => {} },
    settings: { get: (_k, f) => f, set: () => {} },
  };
}

afterEach(() => movementLabels.set([]));

describe("AgentList selection state", () => {
  it("marks the selected row aria-selected=true and no other row", async () => {
    movementLabels.set(rows);
    await render(<AgentList {...props("b2")} />);
    await expect
      .element(page.getByRole("row", { name: /Brook/ }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(page.getByRole("row", { name: /Ada/ }))
      .not.toHaveAttribute("aria-selected", "true");
  });

  it("marks no row when nothing is selected", async () => {
    movementLabels.set(rows);
    await render(<AgentList {...props(null)} />);
    await expect
      .element(page.getByRole("row", { name: /Ada/ }))
      .not.toHaveAttribute("aria-selected", "true");
    await expect
      .element(page.getByRole("row", { name: /Brook/ }))
      .not.toHaveAttribute("aria-selected", "true");
  });

  it("does not change the city selection when arrow keys only move focus between rows", async () => {
    // React Aria's selectionBehavior="replace" selects on focus, which would make browsing the
    // list select every row it passes. Only Enter (or a click) should select.
    movementLabels.set(rows);
    const picked: string[] = [];
    const p = props(null);
    p.selection = {
      selectedId: null,
      select: (id) => {
        if (id !== null) picked.push(id);
      },
    };
    await render(<AgentList {...p} />);
    (page.getByRole("row", { name: /Ada/ }).element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("row", { name: /Brook/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(page.getByRole("row", { name: /Ada/ })).toHaveFocus();
    expect(picked).toEqual([]);

    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Enter}");
    expect(picked).toEqual(["b2"]);
  });

  describe("with an agent selected (M11.38)", () => {
    const picking = async (selectedId: string | null) => {
      movementLabels.set(rows);
      const picked: (string | null)[] = [];
      const p = props(selectedId);
      p.selection = { selectedId, select: (id) => picked.push(id) };
      await render(<AgentList {...p} />);
      return picked;
    };
    const row = (name: RegExp) => page.getByRole("row", { name }).element() as HTMLElement;

    it("selects the other agent on Enter, once", async () => {
      const picked = await picking("a1");
      row(/Ada/).focus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(page.getByRole("row", { name: /Brook/ })).toHaveFocus();
      expect(picked).toEqual([]);
      await userEvent.keyboard("{Enter}");
      expect(picked).toEqual(["b2"]);
    });

    it("keeps the selected one on Enter", async () => {
      const picked = await picking("a1");
      row(/Ada/).focus();
      await userEvent.keyboard("{Enter}");
      expect(picked).toEqual(["a1"]);
    });

    it("selects nothing more while Enter is held down", async () => {
      const picked = await picking("a1");
      const enter = (repeat: boolean) =>
        row(/Brook/).dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, repeat }),
        );
      row(/Brook/).focus();
      enter(false);
      enter(true);
      expect(picked).toEqual(["b2"]);
    });

    it("still selects on Space and on a click", async () => {
      const picked = await picking("a1");
      row(/Brook/).focus();
      await userEvent.keyboard(" ");
      expect(picked).toEqual(["b2"]);
      await userEvent.click(page.getByRole("row", { name: /Brook/ }));
      expect(picked).toEqual(["b2", "b2"]);
      await userEvent.click(page.getByRole("row", { name: /Ada/ }));
      expect(picked).toEqual(["b2", "b2", "a1"]);
    });
  });
});

describe("AgentList rows with long words (M11.59)", () => {
  const long =
    "Permission needed · Run “node /home/sam/projects/kite-fen/packages/illustrations/seasonal_woodland_transect_rendering_panels_windward.config.ts”";
  const texts = [
    { name: "recur #2lj", status: long },
    { name: "recur_a_name_without_one_space_anywhere_in_it_at_all #cd7", status: long },
    { name: "مساعد المشروع الطويل جدا #p35", status: long },
    { name: "recur #6pa", status: "Unknown" },
    // One line, but not beside the name.
    { name: "Brindlefin 11:55 of Kite Fen", status: "Writing windward-palette.ts" },
  ];

  afterEach(async () => {
    drawer.set(false);
    document.documentElement.style.fontSize = "";
    await page.viewport(414, 896);
  });

  it.each([
    [1440, "100%"],
    [390, "100%"],
    [320, "100%"],
    [720, "100%"],
    [320, "200%"],
  ])("keeps name and request apart and whole at %i px, text %s", async (width, size) => {
    await page.viewport(width, 800);
    document.documentElement.style.fontSize = size;
    movementLabels.set(
      texts.map((t, n) => ({ ...t, id: `r${n}`, onTheWay: false, state: "idle", urgent: false })),
    );
    await render(<AgentList {...props(null)} />);
    // At desktop size the list is a drawer, closed until asked for.
    drawer.set(true);
    await expect.element(page.getByRole("row", { name: /6pa/ })).toBeInTheDocument();
    const rows = [...document.querySelectorAll<HTMLElement>("[data-agent-id]")];
    expect(rows).toHaveLength(texts.length);
    for (const row of rows) {
      const [name, status] = [
        ...row.querySelectorAll<HTMLElement>(":scope [role=gridcell] > span"),
      ];
      if (name === undefined || status === undefined) throw new Error("a row has two parts");
      const [r, a, b] = [row, name, status].map((e) => e.getBoundingClientRect());
      if (r === undefined || a === undefined || b === undefined) throw new Error("no box");
      for (const box of [a, b]) {
        expect(box.left).toBeGreaterThanOrEqual(r.left - 0.5);
        expect(box.right).toBeLessThanOrEqual(r.right + 0.5);
      }
      const apart = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5;
      expect(apart, row.textContent ?? "").toBe(true);
      // Beside the name it ends at the right; on a line of its own it begins where the name does.
      if (b.top >= a.bottom - 0.5) expect(b.left).toBeCloseTo(a.left, 0);
      else expect(b.right).toBeCloseTo(r.right - 10, 0);
    }
  });
});
