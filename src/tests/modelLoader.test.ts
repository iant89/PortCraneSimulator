import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import {
  classifyTextureFile,
  manifestUrlFor,
  matchTexturesToMaterials,
  normaliseSet,
  parseManifest,
  probeCandidates,
  resolveRelative,
  setForMaterial,
} from '../engine/assets/pbrTextures';
import { ModelLoader, applyTextureSet, type TextureLoadFn } from '../engine/assets/ModelLoader';
import { boxMesh, buildGlb } from './glbFixture';

describe('PBR texture names', () => {
  it.each([
    ['T_Hull_BaseColor.png', 'baseColor', 'hull'],
    ['hull_basecolor.jpg', 'baseColor', 'hull'],
    ['HullAlbedo.png', 'baseColor', 'hull'],
    ['Hull_Base_Color.png', 'baseColor', 'hull'],
    ['hull_diff_4k.jpg', 'baseColor', 'hull'],
    ['Hull_Normal.png', 'normal', 'hull'],
    ['Hull_N.png', 'normal', 'hull'],
    ['hull_nor_gl_2k.png', 'normal', 'hull'],
    ['Hull_OcclusionRoughnessMetallic.png', 'orm', 'hull'],
    ['hull_arm_4k.jpg', 'orm', 'hull'],
    ['Hull_ORM.png', 'orm', 'hull'],
    ['Hull_MetallicRoughness.png', 'metallicRoughness', 'hull'],
    ['Hull_Roughness.png', 'roughness', 'hull'],
    ['Hull_Metalness.png', 'metallic', 'hull'],
    ['Hull_Ambient_Occlusion.png', 'ao', 'hull'],
    ['Hull_AO.png', 'ao', 'hull'],
    ['Hull_Emissive.png', 'emissive', 'hull'],
    ['Hull_Opacity.png', 'opacity', 'hull'],
    ['Hull_Height.png', 'height', 'hull'],
    ['textures/Normal.png', 'normal', ''],
  ])('%s → %s', (file, slot, stem) => {
    expect(classifyTextureFile(file)).toMatchObject({ slot, stem });
  });

  it('ignores non-images and names with no slot', () => {
    expect(classifyTextureFile('hull.glb')).toBeNull();
    expect(classifyTextureFile('Iron.png')).toBeNull();
    expect(classifyTextureFile('N.png')).toBeNull();
  });

  it('flags DirectX normal maps', () => {
    expect(classifyTextureFile('Hull_Normal_DX.png')).toMatchObject({ slot: 'normal', directX: true });
    expect(classifyTextureFile('Hull_NormalDirectX.png')?.directX).toBe(true);
    expect(classifyTextureFile('Hull_Normal.png')?.directX).toBeUndefined();
  });

  it('resolves relative paths and manifest names', () => {
    expect(resolveRelative('models/crane.glb', 'tex/a.png')).toBe('models/tex/a.png');
    expect(resolveRelative('models/sub/crane.pbr.json', '../tex/a.png')).toBe('models/tex/a.png');
    expect(resolveRelative('models/crane.glb', '/abs/a.png')).toBe('/abs/a.png');
    expect(resolveRelative('models/crane.glb', 'blob:http://x/1')).toBe('blob:http://x/1');
    expect(manifestUrlFor('models/crane.glb?v=2')).toBe('models/crane.pbr.json?v=2');
  });
});

