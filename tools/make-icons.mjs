// Generates the package icons (PACKAGE_ICON.PNG / PACKAGE_ICON_256.PNG).
// Pure Node.js: no native deps, tiny PNG writer.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function roundRectSDF(px, py, x, y, w, h, r) {
  const cx = x + w / 2, cy = y + h / 2;
  const dx = Math.abs(px - cx) - (w / 2 - r);
  const dy = Math.abs(py - cy) - (h / 2 - r);
  const ax = Math.max(dx, 0), ay = Math.max(dy, 0);
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(dx, dy), 0) - r;
}

function render(size) {
  const SS = 4;
  const N = size * SS;
  const buf = Buffer.alloc(size * size * 4);
  const acc = new Float32Array(size * size * 4);

  for (let sy = 0; sy < N; sy++) {
    for (let sx = 0; sx < N; sx++) {
      const u = (sx + 0.5) / N;
      const v = (sy + 0.5) / N;
      let r = 0, g = 0, b = 0, a = 0;

      // background: rounded square with vertical gradient
      const bg = roundRectSDF(u, v, 0.02, 0.02, 0.96, 0.96, 0.22);
      if (bg <= 0) {
        const t = v;
        r = 0.18 + (0.13 - 0.18) * t;
        g = 0.42 + (0.31 - 0.42) * t;
        b = 0.96 + (0.85 - 0.96) * t;
        a = 1;
      }

      // folder tab + body (white)
      const tab = roundRectSDF(u, v, 0.17, 0.28, 0.30, 0.12, 0.035);
      const body = roundRectSDF(u, v, 0.17, 0.36, 0.66, 0.36, 0.05);
      const folder = Math.min(tab, body);
      if (folder <= 0) {
        r = 1; g = 1; b = 1; a = 1;
      }

      // permission bars inside the folder
      const bars = [
        { y: 0.44, c: [0.13, 0.70, 0.40], w: 0.34 },
        { y: 0.52, c: [0.15, 0.42, 0.93], w: 0.46 },
        { y: 0.60, c: [0.65, 0.28, 0.95], w: 0.26 },
      ];
      for (const bar of bars) {
        const d = roundRectSDF(u, v, 0.23, bar.y, bar.w, 0.045, 0.022);
        if (d <= 0) {
          r = bar.c[0]; g = bar.c[1]; b = bar.c[2]; a = 1;
        }
      }

      const ox = Math.floor(sx / SS), oy = Math.floor(sy / SS);
      const idx = (oy * size + ox) * 4;
      acc[idx] += r; acc[idx + 1] += g; acc[idx + 2] += b; acc[idx + 3] += a;
    }
  }

  const n = SS * SS;
  for (let i = 0; i < size * size; i++) {
    const idx = i * 4;
    buf[idx] = Math.round((acc[idx] / n) * 255);
    buf[idx + 1] = Math.round((acc[idx + 1] / n) * 255);
    buf[idx + 2] = Math.round((acc[idx + 2] / n) * 255);
    buf[idx + 3] = Math.round((acc[idx + 3] / n) * 255);
  }
  return png(size, size, buf);
}

mkdirSync('spk', { recursive: true });
for (const size of [72, 256]) {
  const file = size === 256 ? 'spk/PACKAGE_ICON_256.PNG' : 'spk/PACKAGE_ICON.PNG';
  writeFileSync(file, render(size));
  console.log('wrote', file);
}

// DSM desktop tile icons (referenced as images/icon_{0}.png in ui/config)
mkdirSync('spk/ui/images', { recursive: true });
for (const size of [16, 24, 32, 48, 64, 72, 256]) {
  const file = `spk/ui/images/icon_${size}.png`;
  writeFileSync(file, render(size));
  console.log('wrote', file);
}
