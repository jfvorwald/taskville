import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ResEdit from "resedit";
import { afterEach, expect, it } from "vitest";
import { ico } from "../../scripts/pack/icon.ts";
import { encodePng } from "../../scripts/pack/png.ts";
import { brandedWindows } from "../../scripts/pack/windows.ts";

const scratch = mkdtempSync(join(tmpdir(), "tv-brand-"));
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const artwork = encodePng({ width: 600, height: 400, data: Buffer.alloc(600 * 400 * 4, 128) });

/** A program with no code, with an icon and a version resource as Electron's has. */
function program(file: string): void {
  const exe = ResEdit.NtExecutable.createEmpty(false, false);
  const resources = ResEdit.NtExecutableResource.from(exe);
  const version = ResEdit.Resource.VersionInfo.createEmpty();
  version.lang = 1033;
  version.setStringValues(
    { lang: 1033, codepage: 1200 },
    { ProductName: "Electron", FileDescription: "Electron", LegalCopyright: "Kept" },
  );
  version.outputToResourceEntries(resources.entries);
  const [first] = ResEdit.Data.IconFile.from(ico(artwork)).icons;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 1, 1033, [
    (first as ResEdit.Data.IconFileItem).data,
  ]);
  resources.outputResource(exe);
  writeFileSync(file, Buffer.from(exe.generate()));
}

it("gives the Windows program our name, version and icon, and keeps the rest", async () => {
  const file = join(scratch, "electron.exe");
  program(file);
  const branded = await brandedWindows(readFileSync(file), ico(artwork), "1.2.3");
  // The build holds what it made against what the download's program gives the same way.
  const again = await brandedWindows(readFileSync(file), ico(artwork), "1.2.3");
  expect(again.equals(branded)).toBe(true);
  const { entries } = ResEdit.NtExecutableResource.from(ResEdit.NtExecutable.from(branded));
  const [version] = ResEdit.Resource.VersionInfo.fromEntries(entries);
  expect(version?.getStringValues({ lang: 1033, codepage: 1200 })).toMatchObject({
    ProductName: "Taskville",
    FileDescription: "Taskville",
    OriginalFilename: "Taskville.exe",
    ProductVersion: "1.2.3.0",
    FileVersion: "1.2.3.0",
    LegalCopyright: "Kept",
  });
  const [icons] = ResEdit.Resource.IconGroupEntry.fromEntries(entries);
  expect(icons?.icons.map((icon) => icon.width || 256)).toEqual([16, 32, 48, 64, 256]);
});
