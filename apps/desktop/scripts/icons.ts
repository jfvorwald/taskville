// The tray's icons, made once: `node apps/desktop/scripts/icons.ts` writes them into
// ../src/shell/page/tray. A coloured square of their own keeps them readable on a light and a dark bar;
// the Mac's is a template image, which the system colours itself.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

export const FOLDER = new URL("../src/shell/page/tray/", import.meta.url);

type Colour = readonly [number, number, number, number];
const NIGHT: Colour = [36, 48, 74, 255];
const LIGHT: Colour = [232, 238, 252, 255];
const AMBER: Colour = [255, 178, 36, 255];
const INK: Colour = [28, 18, 0, 255];
const BLACK: Colour = [0, 0, 0, 255];

/** Digits of 5 by 7, a row in each number's lowest five bits. */
const GLYPHS: Record<string, readonly number[]> = {
  "1": [4, 12, 4, 4, 4, 4, 14],
  "2": [14, 17, 1, 2, 4, 8, 31],
  "3": [30, 1, 1, 14, 1, 1, 30],
  "4": [2, 6, 10, 18, 31, 2, 2],
  "5": [31, 16, 30, 1, 1, 17, 14],
  "6": [6, 8, 16, 30, 17, 17, 14],
  "7": [31, 1, 2, 4, 8, 8, 8],
  "8": [14, 17, 17, 14, 17, 17, 14],
  "9": [14, 17, 17, 15, 1, 2, 12],
  "+": [0, 4, 4, 31, 4, 4, 0],
};

/** Three buildings, on a grid of 16. */
const CITY = [
  [3, 8, 3, 5],
  [7, 4, 2, 9],
  [10, 6, 3, 7],
] as const;

export interface Icon {
  size: number;
  rgba: Buffer;
}

/** A picture drawn on a grid of 16, at `scale` pixels for each step. */
function canvas(scale: number) {
  const size = 16 * scale;
  const rgba = Buffer.alloc(size * size * 4);
  const fill = (x: number, y: number, width: number, height: number, colour: Colour) => {
    for (let row = y * scale; row < (y + height) * scale; row++) {
      for (let column = x * scale; column < (x + width) * scale; column++) {
        rgba.set(colour, (row * size + column) * 4);
      }
    }
  };
  /** The whole square, its corners one step round. */
  const ground = (colour: Colour) => {
    fill(1, 0, 14, 16, colour);
    fill(0, 1, 16, 14, colour);
  };
  const glyph = (name: string, x: number, y: number, times: number, colour: Colour) => {
    for (const [row, bits] of (GLYPHS[name] as number[]).entries()) {
      for (let column = 0; column < 5; column++) {
        if (bits & (16 >> column)) fill(x + column * times, y + row * times, times, times, colour);
      }
    }
  };
  return { icon: { size, rgba }, fill, ground, glyph };
}

/** Every icon by its file name. */
export function drawIcons(): Map<string, Icon> {
  const icons = new Map<string, Icon>();
  for (const [scale, suffix] of [
    [1, ""],
    [2, "@2x"],
  ] as const) {
    const add = (name: string, draw: (picture: ReturnType<typeof canvas>) => void) => {
      const picture = canvas(scale);
      draw(picture);
      icons.set(`${name}${suffix}.png`, picture.icon);
    };
    add("tray", ({ ground, fill }) => {
      ground(NIGHT);
      for (const [x, y, width, height] of CITY) fill(x, y, width, height, LIGHT);
    });
    add("trayTemplate", ({ fill }) => {
      for (const [x, y, width, height] of CITY) fill(x, y, width, height, BLACK);
    });
    for (const digit of "123456789") {
      add(`tray-${digit}`, ({ ground, glyph }) => {
        ground(AMBER);
        glyph(digit, 3, 1, 2, INK);
      });
    }
    add("tray-more", ({ ground, glyph }) => {
      ground(AMBER);
      glyph("9", 2, 4, 1, INK);
      glyph("+", 9, 4, 1, INK);
    });
  }
  return icons;
}

function png({ size, rgba }: Icon): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8); // Eight bits, RGBA.
  // Each row begins with its filter: none.
  const rows = Array.from({ length: size }, (_, y) =>
    Buffer.concat([Buffer.alloc(1), rgba.subarray(y * size * 4, (y + 1) * size * 4)]),
  );
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(FOLDER, { recursive: true });
  for (const [name, icon] of drawIcons()) writeFileSync(new URL(name, FOLDER), png(icon));
}
