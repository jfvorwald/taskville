import { describe, expect, it } from "vitest";
import {
  addOtelSettings,
  addTaskvilleHooks,
  bridgeHookHandler,
  duplicateKey,
  keepsTheRest,
  parseSettings,
  serialize,
} from "../../src/commands/install-settings.ts";

// The duplicate-key check behind strict settings parsing (roborev 5210).

describe("duplicateKey", () => {
  it.each([
    [`{"a": 1, "a": 2}`, "a"],
    [`{"x": {"b": 1, "c": {"d": 0}, "b": 2}}`, "b"],
    [`{"a": 1, "\\u0061": 2}`, "a"],
    [`[{"k": 1}, {"k": 2, "k": 3}]`, "k"],
  ])("finds the duplicate in %s", (text, key) => {
    expect(duplicateKey(text)).toBe(key);
  });

  it.each([
    `{"a": 1, "b": {"a": 2}}`,
    `[{"k": 1}, {"k": 2}]`,
    `{"a": "}\\", \\"a\\": {", "b": ["a", "a"]}`,
    `{"a": [1, {"a": 2}], "b": 3}`,
    `{}`,
  ])("finds none in %s", (text) => {
    expect(duplicateKey(text)).toBeUndefined();
  });

  it("makes parseSettings refuse the file without naming the key", () => {
    expect(() => parseSettings(`{"DB_PASSWORD": "x", "DB_PASSWORD": "y"}`)).toThrow(
      /duplicate key/,
    );
    expect(() => parseSettings(`{"DB_PASSWORD": "x", "DB_PASSWORD": "y"}`)).not.toThrow(
      /DB_PASSWORD/,
    );
  });
});

// The one check before every write of a settings file (M11.56).
describe("keepsTheRest", () => {
  const before = `{"a": 1.0, "__proto__": {"b": 9007199254740993}, "env": {"X": "1"}, "hooks": {"Stop": []}}\n`;
  const bridge = bridgeHookHandler({ url: "http://127.0.0.1:4807", timeoutSeconds: 95 });
  const helper =
    "TASKVILLE_HOME='/h' TASKVILLE_URL='http://127.0.0.1:4807' '/h/hooks/taskville-claude-code-otel-headers.sh'";
  const ours = addTaskvilleHooks(
    parseSettings(before),
    () => "'/x/taskville-claude-code-shim.sh'",
    bridge,
  );
  const after = serialize(ours, "  ");

  it("passes what differs only in Taskville's entries and in layout or order", () => {
    expect(keepsTheRest(before, after)).toBe(true);
    expect(keepsTheRest(after, before)).toBe(true);
    expect(keepsTheRest(before, serialize(addOtelSettings(ours, 4807, helper), "  "))).toBe(true);
    expect(
      keepsTheRest(
        undefined,
        serialize(
          addTaskvilleHooks({}, () => "x", bridge),
          "  ",
        ),
      ),
    ).toBe(false);
    expect(keepsTheRest(`{"a": 1, "b": 2}`, `{"b": 2, "a": 1}`)).toBe(true);
    expect(keepsTheRest(`{"a": "\\u0041"}`, `{"a": "A"}`)).toBe(true);
    expect(keepsTheRest(`{}`, undefined)).toBe(true);
  });

  it.each([
    ["a number spelled another way", `"a": 1.0`, `"a": 1`],
    ["a number rounded", "9007199254740993", "9007199254740992"],
    ["a key", `"a":`, `"c":`],
    ["a value under __proto__", `"b":`, `"d":`],
    ["a value in env", `"X": "1"`, `"X": "2"`],
  ])("finds %s changed", (_name, from, to) => {
    expect(after).toContain(from);
    expect(keepsTheRest(before, after.replace(from, to))).toBe(false);
  });

  it("finds a file with something in it taken away", () => {
    expect(keepsTheRest(before, undefined)).toBe(false);
  });
});
