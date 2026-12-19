import * as THREE from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import {
  SLOT_IS_COLOR,
  manifestUrlFor,
  matchTexturesToMaterials,
  modelBaseName,
  normaliseSet,
  parseManifest,
  probeCandidates,
  setForMaterial,
  type NamedTexture,
  type NormalConvention,
  type PbrSlot,
  type TextureSet,
} from './pbrTextures';

/**
 * GLB model loader with PBR texture sets.
 *
 * Loads a binary glTF (.glb) and then finds and applies the PBR textures that
 * belong to it. Textures come from, in order of precedence:
 *
 *  1. `options.textures`: an explicit set, or sets by material name.
 *  2. `options.textureFiles`: loose files (drag and drop), matched to
 *     materials by file name ("Hull_BaseColor.png" → material "Hull").
 *  3. A sidecar manifest `<model>.pbr.json` next to the GLB, when present.
 *  4. Probing the server for `<material>_<Slot>.png` / `<model>_<Slot>.png`
 *     next to the GLB, when `options.probe` is on.
 *  5. Whatever the GLB embeds itself (glTF materials are already PBR).
 *
 * External maps replace embedded ones slot by slot, keeping the embedded
 * map's UV channel, wrap and KHR_texture_transform so tiling is unchanged.
 * Colour maps are tagged sRGB, data maps linear, and every map uses glTF's
 * flipY = false UV convention. Textures are cached by URL, so materials and
 * models sharing a set share GPU memory.
 *
 * The result is a visual only (spec §3.2): nothing here feeds the simulation.
 */

export interface LoadModelOptions {
  /** One set for every material, or sets by material name ("*" = default). */
  textures?: TextureSet | Record<string, TextureSet>;
  /** Loose texture files, classified and matched by name. */
  textureFiles?: readonly NamedTexture[];
  /** Manifest URL, or false to skip looking for one. Default `<model>.pbr.json`. */
  manifest?: string | false;
  /** Probe the server for conventionally named textures next to the model. Default off. */
  probe?: boolean | { dir?: string; extensions?: string[] };
  /** Normal map convention of external maps. Default OpenGL (glTF's); names ending "_DX" are always DirectX. */
  normalConvention?: NormalConvention;
  /** Keep embedded maps where an external one exists for the same slot. Default false (external wins). */
  preferEmbedded?: boolean;
  /** Apply height maps as displacement with this scale, metres. Off by default (needs dense meshes). */
  displacementScale?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** Anisotropic filtering for external textures. Default 4. */
  anisotropy?: number;
  onProgress?: (event: ProgressEvent) => void;
}

/** Where each slot of a material came from. */
export type SlotSource = 'embedded' | 'external';

export interface MaterialReport {
  name: string;
  slots: Partial<Record<PbrSlot, SlotSource>>;
}

export interface LoadedModel {
  /** The model's root. Add it to a scene, or call instantiate() for more copies. */
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
  /** Materials by name (each name may cover several clones made for vertex colours/tangents). */
  materials: Map<string, THREE.MeshStandardMaterial[]>;
  report: MaterialReport[];
  warnings: string[];
  /** Bounds of the root in its own space. */
  bounds: THREE.Box3;
  /** A new copy sharing geometry, materials and textures (skinned meshes supported). */
  instantiate(): THREE.Object3D;
  /** Free geometry, materials and textures. Instances become unusable. */
  dispose(): void;
}

export type TextureLoadFn = (url: string, slot: PbrSlot) => Promise<THREE.Texture>;

export interface ModelLoaderConfig {
  /** Replace how external textures are fetched (tests, custom caches). */
  loadTexture?: TextureLoadFn;
  /** Replace fetch for manifest and probe requests. */
  fetch?: typeof fetch;
  /** Folder of the Draco decoder (draco_decoder.js/.wasm). Draco GLBs fail without it. */
  dracoDecoderPath?: string;
  /** Folder of the Basis transcoder, plus the renderer for format detection. KTX2 textures fail without them. */
  ktx2?: { transcoderPath: string; renderer: THREE.WebGPURenderer };
}

