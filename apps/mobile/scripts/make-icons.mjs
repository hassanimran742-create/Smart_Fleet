// Draws the two apps' launcher icons, so a shop or driver tells the apps apart on one phone:
//   the shop app: a white gas cylinder on the brand blue;
//   the driver app: a white delivery truck carrying cylinders on green.
// Writes, for each app, `assets/icon-<app>.png` (the full square icon) and
// `assets/adaptive-icon-<app>.png` (Android's adaptive-icon foreground: the white shape on a transparent
// background, inside the 66 % safe circle; app.config.ts gives the background colour).
//
// Node built-ins only (no image package): the shapes are sampled 4 × 4 times per pixel for smooth edges,
// and the PNG is written by hand. Run it again after changing a shape or colour:
//   node apps/mobile/scripts/make-icons.mjs
// They are stand-ins until the owner gives real artwork; replace the PNGs then (same names and sizes).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const SIZE = 1024;
const SAMPLES = 4;
const ASSETS = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');

/** The colours, matching src/ui/tokens.ts (`brand` and `success`). */
const ICON_BACKGROUNDS = { shop: '#0F6CF0', driver: '#12805A' };

const roundRect = (x0, y0, x1, y1, r) => (x, y) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const circle = (cx, cy, r) => (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

/** Each shape paints white (`on`) or clears what is under it (`off`); the last one covering a point wins. */
const on = (shape) => ({ shape, white: true });
const off = (shape) => ({ shape, white: false });

/** A gas cylinder, centred, inside the safe circle (radius 313 around 512, 512). */
const SHOP = [
  on(roundRect(487, 258, 537, 318, 8)), // valve
  on(roundRect(442, 306, 582, 366, 18)), // collar
  on(roundRect(392, 350, 632, 746, 100)), // body
  off(roundRect(392, 520, 632, 548, 0)), // the band round the body
  on(roundRect(420, 736, 604, 784, 12)), // foot ring
];

/** A delivery truck with two cylinders on its box. */
const wheel = (cx) => [off(circle(cx, 668, 80)), on(circle(cx, 668, 62)), off(circle(cx, 668, 24))];
const smallCylinder = (x0) => [off(roundRect(x0 + 16, 400, x0 + 52, 428, 6)), off(roundRect(x0, 420, x0 + 68, 572, 30))];
const DRIVER = [
  on(roundRect(252, 372, 592, 632, 24)), // box
  ...smallCylinder(336),
  ...smallCylinder(440),
  on(roundRect(604, 452, 772, 632, 28)), // cab
  off(roundRect(640, 480, 748, 548, 12)), // window
  on(roundRect(252, 616, 772, 656, 10)), // chassis
  ...wheel(352),
  ...wheel(692),
];

/** How much of each pixel is white (0 to 1), from SAMPLES × SAMPLES points per pixel. */
function coverage(layers) {
  const cover = new Float32Array(SIZE * SIZE);
  const step = 1 / SAMPLES;
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      let white = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = px + (sx + 0.5) * step;
          const y = py + (sy + 0.5) * step;
          let isWhite = false;
          for (const layer of layers) if (layer.shape(x, y)) isWhite = layer.white;
          if (isWhite) white++;
        }
      }
      cover[py * SIZE + px] = white / (SAMPLES * SAMPLES);
    }
  }
  return cover;
}

function hexRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** RGBA rows: white over the background colour, or over transparent when `background` is null. */
function pixels(cover, background) {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const bg = background ? hexRgb(background) : null;
  for (let i = 0; i < cover.length; i++) {
    const a = cover[i];
    if (bg) {
      for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(bg[c] + (255 - bg[c]) * a);
      rgba[i * 4 + 3] = 255;
    } else {
      rgba.fill(255, i * 4, i * 4 + 3);
      rgba[i * 4 + 3] = Math.round(255 * a);
    }
  }
  return rgba;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** An 8-bit RGBA PNG, each row with filter 0. */
function png(rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const rows = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  for (let y = 0; y < SIZE; y++) rgba.copy(rows, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const [app, layers] of [
  ['shop', SHOP],
  ['driver', DRIVER],
]) {
  const cover = coverage(layers);
  writeFileSync(join(ASSETS, `icon-${app}.png`), png(pixels(cover, ICON_BACKGROUNDS[app])));
  writeFileSync(join(ASSETS, `adaptive-icon-${app}.png`), png(pixels(cover, null)));
  console.log(`assets/icon-${app}.png, assets/adaptive-icon-${app}.png`);
}
