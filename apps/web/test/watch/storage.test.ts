// M12.06: what the watch page keeps in the browser. All data is invented.
import { describe, expect, it } from "vitest";
import { ownStorage } from "../../src/watch/storage.ts";

function memory(held: Record<string, string> = {}) {
  const map = new Map(Object.entries(held));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    keys: () => [...map.keys()],
  };
}

const THEME = "taskville.overlay.settings-panel.theme";

describe("what the watch page keeps", () => {
  it("is its own settings, under one key of its own", () => {
    const real = memory();
    const storage = ownStorage(real);
    storage.setItem(THEME, '"aero"');
    storage.setItem("taskville.audio.muted", "true");
    storage.setItem("taskville.projectColours.2", '[["r1:CANARY",1]]');
    storage.setItem("taskville.filter", "r1:CANARY");
    expect(real.keys()).toEqual(["taskville.watch.settings"]);
    expect(real.getItem("taskville.watch.settings")).not.toContain("CANARY");
    // The page still holds the rest for as long as it lives.
    expect(storage.getItem("taskville.filter")).toBe("r1:CANARY");
    const again = ownStorage(real);
    expect(again.getItem(THEME)).toBe('"aero"');
    expect(again.getItem("taskville.audio.muted")).toBe("true");
    expect(again.getItem("taskville.filter")).toBeNull();
  });

  it("is none of what another page of the origin kept", () => {
    const storage = ownStorage(memory({ "taskville.session": "s", [THEME]: '"aero"' }));
    expect(storage.getItem("taskville.session")).toBeNull();
    expect(storage.getItem(THEME)).toBeNull();
  });

  it("forgets what is taken out", () => {
    const real = memory();
    const storage = ownStorage(real);
    storage.setItem(THEME, '"aero"');
    storage.removeItem(THEME);
    expect(ownStorage(real).getItem(THEME)).toBeNull();
  });

  it("writes each change onto what the browser holds now, so that two tabs keep both", () => {
    const real = memory();
    const first = ownStorage(real);
    const second = ownStorage(real);
    first.setItem(THEME, '"aero"');
    second.setItem("taskville.audio.muted", "true");
    expect(ownStorage(real).getItem(THEME)).toBe('"aero"');
    expect(ownStorage(real).getItem("taskville.audio.muted")).toBe("true");
    // What one tab takes out, the other's next change does not bring back.
    first.removeItem(THEME);
    second.setItem("taskville.audio.volume", "0.2");
    expect(ownStorage(real).getItem(THEME)).toBeNull();
    expect(ownStorage(real).getItem("taskville.audio.muted")).toBe("true");
  });

  it("does without where the browser keeps nothing, or what is kept cannot be read", () => {
    const refusing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    for (const real of [null, refusing, memory({ "taskville.watch.settings": "[1,2" })]) {
      const storage = ownStorage(real);
      expect(storage.getItem(THEME)).toBeNull();
      storage.setItem(THEME, '"aero"');
      expect(storage.getItem(THEME)).toBe('"aero"');
    }
  });
});
