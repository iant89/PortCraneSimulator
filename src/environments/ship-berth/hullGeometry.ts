import * as THREE from 'three/webgpu';

/**
 * Lofted ship hull: a parallel midbody with a bilge radius, a raked and
 * flared bow with a bulb, and a cruiser stern ending in a transom. Built as
 * a smooth shell (open over the holds) so the deck structure, hatch covers
 * and containers drawn from the contact boxes sit inside it.
 *
 * Plan axes follow the berth: x across the ship (port side at portX),
 * +z aft, the bow toward −z.
 */
export interface HullSpec {
  portX: number;
  beam: number;
  keelY: number;
  /** Main deck at the side in the midbody. */
  deckY: number;
  /** Deck at the stem (forecastle). */
  forecastleY: number;
  /** Deck at the transom (poop). */
  poopY: number;
  waterY: number;
  /** Bow tip at deck level (most negative z). */
  bowZ: number;
  /** Transom at deck level (most positive z). */
  sternZ: number;
  /** Parallel midbody between these. */
  bowStartZ: number;
  sternStartZ: number;
  bilgeRadius?: number;
}

export interface HullGeometries {
  /** Antifouling below the boot top. */
  bottom: THREE.BufferGeometry;
  /** Topsides from the boot top to the deck edge. */
  topsides: THREE.BufferGeometry;
  /** Deck plating over the forecastle and the poop (the midbody is open). */
  decks: THREE.BufferGeometry;
  /** Deck edge points (port then starboard), bow to stern, for rails and bulwarks. */
  edge: { port: THREE.Vector3[]; stbd: THREE.Vector3[] };
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

export const buildHull = (s: HullSpec, opts: { bootTopY?: number } = {}): HullGeometries => {
  const B = s.beam / 2;
  const cx = s.portX + B;
  const r = Math.min(s.bilgeRadius ?? 2.6, B * 0.4);
  const K = s.keelY;
  const W = s.waterY;
  const split = opts.bootTopY ?? W + 0.8;

  /** Midship half-breadth at height y (flat bottom, round bilge, wall sides). */
  const sec = (y: number) => {
    if (y >= K + r) return B;
    const d = K + r - y;
    return B - r + Math.sqrt(Math.max(r * r - d * d, 0));
  };

  // Stations: [kind, u]. Bow u runs 0 (shoulder) → 1 (stem); stern 0 (quarter) → 1 (transom).
  type Station = { kind: 'bow' | 'mid' | 'stern'; u: number };
  const stations: Station[] = [];
  const nb = 30;
  const ns = 20;
  for (let i = nb; i >= 1; i--) stations.push({ kind: 'bow', u: i / nb });
  stations.push({ kind: 'mid', u: 0 }, { kind: 'mid', u: 1 });
  for (let i = 1; i <= ns; i++) stations.push({ kind: 'stern', u: i / ns });

  const deckAt = (st: Station) => {
    if (st.kind === 'bow') return s.deckY + (s.forecastleY - s.deckY) * smooth(0.02, 0.3, st.u);
    if (st.kind === 'stern') return s.deckY + (s.poopY - s.deckY) * smooth(0, 0.25, st.u);
    return s.deckY;
  };

  const bulbY = K + 0.42 * (W - K);
  const bulbR = Math.min(2.4, B * 0.28);
  const transomY = W + 0.5;

  /** Point on the hull (half-breadth hb, z) for a station at height y. */
  const point = (st: Station, y: number): { z: number; hb: number } => {
    if (st.kind === 'mid') return { z: st.u === 0 ? s.bowStartZ : s.sternStartZ, hb: sec(y) };
    if (st.kind === 'bow') {
      const top = s.forecastleY;
      const th = Math.min(Math.max((y - K) / (top - K), 0), 1);
      // Raked stem: the forefoot sits well aft of the deck tip, the bulb pushes forward.
      const bulb = 3.2 * Math.exp(-(((y - bulbY) / (0.32 * (W - K))) ** 2));
      const stemZ = s.bowZ + 8 * (1 - th) ** 1.7 - bulb;
      const z = s.bowStartZ + (stemZ - s.bowStartZ) * st.u;
      // Waterlines are fine near the keel and full (flared) near the deck.
      const p = 1.3 + 1.4 * th;
      let hb = sec(y) * Math.pow(Math.max(1 - Math.pow(st.u, p), 0), 0.62);
      // Bulb: a rounded nose of radius bulbR around bulbY.
      const ry = Math.max(1 - ((y - bulbY) / (bulbR * 1.15)) ** 2, 0);
      if (ry > 0) {
        const dist = z - stemZ;
        const nose = Math.sqrt(Math.max(1 - (1 - Math.min(dist / (bulbR * 1.6), 1)) ** 2, 0));
        hb = Math.max(hb, Math.min(bulbR * Math.sqrt(ry) * nose, sec(y)));
      }
      return { z, hb: Math.max(hb, 0.12) };
    }
    // Stern: cruiser counter above the transom bottom, run up to the skeg below it.
    const top = s.poopY;
    let endZ: number;
    let w: number;
    if (y >= transomY) {
      endZ = s.sternZ - 1.4 * (1 - (y - transomY) / Math.max(top - transomY, 0.1));
      w = 0.76;
    } else {
      const f = (transomY - y) / (transomY - K);
      endZ = s.sternZ - 1.4 - 11 * Math.pow(f, 0.65);
      w = 0.76 * (1 - f) ** 2.2;
    }
    const z = s.sternStartZ + (endZ - s.sternStartZ) * st.u;
    const hb = sec(y) * (1 - (1 - w) * Math.pow(st.u, 2.2));
    return { z, hb: Math.max(hb, 0.15) };
  };

  // Rows: bottom band K → split, topsides split → deck (deck varies by station).
  const bottomRows = 10;
  const topRows = 8;
  const rowsBottom = (_st: Station) => Array.from({ length: bottomRows + 1 }, (_, j) => K + ((split - K) * (1 - Math.cos((j / bottomRows) * Math.PI * 0.5)) ** 0.8));
  const rowsTop = (st: Station) => Array.from({ length: topRows + 1 }, (_, j) => split + ((deckAt(st) - split) * j) / topRows);

  const band = (rowsOf: (st: Station) => number[], closeBottom: boolean) => {
    const pos: number[] = [];
    const idx: number[] = [];
    const nRows = rowsOf(stations[0]).length;
    const nSt = stations.length;
    // Port vertices then starboard vertices, [station][row].
    for (const side of [-1, 1]) {
      for (const st of stations) {
        for (const y of rowsOf(st)) {
          const p = point(st, y);
          pos.push(cx + side * p.hb, y, p.z);
        }
      }
    }
    const v = (side: number, i: number, j: number) => (side < 0 ? 0 : nSt * nRows) + i * nRows + j;
    for (const side of [-1, 1]) {
      for (let i = 0; i < nSt - 1; i++) {
        for (let j = 0; j < nRows - 1; j++) {
          const a = v(side, i, j);
          const b = v(side, i + 1, j);
          const c = v(side, i + 1, j + 1);
          const d = v(side, i, j + 1);
          if (side < 0) idx.push(a, b, c, a, c, d);
          else idx.push(a, c, b, a, d, c);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();

    // Flat caps (own normals): keel bottom, stem and transom ends.
    const caps: number[] = [];
    const P = (k: number) => [pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]];
    const quad = (a: number[], b: number[], c: number[], d: number[]) => caps.push(...a, ...b, ...c, ...a, ...c, ...d);
    if (closeBottom) for (let i = 0; i < nSt - 1; i++) quad(P(v(-1, i, 0)), P(v(1, i, 0)), P(v(1, i + 1, 0)), P(v(-1, i + 1, 0)));
    for (const i of [0, nSt - 1]) {
      for (let j = 0; j < nRows - 1; j++) quad(P(v(-1, i, j)), P(v(-1, i, j + 1)), P(v(1, i, j + 1)), P(v(1, i, j)));
    }
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(caps, 3));
    cg.computeVertexNormals();
    return { g, cg, top: (side: number, i: number) => P(v(side, i, nRows - 1)) };
  };

  const lower = band(rowsBottom, true);
  const upper = band(rowsTop, false);

  // Decks over the bow and stern stations (midbody left open for the holds).
  const deck: number[] = [];
  const port: THREE.Vector3[] = [];
  const stbd: THREE.Vector3[] = [];
  stations.forEach((_, i) => {
    port.push(new THREE.Vector3(...upper.top(-1, i)));
    stbd.push(new THREE.Vector3(...upper.top(1, i)));
  });
  for (let i = 0; i < stations.length - 1; i++) {
    if (stations[i].kind === 'mid' && stations[i + 1].kind === 'mid') continue;
    const a = port[i];
    const b = port[i + 1];
    const c = stbd[i + 1];
    const d = stbd[i];
    deck.push(a.x, a.y, a.z, d.x, d.y, d.z, c.x, c.y, c.z, a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
  }
  const decks = new THREE.BufferGeometry();
  decks.setAttribute('position', new THREE.Float32BufferAttribute(deck, 3));
  decks.computeVertexNormals();

  const merge = (a: THREE.BufferGeometry, b: THREE.BufferGeometry) => {
    const na = a.toNonIndexed();
    const pa = na.getAttribute('position').array as Float32Array;
    const nA = na.getAttribute('normal').array as Float32Array;
    const pb = b.getAttribute('position').array as Float32Array;
    const nB = b.getAttribute('normal').array as Float32Array;
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute([...pa, ...pb], 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute([...nA, ...nB], 3));
    return out;
  };

  return { bottom: merge(lower.g, lower.cg), topsides: merge(upper.g, upper.cg), decks, edge: { port, stbd } };
};

/** A see-through railing texture (top rail, mid rail, stanchions) for alpha-tested fences. */
let railTex: THREE.CanvasTexture | null = null;
export const railingTexture = () => {
  if (railTex) return railTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 32;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 64, 32);
  g.fillStyle = '#e8e8e2';
  g.fillRect(0, 0, 64, 3);
  g.fillRect(0, 14, 64, 2);
  g.fillRect(0, 0, 3, 32);
  g.fillRect(32, 0, 3, 32);
  railTex = new THREE.CanvasTexture(c);
  railTex.wrapS = THREE.RepeatWrapping;
  railTex.colorSpace = THREE.SRGBColorSpace;
  return railTex;
};

/** A vertical ribbon following a polyline, height h; u repeats every `repeat` metres. */
export const ribbon = (pts: THREE.Vector3[], h: number, repeat = 2): THREE.BufferGeometry => {
  const pos: number[] = [];
  const uv: number[] = [];
  let along = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = a.distanceTo(b);
    if (len < 1e-4) continue;
    const u0 = along / repeat;
    const u1 = (along + len) / repeat;
    along += len;
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, b.x, b.y + h, b.z, a.x, a.y, a.z, b.x, b.y + h, b.z, a.x, a.y + h, a.z);
    uv.push(u0, 0, u1, 0, u1, 1, u0, 0, u1, 1, u0, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
};
