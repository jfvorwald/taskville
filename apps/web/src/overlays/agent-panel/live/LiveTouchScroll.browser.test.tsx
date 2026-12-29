import { afterAll, beforeAll, expect, it } from "vitest";
import { type CallSpec, paint, renderConstrained, slot, turn } from "./liveKit.tsx";

// #614: an iPhone ignores a scroll position set while a finger drags, so there the virtualizer
// holds its corrections back until the drag is over. A file of its own: it asks for the browser
// only once. This tells the page that it is an iPhone; it is still Chromium that scrolls.
beforeAll(() => {
  Object.defineProperty(navigator, "userAgent", { value: "iPhone", configurable: true });
});
afterAll(() => {
  Reflect.deleteProperty(navigator, "userAgent");
});

const specs: CallSpec[] = Array.from({ length: 60 }, (_, n) => ({
  id: `touch-${n}`,
  tool: "Write",
  input: { file_path: `/touch/file-${n}.txt`, content: "x" },
  filePaths: [`/touch/file-${n}.txt`],
  durationMs: 1,
}));
const view = () => slot().element();
const rows = () => [...view().querySelectorAll<HTMLElement>("[data-index]")];
const at = (el: Element) => el.getBoundingClientRect().top - view().getBoundingClientRect().top;
const above = () =>
  rows().filter((el) => el.getBoundingClientRect().bottom <= view().getBoundingClientRect().top);
const firstSeen = () => rows()[above().length] as HTMLElement;
const grow = (el: HTMLElement | undefined, by: number) => {
  const article = el?.querySelector("article");
  if (!article) throw new Error("no row above the view");
  article.style.marginBottom = `${by}px`;
};

it("keeps the reader's row while a finger scrolls and rows above it grow one after another", async () => {
  await renderConstrained(specs);
  view().dispatchEvent(new TouchEvent("touchstart", { bubbles: true }));
  view().scrollTop -= 1200;
  await paint();
  await paint();
  // The first growth cannot be corrected for now, and is held back.
  const written = view().scrollTop;
  let row = firstSeen();
  let place = at(row);
  grow(above().at(-3), 200);
  await paint();
  expect(view().scrollTop).toBe(written);
  expect(Math.abs(at(row) - place)).toBeLessThanOrEqual(4);
  // The finger goes on, and in the same frame the row that has just left the view grows.
  view().scrollTop += 70;
  row = firstSeen();
  place = at(row);
  grow(above().at(-1), 90);
  await paint();
  expect(Math.abs(at(row) - place)).toBeLessThanOrEqual(4);
  view().dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
});

// A fling is over once nothing has scrolled for 150 ms, by the browser's clock. Where one frame takes
// longer than that, as on a busy machine, what is tested here has ended before the row grows.
const FLING = { retry: 2 };

// Its first scroll event comes up to a quarter of a second after the finger has left. It is known
// for a fling only because the finger was seen to drag.
it("lets a fling run on where a row grew before the drag was reported", FLING, async () => {
  await renderConstrained(specs);
  await paint();
  view().dispatchEvent(new TouchEvent("touchstart", { bubbles: true }));
  const target = above().at(-1);
  view().scrollTop -= 200;
  grow(target, 40);
  await paint();
  view().dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
  await turn(220);
  view().scrollTop -= 60;
  await paint();
  const flung = view().scrollTop;
  const row = firstSeen();
  const place = at(row);
  grow(above().at(-1), 90);
  await paint();
  expect(view().scrollTop).toBe(flung);
  expect(Math.abs(at(row) - place)).toBeLessThanOrEqual(4);
});

// A fling can also start slowly, after its drag has been reported and has come to rest.
it("lets a fling run on where its first step is a single pixel", FLING, async () => {
  await renderConstrained(specs);
  await paint();
  view().dispatchEvent(new TouchEvent("touchstart", { bubbles: true }));
  view().scrollTop -= 200;
  await paint();
  view().dispatchEvent(new TouchEvent("touchend", { bubbles: true }));
  await turn(220);
  // To a frame's own callbacks: what moves here is reported only in the next frame.
  await paint();
  view().scrollTop -= 1;
  const flung = view().scrollTop;
  const row = firstSeen();
  const place = at(row);
  grow(above().at(-1), 90);
  await paint();
  expect(view().scrollTop).toBe(flung);
  expect(Math.abs(at(row) - place)).toBeLessThanOrEqual(4);
});
