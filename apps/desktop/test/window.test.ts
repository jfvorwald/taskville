import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { placeSmall, placeWindow } from "../src/rules/place.ts";
import {
  linkFor,
  loadSettings,
  saveSettings,
  withLink,
  withoutLink,
} from "../src/rules/settings.ts";

const left = { x: 0, y: 0, width: 1920, height: 1040 };
const right = { x: 1920, y: 0, width: 2560, height: 1400 };
const place = (saved: unknown, screens = [left, right]) => placeWindow(saved as never, screens);

describe("placeWindow", () => {
  it("starts at the usual size and lets the system place it", () => {
    expect(place(undefined)).toEqual({ width: 1280, height: 820 });
  });

  it("never starts larger than the screen", () => {
    expect(place(undefined, [{ x: 0, y: 0, width: 800, height: 600 }])).toEqual({
      width: 800,
      height: 600,
    });
  });

  it("puts the window back where it was, on either screen", () => {
    const there = { x: 2100, y: 80, width: 1000, height: 700 };
    expect(place(there)).toEqual(there);
  });

  // The other screen is larger than the first: its windows stay as large as they were.
  it("measures a window by the screen it is on", () => {
    const large = { x: 2100, y: 20, width: 2200, height: 1300 };
    expect(place(large)).toEqual(large);
  });

  it("takes the screen that shows most of a window that lies across two", () => {
    const across = { x: 1700, y: 20, width: 2200, height: 1300 };
    expect(place(across)).toEqual(across);
  });

  it("forgets the place when that screen is gone, and keeps the size", () => {
    expect(place({ x: 2100, y: 80, width: 1000, height: 700 }, [left])).toEqual({
      width: 1000,
      height: 700,
    });
  });

  it.each([
    { x: 100, y: -200, width: 1000, height: 700 },
    { x: 1900, y: 100, width: 1000, height: 700 },
    { x: -950, y: 100, width: 1000, height: 700 },
    { x: 100, y: 1035, width: 1000, height: 700 },
  ])("corrects a place whose title bar could not be reached: %j", (saved) => {
    expect(place(saved, [left])).toEqual({ width: 1000, height: 700 });
  });

  it("shrinks a window that no longer fits, and holds the least size", () => {
    expect(place({ x: 0, y: 0, width: 5000, height: 5000 }, [left])).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1040,
    });
    expect(place({ x: 0, y: 0, width: 10, height: 10 }, [left])).toEqual({
      x: 0,
      y: 0,
      width: 480,
      height: 360,
    });
  });

  it.each([null, "wide", { x: 1 }, { x: 0, y: 0, width: Number.NaN, height: 700 }])(
    "takes nonsense for nothing saved: %j",
    (saved) => {
      expect(place(saved)).toEqual({ width: 1280, height: 820 });
    },
  );
});

// The small window has its own place (M13.06), and only a place: its size is always the least.
describe("placeSmall", () => {
  const small = (saved: unknown, here = left) => placeSmall(saved, here, [left, right]);

  it("goes to the lower right corner of the screen the window is on, the first time", () => {
    expect(small(undefined)).toEqual({ x: 1440, y: 680, width: 480, height: 360 });
    expect(small(undefined, right)).toEqual({ x: 4000, y: 1040, width: 480, height: 360 });
  });

  it("goes where it was left, at the least size whatever was kept", () => {
    expect(small({ x: 10, y: 20, width: 900, height: 700 })).toEqual({
      x: 10,
      y: 20,
      width: 480,
      height: 360,
    });
  });

  it("goes to the corner where the screen it was left on is gone", () => {
    expect(placeSmall({ x: 3000, y: 100, width: 480, height: 360 }, left, [left])).toEqual({
      x: 1440,
      y: 680,
      width: 480,
      height: 360,
    });
  });
});

describe("settings", () => {
  const folders: string[] = [];
  afterAll(() => {
    for (const path of folders) rmSync(path, { recursive: true, force: true });
  });
  const file = () => {
    const folder = mkdtempSync(join(tmpdir(), "tv-desktop-"));
    folders.push(folder);
    return join(folder, "profile", "settings.json");
  };

  it("keeps each home's link address and the window, readable by this account only", () => {
    const path = file();
    const settings = {
      links: { "persist:home-a": "http://127.0.0.1:4807", "persist:home-b": "http://127.0.0.1:2" },
      window: { x: 1, y: 2, width: 800, height: 600 },
      maximized: true,
      small: { x: 3, y: 4, width: 480, height: 360 },
      connectOffered: true,
      toldAboutTray: true,
    };
    saveSettings(path, settings);
    expect(loadSettings(path)).toEqual(settings);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("is empty when there is none or it is damaged", () => {
    const path = file();
    expect(loadSettings(path)).toEqual({});
    saveSettings(path, {});
    writeFileSync(path, "{");
    expect(loadSettings(path)).toEqual({});
  });

  it("drops an address that is not a loopback origin, so a changed file opens nothing", () => {
    const path = file();
    saveSettings(path, {});
    for (const bad of ["https://example.com", "http://127.0.0.1:1/#pair=x", "file:///etc", 7]) {
      writeFileSync(path, JSON.stringify({ links: { "persist:home-a": bad } }));
      expect(loadSettings(path)).toEqual({});
    }
    // Nor what an older app kept for the whole profile.
    writeFileSync(path, JSON.stringify({ linkOrigin: "http://127.0.0.1:4807", links: 7 }));
    expect(loadSettings(path)).toEqual({});
  });

  it("reads localhost as 127.0.0.1, where the engine listens", () => {
    const path = file();
    saveSettings(path, {});
    writeFileSync(path, JSON.stringify({ links: { h: "http://localhost:4807" } }));
    expect(loadSettings(path)).toEqual({ links: { h: "http://127.0.0.1:4807" } });
  });

  it("stores only what it was made for", () => {
    const path = file();
    saveSettings(path, { links: { h: "http://127.0.0.1:4807" } });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      links: { h: "http://127.0.0.1:4807" },
    });
  });
});

describe("the address of a link, kept for each home", () => {
  const at = "http://127.0.0.1:4807";
  const other = "http://127.0.0.1:5000";

  it("is one home's own", () => {
    const settings = withLink(withLink({ maximized: true }, "a", at), "b", other);
    expect([linkFor(settings, "a"), linkFor(settings, "b"), linkFor(settings, "c")]).toEqual([
      at,
      other,
      undefined,
    ]);
    expect(settings.maximized).toBe(true);
  });

  it("is dropped only when it is the address that is named", () => {
    const settings = { links: { a: at, b: at } };
    expect(withoutLink(settings, "a", other)).toBe(settings);
    expect(withoutLink(settings, "a", undefined)).toBe(settings);
    expect(withoutLink(settings, "c", at)).toBe(settings);
    expect(withoutLink(settings, "a", at)).toEqual({ links: { b: at } });
  });
});
