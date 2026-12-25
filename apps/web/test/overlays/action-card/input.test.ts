import { describe, expect, it } from "vitest";
import {
  inputProblem,
  inputText,
  recordedOperation,
} from "../../../src/overlays/action-card/input.ts";

// M4.07: the text the card shows for a held request's `toolInput` (any JSON). It is the exact
// input, never summarized or cut: a string as it is, a Bash-style `{ command }` as the command
// itself (so a multi-line script reads as a script, not as `\n` escapes), anything else as
// two-space pretty JSON.

describe("inputText", () => {
  it("returns a string input unchanged", () => {
    expect(inputText("rm -rf build\necho done")).toBe("rm -rf build\necho done");
  });

  it("returns the command of an object whose only key is `command`, with its newlines", () => {
    expect(inputText({ command: "set -e\nmake all\n" })).toBe("set -e\nmake all\n");
  });

  it("pretty-prints an object with other keys, so nothing the agent sent is hidden", () => {
    const input = { command: "ls", run_in_background: true, timeout: 5000 };
    expect(inputText(input)).toBe(JSON.stringify(input, null, 2));
  });

  it("pretty-prints other tools' inputs", () => {
    const input = { file_path: "/work/app/.env", old_string: "a", new_string: "b" };
    expect(inputText(input)).toBe(JSON.stringify(input, null, 2));
  });

  it("does not cut a very long input", () => {
    const long = "x".repeat(50_000);
    expect(inputText(long)).toHaveLength(50_000);
    expect(inputText({ command: long })).toHaveLength(50_000);
  });

  it("renders null, numbers and a missing input as JSON text instead of throwing", () => {
    expect(inputText(null)).toBe("null");
    expect(inputText(undefined)).toBe("null");
    expect(inputText(42)).toBe("42");
  });

  it("keeps markup as plain characters (escaping is the renderer's job)", () => {
    expect(inputText("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("inputProblem (M11.17)", () => {
  it.each([
    ["no input", undefined],
    ["null", null],
    ["an empty string", ""],
    ["only spaces", " \n\t "],
    ["an empty object", {}],
    ["an empty list", []],
    ["a blank command", { command: "  " }],
    ["a blank command beside a description", { command: "", description: "Tidy up" }],
  ])("calls %s empty for a tool it does not know", (_name, toolInput) => {
    expect(inputProblem("mcp__s__t", toolInput)).toBe("empty");
  });

  it.each([
    ["a number", 7],
    ["a boolean", false],
  ])("calls %s malformed", (_name, toolInput) => {
    expect(inputProblem("mcp__s__t", toolInput)).toBe("malformed");
  });

  it.each([
    ["a command", { command: "ls" }],
    ["a string", "ls"],
    ["a file write", { file_path: "a.txt", content: "" }],
    ["a list", ["ls"]],
  ])("accepts %s for a tool it does not know", (_name, toolInput) => {
    expect(inputProblem("mcp__s__t", toolInput)).toBeNull();
  });

  it.each(["constructor", "toString", "__proto__"])("does not know a tool named %s", (tool) => {
    expect(inputProblem(tool, { command: "ls" })).toBeNull();
  });

  const NAMED = [
    ["Bash", "command"],
    ["apply_patch", "command"],
    ["Edit", "file_path"],
    ["MultiEdit", "file_path"],
    ["Write", "file_path"],
    ["NotebookEdit", "notebook_path"],
  ] as const;

  it.each(NAMED)("accepts %s with a %s", (tool, field) => {
    expect(inputProblem(tool, { [field]: "a.txt", description: "Tidy up" })).toBeNull();
  });

  it.each(NAMED)("calls any other %s input malformed: it needs a %s", (tool, field) => {
    for (const toolInput of [
      undefined,
      null,
      "ls",
      7,
      ["ls"],
      {},
      { description: "Tidy up" },
      { [field]: "  " },
      { [field]: 7 },
      { [field]: ["a.txt"] },
    ]) {
      expect(inputProblem(tool, toolInput), JSON.stringify(toolInput)).toBe("malformed");
    }
  });

  it.each([
    ["2^53", '{"command":"ls","n":9007199254740992}'],
    ["2^53 + 1", '{"command":"ls","n":9007199254740993}'],
    ["a negative one", '{"command":"ls","n":-9007199254740993}'],
    ["one deep in a list", '{"command":"ls","a":[{"b":[1,12345678901234567890]}]}'],
    ["one too large to be a number", '{"command":"ls","n":1e400}'],
    ["a negative one too large to be a number", '{"command":"ls","n":-1e400}'],
  ])("calls an input holding %s imprecise", (_name, raw) => {
    expect(inputProblem("Bash", JSON.parse(raw))).toBe("imprecise");
    expect(inputProblem("mcp__s__t", JSON.parse(raw))).toBe("imprecise");
  });

  it("accepts numbers it can show exactly", () => {
    const toolInput = JSON.parse(
      '{"command":"ls","n":[9007199254740991,-9007199254740991,0,1.5,0.001,"9007199254740993"]}',
    );
    expect(inputProblem("Bash", toolInput)).toBeNull();
  });

  it("walks a very deep input without running out of stack", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i += 1) deep = [deep];
    expect(inputProblem("mcp__s__t", deep)).toBeNull();
  });
});

// The spec's rule for a request row: a command or file from complete recorded input, else unknown.
describe("recordedOperation (M11.17)", () => {
  const bridge = "bridge:request:1";

  it.each([
    ["a recorded command", bridge, "Bash", '{"command":"ls","description":"List"}'],
    ["a recorded patch", bridge, "apply_patch", '{"command":"*** Begin Patch"}'],
    ["a recorded file", bridge, "Edit", '{"file_path":"a.txt"}'],
    ["a file to read", bridge, "Read", '{"file_path":"notes.txt"}'],
    ["a recorded notebook", bridge, "NotebookEdit", '{"notebook_path":"a.ipynb"}'],
    ["a Codex command", "codex:request:1", "Bash", "ls -la"],
    ["a demo command", "d7-rmk3x-req12", "Bash", "pnpm lint"],
  ])("finds %s", (_name, requestId, toolName, preview) => {
    expect(recordedOperation(requestId, toolName, preview)).toBe(true);
  });

  it.each([
    ["a tool we do not know", "mcp__shop__order"],
    ["no tool", undefined],
    ["a tool that names a file", "Write"],
  ])("does not take a command field as what %s would do", (_name, toolName) => {
    expect(recordedOperation(bridge, toolName, '{"command":"ls"}')).toBe(false);
  });

  it.each([
    ["nothing recorded", bridge, undefined],
    ["a blank preview", "codex:request:1", "  "],
    ["a clipped preview", bridge, '{"command":"ls -l'],
    ["neither field", bridge, '{"description":"List"}'],
    ["a blank command", bridge, '{"command":" "}'],
    ["a command that is not text", bridge, '{"command":7}'],
    ["plain text from another source", bridge, "ls"],
    ["null", bridge, "null"],
    ["a command cut at the cap", "codex:request:1", "x".repeat(2000)],
  ])("finds none with %s", (_name, requestId, preview) => {
    expect(recordedOperation(requestId, "Bash", preview)).toBe(false);
  });
});