describe('PBR manifests and matching', () => {
  it('parses a manifest relative to its own URL and drops unknown slots', () => {
    const warnings: string[] = [];
    const m = parseManifest(
      { normalConvention: 'directx', materials: { '*': { baseColor: 'tex/a.png', glossiness: 'g.png' }, M_Glass: { opacity: 'o.png' } } },
      'models/ship.pbr.json',
      warnings,
    );
    expect(m.normalConvention).toBe('directx');
    expect(m.materials['*']).toEqual({ baseColor: 'models/tex/a.png' });
    expect(m.materials.M_Glass).toEqual({ opacity: 'models/o.png' });
    expect(warnings[0]).toContain('glossiness');
    expect(() => parseManifest({}, 'x.json')).toThrow();
  });

  it('looks up material sets by exact, normalised, then default name', () => {
    const table = { '*': { baseColor: 'd.png' }, Hull: { baseColor: 'h.png' } };
    expect(setForMaterial(table, 'Hull')?.baseColor).toBe('h.png');
    expect(setForMaterial(table, 'M_Hull')?.baseColor).toBe('h.png');
    expect(setForMaterial(table, 'Deck')?.baseColor).toBe('d.png');
  });

  it('matches texture files to materials by stem', () => {
    const files = ['T_Hull_BaseColor.png', 'T_Hull_Normal.png', 'Deck_BaseColor.png', 'Deck_ORM.png', 'readme.png'].map((name) => ({ name, url: `u/${name}` }));
    const r = matchTexturesToMaterials(files, ['M_Hull', 'Deck_Plates'], 'ship');
    expect(r.sets.M_Hull).toEqual({ baseColor: 'u/T_Hull_BaseColor.png', normal: 'u/T_Hull_Normal.png' });
    expect(r.sets.Deck_Plates).toEqual({ baseColor: 'u/Deck_BaseColor.png', orm: 'u/Deck_ORM.png' });
    expect(r.unmatched).toEqual(['readme.png']);
  });

  it('matches by shared words when names are worded differently', () => {
    const stems = ['crane_maritime_blue', 'gunmetal_steel', 'hazard_yellow', 'catwalk_grating', 'braided_cable'];
    const files = stems.flatMap((s) => [`${s}_albedo.png`, `${s}_metallicRoughness.png`]).map((name) => ({ name, url: name }));
    const mats = ['WeatheredSteel_MaritimeBlue', 'IndustrialSteel_Gunmetal', 'SafetyYellow_HazardStripes', 'GratedSteel_Catwalk', 'BraidedSteel_Cable', 'OperatorCab_TintedGlass'];
    const r = matchTexturesToMaterials(files, mats, 'ship_to_shore_crane');
    expect(r.sets.WeatheredSteel_MaritimeBlue?.baseColor).toBe('crane_maritime_blue_albedo.png');
    expect(r.sets.IndustrialSteel_Gunmetal?.metallicRoughness).toBe('gunmetal_steel_metallicRoughness.png');
    expect(r.sets.SafetyYellow_HazardStripes?.baseColor).toBe('hazard_yellow_albedo.png');
    expect(r.sets.GratedSteel_Catwalk?.baseColor).toBe('catwalk_grating_albedo.png');
    expect(r.sets.BraidedSteel_Cable?.baseColor).toBe('braided_cable_albedo.png');
    expect(r.sets.OperatorCab_TintedGlass).toBeUndefined();
    expect(r.sets['*']).toBeUndefined();
  });

  it('a lone unmatched set becomes the default for every material', () => {
    const files = ['container_BaseColor.png', 'container_Normal.png'].map((name) => ({ name, url: name }));
    const r = matchTexturesToMaterials(files, ['Material.001', 'Material.002'], 'container');
    expect(r.sets['*']).toEqual({ baseColor: 'container_BaseColor.png', normal: 'container_Normal.png' });
  });

  it('packed maps replace the separate channels they cover', () => {
    expect(normaliseSet({ orm: 'a', roughness: 'b', ao: 'c', baseColor: 'd' })).toEqual({ orm: 'a', baseColor: 'd' });
    expect(normaliseSet({ metallicRoughness: 'a', roughness: 'b', ao: 'c' })).toEqual({ metallicRoughness: 'a', ao: 'c' });
  });

  it('builds probe candidates once each', () => {
    const c = probeCandidates('models', ['Hull', 'Hull'], ['png']);
    expect(c.map((x) => x.url)).toContain('models/Hull_BaseColor.png');
    expect(c.map((x) => x.url)).toContain('models/Hull_ORM.png');
    expect(new Set(c.map((x) => x.url)).size).toBe(c.length);
  });
});

