import { mkdir, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function blend(dst, r, g, b, a) {
  const inv = 1 - a;
  dst[0] = dst[0] * inv + r * a;
  dst[1] = dst[1] * inv + g * a;
  dst[2] = dst[2] * inv + b * a;
  dst[3] = a + dst[3] * inv;
}

function sampleIcon(u, v, maskable) {
  // u, v in [0, 1]
  const col = [0, 0, 0, 0];

  // Jade background (#254f4a) — full bleed for maskable, rounded square for standard
  if (maskable) {
    blend(col, 37, 79, 74, 1);
  } else {
    const dBg = sdRoundedBox(u, v, 0.5, 0.5, 0.46, 0.46, 0.19);
    if (dBg < 0.004) {
      const a = Math.max(0, Math.min(1, (0.004 - dBg) / 0.008));
      blend(col, 37, 79, 74, a);
    } else {
      return col;
    }
  }

  // Map to emblem space [0..1] (centered with extra padding for maskable safe zone)
  const scale = maskable ? 0.58 : 0.72;
  const ex = (u - 0.5) / scale + 0.5;
  const ey = (v - 0.5) / scale + 0.5;

  // Inner grid lines (1/3 and 2/3)
  const halfStroke = 0.038;
  const g1 = 1 / 3;
  const g2 = 2 / 3;
  const dGrid = Math.min(
    sdSegment(ex, ey, g1, 0.05, g1, 0.95),
    sdSegment(ex, ey, g2, 0.05, g2, 0.95),
    sdSegment(ex, ey, 0.05, g1, 0.95, g1),
    sdSegment(ex, ey, 0.05, g2, 0.95, g2),
  ) - halfStroke * 0.85;
  if (dGrid < 0.01) {
    const a = Math.max(0, Math.min(1, (0.01 - dGrid) / 0.02)) * 0.65;
    blend(col, 255, 254, 250, a);
  }

  // Outer board frame
  const dFrame = Math.abs(sdRoundedBox(ex, ey, 0.5, 0.5, 0.45, 0.45, 0.14)) - halfStroke;
  if (dFrame < 0.01) {
    const a = Math.max(0, Math.min(1, (0.01 - dFrame) / 0.02)) * 0.9;
    blend(col, 255, 254, 250, a);
  }

  // Black stone at lower-left intersection (1/3, 2/3) with crisp light ring
  const stoneR = 0.155;
  const dBlack = Math.hypot(ex - g1, ey - g2);
  if (dBlack < stoneR + 0.045) {
    const ringOuter = stoneR + 0.032;
    const aRing = Math.max(0, Math.min(1, (ringOuter + 0.01 - dBlack) / 0.02));
    if (aRing > 0) blend(col, 255, 254, 250, aRing);
    const aFill = Math.max(0, Math.min(1, (stoneR + 0.008 - dBlack) / 0.016));
    if (aFill > 0) {
      const shade = Math.max(0, 1 - Math.hypot(ex - (g1 - 0.045), ey - (g2 - 0.045)) / (stoneR * 1.4));
      blend(col, 24 + shade * 46, 34 + shade * 46, 32 + shade * 46, aFill);
    }
  }

  // White stone at upper-right intersection (2/3, 1/3)
  const dWhite = Math.hypot(ex - g2, ey - g1);
  if (dWhite < stoneR + 0.015) {
    const aFill = Math.max(0, Math.min(1, (stoneR + 0.008 - dWhite) / 0.016));
    if (aFill > 0) {
      const shade = Math.max(0, 1 - Math.hypot(ex - (g2 - 0.04), ey - (g1 - 0.04)) / (stoneR * 1.6));
      blend(col, 234 + shade * 21, 232 + shade * 22, 224 + shade * 26, aFill);
    }
  }

  return col;
}

function renderIcon(size, maskable) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = [0.25, 0.75];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (const sy of samples) {
        for (const sx of samples) {
          const c = sampleIcon((x + sx) / size, (y + sy) / size, maskable);
          r += c[0] * c[3];
          g += c[1] * c[3];
          b += c[2] * c[3];
          a += c[3];
        }
      }
      const idx = (y * size + x) * 4;
      const outA = a / 4;
      if (outA > 0.0001) {
        rgba[idx] = Math.round(Math.min(255, r / a));
        rgba[idx + 1] = Math.round(Math.min(255, g / a));
        rgba[idx + 2] = Math.round(Math.min(255, b / a));
        rgba[idx + 3] = Math.round(Math.min(255, outA * 255));
      }
    }
  }
  return encodePng(size, size, rgba);
}

await mkdir('icons', { recursive: true });
await Promise.all([
  writeFile('icons/icon-192.png', renderIcon(192, false)),
  writeFile('icons/icon-512.png', renderIcon(512, false)),
  writeFile('icons/icon-192-maskable.png', renderIcon(192, true)),
  writeFile('icons/icon-512-maskable.png', renderIcon(512, true)),
]);
console.log('Generated PWA icons in icons/');