const STANDARD_KEYS: Record<PbrSlot, (keyof THREE.MeshStandardMaterial)[]> = {
  baseColor: ['map'],
  normal: ['normalMap'],
  orm: ['aoMap', 'roughnessMap', 'metalnessMap'],
  metallicRoughness: ['roughnessMap', 'metalnessMap'],
  roughness: ['roughnessMap'],
  metallic: ['metalnessMap'],
  ao: ['aoMap'],
  emissive: ['emissiveMap'],
  opacity: ['alphaMap'],
  height: ['displacementMap'],
};

const isTable = (t: TextureSet | Record<string, TextureSet>): t is Record<string, TextureSet> =>
  Object.values(t).some((v) => v !== null && typeof v === 'object');

/** Make sure a material can take PBR maps; unlit/phong materials are converted. */
export const toStandard = (m: THREE.Material): THREE.MeshStandardMaterial => {
  if (m instanceof THREE.MeshStandardMaterial) return m;
  const src = m as THREE.Material & { color?: THREE.Color; map?: THREE.Texture | null };
  const out = new THREE.MeshStandardMaterial({ name: m.name, roughness: 1, metalness: 0 });
  THREE.Material.prototype.copy.call(out, m);
  if (src.color) out.color.copy(src.color);
  if (src.map) out.map = src.map;
  out.userData = { ...m.userData, convertedFrom: m.type };
  return out;
};

/**
 * Put a loaded texture set onto a material. `textures` holds the loaded
 * texture per slot. Returns the slots actually applied.
 */
export const applyTextureSet = (
  material: THREE.MeshStandardMaterial,
  textures: Partial<Record<PbrSlot, THREE.Texture>>,
  opts: { directXNormal?: boolean; preferEmbedded?: boolean; displacementScale?: number } = {},
): PbrSlot[] => {
  const applied: PbrSlot[] = [];
  for (const [slot, tex] of Object.entries(textures) as [PbrSlot, THREE.Texture][]) {
    if (!tex) continue;
    if (slot === 'height' && opts.displacementScale === undefined) continue;
    const keys = STANDARD_KEYS[slot];
    const existing = material[keys[0]] as THREE.Texture | null;
    if (existing && opts.preferEmbedded) continue;
    let t = tex;
    // Keep the embedded map's sampling (UV set, wrap, KHR_texture_transform).
    if (existing) {
      t = tex.clone();
      t.channel = existing.channel;
      t.wrapS = existing.wrapS;
      t.wrapT = existing.wrapT;
      t.offset.copy(existing.offset);
      t.repeat.copy(existing.repeat);
      t.rotation = existing.rotation;
      t.center.copy(existing.center);
      t.needsUpdate = true;
    }
    for (const k of keys) (material as unknown as Record<string, unknown>)[k] = t;
    switch (slot) {
      case 'normal':
        if (opts.directXNormal) material.normalScale.y *= -1;
        break;
      case 'orm':
      case 'metallicRoughness':
        // glTF semantics: the packed channels multiply the factors.
        if (!existing) {
          material.roughness = 1;
          material.metalness = 1;
        }
        break;
      case 'roughness':
        if (!existing) material.roughness = 1;
        break;
      case 'metallic':
        if (!existing) material.metalness = 1;
        break;
      case 'emissive':
        if (material.emissive.getHex() === 0) material.emissive.setRGB(1, 1, 1);
        break;
      case 'opacity':
        if (material.alphaTest === 0) material.transparent = true;
        break;
      case 'height':
        material.displacementScale = opts.displacementScale ?? 0;
        break;
    }
    applied.push(slot);
  }
  if (applied.length) material.needsUpdate = true;
  return applied;
};

