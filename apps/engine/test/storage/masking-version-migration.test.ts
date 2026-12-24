import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { clientContentHash, openStorage } from "../../src/storage/index.ts";
import { envelope, removeMaskingVersion, useTempDir } from "./helpers.ts";

const dir = useTempDir();

it("migrates a populated V6 log without changing its events or hashes", () => {
  const path = join(dir(), "taskville.db");
  const legacyEvents = ["claude-code", "codex"].map((sourceId, index) =>
    envelope("demo", index + 1, {
      sourceId,
      sessionId: "session-1",
      type: "tool_call.started",
      payload: { toolCallId: `legacy-${sourceId}`, toolName: "Bash", summary: "echo fixture" },
    }),
  );
  const seed = openStorage(path);
  try {
    seed.transaction((tx) => {
      tx.insertProject({ id: "demo", name: "Demo", roots: [], builtin: false, createdAt: "t" });
      for (const event of legacyEvents) tx.appendEvent(event, clientContentHash(event));
    });
  } finally {
    seed.close();
  }

  const raw = new DatabaseSync(path);
  try {
    removeMaskingVersion(raw);
    const versions = () =>
      raw.prepare("SELECT version, applied_at FROM schema_migrations ORDER BY version").all();
    expect(versions().map((row) => row.version)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(
      raw
        .prepare("PRAGMA table_info(events)")
        .all()
        .map((row) => row.name),
    ).not.toContain("masking_version");
    const history = () =>
      raw.prepare("SELECT envelope_json, content_hash FROM events ORDER BY ingest_sequence").all();
    const before = history();

    const migratedAt = "2026-12-24T15:00:00.000Z";
    const upgraded = openStorage(path, { now: () => new Date(migratedAt) });
    try {
      expect(upgraded.schemaVersion()).toBeGreaterThanOrEqual(7);
      expect(upgraded.head("demo")).toBe(2);
      expect([...upgraded.events("demo")]).toEqual(legacyEvents);
      for (const event of legacyEvents) {
        expect(
          upgraded.findEventBySourceKey(event.projectId, event.sourceId, event.sourceEventId),
        ).toStrictEqual({
          eventId: event.eventId,
          ingestSequence: event.ingestSequence,
          contentHash: clientContentHash(event),
          envelope: event,
        });
      }
    } finally {
      upgraded.close();
    }

    const migratedVersions = versions();
    expect(migratedVersions.filter((row) => row.version === 7)).toEqual([
      { version: 7, applied_at: migratedAt },
    ]);
    expect(history()).toEqual(before);
    expect(() => raw.exec("UPDATE events SET masking_version = 1")).toThrow(/insert-only/);

    openStorage(path, { now: () => new Date("2026-12-24T16:00:00.000Z") }).close();
    expect(versions()).toEqual(migratedVersions);
    expect(history()).toEqual(before);
    expect(
      raw.prepare("SELECT masking_version FROM events ORDER BY ingest_sequence").all(),
    ).toEqual([{ masking_version: null }, { masking_version: null }]);
  } finally {
    raw.close();
  }
});
