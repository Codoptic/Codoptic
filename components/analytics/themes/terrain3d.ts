import * as THREE from 'three';
import { inkFor, kindHue } from '../palette';
import type { UsageDay } from '@/lib/analytics/types';
import { TERRAIN_COLS, cameraZ, cellOfDay, firstActiveScroll, restScroll, smooth, terrainMonthMarks, type TerrainLayout } from './terrainLayout';

/**
 * The three.js half of Synthwave Terrain. Only the terrain theme imports this file (by a dynamic import), so the other six themes never
 * download three.js. Throws when WebGL is missing; the caller then draws the 2D fallback.
 *
 * The land is one mesh: a dark surface with a bright wireframe drawn over the same vertices. Heights are the days, smooth between the
 * centres of the cells. A low camera flies forward through the weeks, turns, and flies back over the same year, so it never ends.
 */

export interface TerrainHandle {
  /** Matches the canvas to its container. */
  resize(): void;
  /** Index into `report.days` under a pointer, or null. */
  pick(x: number, y: number): number | null;
  /** Puts the marker post and its label on a day, or takes them away with null. */
  setPicked(dayIndex: number | null, label: string): void;
  dispose(): void;
}

export interface TerrainOptions {
  layout: TerrainLayout;
  days: UsageDay[];
  dark: boolean;
  reduced: boolean;
  phone: boolean;
  /** Called when the GPU drops the context; the caller switches to the 2D fallback. */
  onLost: () => void;
}

/** Height of a full day in world units. The camera sits at about 1.8, so the busiest ridges rise above the eye. */
const RIDGE = 4.4;
/** Seconds for one out-and-back of the flight, and the seconds the entrance takes to raise the land. */
const FLIGHT_PERIOD = 70;
const RISE_MS = 4200;
const EYE = 1.8;
/** Height of the still picture's camera, high enough to see the whole year's ridges. */
const REST_EYE = 7.5;

function sampleLevel(layout: TerrainLayout, u: number, v: number): number {
  const fu = u - 0.5;
  const fv = v - 0.5;
  const c0 = Math.floor(fu);
  const r0 = Math.floor(fv);
  const tu = smooth(fu - c0);
  const tv = smooth(fv - r0);
  const at = (c: number, r: number) => {
    const cc = Math.min(TERRAIN_COLS - 1, Math.max(0, c));
    const rr = Math.min(layout.rows - 1, Math.max(0, r));
    return layout.level[rr * TERRAIN_COLS + cc] ?? 0;
  };
  const top = at(c0, r0) * (1 - tu) + at(c0 + 1, r0) * tu;
  const bottom = at(c0, r0 + 1) * (1 - tu) + at(c0 + 1, r0 + 1) * tu;
  return top * (1 - tv) + bottom * tv;
}

/** How far the flat land goes on beside the days, and before and after them, in cells. */
const SIDE = 60;
const BEYOND = 60;

/** Grid lines across one direction: fine over the days, one a cell outside them, and wide apart far out. */
function groundLine(cells: number, sub: number, past: number): number[] {
  const out: number[] = [];
  for (let at = 1; at <= past; at += at < 14 ? 1 : 4) out.push(at);
  return [...out.map((at) => -at).reverse(), ...Array.from({ length: cells * sub + 1 }, (_, i) => i / sub), ...out.map((at) => cells + at)];
}

/** The height of the land: the days' ridges, and slopes that run out to flat ground around them. */
function landLevel(layout: TerrainLayout, u: number, v: number): number {
  const past = Math.max(0, -u, u - TERRAIN_COLS) + Math.max(0, -v, v - layout.rows);
  const inside = sampleLevel(layout, Math.min(TERRAIN_COLS, Math.max(0, u)), Math.min(layout.rows, Math.max(0, v)));
  return past >= 2 ? 0 : inside * smooth(1 - past / 2);
}

