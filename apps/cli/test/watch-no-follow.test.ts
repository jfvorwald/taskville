import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { asFound, lockHolder, readRecord } from "../src/watch/state.ts";
import { tempDir } from "./helpers.ts";

// M13.02: Windows has no O_NOFOLLOW, so an open alone follows a file link, which may name a path
// on the network. Here the flag is taken away, as Node has it there.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, constants: { ...fs.constants, O_NOFOLLOW: undefined } };
});

const dir = tempDir("taskville-link-");
afterAll(() => dir.remove());

// Making a file link takes a privilege on Windows.
describe.skipIf(process.platform === "win32")(
  "the publisher's files where no open refuses a link",
  () => {
    it("are not read through one", () => {
      const home = dir.path;
      const elsewhere = join(home, "elsewhere");
      const record = {
        pid: process.pid,
        run: "01234567-0123-0123-0123-0123456789ab",
        since: new Date().toISOString(),
        relay: "http://127.0.0.1:9",
        engine: "following",
        problems: [],
      };
      writeFileSync(`${elsewhere}-lock`, `${process.pid}\n`, { mode: 0o600 });
      writeFileSync(`${elsewhere}-state`, `${JSON.stringify(record)}\n`, { mode: 0o600 });
      symlinkSync(`${elsewhere}-lock`, join(home, "watch.lock"));
      symlinkSync(`${elsewhere}-state`, join(home, "watch-state.json"));

      expect([lockHolder(home), readRecord(home), asFound(home)]).toEqual([
        undefined,
        undefined,
        { holder: undefined, record: undefined },
      ]);
    });
  },
);
