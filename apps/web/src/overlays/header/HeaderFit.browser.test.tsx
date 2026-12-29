import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { FittedRow } from "../project-picker/FittedRow.tsx";

// M11.49: the header's row is measured when what stands in it or beside it, or its width, has
// changed, and not because it was drawn again. A flat row of chips stands for the header's.

let view: Awaited<ReturnType<typeof render>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await view?.unmount();
  view = undefined;
  document.getElementById("chips-style")?.remove();
});

const frame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));
const settled = async () => {
  for (let i = 0; i < 6; i += 1) await frame();
};

interface Props {
  readonly words?: string;
  readonly width?: number;
  readonly beside?: string;
  readonly watch?: string;
}

/** Five chips of one word each, 100 px wide, in a row that is given `width`. */
function Bar({ words = "chip", width = 520, beside = "", watch = "" }: Props) {
  return (
    <div style={{ display: "flex", width }}>
      <FittedRow
        className="chips"
        style={{ display: "flex", flex: "1", minWidth: 0 }}
        most={5}
        least={1}
        watch={watch}
      >
        {(room) =>
          Array.from({ length: room }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: chips are told apart by place alone.
            <span key={i} className="chip" style={{ flex: "none", minWidth: 100 }}>
              {words}
            </span>
          ))
        }
      </FittedRow>
      <span className="beside">{beside}</span>
    </div>
  );
}

const chips = () => document.querySelectorAll(".chip").length;

async function row(props: Props = {}) {
  view = await render(<Bar {...props} />);
  await settled();
  const measured = vi.spyOn(Element.prototype, "scrollWidth", "get");
  return {
    measured: () => measured.mock.calls.length,
    async draw(next: Props) {
      await view?.rerender(<Bar {...next} />);
      await settled();
    },
  };
}

it("is not measured when it is drawn again as it was", async () => {
  const { draw, measured } = await row();
  expect(chips()).toBe(5);
  await draw({});
  await draw({});
  expect(measured()).toBe(0);
});

// By the standard, observing an element again reports it again, which here would draw the row for
// every frame. Chromium skips that, so the calls are counted rather than the draws.
it("observes no element a second time when it is drawn again", async () => {
  const observe = vi.spyOn(ResizeObserver.prototype, "observe");
  const { draw } = await row();
  observe.mockClear();
  await draw({});
  await draw({ words: "chips" });
  expect(observe).not.toHaveBeenCalled();
});

it("is measured when its words grow", async () => {
  const { draw } = await row();
  await draw({ words: "a much longer word of one chip" });
  expect(chips()).toBeLessThan(5);
});

it("is measured when something beside it grows with no other word of it", async () => {
  const { draw } = await row();
  await draw({ beside: "and here is something long that takes the room" });
  expect(chips()).toBeLessThan(5);
});

it("is measured when the row is given less width", async () => {
  const { draw } = await row();
  await draw({ width: 320 });
  expect(chips()).toBe(3);
});

it("is measured when its width changes and nothing draws it", async () => {
  await row();
  document.querySelector(".chips")?.parentElement?.style.setProperty("width", "320px");
  await vi.waitFor(() => expect(chips()).toBe(3));
});

it("is measured when a chip grows with no render, as when a font arrives", async () => {
  await row();
  const style = document.head.appendChild(document.createElement("style"));
  style.id = "chips-style";
  style.textContent = ".chip { min-width: 200px !important; }";
  await vi.waitFor(() => expect(chips()).toBe(2));
});

it("is measured from the most again when what it watches changes", async () => {
  const { draw } = await row({ width: 320 });
  expect(chips()).toBe(3);
  await draw({ watch: "wider", width: 520 });
  expect(chips()).toBe(5);
});
