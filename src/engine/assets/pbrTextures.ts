/**
 * PBR texture sets for GLB models: the pure, renderer-free half of the model
 * loader. It knows the texture slots of a metallic-roughness material, how
 * texturing tools name their exports (Substance, Blender, Quixel, Unreal
 * style "T_Name_BaseColor.png"), how to read a sidecar manifest, and how to
 * match texture files to the materials of a model.
 *
 * Nothing here touches three.js, so it runs (and is tested) in Node.
 */

/** A texture slot of a metallic-roughness PBR material. */
export type PbrSlot =
  | 'baseColor'
  /** Tangent-space normal map. */
  | 'normal'
  /** Packed occlusion (R), roughness (G), metalness (B). */
  | 'orm'
  /** glTF packed metallicRoughness: roughness (G), metalness (B). */
  | 'metallicRoughness'
  | 'roughness'
  | 'metallic'
  | 'ao'
  | 'emissive'
  | 'opacity'
  /** Height/displacement: recognised so it is never mistaken for another slot, applied only on request. */
  | 'height';

export const PBR_SLOTS: readonly PbrSlot[] = [
  'baseColor',
  'normal',
  'orm',
  'metallicRoughness',
  'roughness',
  'metallic',
  'ao',
  'emissive',
  'opacity',
  'height',
];

/** Colour data is sRGB encoded; everything else is linear data. */
export const SLOT_IS_COLOR: Record<PbrSlot, boolean> = {
  baseColor: true,
  emissive: true,
  normal: false,
  orm: false,
  metallicRoughness: false,
  roughness: false,
  metallic: false,
  ao: false,
  opacity: false,
  height: false,
};

/**
 * File-name suffixes per slot, normalised (lower case, no separators).
 * Order matters only inside the combined list below, which is sorted longest
 * first so "occlusionroughnessmetallic" wins over "metallic".
 */
export const SLOT_ALIASES: Record<PbrSlot, readonly string[]> = {
  baseColor: ['basecolor', 'basecolour', 'albedo', 'diffuse', 'diff', 'color', 'colour', 'col', 'base', 'bc', 'd'],
  normal: ['normalgl', 'normalopengl', 'normaldx', 'normaldirectx', 'norgl', 'nordx', 'nrmgl', 'nrmdx', 'normal', 'normals', 'nrm', 'nor', 'norm', 'n'],
  orm: ['occlusionroughnessmetallic', 'aoroughnessmetallic', 'aoroughmetal', 'orm', 'arm', 'rma'],
  metallicRoughness: ['metallicroughness', 'metalroughness', 'metalnessroughness', 'mr'],
  roughness: ['roughness', 'rough', 'rgh', 'r'],
  metallic: ['metallic', 'metalness', 'metal', 'mtl', 'm'],
  ao: ['ambientocclusion', 'occlusion', 'mixedao', 'ao'],
  emissive: ['emissive', 'emission', 'emit', 'glow', 'e'],
  opacity: ['opacity', 'alpha', 'transparency', 'mask'],
  height: ['height', 'displacement', 'disp', 'bump', 'h'],
};

/** Canonical suffixes probed on a server when no manifest is found (kept short: one request each). */
export const PROBE_SUFFIXES: Record<PbrSlot, readonly string[]> = {
  baseColor: ['BaseColor', 'Albedo'],
  normal: ['Normal'],
  orm: ['ORM'],
  metallicRoughness: [],
  roughness: ['Roughness'],
  metallic: ['Metallic'],
  ao: ['AO'],
  emissive: ['Emissive'],
  opacity: ['Opacity'],
  height: [],
};

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'ktx2'] as const;

/** A material's textures by slot (URLs, already resolved). */
export type TextureSet = Partial<Record<PbrSlot, string>>;

export type NormalConvention = 'opengl' | 'directx';

