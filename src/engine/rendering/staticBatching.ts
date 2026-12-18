import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Static batching (performance). Scenery is built from hundreds of simple
 * meshes (lattice struts, bollards, cell guides, deck plates); each one is a
 * draw call, and twice that with shadows. This merges the direct Mesh
 * children of `root` that share a material and shadow flags into a single
 * mesh, baked in root space, so the GPU sees one draw per material.
 *
 * Only plain meshes are merged: instanced meshes, groups (which may animate),
 * meshes with a material array, named meshes and anything flagged
 * `userData.dynamic` are left alone. Materials are shared, not copied, so
 * anything that animates a material (wet surfaces, lamp emissives) still works.
 */
export interface BatchResult {
  /** Meshes before and after. */
  before: number;
  after: number;
}

const attributeKey = (g: THREE.BufferGeometry) =>
  Object.keys(g.attributes)
    .sort()
    .map((k) => `${k}:${g.attributes[k].itemSize}`)
    .join(',') + (g.index ? '|i' : '|n');

export const mergeStaticChildren = (root: THREE.Object3D): BatchResult => {
  const groups = new Map<string, THREE.Mesh[]>();
  const ids = new Map<THREE.Material, number>();
  let before = 0;
  for (const child of root.children) {
    if (!(child instanceof THREE.Mesh) || child instanceof THREE.InstancedMesh) continue;
    // Meshes with children (a funnel carrying its band) keep their hierarchy.
    if (Array.isArray(child.material) || child.name || child.userData.dynamic || !child.visible || child.children.length) continue;
    before++;
    const m = child.material as THREE.Material;
    if (!ids.has(m)) ids.set(m, ids.size);
    const key = `${ids.get(m)}|${child.castShadow ? 1 : 0}${child.receiveShadow ? 1 : 0}|${attributeKey(child.geometry)}`;
    const list = groups.get(key);
    if (list) list.push(child);
    else groups.set(key, [child]);
  }
  let after = before;
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const geos = list.map((mesh) => {
      mesh.updateMatrix();
      return mesh.geometry.clone().applyMatrix4(mesh.matrix);
    });
    // Mixed indexed / non-indexed lists were split by the key, so this cannot fail on that.
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!merged) continue;
    const first = list[0];
    const mesh = new THREE.Mesh(merged, first.material);
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    // Source geometries are not disposed: some are shared (one bollard shape for every bollard).
    for (const m of list) root.remove(m);
    root.add(mesh);
    after -= list.length - 1;
  }
  return { before, after };
};

/** Stop recomputing world matrices for a subtree that never moves relative to its parent. */
export const freezeStatic = (root: THREE.Object3D): void => {
  root.traverse((o) => {
    if (o.userData.dynamic) return;
    o.updateMatrix();
    o.matrixAutoUpdate = false;
  });
};