const embeddedSlots = (m: THREE.MeshStandardMaterial): Partial<Record<PbrSlot, SlotSource>> => {
  const s: Partial<Record<PbrSlot, SlotSource>> = {};
  if (m.map) s.baseColor = 'embedded';
  if (m.normalMap) s.normal = 'embedded';
  if (m.roughnessMap && m.roughnessMap === m.metalnessMap) s.metallicRoughness = 'embedded';
  else {
    if (m.roughnessMap) s.roughness = 'embedded';
    if (m.metalnessMap) s.metallic = 'embedded';
  }
  if (m.aoMap) s.ao = 'embedded';
  if (m.emissiveMap) s.emissive = 'embedded';
  if (m.alphaMap) s.opacity = 'embedded';
  return s;
};

export class ModelLoader {
  private readonly gltf: GLTFLoader;
  private readonly textureCache = new Map<string, Promise<THREE.Texture>>();
  private readonly textureLoader = new THREE.TextureLoader();
  private readonly fetchFn: typeof fetch;
  private readonly loadTextureFn: TextureLoadFn;
  private readonly probeCache = new Map<string, Promise<boolean>>();
  private draco?: DRACOLoader;
  private ktx2?: KTX2Loader;

  constructor(config: ModelLoaderConfig = {}) {
    this.gltf = new GLTFLoader();
    this.gltf.setMeshoptDecoder(MeshoptDecoder);
    if (config.dracoDecoderPath) {
      this.draco = new DRACOLoader().setDecoderPath(config.dracoDecoderPath);
      this.gltf.setDRACOLoader(this.draco);
    }
    if (config.ktx2) {
      this.ktx2 = new KTX2Loader().setTranscoderPath(config.ktx2.transcoderPath).detectSupport(config.ktx2.renderer);
      this.gltf.setKTX2Loader(this.ktx2);
    }
    this.fetchFn = config.fetch ?? ((...a) => fetch(...a));
    this.loadTextureFn = config.loadTexture ?? ((url, slot) => this.defaultLoadTexture(url, slot));
  }

  /** Load a GLB from a URL and apply its PBR textures. */
  async load(url: string, options: LoadModelOptions = {}): Promise<LoadedModel> {
    const gltf = await this.gltf.loadAsync(url, options.onProgress);
    return this.finish(gltf, url, options);
  }

  /** Parse GLB bytes already in memory. `url` names the model (manifest and probe paths are relative to it). */
  async parse(data: ArrayBuffer, url: string, options: LoadModelOptions = {}): Promise<LoadedModel> {
    const dir = url.includes('/') ? url.slice(0, url.lastIndexOf('/') + 1) : '';
    const gltf = await this.gltf.parseAsync(data, dir);
    return this.finish(gltf, url, options);
  }

  /**
   * Load from dropped/picked files: one .glb plus any number of images.
   * Object URLs made for the images are revoked when the model is disposed.
   */
  async loadFiles(files: readonly File[], options: LoadModelOptions = {}): Promise<LoadedModel> {
    const glb = files.find((f) => /\.glb$/i.test(f.name));
    if (!glb) throw new Error('No .glb file among the files');
    const images = files.filter((f) => f !== glb && /\.(png|jpe?g|webp|avif)$/i.test(f.name));
    const urls = images.map((f) => ({ name: f.name, url: URL.createObjectURL(f) }));
    try {
      const model = await this.parse(await glb.arrayBuffer(), glb.name, {
        manifest: false,
        ...options,
        textureFiles: [...(options.textureFiles ?? []), ...urls],
      });
      const dispose = model.dispose;
      model.dispose = () => {
        dispose();
        for (const u of urls) {
          this.textureCache.delete(u.url);
          URL.revokeObjectURL(u.url);
        }
      };
      return model;
    } catch (e) {
      for (const u of urls) URL.revokeObjectURL(u.url);
      throw e;
    }
  }

  /** Drop cached textures and decoders. Models already loaded keep their textures until disposed. */
  dispose(): void {
    this.textureCache.clear();
    this.probeCache.clear();
    this.draco?.dispose();
    this.ktx2?.dispose();
  }