/**
 * Sidecar manifest, `<model>.pbr.json` next to the GLB:
 *
 * ```json
 * {
 *   "normalConvention": "opengl",
 *   "materials": {
 *     "*":          { "baseColor": "textures/Hull_BaseColor.png", "orm": "textures/Hull_ORM.png" },
 *     "M_Windows":  { "baseColor": "textures/Glass_BaseColor.png", "opacity": "textures/Glass_Opacity.png" }
 *   }
 * }
 * ```
 *
 * "*" applies to every material; a material's own entry overrides it slot
 * by slot. Paths are relative to the manifest.
 */
export interface PbrManifest {
  normalConvention?: NormalConvention;
  materials: Record<string, TextureSet>;
}

const EXT_RE = new RegExp(`\\.(${IMAGE_EXTENSIONS.join('|')})$`, 'i');

/** Lower case, separators and common tool prefixes removed: "T_Hull-Plates" → "hullplates". */
export const normaliseName = (name: string): string =>
  name
    .replace(EXT_RE, '')
    .replace(/^(t|m|mi|mat|tex)[_\-. ]/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();

/** Words that say nothing about which material a texture belongs to. */
const GENERIC_TOKENS = new Set(['t', 'm', 'mi', 'mat', 'material', 'tex', 'texture', 'steel', 'metal', 'pbr', 'mtl', 'base']);

/** Distinctive words of a name: "IndustrialSteel_Gunmetal" → industrial, gunmetal. */
export const nameTokens = (name: string): string[] =>
  name
    .replace(EXT_RE, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .map((t) => t.toLowerCase())
    .filter((t) => t && !GENERIC_TOKENS.has(t) && !/^\d+$/.test(t));

const ALIAS_TABLE: { alias: string; slot: PbrSlot }[] = PBR_SLOTS.flatMap((slot) => SLOT_ALIASES[slot].map((alias) => ({ alias, slot }))).sort(
  (a, b) => b.alias.length - a.alias.length,
);

export interface ClassifiedTexture {
  slot: PbrSlot;
  /** Normalised texture-set name ("hull" for "T_Hull_BaseColor.png"), '' when the file is only a slot name. */
  stem: string;
  /** Words of the stem, lower case ("crane_maritime_blue" → crane, maritime, blue). */
  stemTokens: string[];
  /** Normal map authored for DirectX (green channel down), when the name says so. */
  directX?: boolean;
}

/**
 * Work out which slot an image file fills from its name. Returns null for
 * non-images and names with no recognisable slot suffix.
 *
 * Single-letter aliases ("_N", "_R") only count when separated from the stem,
 * so "Iron.png" is not read as a normal map.
 */
export const classifyTextureFile = (fileName: string): ClassifiedTexture | null => {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  if (!EXT_RE.test(base)) return null;
  const bare = base.replace(EXT_RE, '');
  // Split on separators and camel-case boundaries: "hull_BaseColor", "hullBaseColor", "hull-basecolor".
  const parts = bare
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[_\-. ]+/)
    .filter(Boolean);
  // Drop trailing resolution / variant tags: "rock_nor_gl_4k", "hull_BaseColor_2048".
  while (parts.length > 1 && /^(\d+k|\d{3,4}|v\d+)$/i.test(parts[parts.length - 1])) parts.pop();
  if (!parts.length) return null;
  // Try the longest tail of parts first so "Ambient_Occlusion" and "Base_Color" work.
  for (let take = Math.min(parts.length, 4); take >= 1; take--) {
    const tail = parts.slice(parts.length - take).join('').toLowerCase();
    const hit = ALIAS_TABLE.find((a) => a.alias === tail);
    if (!hit) continue;
    const stem = normaliseName(parts.slice(0, parts.length - take).join('_'));
    if (hit.alias.length === 1 && !stem) return null;
    const out: ClassifiedTexture = { slot: hit.slot, stem, stemTokens: nameTokens(parts.slice(0, parts.length - take).join('_')) };
    if (hit.slot === 'normal' && /dx$|directx$/.test(tail)) out.directX = true;
    return out;
  }
  return null;
};

/** Join a relative path onto a base URL or path ("models/crane.glb" + "tex/a.png" → "models/tex/a.png"). */
export const resolveRelative = (base: string, path: string): string => {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(path)) return path;
  const dir = base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : '';
  const joined = (dir + path).split('/');
  const out: string[] = [];
  for (const seg of joined) {
    if (seg === '..' && out.length && out[out.length - 1] !== '..' && out[out.length - 1] !== '') out.pop();
    else if (seg !== '.') out.push(seg);
  }
  return out.join('/');
};

