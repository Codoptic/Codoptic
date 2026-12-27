import * as THREE from 'three';
import type { GridLayout } from '../grid';

/**
 * The three.js half of Synthwave Terrain. Only the terrain theme imports this file (by a dynamic import), so the other six themes
 * never download three.js. Throws when WebGL is missing; the caller then draws the 2D fallback.
 */

export interface TerrainHandle {
  /** Matches the canvas to its container. */
  resize(): void;
  /** Index into `report.days` under a pointer, or null. */
  pick(x: number, y: number): number | null;
  dispose(): void;
}

export interface TerrainOptions {
  layout: GridLayout;
  dark: boolean;
  reduced: boolean;
  phone: boolean;
  /** Called when the GPU drops the context; the caller switches to the 2D fallback. */
  onLost: () => void;
}

export function mountTerrain(container: HTMLElement, options: TerrainOptions): TerrainHandle {
  const { layout, dark, reduced, phone, onLost } = options;
  const canvas = document.createElement('canvas');
  canvas.className = 'absolute inset-0 h-full w-full';
  canvas.setAttribute('aria-hidden', 'true');
  container.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !phone, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, phone ? 1.5 : 2));
  const onContextLost = (event: Event) => {
    event.preventDefault();
    onLost();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);

  const cols = Math.max(2, layout.cols);
  const rows = 7;
  // A ridge for each cell; empty cells stay flat. Vertices sit on a grid one more than the cells, so each cell is a quad.
  const heights = new Float32Array(cols * rows);
  for (const c of layout.cells) heights[c.col * rows + c.row] = c.level;
  const vertexCount = (cols + 1) * (rows + 1);
  const positions = new Float32Array(vertexCount * 3);
  const colours = new Float32Array(vertexCount * 3);
  const indices: number[] = [];
  const height = (ix: number, iy: number) => heights[Math.min(cols - 1, ix) * rows + Math.min(rows - 1, iy)] ?? 0;
  for (let iy = 0; iy <= rows; iy++) {
    for (let ix = 0; ix <= cols; ix++) {
      const v = iy * (cols + 1) + ix;
      positions[v * 3] = ix - cols / 2;
      positions[v * 3 + 2] = iy - rows / 2;
    }
  }
  for (let iy = 0; iy < rows; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const a = iy * (cols + 1) + ix;
      const b = a + 1;
      const c = a + cols + 1;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  const low = new THREE.Color(dark ? '#2b1d5c' : '#c9cff5');
  const high = new THREE.Color(dark ? '#ff7fb0' : '#b0246b');
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, wireframe: !dark, transparent: true, opacity: dark ? 0.92 : 0.8 });
  const mesh = new THREE.Mesh(geometry, material);
  const scene = new THREE.Scene();
  scene.add(mesh);
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);

  const maxHeight = Math.min(5, cols * 0.08);
  const c = new THREE.Color();
  const apply = (grow: number) => {
    for (let iy = 0; iy <= rows; iy++) {
      for (let ix = 0; ix <= cols; ix++) {
        const v = iy * (cols + 1) + ix;
        const h = height(ix, iy) * grow * maxHeight;
        positions[v * 3 + 1] = h;
        c.copy(low).lerp(high, height(ix, iy));
        colours[v * 3] = c.r;
        colours[v * 3 + 1] = c.g;
        colours[v * 3 + 2] = c.b;
      }
    }
    geometry.attributes['position']!.needsUpdate = true;
    geometry.attributes['color']!.needsUpdate = true;
  };

  let angle = 0.6;
  // Changing the size of the container is picked up by the caller through `resize`.
  const resize = () => {
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    renderer.setSize(rect.width, rect.height, false);
    camera.aspect = rect.width / rect.height;
    camera.updateProjectionMatrix();
  };
  resize();

  // Reduced motion draws the finished terrain from a fixed camera, once. Otherwise the terrain rises over 4 s, then the camera orbits.
  let raf: number | null = null;
  const start = performance.now();
  const render = () => {
    raf = null;
    const elapsed = performance.now() - start;
    apply(reduced ? 1 : Math.min(1, elapsed / 4000));
    angle += reduced ? 0 : 0.002;
    const radius = cols * 0.9;
    camera.position.set(Math.sin(angle) * radius, maxHeight * 2.2 + 4, Math.cos(angle) * radius + rows * 0.6);
    camera.lookAt(0, maxHeight * 0.2, 0);
    renderer.render(scene, camera);
    if (!reduced && !document.hidden) raf = requestAnimationFrame(render);
  };
  const kick = () => {
    if (raf === null && !document.hidden) raf = requestAnimationFrame(render);
  };
  kick();
  const onVisibility = () => {
    if (document.hidden && raf !== null) {
      cancelAnimationFrame(raf);
      raf = null;
    } else kick();
  };
  document.addEventListener('visibilitychange', onVisibility);
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  return {
    resize,
    pick(x, y) {
      const rect = canvas.getBoundingClientRect();
      ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObject(mesh)[0];
      if (!hit) return null;
      const col = Math.floor(hit.point.x + cols / 2);
      const row = Math.floor(hit.point.z + rows / 2);
      const cell = layout.cells.find((c) => c.col === col && c.row === row);
      return cell ? cell.index : null;
    },
    dispose() {
      if (raf !== null) cancelAnimationFrame(raf);
      raf = null;
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
