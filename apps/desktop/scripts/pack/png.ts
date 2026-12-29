// As much of PNG as an icon needs: 8 bits a channel, truecolour with or without alpha, no
// interlacing. Ours to read the artwork and write the sizes, so the build needs no image library.
import { deflateSync, inflateSync } from "node:zlib";

/** Four bytes a pixel: red, green, blue, alpha. */
export interface Image {
  width: number;
  height: number;
  data: Buffer;
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = (TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The predictor of filter 4: whichever neighbour is closest to left + up - corner. */
function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
  if (a <= b && a <= c) return left;
  return b <= c ? up : corner;
}

export function decodePng(file: Buffer): Image {
  if (!file.subarray(0, 8).equals(SIGNATURE)) throw new Error("Not a PNG");
  let width = 0;
  let height = 0;
  let channels = 0;
  const packed: Buffer[] = [];
  for (let at = 8; at < file.length; at += file.readUInt32BE(at) + 12) {
    const type = file.toString("latin1", at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + file.readUInt32BE(at));
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[9] === 2 ? 3 : body[9] === 6 ? 4 : 0;
      if (body[8] !== 8 || channels === 0 || body[12] !== 0) {
        throw new Error("Only 8-bit truecolour PNGs without interlacing are read");
      }
    } else if (type === "IDAT") packed.push(body);
  }
  const raw = inflateSync(Buffer.concat(packed));
  const stride = width * channels;
  if (raw.length !== height * (stride + 1)) throw new Error("The PNG's data is cut short");
  const data = Buffer.alloc(width * height * 4, 255);
  let above = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] as number;
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? (row[i - channels] as number) : 0;
      const up = above[i] as number;
      const corner = i >= channels ? (above[i - channels] as number) : 0;
      const add =
        filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? (left + up) >> 1
              : filter === 4
                ? paeth(left, up, corner)
                : 0;
      row[i] = ((row[i] as number) + add) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      row.copy(data, (y * width + x) * 4, x * channels, (x + 1) * channels);
    }
    above = row;
  }
  return { width, height, data };
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), out.length - 4);
  return out;
}

export function encodePng({ width, height, data }: Image): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6], 8);
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    // Each pixel less the one before it: smaller than as it is, and simple.
    const at = y * (width * 4 + 1);
    raw[at] = 1;
    for (let i = 0; i < width * 4; i++) {
      const source = y * width * 4 + i;
      raw[at + 1 + i] =
        ((data[source] as number) - (i >= 4 ? (data[source - 4] as number) : 0)) & 0xff;
    }
  }
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export function crop(
  image: Image,
  left: number,
  top: number,
  width: number,
  height: number,
): Image {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const from = ((top + y) * image.width + left) * 4;
    image.data.copy(data, y * width * 4, from, from + width * 4);
  }
  return { width, height, data };
}

/** Each new pixel is the mean of the part of the old picture it covers. */
export function resize(image: Image, width: number, height: number): Image {
  const data = Buffer.alloc(width * height * 4);
  const [sx, sy] = [image.width / width, image.height / height];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0, 0];
      let area = 0;
      for (let v = Math.floor(y * sy); v < (y + 1) * sy && v < image.height; v++) {
        const h = Math.min(v + 1, (y + 1) * sy) - Math.max(v, y * sy);
        for (let u = Math.floor(x * sx); u < (x + 1) * sx && u < image.width; u++) {
          const part = h * (Math.min(u + 1, (x + 1) * sx) - Math.max(u, x * sx));
          if (part <= 0) continue;
          area += part;
          for (let c = 0; c < 4; c++) {
            sum[c] =
              (sum[c] as number) + part * (image.data[(v * image.width + u) * 4 + c] as number);
          }
        }
      }
      for (let c = 0; c < 4; c++)
        data[(y * width + x) * 4 + c] = Math.round((sum[c] as number) / area);
    }
  }
  return { width, height, data };
}
