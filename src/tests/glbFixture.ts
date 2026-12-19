/**
 * Minimal GLB writer for tests and the sample-model script: triangle meshes
 * with positions, normals, UVs and one material each. No dependencies, so it
 * runs in Node (`node scripts/make-sample-model.ts`) as well as Vitest.
 */

export interface FixtureMaterial {
  name: string;
  baseColor?: [number, number, number, number];
  metallic?: number;
  roughness?: number;
  /** KHR_materials_unlit: loads as a MeshBasicMaterial. */
  unlit?: boolean;
}

export interface FixtureMesh {
  name: string;
  material: FixtureMaterial;
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

/** An axis-aligned box with per-face UVs (0..u, 0..v scaled by face size / texel world size). */
export const boxMesh = (name: string, material: FixtureMaterial, size: [number, number, number], uvScale = 1): FixtureMesh => {
  const [hx, hy, hz] = size.map((s) => s / 2);
  const faces: { n: [number, number, number]; u: [number, number, number]; v: [number, number, number]; du: number; dv: number; d: number }[] = [
    { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0], du: hz, dv: hy, d: hx },
    { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0], du: hz, dv: hy, d: hx },
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1], du: hx, dv: hz, d: hy },
    { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1], du: hx, dv: hz, d: hy },
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], du: hx, dv: hy, d: hz },
    { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0], du: hx, dv: hy, d: hz },
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (const f of faces) {
    const base = positions.length / 3;
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      for (let k = 0; k < 3; k++) positions.push(f.n[k] * f.d + f.u[k] * su * f.du + f.v[k] * sv * f.dv);
      normals.push(...f.n);
      // glTF UV origin is top-left: v grows downward.
      uvs.push(((su + 1) / 2) * f.du * 2 * uvScale, ((1 - sv) / 2) * f.dv * 2 * uvScale);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { name, material, positions, normals, uvs, indices };
};

const pad4 = (n: number) => (n + 3) & ~3;

/** Serialise meshes into a binary glTF 2.0 file. */
export const buildGlb = (meshes: FixtureMesh[]): Uint8Array => {
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const push = (data: Float32Array | Uint32Array, target: number, accessor: Record<string, unknown>) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const offset = byteLength;
    chunks.push(bytes);
    const padded = pad4(bytes.byteLength);
    if (padded > bytes.byteLength) chunks.push(new Uint8Array(padded - bytes.byteLength));
    byteLength += padded;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, target });
    accessors.push({ bufferView: bufferViews.length - 1, ...accessor });
    return accessors.length - 1;
  };
  const materials: object[] = [];
  const matIndex = new Map<string, number>();
  const gltfMeshes: object[] = [];
  const extensionsUsed = new Set<string>();
  for (const m of meshes) {
    let mi = matIndex.get(m.material.name);
    if (mi === undefined) {
      const mat: Record<string, unknown> = {
        name: m.material.name,
        pbrMetallicRoughness: {
          baseColorFactor: m.material.baseColor ?? [1, 1, 1, 1],
          metallicFactor: m.material.metallic ?? 0,
          roughnessFactor: m.material.roughness ?? 1,
        },
      };
      if (m.material.unlit) {
        mat.extensions = { KHR_materials_unlit: {} };
        extensionsUsed.add('KHR_materials_unlit');
      }
      materials.push(mat);
      mi = materials.length - 1;
      matIndex.set(m.material.name, mi);
    }
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.positions.length; i++) {
      min[i % 3] = Math.min(min[i % 3], m.positions[i]);
      max[i % 3] = Math.max(max[i % 3], m.positions[i]);
    }
    const count = m.positions.length / 3;
    const pos = push(new Float32Array(m.positions), 34962, { componentType: 5126, count, type: 'VEC3', min, max });
    const nrm = push(new Float32Array(m.normals), 34962, { componentType: 5126, count, type: 'VEC3' });
    const uv = push(new Float32Array(m.uvs), 34962, { componentType: 5126, count, type: 'VEC2' });
    const idx = push(new Uint32Array(m.indices), 34963, { componentType: 5125, count: m.indices.length, type: 'SCALAR' });
    gltfMeshes.push({ name: m.name, primitives: [{ attributes: { POSITION: pos, NORMAL: nrm, TEXCOORD_0: uv }, indices: idx, material: mi }] });
  }
  const json: Record<string, unknown> = {
    asset: { version: '2.0', generator: 'PortCraneSimulator glbFixture' },
    scene: 0,
    scenes: [{ nodes: meshes.map((_, i) => i) }],
    nodes: meshes.map((m, i) => ({ name: m.name, mesh: i })),
    meshes: gltfMeshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };
  if (extensionsUsed.size) json.extensionsUsed = [...extensionsUsed];
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLen = pad4(jsonBytes.byteLength);
  const total = 12 + 8 + jsonLen + 8 + byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLen, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonLen);
  let p = 20 + jsonLen;
  view.setUint32(p, byteLength, true);
  view.setUint32(p + 4, 0x004e4942, true); // 'BIN\0'
  p += 8;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
};