function canvasTexture(width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) paint(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function mountTerrain(container: HTMLElement, options: TerrainOptions): TerrainHandle {
  const { layout, days, dark, reduced, phone, onLost } = options;
  const ink = inkFor(dark);
  const canvas = document.createElement('canvas');
  canvas.className = 'absolute inset-0 h-full w-full';
  canvas.setAttribute('aria-hidden', 'true');
  container.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, phone ? 1.5 : 2));
  const onContextLost = (event: Event) => {
    event.preventDefault();
    onLost();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);

  // Palette: the sky, the haze at the horizon, the ground and the sun, dark or at sunrise.
  const horizonHex = dark ? '#3a1452' : '#ffd6c4';
  const skyTop = dark ? '#05020e' : '#f6d9e8';
  const skyMid = dark ? '#1a0a33' : '#ffe7d6';

  const scene = new THREE.Scene();
  scene.background = canvasTexture(4, 256, (ctx) => {
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, skyTop);
    g.addColorStop(0.62, skyMid);
    g.addColorStop(1, horizonHex);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 4, 256);
  });
  // Light fog: at 0.075 the busy weeks, tens of rows ahead of an empty start, washed into the horizon and the ridges could not be read.
  scene.fog = new THREE.FogExp2(new THREE.Color(horizonHex), dark ? 0.028 : 0.024);

  // The land: vertices on a grid of cells, each cell split into SUB by SUB quads.
  const SUB = phone ? 3 : 4;
  const cols = TERRAIN_COLS;
  const rows = layout.rows;
  // Flat land runs on past the days on every side, so the ground has no edge. It carries no ridge: only a day may rise.
  const us = groundLine(cols, SUB, SIDE);
  const vs = groundLine(rows, SUB, BEYOND);
  const nx = us.length;
  const nz = vs.length;
  const vertexCount = nx * nz;
  const positions = new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3);
  const surfaceColours = new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3);
  const lineColours = new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3);
  const surfaceIndex: number[] = [];
  const lineIndex: number[] = [];
  const at = (ix: number, iz: number) => iz * nx + ix;
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      if (ix < nx - 1) lineIndex.push(at(ix, iz), at(ix + 1, iz));
      if (iz < nz - 1) lineIndex.push(at(ix, iz), at(ix, iz + 1));
      if (ix < nx - 1 && iz < nz - 1) {
        const a = at(ix, iz);
        const b = at(ix + 1, iz);
        const c = at(ix, iz + 1);
        const d = at(ix + 1, iz + 1);
        surfaceIndex.push(a, c, b, b, c, d);
      }
    }
  }

  // Colour by height and by the kind of the day: dark ground with a glow up the ridges; pale ground and pink lines at sunrise.
  const low = new THREE.Color(dark ? '#07030f' : '#e3c2d6');
  const white = new THREE.Color('#ffffff');
  const deepInk = new THREE.Color('#2a0c2e');
  const hue = new THREE.Color();
  const tint = new THREE.Color();
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const u = us[ix]!;
      const v = vs[iz]!;
      const level = landLevel(layout, u, v);
      const cc = Math.min(cols - 1, Math.max(0, Math.floor(u)));
      const rr = Math.min(rows - 1, Math.max(0, Math.floor(v)));
      const outside = u < 0 || u > cols || v < 0 || v > rows;
      hue.set(outside ? (dark ? '#5b2a86' : '#c98bb4') : kindHue(layout.kind[rr * cols + cc] ?? 'other', dark));
      const t = smooth(level);
      // Surface: a used day is painted in its kind's colour, strong enough to read against the ground in both modes; the flat land
      // stays close to its own colour.
      const lift = smooth(Math.min(1, level * 2.2));
      tint.copy(low).lerp(hue, dark ? 0.05 + 0.8 * lift : 0.1 + 0.85 * lift);
      surfaceColours.setXYZ(at(ix, iz), tint.r, tint.g, tint.b);
      // Wireframe: the kind's colour, brighter on the high ridges.
      tint.copy(hue).lerp(dark ? white : deepInk, dark ? 0.1 + 0.4 * t : 0.18 + 0.2 * t);
      lineColours.setXYZ(at(ix, iz), tint.r, tint.g, tint.b);
    }
  }
  const surfaceGeometry = new THREE.BufferGeometry();
  surfaceGeometry.setIndex(surfaceIndex);
  surfaceGeometry.setAttribute('position', positions);
  surfaceGeometry.setAttribute('color', surfaceColours);
  const lineGeometry = new THREE.BufferGeometry();
  lineGeometry.setIndex(lineIndex);
  lineGeometry.setAttribute('position', positions);
  lineGeometry.setAttribute('color', lineColours);

  const surfaceMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: true });
  const lineMaterial = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: dark ? 0.95 : 0.9,
    blending: dark ? THREE.AdditiveBlending : THREE.NormalBlending,
    depthWrite: false,
    fog: true,
  });
  const surface = new THREE.Mesh(surfaceGeometry, surfaceMaterial);
  const wire = new THREE.LineSegments(lineGeometry, lineMaterial);
  scene.add(surface, wire);

  // Writes heights for the land: the entrance raises it from flat.
  const writeHeights = (grow: number) => {
    const arr = positions.array as Float32Array;
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const u = us[ix]!;
        const v = vs[iz]!;
        const k = at(ix, iz) * 3;
        arr[k] = u - cols / 2;
        arr[k + 1] = RIDGE * Math.pow(landLevel(layout, u, v), 1.05) * grow;
        arr[k + 2] = -v;
      }
    }
    positions.needsUpdate = true;
    surfaceGeometry.computeBoundingSphere();
  };

  // The sun: a striped disc on the horizon with a glow, far ahead in the flight's path.
  const sunZ = -(rows + 70);
  const sunTexture = canvasTexture(512, 512, (ctx) => {
    const g = ctx.createLinearGradient(0, 0, 0, 512);
    g.addColorStop(0, dark ? '#fff3c2' : '#ffe7a3');
    g.addColorStop(0.5, dark ? '#ffb36b' : '#ffb07a');
    g.addColorStop(1, dark ? '#ff4f9a' : '#ff6f91');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(256, 256, 250, 0, Math.PI * 2);
    ctx.fill();
    // Stripes cut from the lower half, thinner towards the bottom.
    ctx.globalCompositeOperation = 'destination-out';
    let y = 300;
    let gap = 8;
    while (y < 512) {
      ctx.fillRect(0, y, 512, gap);
      y += gap + 14;
      gap = Math.max(2, gap - 0.7);
    }
    ctx.globalCompositeOperation = 'source-over';
  });
  const sun = new THREE.Mesh(new THREE.PlaneGeometry(44, 44), new THREE.MeshBasicMaterial({ map: sunTexture, transparent: true, fog: false, depthWrite: false }));
  sun.position.set(0, 9.5, sunZ);
  const glowTexture = canvasTexture(256, 256, (ctx) => {
    const g = ctx.createRadialGradient(128, 128, 20, 128, 128, 128);
    g.addColorStop(0, dark ? 'rgba(255,150,120,0.55)' : 'rgba(255,160,110,0.4)');
    g.addColorStop(1, dark ? 'rgba(255,150,120,0)' : 'rgba(255,160,110,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
  });
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(130, 130), new THREE.MeshBasicMaterial({ map: glowTexture, transparent: true, fog: false, depthWrite: false, blending: dark ? THREE.AdditiveBlending : THREE.NormalBlending }));
  glow.position.set(0, 9.5, sunZ + 0.5);
  scene.add(sun, glow);

  // Stars in the dark: a dome of points beyond the haze (dark only).
  let stars: THREE.Points | null = null;
  if (dark) {
    const count = phone ? 220 : 380;
    const pts = new Float32Array(count * 3);
    let seed = 17;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < count; i++) {
      const theta = rand() * Math.PI * 2;
      const elevation = Math.pow(rand(), 0.6) * 0.9 + 0.05;
      const r = 300;
      pts[i * 3] = Math.cos(theta) * Math.cos(elevation) * r;
      pts[i * 3 + 1] = Math.sin(elevation) * r;
      pts[i * 3 + 2] = Math.sin(theta) * Math.cos(elevation) * r;
    }
    const starGeometry = new THREE.BufferGeometry();
    starGeometry.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    stars = new THREE.Points(starGeometry, new THREE.PointsMaterial({ color: '#ffffff', size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.85, depthWrite: false, fog: false }));
    scene.add(stars);
  }

  // Marker post for the picked day: a thin post, a bead on top and a label.
  const post = new THREE.Group();
  const postMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1, 6), new THREE.MeshBasicMaterial({ color: ink.accent, fog: false }));
  const bead = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffffff', fog: false }));
  post.add(postMesh);
  post.visible = false;
  scene.add(post, bead);
  bead.visible = false;
  const label = document.createElement('div');
  label.setAttribute('role', 'status');
  label.className = 'pointer-events-none absolute left-0 top-0 whitespace-nowrap rounded-md border px-2 py-1 text-[13px]';
  label.style.display = 'none';
  label.style.background = ink.panel;
  label.style.borderColor = ink.rule;
  label.style.color = ink.text;
  container.appendChild(label);
  let pickedCell: { x: number; z: number; top: number } | null = null;
  let pickedText = '';
  const monthMarks = terrainMonthMarks(days, layout).map((mark) => {
    const el = document.createElement('div');
    el.className = 'pointer-events-none absolute left-0 top-0 text-[13px] font-semibold';
    el.style.color = '#f1f4ff';
    el.style.display = 'none';
    el.textContent = mark.label;
    container.appendChild(el);
    return { ...mark, el };
  });

  const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 800);
  const flightStart = firstActiveScroll(layout);
  const flightLength = Math.max(0, rows - 4 - flightStart);
  const flightZ = (t: number) => cameraZ(flightStart + (flightLength * (1 - Math.cos((2 * Math.PI * t) / FLIGHT_PERIOD))) / 2);
  let grow = reduced ? 1 : 0;
  writeHeights(grow);

  let raf: number | null = null;
  let visible = true;
  const start = performance.now();
  const placePost = () => {
    if (!pickedCell) {
      post.visible = false;
      bead.visible = false;
      label.style.display = 'none';
      return;
    }
    post.visible = true;
    bead.visible = true;
    const height = Math.max(0.05, pickedCell.top + 1.2);
    post.position.set(pickedCell.x, 0, pickedCell.z);
    post.scale.set(1, height, 1);
    bead.position.set(pickedCell.x, height, pickedCell.z);
    const top = new THREE.Vector3(pickedCell.x, pickedCell.top + 1.3, pickedCell.z).project(camera);
    const rect = container.getBoundingClientRect();
    if (top.z > 1 || rect.width <= 0) {
      label.style.display = 'none';
      return;
    }
    label.style.display = 'block';
    label.textContent = pickedText;
    const sx = ((top.x + 1) / 2) * rect.width;
    const sy = ((1 - top.y) / 2) * rect.height;
    label.style.transform = `translate(${Math.min(rect.width - label.offsetWidth - 6, Math.max(6, sx - label.offsetWidth / 2))}px, ${Math.max(6, sy - label.offsetHeight - 8)}px)`;
  };
  const placeMonths = () => {
    const rect = container.getBoundingClientRect();
    let lastY = Infinity;
    for (const mark of monthMarks) {
      const at = new THREE.Vector3(-cols / 2 - 0.35, 0.35, -(mark.row + 0.5)).project(camera);
      if (at.z > 1 || rect.width <= 0) {
        mark.el.style.display = 'none';
        continue;
      }
      const sx = ((at.x + 1) / 2) * rect.width;
      const sy = ((1 - at.y) / 2) * rect.height;
      if (sy < 8 || sy > rect.height - 8 || lastY - sy < 16) {
        mark.el.style.display = 'none';
        continue;
      }
      mark.el.style.display = 'block';
      mark.el.style.transform = `translate(${Math.max(6, sx - mark.el.offsetWidth - 4)}px, ${sy - 8}px)`;
      lastY = sy;
    }
  };

  const render = (now: number) => {
    raf = null;
    const elapsed = now - start;
    if (!reduced) {
      grow = smooth(Math.min(1, elapsed / RISE_MS));
      writeHeights(grow);
    }
    const t = reduced ? FLIGHT_PERIOD / 4 : elapsed / 1000;
    // Still (reduced motion): a high look down the whole year, so every used day shows at once. Moving: the low flight.
    const z = reduced ? cameraZ(restScroll(layout)) : flightZ(t);
    const x = reduced ? 0 : 0.9 * Math.sin(t * 0.23);
    const eye = reduced ? REST_EYE : EYE + (1 - grow) * 5.2;
    camera.position.set(x, eye + (reduced ? 0 : 0.12 * Math.sin(t * 0.6)), z);
    camera.lookAt(x * 0.5, reduced ? 0 : 1.0, z - (reduced ? 22 : 10));
    renderer.render(scene, camera);
    placePost();
    placeMonths();
    if (!reduced && visible && !document.hidden) raf = requestAnimationFrame(render);
  };
  const kick = () => {
    if (raf === null && visible && !document.hidden && !reduced) raf = requestAnimationFrame(render);
  };
  const onVisibility = () => {
    if (document.hidden && raf !== null) {
      cancelAnimationFrame(raf);
      raf = null;
    } else kick();
  };
  document.addEventListener('visibilitychange', onVisibility);
  // Off screen the flight pauses: nothing is drawn until the stage comes back into view.
  const observer = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    visible = entry.isIntersecting;
    if (visible) kick();
    else if (raf !== null) {
      cancelAnimationFrame(raf);
      raf = null;
    }
  }) : null;
  observer?.observe(container);

  const resize = () => {
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    renderer.setSize(rect.width, rect.height, false);
    camera.aspect = rect.width / rect.height;
    camera.updateProjectionMatrix();
    if (reduced) renderer.render(scene, camera);
  };
  resize();
  if (reduced) {
    render(start + RISE_MS);
  } else kick();

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  return {
    resize,
    pick(x, y) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return null;
      ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObject(surface)[0];
      // The flat land around the days is no day.
      if (!hit || Math.abs(hit.point.x) > cols / 2 || hit.point.z > 0 || -hit.point.z > rows) return null;
      const col = Math.min(cols - 1, Math.max(0, Math.floor(hit.point.x + cols / 2)));
      const row = Math.min(rows - 1, Math.max(0, Math.floor(-hit.point.z)));
      const day = layout.dayAt[row * cols + col] ?? -1;
      return day >= 0 ? day : null;
    },
    setPicked(dayIndex, text) {
      if (dayIndex === null) {
        pickedCell = null;
        pickedText = '';
      } else {
        const k = cellOfDay(layout, dayIndex);
        if (k < 0) {
          pickedCell = null;
        } else {
          const col = k % cols;
          const row = Math.floor(k / cols);
          const x = col + 0.5 - cols / 2;
          const z = -(row + 0.5);
          pickedCell = { x, z, top: RIDGE * Math.pow(layout.level[k] ?? 0, 1.05) * grow };
          pickedText = text;
        }
      }
      if (!raf) placePost();
    },
    dispose() {
      if (raf !== null) cancelAnimationFrame(raf);
      raf = null;
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      surfaceGeometry.dispose();
      lineGeometry.dispose();
      surfaceMaterial.dispose();
      lineMaterial.dispose();
      sunTexture.dispose();
      glowTexture.dispose();
      (scene.background as THREE.Texture | null)?.dispose();
      sun.geometry.dispose();
      (sun.material as THREE.Material).dispose();
      glow.geometry.dispose();
      (glow.material as THREE.Material).dispose();
      postMesh.geometry.dispose();
      (postMesh.material as THREE.Material).dispose();
      bead.geometry.dispose();
      (bead.material as THREE.Material).dispose();
      if (stars) {
        stars.geometry.dispose();
        (stars.material as THREE.Material).dispose();
      }
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      label.remove();
      for (const mark of monthMarks) mark.el.remove();
    },
  };
}
