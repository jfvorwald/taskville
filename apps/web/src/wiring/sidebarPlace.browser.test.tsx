import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { useSidebarPlace } from "./sidebarPlace.ts";

// M11.49: the room left for the sidebar is worked out when the header, the History bar or the
// Settings button has changed, and not because the overlays were drawn again.

let view: Awaited<ReturnType<typeof render>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await view?.unmount();
  view = undefined;
});

const frame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));
const settled = async () => {
  for (let i = 0; i < 6; i += 1) await frame();
};

interface Props {
  readonly tall?: number;
  readonly under?: number;
  readonly drawn?: number;
  readonly sidebar?: string;
  /** The Settings button under the header, standing where the placing itself puts it. */
  readonly floating?: boolean;
}

function Root({ tall = 60, under, drawn = 0, sidebar = "panel", floating = false }: Props) {
  const layer = useRef<HTMLDivElement>(null);
  useSidebarPlace(layer, sidebar);
  return (
    <div
      ref={layer}
      data-testid="root"
      data-drawn={drawn}
      style={{ position: "relative", width: 800 }}
    >
      <div data-slot="header" style={{ height: tall, position: "relative" }}>
        {under !== undefined && (
          <div data-header-under="" style={{ position: "absolute", top: 60, height: under }} />
        )}
      </div>
      {floating && (
        <div
          data-settings-floating=""
          style={{ position: "absolute", top: "var(--tv-floating-settings-top, 50px)", height: 40 }}
        />
      )}
    </div>
  );
}

const root = () => document.querySelector('[data-testid="root"]') as HTMLElement;
const at = (name: string) => root().style.getPropertyValue(name);

async function placed(props: Props = {}) {
  view = await render(<Root {...props} />);
  await settled();
  const read = vi.spyOn(Element.prototype, "getBoundingClientRect");
  return {
    read: () => read.mock.calls.length,
    async draw(next: Props) {
      await view?.rerender(<Root {...next} />);
      await settled();
    },
  };
}

it("measures nothing when the overlays are drawn again with the header as it was", async () => {
  const { draw, read } = await placed();
  expect(at("--tv-sidebar-top")).toBe("68px");
  await draw({ drawn: 1 });
  await draw({ drawn: 2 });
  expect(read()).toBe(0);
});

it("places again when the header grows", async () => {
  const { draw } = await placed();
  await draw({ tall: 100 });
  expect(at("--tv-sidebar-top")).toBe("108px");
});

it("sees what comes to stand under the header's row, which does not make the header taller", async () => {
  const { draw } = await placed();
  expect(at("--tv-under")).toBe("0px");
  await draw({ under: 30 });
  expect(at("--tv-under")).toBe("30px");
  await draw({ under: 44 });
  expect(at("--tv-under")).toBe("44px");
});

it("places again when the header changes its size with no render, as when a font arrives", async () => {
  await placed();
  (document.querySelector('[data-slot="header"]') as HTMLElement).style.height = "120px";
  await vi.waitFor(() => expect(at("--tv-sidebar-top")).toBe("128px"));
});

// Nothing draws the overlays again to correct a first try, so one placing has to be enough.
it("leaves the Settings button its room when the header alone grows", async () => {
  await placed({ floating: true });
  expect(at("--tv-sidebar-top")).toBe("116px");
  (document.querySelector('[data-slot="header"]') as HTMLElement).style.height = "120px";
  await vi.waitFor(() => expect(at("--tv-floating-settings-top")).toBe("128px"));
  await settled();
  expect(at("--tv-sidebar-top")).toBe("176px");
});
