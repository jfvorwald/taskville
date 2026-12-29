// The tray's icons are files made once by scripts/icons.ts (M13.06).
import { readdirSync, readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { drawIcons, FOLDER } from "../scripts/icons.ts";
import { iconName } from "../src/rules/tray.ts";

/** The pixels of a PNG as the script writes them: eight bits of RGBA, no filter. */
function pixels(file: Buffer): { size: number; rgba: Buffer } {
  const size = file.readUInt32BE(16);
  const data: Buffer[] = [];
  for (let at = 8; at < file.length; ) {
    const length = file.readUInt32BE(at);
    if (file.toString("latin1", at + 4, at + 8) === "IDAT") {
      data.push(file.subarray(at + 8, at + 8 + length));
    }
    at += length + 12;
  }
  const rows = inflateSync(Buffer.concat(data));
  const line = size * 4 + 1;
  const rgba = Buffer.concat(
    Array.from({ length: size }, (_, y) => rows.subarray(y * line + 1, (y + 1) * line)),
  );
  return { size, rgba };
}

describe("the tray's icons", () => {
  const drawn = drawIcons();

  it("are the files in the repository, as the script draws them", () => {
    expect(readdirSync(FOLDER).sort()).toEqual([...drawn.keys()].sort());
    for (const [name, icon] of drawn) {
      const file = pixels(readFileSync(new URL(name, FOLDER)));
      expect({ name, size: file.size }).toEqual({ name, size: icon.size });
      expect(file.rgba.equals(icon.rgba), name).toBe(true);
    }
  });

  it("are there for every number, at both sizes", () => {
    for (const count of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, "lost" as const]) {
      expect(drawn.get(`${iconName(count)}.png`)?.size).toBe(16);
      expect(drawn.get(`${iconName(count)}@2x.png`)?.size).toBe(32);
    }
    // Each number is its own picture.
    const numbered = [...drawn].filter(([name]) => /^tray(-\d|-more)?@2x/.test(name));
    expect(new Set(numbered.map(([, icon]) => icon.rgba.toString("base64"))).size).toBe(11);
  });

  // macOS colours a template image itself: only how much of each pixel is covered counts.
  it("has a template for a Mac, and elsewhere a ground of its own for any bar", () => {
    for (const [name, { size, rgba }] of drawn) {
      const at = (x: number, y: number) => [...rgba.subarray((y * size + x) * 4).subarray(0, 4)];
      if (name.startsWith("trayTemplate")) {
        for (let i = 0; i < rgba.length; i += 4) {
          expect([rgba[i], rgba[i + 1], rgba[i + 2]]).toEqual([0, 0, 0]);
        }
      } else {
        expect(at(size / 2, 1)[3], name).toBe(255);
        expect(at(1, size / 2)[3], name).toBe(255);
      }
    }
  });
});
