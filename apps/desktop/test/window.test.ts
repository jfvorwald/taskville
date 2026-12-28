import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { placeWindow } from "../src/rules/place.ts";
import { loadSettings, saveSettings } from "../src/rules/settings.ts";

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
  const file = () => join(mkdtempSync(join(tmpdir(), "tv-desktop-")), "profile", "settings.json");

  it("keeps the engine's address and the window, readable by this account only", () => {
    const path = file();
    const settings = {
      linkOrigin: "http://127.0.0.1:4807",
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

  it("stores only what it was made for", () => {
    const path = file();
    saveSettings(path, { linkOrigin: "http://localhost:4807" });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      linkOrigin: "http://localhost:4807",
    });
  });
});