  private async finish(gltf: GLTF, url: string, options: LoadModelOptions): Promise<LoadedModel> {
    const warnings: string[] = [];
    const root = gltf.scene;
    const castShadow = options.castShadow ?? true;
    const receiveShadow = options.receiveShadow ?? true;

    // Collect materials (converting non-PBR ones) and flag shadows.
    const materials = new Map<string, THREE.MeshStandardMaterial[]>();
    const converted = new Map<THREE.Material, THREE.MeshStandardMaterial>();
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      const swap = (m: THREE.Material) => {
        let s = converted.get(m);
        if (!s) {
          s = toStandard(m);
          converted.set(m, s);
          const list = materials.get(s.name) ?? [];
          if (!list.includes(s)) list.push(s);
          materials.set(s.name, list);
        }
        return s;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
    });
    const names = [...materials.keys()];
    const report: MaterialReport[] = names.map((name) => ({ name, slots: embeddedSlots(materials.get(name)![0]) }));

    // Gather external texture sets from every source, lowest precedence first.
    const sets: Record<string, TextureSet> = {};
    const directX = new Set<string>();
    let convention: NormalConvention = options.normalConvention ?? 'opengl';
    const merge = (table: Record<string, TextureSet>) => {
      for (const n of names) {
        const s = setForMaterial(table, n);
        if (s) sets[n] = { ...sets[n], ...s };
      }
    };

    if (options.probe) merge(await this.probe(url, names, options.probe === true ? {} : options.probe));

    if (options.manifest !== false) {
      const manifestUrl = options.manifest ?? manifestUrlFor(url);
      const manifest = await this.fetchManifest(manifestUrl, options.manifest !== undefined, warnings);
      if (manifest) {
        merge(manifest.materials);
        if (manifest.normalConvention && !options.normalConvention) convention = manifest.normalConvention;
      }
    }

    if (options.textureFiles?.length) {
      const match = matchTexturesToMaterials(options.textureFiles, names, modelBaseName(url));
      merge(match.sets);
      match.directXNormals.forEach((u) => directX.add(u));
      for (const f of match.unmatched) warnings.push(`texture "${f}" matched no slot`);
      if (!Object.keys(match.sets).length && options.textureFiles.length) warnings.push('no texture file matched a material');
    }

    if (options.textures) merge(isTable(options.textures) ? options.textures : { '*': options.textures });

    // Load and apply.
    await Promise.all(
      names.map(async (name, i) => {
        const set = sets[name] ? normaliseSet(sets[name]) : undefined;
        if (!set) return;
        if (set.height && options.displacementScale === undefined) warnings.push(`material "${name}": height map found but not applied (set displacementScale)`);
        const loaded: Partial<Record<PbrSlot, THREE.Texture>> = {};
        await Promise.all(
          (Object.entries(set) as [PbrSlot, string][]).map(async ([slot, texUrl]) => {
            try {
              const tex = await this.texture(texUrl, slot);
              tex.anisotropy = options.anisotropy ?? 4;
              loaded[slot] = tex;
            } catch (e) {
              warnings.push(`material "${name}": ${slot} texture failed to load (${texUrl}): ${(e as Error).message ?? e}`);
            }
          }),
        );
        const normalUrl = set.normal;
        const dx = convention === 'directx' || (normalUrl !== undefined && directX.has(normalUrl));
        let applied: PbrSlot[] = [];
        for (const m of materials.get(name)!)
          applied = applyTextureSet(m, loaded, { directXNormal: dx, preferEmbedded: options.preferEmbedded, displacementScale: options.displacementScale });
        for (const slot of applied) {
          report[i].slots[slot] = 'external';
          // A packed map supersedes the separate entries it covers.
          if (slot === 'orm') for (const s of ['ao', 'roughness', 'metallic', 'metallicRoughness'] as const) delete report[i].slots[s];
          if (slot === 'metallicRoughness') for (const s of ['roughness', 'metallic'] as const) delete report[i].slots[s];
        }
      }),
    );

