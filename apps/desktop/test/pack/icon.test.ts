// The app's icon, drawn from a picture in this repository.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ARTWORK, icns, ico, iconPng } from "../../scripts/pack/icon.ts";
import { crc32, decodePng, encodePng, resize } from "../../scripts/pack/png.ts";

const art = readFileSync(fileURLToPath(new URL(`../../../../${ARTWORK.file}`, import.meta.url)));
const pixel = (image: { width: number; data: Buffer }, x: number, y: number) => [
  ...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4),
];

/** A PNG of the given rows, each with its filter byte, as another program may write it. */
function png(width: number, height: number, color: number, rows: number[][]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), out.length - 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, color, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.from(rows.flat()))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("PNG, as much of it as an icon needs", () => {
  it("undoes each of the five filters", () => {
    // Every row is 10, 20, 30 then 40, 50, 60, written with another filter.
    const image = decodePng(
      png(2, 5, 2, [
        [0, 10, 20, 30, 40, 50, 60],
        [2, 0, 0, 0, 0, 0, 0],
        [1, 10, 20, 30, 30, 30, 30],
        [3, 5, 10, 15, 15, 15, 15],
        [4, 0, 0, 0, 0, 0, 0],
      ]),
    );
    for (let y = 0; y < 5; y++) {
      expect(pixel(image, 0, y)).toEqual([10, 20, 30, 255]);
      expect(pixel(image, 1, y)).toEqual([40, 50, 60, 255]);
    }
  });

  it("writes what it reads", () => {
    const image = { width: 2, height: 1, data: Buffer.from([1, 2, 3, 255, 4, 5, 6, 7]) };
    expect(decodePng(encodePng(image))).toEqual(image);
  });

  it("averages when it makes a picture smaller, and keeps a flat colour when larger", () => {
    const two = { width: 2, height: 1, data: Buffer.from([0, 0, 0, 255, 200, 100, 50, 255]) };
    expect([...resize(two, 1, 1).data]).toEqual([100, 50, 25, 255]);
    const one = { width: 1, height: 1, data: Buffer.from([9, 8, 7, 255]) };
    expect([...resize(one, 3, 3).data]).toEqual(Array(9).fill([9, 8, 7, 255]).flat());
  });
});

describe("the icon", () => {
  it("is cut from the artwork, with round corners", () => {
    const icon = decodePng(iconPng(art, 256));
    expect([icon.width, icon.height]).toEqual([256, 256]);
    expect(pixel(icon, 0, 0)[3]).toBe(0);
    expect(pixel(icon, 255, 255)[3]).toBe(0);
    expect(pixel(icon, 128, 128)[3]).toBe(255);
    expect(pixel(icon, 128, 2)[3]).toBe(255);
  });

  it("stands free of the edge where asked, as macOS icons do", () => {
    const icon = decodePng(iconPng(art, 256, 0.1));
    expect(pixel(icon, 128, 10)[3]).toBe(0);
    expect(pixel(icon, 128, 40)[3]).toBe(255);
  });

  it("is the same bytes each time", () => {
    expect(iconPng(art, 64).equals(iconPng(art, 64))).toBe(true);
  });

  it("goes into a macOS icon file", () => {
    const file = icns(art);
    expect(file.subarray(0, 4).toString()).toBe("icns");
    expect(file.readUInt32BE(4)).toBe(file.length);
    const types: string[] = [];
    for (let at = 8; at < file.length; at += file.readUInt32BE(at + 4)) {
      types.push(file.subarray(at, at + 4).toString());
      expect(file.subarray(at + 9, at + 12).toString()).toBe("PNG");
    }
    expect(types).toEqual([
      "icp4",
      "icp5",
      "ic07",
      "ic08",
      "ic09",
      "ic10",
      "ic11",
      "ic12",
      "ic13",
      "ic14",
    ]);
  });

  it("goes into a Windows icon file", () => {
    const file = ico(art);
    expect([...file.subarray(0, 6)]).toEqual([0, 0, 1, 0, 5, 0]);
    // Sizes 16, 32, 48, 64 and 256, which is written as 0.
    expect([0, 1, 2, 3, 4].map((i) => file[6 + 16 * i])).toEqual([16, 32, 48, 64, 0]);
    const last = 6 + 16 * 4;
    const offset = file.readUInt32LE(last + 12);
    expect(offset + file.readUInt32LE(last + 8)).toBe(file.length);
    expect(file.subarray(offset + 1, offset + 4).toString()).toBe("PNG");
  });
});
