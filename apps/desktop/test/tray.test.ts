// The tray's rules (M13.06): what the page's title says, and when a person is told.
import { formatTabTitle } from "@taskville/web/src/overlays/header/attention.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNews, iconName, notice, titleSays, words } from "../src/rules/tray.ts";

describe("what the title says", () => {
  // Held to what the web client writes: the app reads nothing else of it.
  it.each([
    [formatTabTitle(0), 0],
    [formatTabTitle(1), 1],
    [formatTabTitle(12), 12],
    [formatTabTitle(3, "Watch"), 3],
    [formatTabTitle(3, undefined, true), "lost"],
    [formatTabTitle(0, "Watch", true), "lost"],
    ["", 0],
    ["127.0.0.1:4807", 0],
    ["(x) Taskville", 0],
  ])("%j", (title, says) => {
    expect(titleSays(title)).toBe(says);
  });
});

describe("the icon and its words", () => {
  it.each([
    [0, "tray", "Taskville"],
    [1, "tray-1", "1 needs you in Taskville"],
    [9, "tray-9", "9 need you in Taskville"],
    [10, "tray-more", "10 need you in Taskville"],
    ["lost" as const, "tray", "Taskville: The engine does not answer"],
  ])("%j", (count, icon, said) => {
    expect(iconName(count)).toBe(icon);
    expect(words(count)).toBe(said);
  });

  it("tells a person without a name or a command", () => {
    expect(notice(1)).toBe("Somebody needs you in Taskville");
    expect(notice(3)).toBe("3 need you in Taskville");
  });
});

describe("when a person is told", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const news = () => {
    const told: number[] = [];
    const heard = createNews((count) => told.push(count));
    return { told, heard };
  };

  it("tells each time the number grows while the window is not in front", () => {
    const { told, heard } = news();
    heard(1, false);
    heard(1, false);
    heard(3, false);
    heard(2, false);
    heard(3, false);
    expect(told).toEqual([1, 3, 3]);
  });

  it("tells nothing of what grew while the window was in front", () => {
    const { told, heard } = news();
    heard(2, true);
    heard(2, false);
    expect(told).toEqual([]);
    heard(3, false);
    expect(told).toEqual([3]);
  });

  it("counts a lost connection as no drop", () => {
    const { told, heard } = news();
    heard(2, false);
    heard("lost", false);
    vi.advanceTimersByTime(60_000);
    heard(2, false);
    expect(told).toEqual([2]);
  });

  // A page that has just loaded says nothing yet, a moment before it says its number.
  it("counts a plain title as a drop only once it has lasted", () => {
    const { told, heard } = news();
    heard(2, false);
    heard(0, false);
    vi.advanceTimersByTime(900);
    heard(2, false);
    expect(told).toEqual([2]);
    heard(0, false);
    vi.advanceTimersByTime(1100);
    heard(1, false);
    expect(told).toEqual([2, 1]);
  });

  it("keeps the number where a plain title is followed by a lost connection", () => {
    const { told, heard } = news();
    heard(2, false);
    heard(0, false);
    heard("lost", false);
    vi.advanceTimersByTime(60_000);
    heard(2, false);
    expect(told).toEqual([2]);
  });
});
