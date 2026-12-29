// The app's icon: the miniature city of the first design study, cut square with round corners.
import { crop, decodePng, encodePng, type Image, resize } from "./png.ts";

/** The part of the picture that shows the town and none of its words. */
export const ARTWORK = {
  file: "docs/ui/01-minimal-3d-city.png",
  left: 222,
  top: 38,
  size: 328,
};

/** Fades a pixel by how far it lies outside a square of round corners. */
function round(image: Image, margin: number): Image {
  const size = image.width;
  const half = size / 2 - margin * size;
  const radius = half * 0.44;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.max(Math.abs(x + 0.5 - size / 2) - (half - radius), 0);
      const dy = Math.max(Math.abs(y + 0.5 - size / 2) - (half - radius), 0);
      const inside = Math.min(Math.max(radius - Math.hypot(dx, dy) + 0.5, 0), 1);
      const at = (y * size + x) * 4 + 3;
      image.data[at] = Math.round((image.data[at] as number) * inside);
    }
  }
  return image;
}

/** A square icon of `size` pixels; `margin` is the empty edge, as a part of the size. */
export function iconPng(artwork: Buffer, size: number, margin = 0): Buffer {
  const { left, top, size: side } = ARTWORK;
  const town = crop(decodePng(artwork), left, top, side, side);
  const inner = Math.round(size * (1 - 2 * margin));
  const small = resize(town, inner, inner);
  const out = { width: size, height: size, data: Buffer.alloc(size * size * 4) };
  const offset = Math.floor((size - inner) / 2);
  for (let y = 0; y < inner; y++) {
    small.data.copy(
      out.data,
      ((y + offset) * size + offset) * 4,
      y * inner * 4,
      (y + 1) * inner * 4,
    );
  }
  return encodePng(round(out, margin));
}

/** A macOS icon file: a list of PNGs by their four-letter types. Its icons keep an edge. */
export function icns(artwork: Buffer): Buffer {
  const types: [string, number][] = [
    ["icp4", 16],
    ["icp5", 32],
    ["ic07", 128],
    ["ic08", 256],
    ["ic09", 512],
    ["ic10", 1024],
    ["ic11", 32],
    ["ic12", 64],
    ["ic13", 256],
    ["ic14", 512],
  ];
  const drawn = new Map<number, Buffer>();
  const entries = types.map(([type, size]) => {
    const image = drawn.get(size) ?? iconPng(artwork, size, 0.09);
    drawn.set(size, image);
    const head = Buffer.alloc(8);
    head.write(type, 0, "latin1");
    head.writeUInt32BE(image.length + 8, 4);
    return Buffer.concat([head, image]);
  });
  const body = Buffer.concat(entries);
  const head = Buffer.alloc(8);
  head.write("icns", 0, "latin1");
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

/** A Windows icon file with its images as PNGs. */
export function ico(artwork: Buffer): Buffer {
  const sizes = [16, 32, 48, 64, 256];
  const images = sizes.map((size) => iconPng(artwork, size));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  images.forEach((image, i) => {
    const at = 6 + 16 * i;
    head[at] = (sizes[i] as number) % 256;
    head[at + 1] = (sizes[i] as number) % 256;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(image.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += image.length;
  });
  return Buffer.concat([head, ...images]);
}
