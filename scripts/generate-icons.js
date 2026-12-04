'use strict';
// Generates placeholder PNG icons with no dependencies. Replace the files in
// assets/ with real artwork whenever you like.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT = path.join(__dirname, '..', 'assets');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y, size);
      const i = y * (size * 4 + 1) + 1 + x * 4;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// A bell: round body, flat lip, clapper. Coordinates in a 0..1 unit square.
function bellCoverage(u, v) {
  const inBody = (() => {
    if (v < 0.18 || v > 0.74) return false;
    const t = (v - 0.18) / (0.74 - 0.18); // 0 at top, 1 at lip
    const half = 0.16 + 0.22 * Math.sqrt(t);
    return Math.abs(u - 0.5) <= half;
  })();
  const inLip = v >= 0.72 && v <= 0.8 && Math.abs(u - 0.5) <= 0.42;
  const inKnob = Math.hypot(u - 0.5, v - 0.13) <= 0.06;
  const inClapper = Math.hypot(u - 0.5, v - 0.87) <= 0.08;
  return inBody || inLip || inKnob || inClapper;
}

function aa(size, x, y, test) {
  let hit = 0;
  const S = 4;
  for (let sy = 0; sy < S; sy++)
    for (let sx = 0; sx < S; sx++)
      if (test((x + (sx + 0.5) / S) / size, (y + (sy + 0.5) / S) / size)) hit++;
  return hit / (S * S);
}

const black = (x, y, s) => [0, 0, 0, Math.round(255 * aa(s, x, y, bellCoverage))];
const white = (x, y, s) => [255, 255, 255, Math.round(255 * aa(s, x, y, bellCoverage))];
const appIcon = (x, y, s) => {
  const inCircle = aa(s, x, y, (u, v) => Math.hypot(u - 0.5, v - 0.5) <= 0.48);
  const bell = aa(s, x, y, (u, v) => bellCoverage(0.5 + (u - 0.5) / 0.7, 0.5 + (v - 0.5) / 0.7));
  // Navy disc with a gold bell.
  const r = Math.round(20 + (245 - 20) * bell);
  const g = Math.round(40 + (190 - 40) * bell);
  const b = Math.round(90 + (40 - 90) * bell);
  return [r, g, b, Math.round(255 * inCircle)];
};

fs.mkdirSync(OUT, { recursive: true });
const files = {
  'trayTemplate.png': png(16, black),
  'trayTemplate@2x.png': png(32, black),
  'tray.png': png(16, white),
  'tray@2x.png': png(32, white),
  'icon.png': png(512, appIcon),
};
for (const [name, buf] of Object.entries(files)) {
  fs.writeFileSync(path.join(OUT, name), buf);
  console.log('wrote assets/' + name);
}