/** "models/crane.glb?v=2" → "crane". */
export const modelBaseName = (url: string): string => {
  const path = url.split(/[?#]/)[0];
  return (path.split('/').pop() ?? path).replace(/\.(glb|gltf)$/i, '');
};

/** "models/crane.glb" → "models/crane.pbr.json". */
export const manifestUrlFor = (modelUrl: string): string => {
  const [path, query = ''] = modelUrl.split('?');
  return path.replace(/\.(glb|gltf)$/i, '') + '.pbr.json' + (query ? `?${query}` : '');
};

const isSlot = (k: string): k is PbrSlot => (PBR_SLOTS as readonly string[]).includes(k);

/**
 * Validate a parsed manifest and resolve its paths against the manifest URL.
 * Unknown slots are dropped (and listed in `warnings`) rather than failing
 * the whole model.
 */
export const parseManifest = (raw: unknown, manifestUrl: string, warnings: string[] = []): PbrManifest => {
  if (!raw || typeof raw !== 'object') throw new Error('PBR manifest must be a JSON object');
  const obj = raw as Record<string, unknown>;
  const mats = (obj.materials ?? obj.textures) as Record<string, unknown> | undefined;
  if (!mats || typeof mats !== 'object') throw new Error('PBR manifest needs a "materials" object');
  const materials: Record<string, TextureSet> = {};
  for (const [name, set] of Object.entries(mats)) {
    if (!set || typeof set !== 'object') continue;
    const out: TextureSet = {};
    for (const [slot, path] of Object.entries(set as Record<string, unknown>)) {
      if (!isSlot(slot)) {
        warnings.push(`manifest: unknown slot "${slot}" on material "${name}"`);
        continue;
      }
      if (typeof path === 'string' && path) out[slot] = resolveRelative(manifestUrl, path);
    }
    materials[name] = out;
  }
  const nc = obj.normalConvention;
  return { materials, normalConvention: nc === 'directx' ? 'directx' : nc === 'opengl' ? 'opengl' : undefined };
};

/** A material's set from a by-name table (exact, then normalised name), layered over the "*" defaults slot by slot. */
export const setForMaterial = (table: Record<string, TextureSet>, materialName: string): TextureSet | undefined => {
  let own = table[materialName];
  if (!own) {
    const n = normaliseName(materialName);
    for (const [k, v] of Object.entries(table)) if (k !== '*' && normaliseName(k) === n) own = v;
  }
  const fallback = table['*'];
  return own && fallback ? { ...fallback, ...own } : (own ?? fallback);
};

export interface NamedTexture {
  /** File name, used for classification. */
  name: string;
  /** URL to load it from (an object URL for dropped files). */
  url: string;
}

export interface MatchResult {
  /** Texture set per material name ("*" = every material without its own). */
  sets: Record<string, TextureSet>;
  /** Directx-authored normal maps by URL. */
  directXNormals: Set<string>;
  /** Files whose names matched no slot. */
  unmatched: string[];
}

/**
 * Group texture files into sets by stem and assign them to materials.
 *
 * A stem matches a material when their normalised names are equal or one
 * contains the other ("hull" ↔ "M_Hull_Painted"), or failing that when
 * one material shares the most distinctive words with it
 * ("gunmetal_steel" ↔ "IndustrialSteel_Gunmetal"). A stem matching no
 * material, or the model's own name, or an empty stem, becomes the default
 * "*" set when there is exactly one such stem; that covers the usual case of
 * one model, one material, one texture set.
 */
export const matchTexturesToMaterials = (files: readonly NamedTexture[], materialNames: readonly string[], modelName = ''): MatchResult => {
  const byStem = new Map<string, TextureSet>();
  const stemTokens = new Map<string, string[]>();
  const directXNormals = new Set<string>();
  const unmatched: string[] = [];
  for (const f of files) {
    const c = classifyTextureFile(f.name);
    if (!c) {
      if (EXT_RE.test(f.name)) unmatched.push(f.name);
      continue;
    }
    const set = byStem.get(c.stem) ?? {};
    set[c.slot] = f.url;
    byStem.set(c.stem, set);
    stemTokens.set(c.stem, c.stemTokens);
    if (c.directX) directXNormals.add(f.url);
  }
  const sets: Record<string, TextureSet> = {};
  const normMats = materialNames.map((m) => ({ name: m, n: normaliseName(m) }));
  const modelNorm = normaliseName(modelName);
  const leftovers: TextureSet[] = [];
  for (const [stem, set] of byStem) {
    const exact = stem ? normMats.filter((m) => m.n === stem) : [];
    const loose = stem && !exact.length ? normMats.filter((m) => m.n && (m.n.includes(stem) || stem.includes(m.n))) : [];
    let hits = exact.length ? exact : loose;
    // Last resort: most shared distinctive words ("crane_maritime_blue" ↔ "WeatheredSteel_MaritimeBlue"), if one material wins outright.
    if (!hits.length && stem) {
      const words = new Set(stemTokens.get(stem) ?? []);
      const scored = normMats.map((m) => ({ m, score: nameTokens(m.name).filter((t) => words.has(t)).length })).sort((a, b) => b.score - a.score);
      if (scored.length && scored[0].score > 0 && (scored.length === 1 || scored[1].score < scored[0].score)) hits = [scored[0].m];
    }
    if (hits.length && stem !== modelNorm) for (const m of hits) sets[m.name] = { ...sets[m.name], ...set };
    else leftovers.push(set);
  }
  if (leftovers.length === 1) sets['*'] = leftovers[0];
  else if (leftovers.length > 1 && materialNames.length === 1 && !sets[materialNames[0]]) sets[materialNames[0]] = Object.assign({}, ...leftovers);
  return { sets, directXNormals, unmatched };
};

/**
 * Candidate URLs to probe for a material's textures on a static server when
 * there is no manifest: `<dir>/<prefix>_<Suffix>.<ext>` for each prefix.
 */
export const probeCandidates = (dir: string, prefixes: readonly string[], extensions: readonly string[] = ['png', 'jpg']): { slot: PbrSlot; url: string }[] => {
  const base = dir && !dir.endsWith('/') ? `${dir}/` : dir;
  const out: { slot: PbrSlot; url: string }[] = [];
  const seen = new Set<string>();
  for (const prefix of prefixes) {
    if (!prefix) continue;
    for (const slot of PBR_SLOTS)
      for (const suffix of PROBE_SUFFIXES[slot])
        for (const ext of extensions) {
          const url = `${base}${prefix}_${suffix}.${ext}`;
          if (seen.has(url)) continue;
          seen.add(url);
          out.push({ slot, url });
        }
  }
  return out;
};

/**
 * When a set has several sources for the same channel, prefer packed maps
 * and drop the redundant separate ones, so a material never samples two
 * textures for one value.
 */
export const normaliseSet = (set: TextureSet): TextureSet => {
  const out = { ...set };
  if (out.orm) {
    delete out.metallicRoughness;
    delete out.roughness;
    delete out.metallic;
    delete out.ao;
  } else if (out.metallicRoughness) {
    delete out.roughness;
    delete out.metallic;
  }
  return out;
};
