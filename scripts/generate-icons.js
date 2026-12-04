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

// --- Tray state icons ------------------------------------------------------
// Shapes differ per state (not just color) so they read on macOS, where menu
// bar "template" icons are monochrome and tinted by the system.
//   off       hollow bell with a slash
//   activated solid bell (on, asleep, waiting for a wake word)
//   awake     solid bell with sound waves (listening + typing)

const scaled = (k, cy = 0.5) => (u, v) => bellCoverage(0.5 + (u - 0.5) / k, cy + (v - cy) / k);

function outline(shape, d) {
  return (u, v) => {
    if (!shape(u, v)) return false;
    for (let a = 0; a < 8; a++) {
      const t = (a * Math.PI) / 4;
      if (!shape(u + d * Math.cos(t), v + d * Math.sin(t))) return true;
    }
    return false;
  };
}

function distToSegment(u, v, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((u - x1) * dx + (v - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(u - (x1 + t * dx), v - (y1 + t * dy));
}

const bigBell = scaled(1.0);
const offShape = (u, v) => {
  const d = distToSegment(u, v, 0.12, 0.1, 0.88, 0.9);
  if (d <= 0.055) return true; // the slash
  if (d <= 0.13) return false; // clear gap around it
  return outline(bigBell, 0.085)(u, v);
};

const activatedShape = bigBell;

const smallBell = scaled(0.66, 0.5);
const awakeShape = (u, v) => {
  if (smallBell(u, v)) return true;
  const r = Math.hypot(u - 0.5, v - 0.5);
  const ang = Math.abs(Math.atan2(v - 0.5, Math.abs(u - 0.5))); // 0 = horizontal
  if (ang > 0.6) return false;
  return Math.abs(r - 0.37) <= 0.045 || Math.abs(r - 0.48) <= 0.045;
};

const SHAPES = { off: offShape, activated: activatedShape, awake: awakeShape };
// Windows/Linux trays are full color, so add a color cue on top of shape.
const COLORS = { off: [150, 150, 150], activated: [255, 255, 255], awake: [245, 190, 40] };

const mono = (shape) => (x, y, s) => [0, 0, 0, Math.round(255 * aa(s, x, y, shape))];
const colored = (shape, [r, g, b]) => (x, y, s) => [r, g, b, Math.round(255 * aa(s, x, y, shape))];

const appIcon = (x, y, s) => {
  const inCircle = aa(s, x, y, (u, v) => Math.hypot(u - 0.5, v - 0.5) <= 0.48);
  const bell = aa(s, x, y, scaled(0.7));
  // Navy disc with a gold bell.
  const r = Math.round(20 + (245 - 20) * bell);
  const g = Math.round(40 + (190 - 40) * bell);
  const b = Math.round(90 + (40 - 90) * bell);
  return [r, g, b, Math.round(255 * inCircle)];
};

fs.mkdirSync(OUT, { recursive: true });
const files = { 'icon.png': png(512, appIcon) };
for (const [state, shape] of Object.entries(SHAPES)) {
  files[`tray-${state}Template.png`] = png(16, mono(shape));
  files[`tray-${state}Template@2x.png`] = png(32, mono(shape));
  files[`tray-${state}.png`] = png(16, colored(shape, COLORS[state]));
  files[`tray-${state}@2x.png`] = png(32, colored(shape, COLORS[state]));
}
for (const [name, buf] of Object.entries(files)) {
  fs.writeFileSync(path.join(OUT, name), buf);
  console.log('wrote assets/' + name);
}
