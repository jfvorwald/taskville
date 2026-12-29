import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { type MovementLabel, movementLabels } from "../../city/movement/labels.ts";
import { createAnchorSource } from "../host/anchors.ts";
import type { OverlayProps } from "../host/types.ts";
import { AgentList } from "./AgentList.tsx";
import { drawer } from "./drawer.ts";

// M11.49: the list draws a row again when that row says something else, and not for every change
// anywhere on the page. It is in the page also while it is closed.

const renders = await vi.hoisted(async () =>
  (await import("../../../test/renders.ts")).installRenderCounter(),
);

let view: Awaited<ReturnType<typeof render>> | undefined;
const size = { width: window.innerWidth, height: window.innerHeight };
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  drawer.set(false);
  movementLabels.set([]);
  await page.viewport(size.width, size.height);
});

const frame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));
const settled = async () => {
  for (let i = 0; i < 6; i += 1) await frame();
};

const row = (id: string, status = "Testing"): MovementLabel => ({
  id,
  name: id,
  status,
  onTheWay: false,
  state: "working",
  urgent: false,
});
const IDS = ["Ada", "Brook", "Cato", "Dara"];

const props = (selectedId: string | null = null) =>
  ({
    mode: "live",
    surface: "browser",
    selection: { selectedId, select: () => {} },
    anchors: createAnchorSource(),
  }) as unknown as OverlayProps;

const texts = () =>
  [...document.querySelectorAll('[data-testid="agent-list"] [data-agent-id]')].map(
    (one) => one.textContent,
  );

async function list(open: boolean) {
  await page.viewport(1440, 900);
  movementLabels.set(IDS.map((id) => row(id)));
  if (open) drawer.set(true);
  view = await render(<AgentList {...props()} />);
  await vi.waitFor(() => expect(texts()).toHaveLength(IDS.length));
  await settled();
  renders.reset();
}

it.each([
  ["closed", false],
  ["open", true],
])("draws one row again for one row's new words, while %s", async (_name, open) => {
  await list(open);
  movementLabels.set(IDS.map((id) => row(id, id === "Cato" ? "Reading" : undefined)));
  await vi.waitFor(() => expect(texts()[2]).toContain("Reading"));
  await settled();
  expect(renders.of("GridListItem")).toBe(1);
});

it.each([
  ["closed", false],
  ["open", true],
])("draws no row for a render that changed nothing of the list, while %s", async (_name, open) => {
  await list(open);
  await view?.rerender(<AgentList {...props()} />);
  await settled();
  expect(renders.of("GridListItem")).toBe(0);
});

it("marks a row that is selected", async () => {
  await list(true);
  await view?.rerender(<AgentList {...props("Brook")} />);
  await expect
    .element(page.getByRole("row", { name: /Brook/u }))
    .toHaveAttribute("aria-selected", "true");
});
