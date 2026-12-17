import * as THREE from 'three/webgpu';
import type { ContainerInstance, ContainerKind } from '../../gameplay/cargo/ContainerTypes';
import { SHIPPING_LINES } from '../../gameplay/cargo/containerIds';
import type { BoxDimensions } from '../../engine/physics/aerodynamics';

/**
 * Container appearance by construction (spec §10.1): every container is
 * built from a few parts, each drawn with one InstancedMesh for the whole
 * ship so hundreds of boxes cost a handful of draw calls.
 */

export interface PartTransform {
  sx: number;
  sy: number;
  sz: number;
  ox: number;
  oy: number;
  oz: number;
}

export interface ContainerPart {
  key: string;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  /** Use the shipping line's livery colour per instance. */
  livery: boolean;
  transform(d: BoxDimensions): PartTransform;
}

const REEFER_WHITE = '#e6e8e4';

export const lineColor = (c: ContainerInstance): string => {
  if (c.type.kind === 'reefer') return REEFER_WHITE;
  const code = c.containerId.slice(0, 3);
  return SHIPPING_LINES.find((l) => l.ownerCode === code)?.color ?? '#6b6f75';
};

let corrugation: THREE.CanvasTexture | null = null;
/** Greyscale corrugated-steel texture, tinted per instance. */
const corrugatedTexture = (): THREE.CanvasTexture => {
  if (corrugation) return corrugation;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, c.width, c.height);
  for (let x = 0; x < c.width; x += 8) {
    g.fillStyle = (x / 8) % 2 === 0 ? 'rgba(0,0,0,0.20)' : 'rgba(255,255,255,0.0)';
    g.fillRect(x, 3, 4, c.height - 6);
  }
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.fillRect(0, 0, c.width, 3);
  g.fillRect(0, c.height - 3, c.width, 3);
  corrugation = new THREE.CanvasTexture(c);
  corrugation.colorSpace = THREE.SRGBColorSpace;
  return corrugation;
};

const unitBox = () => new THREE.BoxGeometry(1, 1, 1);
const t = (sx: number, sy: number, sz: number, ox = 0, oy = 0, oz = 0): PartTransform => ({ sx, sy, sz, ox, oy, oz });

let partsCache: Record<ContainerKind, ContainerPart[]> | null = null;

/** Parts for each container kind. Shared geometry and materials. */
export const containerParts = (): Record<ContainerKind, ContainerPart[]> => {
  if (partsCache) return partsCache;
  const tex = corrugatedTexture();
  const body = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.62, metalness: 0.3 });
  const plain = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.35 });
  const machinery = new THREE.MeshStandardMaterial({ color: 0x3a3f44, roughness: 0.5, metalness: 0.5 });
  const tarp = new THREE.MeshStandardMaterial({ color: 0x2d4a32, roughness: 0.9, metalness: 0 });
  const tankShell = new THREE.MeshStandardMaterial({ color: 0xc9ccd0, roughness: 0.35, metalness: 0.6 });
  const cargo = new THREE.MeshStandardMaterial({ color: 0x7d7f74, roughness: 0.85, metalness: 0.1 });
  const box = unitBox();
  const cyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 18).rotateX(Math.PI / 2);

  const bodyPart = (key: string): ContainerPart => ({ key, geometry: box, material: body, livery: true, transform: (d) => t(d.width, d.height, d.length) });
  partsCache = {
    dry: [bodyPart('dry')],
    highCube: [bodyPart('highCube')],
    reefer: [
      bodyPart('reefer'),
      { key: 'reefer-unit', geometry: box, material: machinery, livery: false, transform: (d) => t(d.width * 0.9, d.height * 0.85, 0.12, 0, 0, d.length / 2 + 0.04) },
    ],
    openTop: [
      { key: 'openTop', geometry: box, material: body, livery: true, transform: (d) => t(d.width, d.height - 0.15, d.length, 0, -0.075) },
      { key: 'openTop-tarp', geometry: box, material: tarp, livery: false, transform: (d) => t(d.width - 0.1, 0.18, d.length - 0.2, 0, d.height / 2 - 0.12) },
    ],
    tank: [
      { key: 'tank-shell', geometry: cyl, material: tankShell, livery: false, transform: (d) => t(d.width * 0.92, d.height * 0.88, d.length - 0.5) },
      { key: 'tank-ends', geometry: box, material: plain, livery: true, transform: (d) => t(d.width, d.height, 0.22, 0, 0, d.length / 2 - 0.11) },
      { key: 'tank-ends2', geometry: box, material: plain, livery: true, transform: (d) => t(d.width, d.height, 0.22, 0, 0, -d.length / 2 + 0.11) },
      { key: 'tank-rails', geometry: box, material: plain, livery: true, transform: (d) => t(d.width, 0.25, d.length, 0, -d.height / 2 + 0.125) },
    ],
    flatRack: [
      { key: 'flat-base', geometry: box, material: plain, livery: true, transform: (d) => t(d.width, 0.62, d.length, 0, -d.height / 2 + 0.31) },
      { key: 'flat-end', geometry: box, material: plain, livery: true, transform: (d) => t(d.width, d.height, 0.3, 0, 0, d.length / 2 - 0.15) },
      { key: 'flat-end2', geometry: box, material: plain, livery: true, transform: (d) => t(d.width, d.height, 0.3, 0, 0, -d.length / 2 + 0.15) },
      { key: 'flat-cargo', geometry: box, material: cargo, livery: false, transform: (d) => t(d.width * 0.8, d.height * 0.62, d.length * 0.7, 0, -d.height / 2 + 0.62 + d.height * 0.31) },
    ],
  };
  return partsCache;
};

/** A standalone (non-instanced) container mesh: the one on the spreader. */
export const buildContainerGroup = (c: ContainerInstance, labelTexture: THREE.Texture | null): THREE.Group => {
  const g = new THREE.Group();
  const color = new THREE.Color(lineColor(c));
  for (const p of containerParts()[c.type.kind]) {
    let material: THREE.Material = p.material;
    if (p.livery) {
      const m = p.material.clone();
      m.color = color.clone();
      if (labelTexture && p.geometry.type === 'BoxGeometry' && p.material.map) {
        // Livery side panels carry the container number.
        const side = new THREE.MeshStandardMaterial({ map: labelTexture, roughness: 0.6, metalness: 0.3 });
        const mesh = new THREE.Mesh(p.geometry, [side, side, m, m, m, m]);
        place(mesh, p.transform(c.type.dimensions));
        g.add(mesh);
        continue;
      }
      material = m;
    }
    const mesh = new THREE.Mesh(p.geometry, material);
    place(mesh, p.transform(c.type.dimensions));
    g.add(mesh);
  }
  g.traverse((o) => {
    o.castShadow = true;
    o.receiveShadow = true;
  });
  return g;
};

const place = (m: THREE.Object3D, tr: PartTransform) => {
  m.scale.set(tr.sx, tr.sy, tr.sz);
  m.position.set(tr.ox, tr.oy, tr.oz);
};
