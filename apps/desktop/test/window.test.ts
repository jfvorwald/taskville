import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { placeWindow } from "../src/rules/place.ts";
import { forgetLink, keepLink, loadSettings, saveSettings } from "../src/rules/settings.ts";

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

  it("keeps the engine's address and the window, readable by this account only", () => {
    const path = file();
    const settings = {
      linkOrigin: "http://127.0.0.1:4807",
      linkKeys: false,
      window: { x: 1, y: 2, width: 800, height: 600 },
      maximized: true,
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
    for (const linkOrigin of [
      "https://example.com",
      "http://127.0.0.1:1/#pair=x",
      "file:///etc",
      7,
    ]) {
      writeFileSync(path, JSON.stringify({ linkOrigin }));
      expect(loadSettings(path)).toEqual({});
    }
  });

  it("reads localhost as 127.0.0.1, where the engine listens", () => {
    const path = file();
    saveSettings(path, {});
    writeFileSync(path, JSON.stringify({ linkOrigin: "http://localhost:4807" }));
    expect(loadSettings(path)).toEqual({ linkOrigin: "http://127.0.0.1:4807" });
  });

  it("stores only what it was made for", () => {
    const path = file();
    saveSettings(path, { linkOrigin: "http://127.0.0.1:4807" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      linkOrigin: "http://127.0.0.1:4807",
    });
  });
});

// Only an address nothing else vouches for is saved: once the home's engine stops, its record is
// gone, and a saved address would have the app load whoever takes the port.
describe("the address of a link", () => {
  const link = { origin: "http://127.0.0.1:4807", keys: true };
  const other = "http://127.0.0.1:5000";

  it("is kept where this home names no engine there", () => {
    expect(keepLink({ maximized: true }, link, [undefined, other])).toEqual({
      maximized: true,
      linkOrigin: link.origin,
      linkKeys: true,
    });
  });

  it("is not kept, and an older one is dropped, where a record or the own engine names it", () => {
    const saved = { linkOrigin: link.origin, linkKeys: false, maximized: true };
    expect(keepLink(saved, link, [link.origin, undefined])).toEqual({ maximized: true });
    expect(keepLink({}, link, [undefined, link.origin])).toEqual({});
  });

  it("leaves a saved address of another engine alone", () => {
    const saved = { linkOrigin: other, linkKeys: false };
    expect(keepLink(saved, link, [link.origin])).toEqual(saved);
    expect(forgetLink(saved, link.origin)).toEqual(saved);
    expect(forgetLink(saved, other)).toEqual({});
  });
});