    root.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(root);
    const owned = new Set<THREE.Texture>();
    for (const list of materials.values())
      for (const m of list)
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'displacementMap'] as const) {
          const t = m[k];
          if (t) owned.add(t);
        }

    return {
      scene: root,
      animations: gltf.animations,
      materials,
      report,
      warnings,
      bounds,
      instantiate: () => cloneSkinned(root),
      dispose: () => {
        root.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.isMesh) mesh.geometry.dispose();
        });
        for (const list of materials.values()) for (const m of list) m.dispose();
        for (const t of owned) t.dispose();
      },
    };
  }

  private texture(url: string, slot: PbrSlot): Promise<THREE.Texture> {
    const color = SLOT_IS_COLOR[slot];
    const key = `${url}|${color ? 's' : 'l'}`;
    let p = this.textureCache.get(key);
    if (!p) {
      p = this.loadTextureFn(url, slot).then((tex) => {
        tex.flipY = false; // glTF UV origin is top-left
        tex.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.name ||= url.split('/').pop() ?? url;
        tex.needsUpdate = true;
        return tex;
      });
      p.catch(() => this.textureCache.delete(key));
      this.textureCache.set(key, p);
    }
    return p;
  }

  private defaultLoadTexture(url: string, _slot: PbrSlot): Promise<THREE.Texture> {
    if (/\.ktx2(\?|$)/i.test(url)) {
      if (!this.ktx2) return Promise.reject(new Error('KTX2 texture needs ModelLoaderConfig.ktx2'));
      return this.ktx2.loadAsync(url);
    }
    return this.textureLoader.loadAsync(url);
  }

  private async fetchManifest(url: string, explicit: boolean, warnings: string[]) {
    try {
      const res = await this.fetchFn(url);
      const type = res.headers.get('content-type') ?? '';
      // Dev servers answer unknown paths with index.html; only JSON counts.
      if (!res.ok || (type && !type.includes('json'))) {
        if (explicit) warnings.push(`manifest ${url} not found (${res.status})`);
        return null;
      }
      return parseManifest(await res.json(), url, warnings);
    } catch (e) {
      if (explicit) warnings.push(`manifest ${url}: ${(e as Error).message ?? e}`);
      return null;
    }
  }

  private async probe(url: string, names: string[], opts: { dir?: string; extensions?: string[] }): Promise<Record<string, TextureSet>> {
    const path = url.split(/[?#]/)[0];
    const dir = opts.dir ?? (path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '');
    const exists = (u: string) => {
      let p = this.probeCache.get(u);
      if (!p) {
        p = this.fetchFn(u, { method: 'HEAD' })
          .then((r) => r.ok && (r.headers.get('content-type') ?? 'image/').startsWith('image/'))
          .catch(() => false);
        this.probeCache.set(u, p);
      }
      return p;
    };
    const findSet = async (prefixes: string[]): Promise<TextureSet> => {
      const candidates = probeCandidates(dir, prefixes, opts.extensions);
      const hits = await Promise.all(candidates.map((c) => exists(c.url)));
      const set: TextureSet = {};
      candidates.forEach((c, i) => {
        if (hits[i] && !set[c.slot]) set[c.slot] = c.url;
      });
      return set;
    };
    const table: Record<string, TextureSet> = {};
    const modelSet = await findSet([modelBaseName(url)]);
    if (Object.keys(modelSet).length) table['*'] = modelSet;
    await Promise.all(
      names.map(async (n) => {
        const prefixes = [n, n.replace(/^(M|MI|Mat)_/i, ''), `T_${n.replace(/^(M|MI|Mat)_/i, '')}`].filter((p, i, a) => p && a.indexOf(p) === i);
        const s = await findSet(prefixes);
        if (Object.keys(s).length) table[n] = s;
      }),
    );
    return table;
  }
}

/** Shared loader for the app. Created on first use. */
let shared: ModelLoader | null = null;
export const getModelLoader = (): ModelLoader => (shared ??= new ModelLoader());