const fakeTextures = () => {
  const requested: string[] = [];
  const loadTexture: TextureLoadFn = async (url) => {
    requested.push(url);
    if (url.includes('missing')) throw new Error('404');
    const t = new THREE.Texture();
    t.name = url;
    return t;
  };
  return { requested, loadTexture };
};

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const glb = () => {
  const bytes = buildGlb([
    boxMesh('Body', { name: 'M_Body', roughness: 0.6 }, [2, 1, 1]),
    boxMesh('Sign', { name: 'Sign', unlit: true, baseColor: [1, 0, 0, 1] }, [0.5, 0.5, 0.05]),
  ]);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
};

const mats = (model: { materials: Map<string, THREE.MeshStandardMaterial[]> }, name: string) => model.materials.get(name)![0];

describe('ModelLoader', () => {
  it('parses a GLB and converts unlit materials to PBR', async () => {
    const loader = new ModelLoader({ fetch: async () => new Response('', { status: 404 }), ...fakeTextures() });
    const model = await loader.parse(glb(), 'models/kiosk.glb');
    expect([...model.materials.keys()].sort()).toEqual(['M_Body', 'Sign']);
    expect(mats(model, 'Sign')).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(mats(model, 'Sign').color.r).toBeCloseTo(1);
    expect(model.bounds.max.x).toBeCloseTo(1);
    expect(model.warnings).toEqual([]);
    const copy = model.instantiate();
    expect(copy).not.toBe(model.scene);
    let meshes = 0;
    copy.traverse((o) => (meshes += (o as THREE.Mesh).isMesh ? 1 : 0));
    expect(meshes).toBe(2);
  });

  it('applies explicit texture sets with glTF colour space and UV conventions', async () => {
    const tex = fakeTextures();
    const loader = new ModelLoader({ fetch: async () => new Response('', { status: 404 }), loadTexture: tex.loadTexture });
    const model = await loader.parse(glb(), 'kiosk.glb', {
      textures: { M_Body: { baseColor: 'b.png', normal: 'n.png', orm: 'orm.png', emissive: 'e.png' } },
    });
    const m = mats(model, 'M_Body');
    expect(m.map?.name).toBe('b.png');
    expect(m.map?.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(m.map?.flipY).toBe(false);
    expect(m.normalMap?.colorSpace).toBe(THREE.NoColorSpace);
    // One packed texture drives occlusion, roughness and metalness.
    expect(m.aoMap).toBe(m.roughnessMap);
    expect(m.roughnessMap).toBe(m.metalnessMap);
    expect(m.roughness).toBe(1);
    expect(m.emissive.getHex()).toBe(0xffffff);
    expect(mats(model, 'Sign').map).toBeNull();
    expect(model.report.find((r) => r.name === 'M_Body')?.slots).toEqual({ baseColor: 'external', normal: 'external', orm: 'external', emissive: 'external' });
  });

  it('reads the sidecar manifest next to the model', async () => {
    const tex = fakeTextures();
    const seen: string[] = [];
    const loader = new ModelLoader({
      loadTexture: tex.loadTexture,
      fetch: async (input) => {
        seen.push(String(input));
        return jsonResponse({ materials: { '*': { baseColor: 'tex/All_BaseColor.png' }, Sign: { baseColor: 'tex/Sign_BaseColor.png' } } });
      },
    });
    const model = await loader.parse(glb(), 'models/kiosk.glb');
    expect(seen).toEqual(['models/kiosk.pbr.json']);
    expect(mats(model, 'M_Body').map?.name).toBe('models/tex/All_BaseColor.png');
    expect(mats(model, 'Sign').map?.name).toBe('models/tex/Sign_BaseColor.png');
  });

  it('ignores an HTML fallback page where the manifest should be', async () => {
    const loader = new ModelLoader({
      ...fakeTextures(),
      fetch: async () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    });
    const model = await loader.parse(glb(), 'kiosk.glb');
    expect(model.warnings).toEqual([]);
    expect(mats(model, 'M_Body').map).toBeNull();
  });

  it('matches loose texture files and flips DirectX normals', async () => {
    const loader = new ModelLoader({ fetch: async () => new Response('', { status: 404 }), ...fakeTextures() });
    const model = await loader.parse(glb(), 'kiosk.glb', {
      manifest: false,
      textureFiles: [
        { name: 'Body_BaseColor.png', url: 'blob:1' },
        { name: 'Body_Normal_DX.png', url: 'blob:2' },
        { name: 'Body_Roughness.png', url: 'blob:3' },
      ],
    });
    const m = mats(model, 'M_Body');
    expect(m.map?.name).toBe('blob:1');
    expect(m.roughnessMap?.name).toBe('blob:3');
    // The box has no tangents, so glTF already runs the normal map with y = -1; DirectX flips it back.
    expect(m.normalScale.y).toBe(1);
  });

  it('probes the server for conventionally named textures', async () => {
    const present = new Set(['models/kiosk_BaseColor.png', 'models/Body_Normal.png']);
    const tex = fakeTextures();
    const loader = new ModelLoader({
      loadTexture: tex.loadTexture,
      fetch: async (input, init) => {
        const url = String(input);
        if (init?.method === 'HEAD') return new Response(null, { status: present.has(url) ? 200 : 404, headers: { 'content-type': 'image/png' } });
        return new Response('', { status: 404 });
      },
    });
    const model = await loader.parse(glb(), 'models/kiosk.glb', { probe: true });
    expect(mats(model, 'M_Body').map?.name).toBe('models/kiosk_BaseColor.png');
    expect(mats(model, 'M_Body').normalMap?.name).toBe('models/Body_Normal.png');
    expect(mats(model, 'Sign').map?.name).toBe('models/kiosk_BaseColor.png');
  });

  it('reports a texture that fails to load and keeps the rest', async () => {
    const loader = new ModelLoader({ fetch: async () => new Response('', { status: 404 }), ...fakeTextures() });
    const model = await loader.parse(glb(), 'kiosk.glb', { textures: { baseColor: 'missing.png', normal: 'n.png' } });
    expect(mats(model, 'M_Body').map).toBeNull();
    expect(mats(model, 'M_Body').normalMap?.name).toBe('n.png');
    expect(model.warnings.some((w) => w.includes('missing.png'))).toBe(true);
  });

  it('shares one texture per URL across materials and models', async () => {
    const tex = fakeTextures();
    const loader = new ModelLoader({ fetch: async () => new Response('', { status: 404 }), loadTexture: tex.loadTexture });
    const a = await loader.parse(glb(), 'a.glb', { textures: { baseColor: 'shared.png' } });
    const b = await loader.parse(glb(), 'b.glb', { textures: { baseColor: 'shared.png' } });
    expect(tex.requested.filter((u) => u === 'shared.png')).toHaveLength(1);
    expect(mats(a, 'M_Body').map).toBe(mats(b, 'Sign').map);
  });
});

describe('applyTextureSet', () => {
  it('keeps the embedded map sampling when replacing it', () => {
    const m = new THREE.MeshStandardMaterial();
    const embedded = new THREE.Texture();
    embedded.channel = 1;
    embedded.repeat.set(4, 2);
    embedded.wrapS = THREE.MirroredRepeatWrapping;
    m.map = embedded;
    const ext = new THREE.Texture();
    applyTextureSet(m, { baseColor: ext });
    expect(m.map).not.toBe(embedded);
    expect(m.map?.channel).toBe(1);
    expect(m.map?.repeat.x).toBe(4);
    expect(m.map?.wrapS).toBe(THREE.MirroredRepeatWrapping);
  });

  it('can prefer embedded maps and skips height unless asked', () => {
    const m = new THREE.MeshStandardMaterial();
    const embedded = new THREE.Texture();
    m.map = embedded;
    expect(applyTextureSet(m, { baseColor: new THREE.Texture(), height: new THREE.Texture() }, { preferEmbedded: true })).toEqual([]);
    expect(m.map).toBe(embedded);
    expect(applyTextureSet(m, { height: new THREE.Texture() }, { displacementScale: 0.05 })).toEqual(['height']);
    expect(m.displacementScale).toBe(0.05);
  });
});
