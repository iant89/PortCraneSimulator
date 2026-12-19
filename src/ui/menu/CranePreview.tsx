import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { factoryConfig } from '../../gameplay/career/CraneCatalogue';
import type { CraneConfig } from '../../gameplay/crane/CraneConfig';

/** A small real-time crane model for the Controls settings page. */
export function CranePreview({ craneId }: { craneId?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const config = useMemo<CraneConfig>(() => factoryConfig(craneId ?? 'sts-super-post-panamax'), [craneId]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: element, antialias: true, alpha: true });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#101922');
    scene.fog = new THREE.Fog('#101922', 65, 150);
    const camera = new THREE.PerspectiveCamera(36, 2, 0.1, 250);
    camera.position.set(48, 34, 55);
    camera.lookAt(8, 17, 0);
    scene.add(new THREE.HemisphereLight('#d9edff', '#263038', 2.2));
    const sun = new THREE.DirectionalLight('#fff0d2', 3);
    sun.position.set(-20, 45, 25);
    scene.add(sun);

    const materials = new Map<string, THREE.MeshStandardMaterial>();
    const material = (color: string) => {
      if (!materials.has(color)) materials.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.25 }));
      return materials.get(color)!;
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: string, parent: THREE.Object3D = scene) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material(color));
      mesh.position.set(x, y, z);
      parent.add(mesh);
      return mesh;
    };
    const appearance = config.appearance;
    const steel = appearance?.paint ?? '#d9dee0';
    const dark = appearance?.trolley ?? '#34434d';
    const accent = appearance?.accent ?? '#e6a23c';
    // Rail, portal legs and cross members.
    box(100, 0.7, 3, 8, 0, -11, '#3c454b');
    box(100, 0.7, 3, 8, 0, 11, '#3c454b');
    for (const x of [-10, 12]) for (const z of [-11, 11]) {
      box(2.2, 27, 2.2, x, 13.5, z, steel);
      box(3.4, 1.2, 3.4, x, 0.8, z, dark);
    }
    box(25, 2.2, 2.2, 1, 26, -11, steel);
    box(25, 2.2, 2.2, 1, 26, 11, steel);
    box(2.2, 2.2, 24, -10, 26, 0, steel);
    box(2.2, 2.2, 24, 12, 26, 0, steel);
    // Boom and trolley/cab assembly.
    box(67, 2.4, 3.2, 15, 29, 0, steel);
    box(67, 0.6, 0.6, 15, 31.2, -1.4, accent);
    box(67, 0.6, 0.6, 15, 31.2, 1.4, accent);
    box(6, 3, 5, 12, 30.5, 0, dark);
    box(5, 4, 5, 12, 26.5, 4, '#b9d5df');
    box(0.4, 12, 0.4, 12, 18, 0, dark);
    box(12.2, 0.8, 2.5, 12, 11.5, 0, accent);
    // A few container stacks make the scale readable.
    for (let i = 0; i < 5; i++) box(6, 2.6, 2.5, 28 + (i % 2) * 7, 1.5 + Math.floor(i / 2) * 2.7, -18 + (i % 2) * 4, i % 2 ? '#a64b3c' : '#47758b');

    const resize = () => {
      const width = element.clientWidth || 640;
      const height = element.clientHeight || 260;
      renderer.setSize(width, height, false);
      camera.aspect = width / Math.max(height, 1);
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    let frame = 0;
    const render = () => {
      frame = requestAnimationFrame(render);
      renderer.render(scene, camera);
    };
    render();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) object.geometry.dispose();
      });
      materials.forEach((m) => m.dispose());
      renderer.dispose();
    };
  }, [config]);

  return (
    <div className="crane-preview">
      <canvas ref={canvas} aria-label={`3D view of the ${config.name} crane`} />
      <div className="crane-preview-label"><span>LIVE CRANE</span><b>Gen {config.generation} · {config.name}</b></div>
    </div>
  );
}
