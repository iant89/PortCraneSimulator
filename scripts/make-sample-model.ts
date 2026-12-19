/**
 * Writes the sample model used by the model viewer (?start=models):
 * public/models/sample-crate/crate.glb plus its PBR textures and manifest.
 *
 *   node scripts/make-sample-model.ts
 *
 * Everything is procedural so the repo needs no binary art source.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { boxMesh, buildGlb } from '../src/tests/glbFixture.ts';

const OUT = new URL('../public/models/sample-crate/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};
/** RGB PNG from a per-pixel function returning 0..1 channels. */
const png = (size: number, px: (u: number, v: number) => [number, number, number]) => {
  const raw = new Uint8Array(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const c = px(x / size, y / size);
      for (let k = 0; k < 3; k++) raw[y * (size * 3 + 1) + 1 + x * 3 + k] = Math.max(0, Math.min(255, Math.round(c[k] * 255)));
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, size);
  dv.setUint32(4, size);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())];
  return Buffer.concat(parts);
};

// Deterministic value noise.
const hash = (x: number, y: number) => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const noise = (u: number, v: number, f: number) => {
  const x = u * f, y = v * f;
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const s = (t: number) => t * t * (3 - 2 * t);
  const w = (a: number, b: number) => hash(((a % f) + f) % f, ((b % f) + f) % f);
  const a = w(xi, yi), b = w(xi + 1, yi), c = w(xi, yi + 1), d = w(xi + 1, yi + 1);
  return a + (b - a) * s(xf) + (c - a) * s(yf) + (a - b - c + d) * s(xf) * s(yf);
};
const fbm = (u: number, v: number) => noise(u, v, 4) * 0.5 + noise(u, v, 8) * 0.3 + noise(u, v, 16) * 0.2;

const RIBS = 8; // corrugations per texture repeat
const corr = (u: number) => 0.5 + 0.5 * Math.cos(u * RIBS * Math.PI * 2);
const rust = (u: number, v: number) => {
  const streak = noise(u * 6, v * 0.6, 8);
  return Math.max(0, Math.min(1, (fbm(u, v) - 0.55) * 4 + Math.max(0, streak - 0.7) * 3 * v));
};
const S = 256;

writeFileSync(new URL('Steel_BaseColor.png', OUT), png(S, (u, v) => {
  const r = rust(u, v);
  const shade = 0.9 + 0.1 * corr(u) - 0.08 * fbm(u * 2, v * 2);
  const paint: [number, number, number] = [0.08 * shade, 0.28 * shade, 0.55 * shade];
  const rc: [number, number, number] = [0.42, 0.2, 0.08];
  return paint.map((p, i) => p + (rc[i] - p) * r) as [number, number, number];
}));
writeFileSync(new URL('Steel_Normal.png', OUT), png(S, (u, v) => {
  // Slope of the corrugation along u, plus fine pitting.
  const dx = -Math.sin(u * RIBS * Math.PI * 2) * 0.55 + (noise(u + 0.002, v, 32) - noise(u, v, 32)) * 10 * rust(u, v);
  const dy = (noise(u, v + 0.002, 32) - noise(u, v, 32)) * 10 * rust(u, v);
  const n = [-dx, -dy, 1];
  const l = Math.hypot(...n);
  return [n[0] / l * 0.5 + 0.5, n[1] / l * 0.5 + 0.5, n[2] / l * 0.5 + 0.5];
}));
writeFileSync(new URL('Steel_ORM.png', OUT), png(S, (u, v) => {
  const r = rust(u, v);
  return [0.75 + 0.25 * corr(u), 0.45 + 0.45 * r, 0.6 * (1 - r)];
}));
writeFileSync(new URL('Placard_BaseColor.png', OUT), png(S, (u, v) => {
  const border = u < 0.06 || u > 0.94 || v < 0.06 || v > 0.94;
  const diamond = Math.abs(u - 0.5) + Math.abs(v - 0.5) < 0.32;
  return border ? [0.05, 0.05, 0.05] : diamond ? [0.95, 0.55, 0.05] : [0.92, 0.92, 0.88];
}));
writeFileSync(new URL('Placard_Emissive.png', OUT), png(S, (u, v) => {
  const diamond = Math.abs(u - 0.5) + Math.abs(v - 0.5) < 0.32;
  return diamond ? [0.35, 0.18, 0.02] : [0, 0, 0];
}));

const steel = { name: 'M_Steel', roughness: 1, metallic: 1 };
const crate = boxMesh('Crate', steel, [2.4, 1.3, 1.3], 0.5);
const placard = boxMesh('Placard', { name: 'Placard', unlit: true }, [0.5, 0.5, 0.02], 2);
for (let i = 2; i < placard.positions.length; i += 3) placard.positions[i] += 0.66;
const glb = buildGlb([crate, placard]);
writeFileSync(new URL('crate.glb', OUT), glb);
writeFileSync(
  new URL('crate.pbr.json', OUT),
  JSON.stringify(
    {
      normalConvention: 'opengl',
      materials: {
        M_Steel: { baseColor: 'Steel_BaseColor.png', normal: 'Steel_Normal.png', orm: 'Steel_ORM.png' },
        Placard: { baseColor: 'Placard_BaseColor.png', emissive: 'Placard_Emissive.png' },
      },
    },
    null,
    2,
  ) + '\n',
);
console.log('wrote', OUT.pathname);
