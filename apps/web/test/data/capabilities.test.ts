import { beforeAll, describe, expect, it } from "vitest";

// Load the public export if present so the red phase fails at a named assertion.
const capabilityPath = "../../src/data/capabilities.ts";
const modules = import.meta.glob<{ viewerCapabilities?: (input: unknown) => unknown }>(
  "../../src/data/capabilities.ts",
  { eager: true },
);
const viewerCapabilities = modules[capabilityPath]?.viewerCapabilities;

const denied = { answerRequests: false, readCode: false, openSessions: false };
const readOnly = { answerRequests: false, readCode: true, openSessions: false };
const liveLocal = { answerRequests: true, readCode: true, openSessions: true };

const pairedLiveBrowser = {
  surface: "browser",
  mode: "live",
  paired: true,
  connection: "live",
  privacy: false,
} as const;

// These are the six surface/mode outcomes when pairing is current and privacy is off.
const currentViewers = [
  ["watch", "live", denied],
  ["browser", "live", liveLocal],
  ["desktop", "live", liveLocal],
  ["watch", "history", denied],
  ["browser", "history", readOnly],
  ["desktop", "history", readOnly],
] as const;

// Every other recognized pairing, connection and privacy combination denies all capabilities.
const ineligibleStates = [
  [true, "live", true],
  [true, "connecting", false],
  [true, "connecting", true],
  [true, "stale", false],
  [true, "stale", true],
  [true, "failed", false],
  [true, "failed", true],
  [false, "live", false],
  [false, "live", true],
  [false, "connecting", false],
  [false, "connecting", true],
  [false, "stale", false],
  [false, "stale", true],
  [false, "failed", false],
  [false, "failed", true],
] as const;

const recognizedRows = [
  ...currentViewers.map(([surface, mode, expected]) => ({
    ...pairedLiveBrowser,
    surface,
    mode,
    expected,
  })),
  ...currentViewers.flatMap(([surface, mode]) =>
    ineligibleStates.map(([paired, connection, privacy]) => ({
      surface,
      mode,
      paired,
      connection,
      privacy,
      expected: denied,
    })),
  ),
];

const malformedRows = [
  ...Object.keys(pairedLiveBrowser).map((missing) => ({
    name: `missing ${missing}`,
    input: Object.fromEntries(Object.entries(pairedLiveBrowser).filter(([key]) => key !== missing)),
  })),
  { name: "unknown surface", input: { ...pairedLiveBrowser, surface: "tablet" } },
  { name: "numeric surface", input: { ...pairedLiveBrowser, surface: 1 } },
  { name: "unknown mode", input: { ...pairedLiveBrowser, mode: "replay" } },
  { name: "null mode", input: { ...pairedLiveBrowser, mode: null } },
  { name: "unknown connection", input: { ...pairedLiveBrowser, connection: "offline" } },
  { name: "boolean connection", input: { ...pairedLiveBrowser, connection: true } },
  { name: "string paired", input: { ...pairedLiveBrowser, paired: "true" } },
  { name: "numeric paired", input: { ...pairedLiveBrowser, paired: 1 } },
  { name: "string privacy", input: { ...pairedLiveBrowser, privacy: "false" } },
  { name: "numeric privacy", input: { ...pairedLiveBrowser, privacy: 0 } },
  { name: "empty context", input: {} },
  { name: "null context", input: null },
  { name: "undefined context", input: undefined },
  { name: "boolean context", input: true },
  { name: "array context", input: [] },
];

describe("viewerCapabilities prevents watch from inheriting local capabilities", () => {
  beforeAll(() => {
    expect(viewerCapabilities, "Missing public viewerCapabilities export").toBeTypeOf("function");
  });

  it.each(recognizedRows)(
    "$surface $mode with paired=$paired, connection=$connection, privacy=$privacy",
    ({ expected, ...input }) => {
      expect(viewerCapabilities?.(input)).toStrictEqual(expected);
    },
  );

  it.each(malformedRows)("denies all capabilities for $name", ({ input }) => {
    expect(viewerCapabilities?.(input)).toStrictEqual(denied);
  });
});
