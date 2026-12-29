// The proof starts what it unpacks, so it takes the archive only from where nobody else could have
// put another one, and once: what is unpacked last is what was looked at first.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { archiveOf, ownCopy } from "../../scripts/proof/archive.ts";
import { NOBODY, openedToNobody } from "../../scripts/proof/open-folder.ts";

const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), "tv-archive-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));

function built(): string {
  const folder = join(mkdtempSync(join(scratch, "out-")), "Taskville-some-x64");
  writeFileSync(archiveOf(folder), "the archive");
  writeFileSync(`${folder}.manifest.json`, "{}");
  return folder;
}

it("a proof works on its own copy of the archive and of what the build said is in it", () => {
  const folder = built();
  // The system's temporary folder is everybody's: whether it may be taken from there is below.
  const copy = ownCopy(folder, join(scratch, "own"), () => undefined);
  writeFileSync(archiveOf(folder), "another");
  writeFileSync(`${folder}.manifest.json`, '{"another":true}');
  expect(copy).toBe(join(scratch, "own", "Taskville-some-x64"));
  expect(readFileSync(archiveOf(copy), "utf8")).toBe("the archive");
  expect(readFileSync(`${copy}.manifest.json`, "utf8")).toBe("{}");
});

it.skipIf(process.platform === "win32")("an archive that others may change is not taken", () => {
  const folder = built();
  const own = join(scratch, "not made");
  chmodSync(join(folder, ".."), 0o777);
  expect(() => ownCopy(folder, own)).toThrow(/ is writable by other accounts.*\n.*your own user/);
  chmodSync(join(folder, ".."), 0o700);
  chmodSync(`${folder}.manifest.json`, 0o666);
  expect(() => ownCopy(folder, own)).toThrow("in your own user folder");
  expect(existsSync(own)).toBe(false);
});

it.runIf(process.platform === "win32")(
  "on Windows, an archive that another account may change is not taken",
  async () => {
    const folder = built();
    const own = join(scratch, "not made");
    await openedToNobody(join(folder, ".."), async () => {
      expect(() => ownCopy(folder, own)).toThrow(NOBODY);
      expect(() => ownCopy(folder, own)).toThrow("in your own user folder");
    });
    expect(existsSync(own)).toBe(false);
    expect(ownCopy(folder, own)).toBe(join(own, "Taskville-some-x64"));
  },
  120_000,
);
