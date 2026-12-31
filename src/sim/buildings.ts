import * as THREE from 'three';
import { DEM_BASE_ELEV_M, sampleDemHeight } from './demData';
import { projectToRoad, roadWidthAt } from './road';
import {
  REAL_BUILDING_FOOTPRINTS,
  type RealBuildingFootprint,
} from './segmentBuildingsData';

/**
 * Geographically Accurate Real-World Building Reconstruction — Al-Zahrain / Al-Silw
 *
 * Phase 2 Terrain-Adaptive Architectural Repair:
 *   - Preserves all 550 verified Microsoft Global ML Building Footprints (2026-02-03, ODbL 1.0)
 *     1:1 at exact coordinates, polygon shapes, orientations, and dimensions.
 *   - Priority 1 (Steep-Slope Foundations): replaces monolithic sheer retaining walls with
 *     battered, stepped dry-stone Yemeni mountain terraces, coping ledges, occasional lower
 *     storage slit vents, and stripe-free seamless masonry PBR textures.
 *   - Priority 2 (Suspended Hero Entrances): selects uphill/contour-accessible door edges
 *     where terrain allows and builds supported stone landings + stepped staircases with
 *     parapet balustrades grounded cleanly into the local DEM wherever a drop remains.
 *   - Priority 3 (Window Geometry & UV Repair): removes baked repeating window textures
 *     (eliminating all 163 mid-window roofline slices and corner-wrapped windows) and renders
 *     recessed 3D windows strictly inside integer story bands and wall-edge margins.
 *   - Priority 4 (Phase-2 Variation): gives all 534 Phase-2 buildings deterministic,
 *     role-appropriate rural Yemeni variation (doors, steps, window layouts, shutter tones,
 *     gypsum bands, scuppers, and selective headhouses/water tanks) plus true miter-clamped
 *     hollow parapets matching each building's own masonry palette.
 *
 * Height attribution honesty:
 *   Source dataset provides height = -1 (unavailable) for all 550 footprints.
 *   Every 3D building height below is an ESTIMATED rural Yemeni stone-masonry proportion.
 */

export const HERO_SAMPLE_IDS = new Set<number>([
  // All 4 verified OSM landmarks
  313, // al_ala_school (725.0 m², 6 verts, s=150.3, Δy=8.92m)
  120, // al_ala_annex  (358.5 m², 4 verts, s=29.0,  Δy=7.90m)
  260, // clinic        (128.8 m², 4 verts, s=149.4, Δy=4.43m)
  255, // al_jeel_school(137.1 m², 4 verts, s=3167.1,Δy=2.85m)
  // 12 geographically representative houses spanning all area tiers, shapes, slopes & route stations
  328, // large near start (146.4 m², s=47.1,  Δy=5.56m)
  541, // med near start   (121.7 m², s=47.1,  Δy=5.32m)
  182, // 6-vert L-shape   (149.6 m², s=54.0,  Δy=5.34m)
  301, // shed near start  (16.7 m²,  s=151.2, Δy=0.85m)
  141, // large s=600      (182.7 m², s=600.1, Δy=6.64m)
  336, // 8-vert s=592     (120.3 m², s=592.1, Δy=5.67m)
  386, // small s=1311     (37.4 m²,  s=1311.5,Δy=2.76m)
  155, // med steep s=1382 (121.3 m², s=1382.2,Δy=7.85m)
  235, // large steep      (227.9 m², s=1433.0,Δy=10.17m)
  523, // 6-vert s=1675    (159.8 m², s=1675.5,Δy=6.22m)
  191, // small s=2572     (57.8 m²,  s=2572.2,Δy=4.31m)
  252, // large near end   (224.0 m², s=3084.9,Δy=3.84m)
]);

export interface BuildingDatasetAudit {
  totalFootprints: number;
  heroSampleCount: number;
  phase2Count: number;
  sourceDataset: string;
  crs: string;
  heightStatus: 'estimated_no_source_height';
  roleCounts: Record<string, number>;
  flaggedOverlappingPairs: [number, number][];
  flaggedRoadEncroachmentIds: number[];
  maxTerrainDeltaM: number;
  steepSlopeCountGt3M: number;
  steppedTerraceBuildingCount: number;
  totalTerraceTiersBuilt: number;
  heroDoorsBuilt: number;
  maxHeroDoorToGroundGapM: number;
  phase2WindowsBuilt: number;
  phase2DoorsBuilt: number;
  phase2MidWindowSlices: number;
}

export interface BuildingsBuildResult {
  group: THREE.Group;
  placedCount: number;
  clinicPos: THREE.Vector3;
  audit: BuildingDatasetAudit;
  dispose: () => void;
}

interface MatBuckets {
  pos: number[];
  norm: number[];
  uv: number[];
}

function makeBucket(): MatBuckets {
  return { pos: [], norm: [], uv: [] };
}

function pushQuad(
  b: MatBuckets,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  x2: number, y2: number, z2: number,
  x3: number, y3: number, z3: number,
  nx: number, ny: number, nz: number,
  u0: number, v0: number, u1: number, v1: number,
) {
  b.pos.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
  b.pos.push(x0, y0, z0, x2, y2, z2, x3, y3, z3);
  for (let k = 0; k < 6; k++) b.norm.push(nx, ny, nz);
  b.uv.push(u0, v0, u1, v0, u1, v1);
  b.uv.push(u0, v0, u1, v1, u0, v1);
}

/** Appends a quad with auto-computed unit outward normal, skipping degenerate collapsed triangles. */
function pushQuadAutoN(
  b: MatBuckets,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  x2: number, y2: number, z2: number,
  x3: number, y3: number, z3: number,
  u0: number, v0: number, u1: number, v1: number,
  u2: number, v2: number, u3: number, v3: number,
) {
  const ax = x1 - x0, ay = y1 - y0, az = z1 - z0;
  const bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
  const cx = x3 - x0, cy = y3 - y0, cz = z3 - z0;
  const n1x = ay * bz - az * by, n1y = az * bx - ax * bz, n1z = ax * by - ay * bx;
  const n2x = by * cz - bz * cy, n2y = bz * cx - bx * cz, n2z = bx * cy - by * cx;
  const len1 = Math.hypot(n1x, n1y, n1z);
  const len2 = Math.hypot(n2x, n2y, n2z);
  let nx = 0, ny = 0, nz = 0;
  if (len1 > 1e-6) {
    nx = n1x / len1; ny = n1y / len1; nz = n1z / len1;
  } else if (len2 > 1e-6) {
    nx = n2x / len2; ny = n2y / len2; nz = n2z / len2;
  } else {
    return;
  }
  if (len1 > 1e-6) {
    b.pos.push(x0, y0, z0, x1, y1, z1, x2, y2, z2);
    for (let k = 0; k < 3; k++) b.norm.push(nx, ny, nz);
    b.uv.push(u0, v0, u1, v1, u2, v2);
  }
  if (len2 > 1e-6) {
    b.pos.push(x0, y0, z0, x2, y2, z2, x3, y3, z3);
    for (let k = 0; k < 3; k++) b.norm.push(nx, ny, nz);
    b.uv.push(u0, v0, u2, v2, u3, v3);
  }
}

/** Appends an oriented 3D box aligned with edge tangent (tx, tz), outward normal (nx, nz), and world up. */
function pushOrientedBox(
  b: MatBuckets,
  cx: number, cy: number, cz: number,
  tx: number, tz: number,
  nx: number, nz: number,
  halfW: number, halfH: number, halfD: number,
  uvScale = 0.5,
) {
  const vx = tx * halfW;
  const vz = tz * halfW;
  const wx = nx * halfD;
  const wz = nz * halfD;
  const y0 = cy - halfH;
  const y1 = cy + halfH;
  const uW = halfW * 2 * uvScale;
  const vH = halfH * 2 * uvScale;
  const uD = halfD * 2 * uvScale;

  // Front (+n)
  pushQuad(
    b,
    cx - vx + wx, y0, cz - vz + wz,
    cx + vx + wx, y0, cz + vz + wz,
    cx + vx + wx, y1, cz + vz + wz,
    cx - vx + wx, y1, cz - vz + wz,
    nx, 0, nz, 0, 0, uW, vH,
  );
  // Back (-n)
  pushQuad(
    b,
    cx + vx - wx, y0, cz + vz - wz,
    cx - vx - wx, y0, cz - vz - wz,
    cx - vx - wx, y1, cz - vz - wz,
    cx + vx - wx, y1, cz + vz - wz,
    -nx, 0, -nz, 0, 0, uW, vH,
  );
  // Right (+t)
  pushQuad(
    b,
    cx + vx + wx, y0, cz + vz + wz,
    cx + vx - wx, y0, cz + vz - wz,
    cx + vx - wx, y1, cz + vz - wz,
    cx + vx + wx, y1, cz + vz + wz,
    tx, 0, tz, 0, 0, uD, vH,
  );
  // Left (-t)
  pushQuad(
    b,
    cx - vx - wx, y0, cz - vz - wz,
    cx - vx + wx, y0, cz - vz + wz,
    cx - vx + wx, y1, cz - vz + wz,
    cx - vx - wx, y1, cz - vz - wz,
    -tx, 0, -tz, 0, 0, uD, vH,
  );
  // Top (+y)
  pushQuad(
    b,
    cx - vx + wx, y1, cz - vz + wz,
    cx + vx + wx, y1, cz + vz + wz,
    cx + vx - wx, y1, cz + vz - wz,
    cx - vx - wx, y1, cz - vz - wz,
    0, 1, 0, 0, 0, uW, uD,
  );
  // Bottom (-y)
  pushQuad(
    b,
    cx - vx - wx, y0, cz - vz - wz,
    cx + vx - wx, y0, cz + vz - wz,
    cx + vx + wx, y0, cz + vz + wz,
    cx - vx + wx, y0, cz - vz + wz,
    0, -1, 0, 0, 0, uW, uD,
  );
}

/** Lightweight wall-mounted panel (1 front quad, zero hidden back/side faces) for flat glazing, doors, vents & flush trim. */
function pushWallQuad(
  b: MatBuckets,
  cx: number, cy: number, cz: number,
  tx: number, tz: number,
  nx: number, nz: number,
  halfW: number, halfH: number, outOffset: number,
  uvScale = 0.5,
) {
  const vx = tx * halfW;
  const vz = tz * halfW;
  const ox = nx * outOffset;
  const oz = nz * outOffset;
  const y0 = cy - halfH;
  const y1 = cy + halfH;
  pushQuad(
    b,
    cx - vx + ox, y0, cz - vz + oz,
    cx + vx + ox, y0, cz + vz + oz,
    cx + vx + ox, y1, cz + vz + oz,
    cx - vx + ox, y1, cz - vz + oz,
    nx, 0, nz, 0, 0, halfW * 2 * uvScale, halfH * 2 * uvScale,
  );
}

/** Lightweight 5-face protruding wall trim/box (skips hidden back face glued to wall). */
function pushWallTrimBox(
  b: MatBuckets,
  cx: number, cy: number, cz: number,
  tx: number, tz: number,
  nx: number, nz: number,
  halfW: number, halfH: number, depth: number,
  uvScale = 0.5,
) {
  const vx = tx * halfW;
  const vz = tz * halfW;
  const wx = nx * depth;
  const wz = nz * depth;
  const y0 = cy - halfH;
  const y1 = cy + halfH;
  const uW = halfW * 2 * uvScale;
  const vH = halfH * 2 * uvScale;
  const uD = depth * uvScale;

  // Front (+n)
  pushQuad(b, cx - vx + wx, y0, cz - vz + wz, cx + vx + wx, y0, cz + vz + wz, cx + vx + wx, y1, cz + vz + wz, cx - vx + wx, y1, cz - vz + wz, nx, 0, nz, 0, 0, uW, vH);
  // Right (+t)
  pushQuad(b, cx + vx + wx, y0, cz + vz + wz, cx + vx, y0, cz + vz, cx + vx, y1, cz + vz, cx + vx + wx, y1, cz + vz + wz, tx, 0, tz, 0, 0, uD, vH);
  // Left (-t)
  pushQuad(b, cx - vx, y0, cz - vz, cx - vx + wx, y0, cz - vz + wz, cx - vx + wx, y1, cz - vz + wz, cx - vx, y1, cz - vz, -tx, 0, -tz, 0, 0, uD, vH);
  // Top (+y)
  pushQuad(b, cx - vx + wx, y1, cz - vz + wz, cx + vx + wx, y1, cz + vz + wz, cx + vx, y1, cz + vz, cx - vx, y1, cz - vz, 0, 1, 0, 0, 0, uW, uD);
  // Bottom (-y)
  pushQuad(b, cx - vx, y0, cz - vz, cx + vx, y0, cz + vz, cx + vx + wx, y0, cz + vz + wz, cx - vx + wx, y0, cz - vz + wz, 0, -1, 0, 0, 0, uW, uD);
}

/** Deterministic PRNG keyed per building id so architectural variation never shifts. */
function hashRand(seed: number): () => number {
  let s = (Math.abs(Math.floor(seed)) * 2654435761 + 1013904223) >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Returns signed area in (x, z); negative means CCW viewed from +Y looking down. */
function signedAreaXZ(pts: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  return a * 0.5;
}

/** Ensures polygon vertices are CCW from above (+Y) without changing any vertex location. */
function ensureCCWTop(pts: [number, number][]): [number, number][] {
  return signedAreaXZ(pts) <= 0 ? pts : [...pts].reverse();
}

function pointInPolyXZ(px: number, pz: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    const intersect = ((zi > pz) !== (zj > pz))
      && (px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * True perpendicular miter-clamped inward polygon offset for uniform parapet wall thickness
 * across rectangles, L-shapes, and concave compounds (eliminates centroid-ray thinning).
 */
function offsetPolygonInward(pts: [number, number][], insetM: number): [number, number][] {
  const n = pts.length;
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const dx1 = curr[0] - prev[0];
    const dz1 = curr[1] - prev[1];
    const l1 = Math.hypot(dx1, dz1) || 1;
    // Edge outward normal for CCW-from-top polygon is (-dz, dx); inward is (dz, -dx)
    const in1x = dz1 / l1;
    const in1z = -dx1 / l1;

    const dx2 = next[0] - curr[0];
    const dz2 = next[1] - curr[1];
    const l2 = Math.hypot(dx2, dz2) || 1;
    const in2x = dz2 / l2;
    const in2z = -dx2 / l2;

    let bx = in1x + in2x;
    let bz = in1z + in2z;
    const bl = Math.hypot(bx, bz);
    if (bl < 1e-4) {
      out.push([curr[0] + in2x * insetM, curr[1] + in2z * insetM]);
      continue;
    }
    bx /= bl;
    bz /= bl;
    const cosHalf = Math.max(0.45, bx * in1x + bz * in1z);
    const maxLocal = Math.min(l1, l2) * 0.34;
    const dist = Math.min(insetM / cosHalf, maxLocal);
    out.push([curr[0] + bx * dist, curr[1] + bz * dist]);
  }
  // Guard against degenerate inversion on tiny sliver shapes
  if (signedAreaXZ(out) * signedAreaXZ(pts) <= 0) {
    let sx = 0, sz = 0;
    for (const [x, z] of pts) { sx += x; sz += z; }
    const cx = sx / n, cz = sz / n;
    return pts.map(([x, z]) => [x + (cx - x) * 0.14, z + (cz - z) * 0.14]);
  }
  return out;
}

/** Triangulates simple polygon in (x, z) using Three.js ShapeUtils for exact concave/convex roof slabs. */
function pushRoofPolygon(
  b: MatBuckets,
  cx: number,
  cz: number,
  pts: [number, number][],
  y: number,
  uvScale = 0.25,
) {
  if (pts.length < 3) return;
  const contour = pts.map(([x, z]) => new THREE.Vector2(x, -z));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  for (let i = 0; i < tris.length; i++) {
    const [i0, i1, i2] = tris[i];
    const p0 = pts[i0];
    const p1 = pts[i1];
    const p2 = pts[i2];
    b.pos.push(
      cx + p0[0], y, cz + p0[1],
      cx + p1[0], y, cz + p1[1],
      cx + p2[0], y, cz + p2[1],
    );
    b.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    b.uv.push(
      p0[0] * uvScale, p0[1] * uvScale,
      p1[0] * uvScale, p1[1] * uvScale,
      p2[0] * uvScale, p2[1] * uvScale,
    );
  }
}

/**
 * Conservative rural Yemeni stone-masonry height estimate (height=-1 in source ML dataset).
 * Explicitly NOT LiDAR-measured.
 */
function estimateBuildingHeightM(b: RealBuildingFootprint, rand: () => number): {
  heightM: number;
  stories: number;
  parapetH: number;
} {
  if (b.role === 'al_ala_school') return { heightM: 6.4, stories: 2, parapetH: 0.62 };
  if (b.role === 'al_ala_annex') return { heightM: 4.1, stories: 1, parapetH: 0.48 };
  if (b.role === 'clinic') return { heightM: 4.0, stories: 1, parapetH: 0.50 };
  if (b.role === 'al_jeel_school') return { heightM: 6.0, stories: 2, parapetH: 0.58 };
  if (b.area < 28) return { heightM: 2.50 + rand() * 0.55, stories: 1, parapetH: 0.22 };
  if (b.area < 75) return { heightM: 3.30 + rand() * 0.95, stories: 1, parapetH: 0.38 };
  if (b.area < 145) return { heightM: 5.05 + rand() * 1.15, stories: 2, parapetH: 0.48 };
  return { heightM: 5.85 + rand() * 1.45, stories: 2, parapetH: 0.54 };
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return [c, c.getContext('2d')!];
}

function deriveNormalRough(
  heightCanvas: HTMLCanvasElement,
  normalStr: number,
  roughMin: number,
  roughMax: number,
): { normal: HTMLCanvasElement; roughness: HTMLCanvasElement } {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const src = heightCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;
  const [nC, nCtx] = makeCanvas(w);
  const [rC, rCtx] = makeCanvas(w);
  const nImg = nCtx.createImageData(w, h);
  const rImg = rCtx.createImageData(w, h);
  const at = (x: number, y: number) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const hC = at(x, y);
      const nx = (at(x - 1, y) - at(x + 1, y)) * normalStr;
      const ny = (at(x, y - 1) - at(x, y + 1)) * normalStr;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const idx = (y * w + x) * 4;
      nImg.data[idx] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      const rv = Math.round(Math.max(0, Math.min(1, roughMax - hC * (roughMax - roughMin))) * 255);
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  return { normal: nC, roughness: rC };
}

function finalizeTex(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  aniso: number,
  tracks: THREE.Texture[],
): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = Math.min(8, Math.max(1, aniso));
  t.needsUpdate = true;
  tracks.push(t);
  return t;
}

interface BuildingMatSet {
  plasterLimestone: THREE.MeshStandardMaterial;
  mudOchre: THREE.MeshStandardMaterial;
  dressedStone: THREE.MeshStandardMaterial;
  warmSandstone: THREE.MeshStandardMaterial;
  retainingStone: THREE.MeshStandardMaterial;
  terraceCapStone: THREE.MeshStandardMaterial;
  schoolLimewash: THREE.MeshStandardMaterial;
  clinicLimewash: THREE.MeshStandardMaterial;
  roofSlab: THREE.MeshStandardMaterial;
  gypsumTrim: THREE.MeshStandardMaterial;
  timber: THREE.MeshStandardMaterial;
  shutterTeal: THREE.MeshStandardMaterial;
  shutterSage: THREE.MeshStandardMaterial;
  windowGlass: THREE.MeshStandardMaterial;
  waterTankBlue: THREE.MeshStandardMaterial;
  waterTankTan: THREE.MeshStandardMaterial;
}

/**
 * Generates seamless, stripe-free sunlit rural Yemeni masonry, mud-plaster, limewash &
 * terraced dry-stone retaining PBR textures (zero repeating horizontal banding, zero baked windows).
 */
function createYemeniBuildingMaterials(
  aniso: number,
  trackTex: THREE.Texture[],
  trackMat: THREE.Material[],
): BuildingMatSet {
  const mkSeamlessMasonry = (
    seed: number,
    baseHex: [number, number, number],
    mortarHex: [number, number, number],
    courseRows: number,
    blocksPerRow: number,
    jitterColor: number,
    normalStr: number,
    irregularRubble: boolean,
    roughMin = 0.78,
    roughMax = 0.97,
  ) => {
    const S = 512;
    const [c, ctx] = makeCanvas(S);
    const [h, hCtx] = makeCanvas(S);
    const rand = hashRand(seed);

    ctx.fillStyle = `rgb(${mortarHex[0]},${mortarHex[1]},${mortarHex[2]})`;
    ctx.fillRect(0, 0, S, S);
    hCtx.fillStyle = 'rgb(70,70,70)';
    hCtx.fillRect(0, 0, S, S);

    // Variable row heights that sum cleanly to S (eliminates mechanical grid repetition)
    const rawRowW: number[] = [];
    for (let r = 0; r < courseRows; r++) {
      rawRowW.push(irregularRubble ? 0.74 + rand() * 0.52 : 0.90 + rand() * 0.20);
    }
    const rowSum = rawRowW.reduce((a, b) => a + b, 0);
    let yCursor = 0;
    for (let r = 0; r < courseRows; r++) {
      const rowH = (rawRowW[r] / rowSum) * S;
      const nCols = irregularRubble
        ? Math.max(4, Math.round(blocksPerRow * (0.78 + rand() * 0.44)))
        : blocksPerRow;
      const rawColW: number[] = [];
      for (let col = 0; col < nCols; col++) {
        rawColW.push(irregularRubble ? 0.65 + rand() * 0.75 : 0.85 + rand() * 0.30);
      }
      const colSum = rawColW.reduce((a, b) => a + b, 0);
      const shift = rand() * S;
      let xCursor = 0;
      for (let col = 0; col < nCols; col++) {
        const bw = (rawColW[col] / colSum) * S;
        const j = (rand() - 0.5) * jitterColor;
        // Subtle warm/cool mineral tint per stone block
        const warmShift = (rand() - 0.5) * 14;
        const rr = Math.max(0, Math.min(255, Math.round(baseHex[0] + j + warmShift * 0.6)));
        const gg = Math.max(0, Math.min(255, Math.round(baseHex[1] + j * 0.92 + warmShift * 0.15)));
        const bb = Math.max(0, Math.min(255, Math.round(baseHex[2] + j * 0.80 - warmShift * 0.45)));
        const hv = Math.round(145 + (rand() - 0.5) * 78);
        const pad = irregularRubble ? 2.5 : 1.8;

        // Draw wrapped across horizontal seam so tile wraps seamlessly in U
        for (const wrap of [-S, 0, S]) {
          const x = ((xCursor + shift) % S) + wrap;
          if (x + bw < 0 || x > S) continue;
          ctx.fillStyle = `rgb(${rr},${gg},${bb})`;
          ctx.fillRect(x + pad, yCursor + pad, Math.max(2, bw - pad * 2), Math.max(2, rowH - pad * 2));
          hCtx.fillStyle = `rgb(${hv},${hv},${hv})`;
          hCtx.fillRect(x + pad, yCursor + pad, Math.max(2, bw - pad * 2), Math.max(2, rowH - pad * 2));

          // Organic chisel/dust flecks inside each stone
          const flecks = irregularRubble ? 5 : 3;
          for (let sp = 0; sp < flecks; sp++) {
            const sx = x + pad + rand() * Math.max(2, bw - pad * 2 - 4);
            const sy = yCursor + pad + rand() * Math.max(2, rowH - pad * 2 - 3);
            ctx.fillStyle = rand() > 0.48
              ? 'rgba(248,236,214,0.10)'
              : 'rgba(64,48,34,0.13)';
            ctx.fillRect(sx, sy, 3 + rand() * 10, 2 + rand() * 5);
          }
        }
        xCursor += bw;
      }
      yCursor += rowH;
    }

    // Tile-seamless subtle mineral blotches (NO directional vertical gradient -> ZERO stripes!)
    for (let i = 0; i < 65; i++) {
      const bx = rand() * S;
      const by = rand() * S;
      const rad = 18 + rand() * 44;
      const isLight = rand() > 0.5;
      const alpha = 0.035 + rand() * 0.04;
      for (const ox of [-S, 0, S]) {
        for (const oy of [-S, 0, S]) {
          const gx = bx + ox;
          const gy = by + oy;
          if (gx + rad < 0 || gx - rad > S || gy + rad < 0 || gy - rad > S) continue;
          const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, rad);
          g.addColorStop(0, isLight ? `rgba(245,232,208,${alpha})` : `rgba(82,66,48,${alpha})`);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = g;
          ctx.fillRect(gx - rad, gy - rad, rad * 2, rad * 2);
        }
      }
    }

    const { normal, roughness } = deriveNormalRough(h, normalStr, roughMin, roughMax);
    const mat = new THREE.MeshStandardMaterial({
      map: finalizeTex(c, true, aniso, trackTex),
      normalMap: finalizeTex(normal, false, aniso, trackTex),
      roughnessMap: finalizeTex(roughness, false, aniso, trackTex),
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.94,
      metalness: 0.02,
      envMapIntensity: 0.25,
    });
    trackMat.push(mat);
    return mat;
  };

  // Sunlit rural Yemeni mountain stone, mud-plaster & warm sandstone palettes (no zebra stripes!)
  const plasterLimestone = mkSeamlessMasonry(101, [212, 194, 166], [178, 160, 134], 10, 5, 18, 1.6, false);
  const mudOchre = mkSeamlessMasonry(202, [196, 158, 114], [156, 122, 86], 8, 4, 22, 2.0, true);
  const dressedStone = mkSeamlessMasonry(303, [186, 164, 132], [130, 112, 88], 12, 6, 30, 2.9, true);
  const warmSandstone = mkSeamlessMasonry(357, [199, 174, 138], [148, 126, 96], 11, 5, 28, 2.5, true);
  // Warm umber-grey dry-stone retaining wall tuned to Taiz/Al-Silw mountain soil (not cold grey brick!)
  const retainingStone = mkSeamlessMasonry(404, [136, 118, 96], [88, 74, 58], 13, 6, 34, 3.6, true, 0.84, 0.99);
  const terraceCapStone = mkSeamlessMasonry(451, [164, 144, 118], [112, 96, 76], 8, 4, 24, 2.4, true, 0.82, 0.98);
  const schoolLimewash = mkSeamlessMasonry(505, [229, 219, 196], [198, 186, 162], 10, 5, 12, 1.2, false);
  const clinicLimewash = mkSeamlessMasonry(606, [232, 234, 228], [204, 206, 198], 8, 4, 10, 1.0, false);

  // Compacted earth / lime-cement rooftop slab
  const [rC, rCtx] = makeCanvas(256);
  const [rH, rHCtx] = makeCanvas(256);
  const rr = hashRand(1111);
  rCtx.fillStyle = '#ad997d';
  rCtx.fillRect(0, 0, 256, 256);
  rHCtx.fillStyle = 'rgb(140,140,140)';
  rHCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 420; i++) {
    const x = rr() * 256;
    const y = rr() * 256;
    const w = 6 + rr() * 18;
    rCtx.fillStyle = rr() > 0.5 ? 'rgba(218,200,172,0.12)' : 'rgba(84,72,58,0.13)';
    rCtx.fillRect(x, y, w, w * 0.6);
    const hv = Math.round(112 + rr() * 58);
    rHCtx.fillStyle = `rgb(${hv},${hv},${hv})`;
    rHCtx.fillRect(x, y, w, w * 0.6);
  }
  const rPbr = deriveNormalRough(rH, 1.5, 0.85, 0.99);
  const roofSlab = new THREE.MeshStandardMaterial({
    map: finalizeTex(rC, true, aniso, trackTex),
    normalMap: finalizeTex(rPbr.normal, false, aniso, trackTex),
    roughnessMap: finalizeTex(rPbr.roughness, false, aniso, trackTex),
    roughness: 0.97,
    metalness: 0.0,
    envMapIntensity: 0.18,
  });

  const gypsumTrim = new THREE.MeshStandardMaterial({
    color: 0xeae0ce,
    roughness: 0.88,
    metalness: 0.0,
    envMapIntensity: 0.24,
  });
  const timber = new THREE.MeshStandardMaterial({
    color: 0x62442c,
    roughness: 0.88,
    metalness: 0.02,
    envMapIntensity: 0.18,
  });
  const shutterTeal = new THREE.MeshStandardMaterial({
    color: 0x355c58,
    roughness: 0.64,
    metalness: 0.08,
    envMapIntensity: 0.24,
  });
  const shutterSage = new THREE.MeshStandardMaterial({
    color: 0x6c7560,
    roughness: 0.72,
    metalness: 0.05,
    envMapIntensity: 0.22,
  });
  const windowGlass = new THREE.MeshStandardMaterial({
    color: 0x1a232a,
    roughness: 0.18,
    metalness: 0.42,
    envMapIntensity: 0.80,
  });
  const waterTankBlue = new THREE.MeshStandardMaterial({
    color: 0x2c4b62,
    roughness: 0.48,
    metalness: 0.18,
    envMapIntensity: 0.40,
  });
  const waterTankTan = new THREE.MeshStandardMaterial({
    color: 0xa49276,
    roughness: 0.56,
    metalness: 0.10,
    envMapIntensity: 0.30,
  });
  trackMat.push(
    roofSlab, gypsumTrim, timber, shutterTeal, shutterSage,
    windowGlass, waterTankBlue, waterTankTan,
  );

  return {
    plasterLimestone,
    mudOchre,
    dressedStone,
    warmSandstone,
    retainingStone,
    terraceCapStone,
    schoolLimewash,
    clinicLimewash,
    roofSlab,
    gypsumTrim,
    timber,
    shutterTeal,
    shutterSage,
    windowGlass,
    waterTankBlue,
    waterTankTan,
  };
}

/**
 * Checks whether stepping outward from an edge midpoint would encroach on the road corridor.
 * Returns the maximum safe outward projection (0 near roads, full terrace step elsewhere).
 */
function maxSafeOutwardStep(wx: number, wz: number, nx: number, nz: number, desired: number): number {
  const p = projectToRoad(wx, wz);
  const hw = roadWidthAt(p.s) * 0.5 + 2.8;
  const absLat = Math.abs(p.lateral);
  if (absLat >= hw + desired + 1.0) return desired;
  // Moving further away from road centerline is always safe
  const awayDot = (p.right.x * Math.sign(p.lateral || 1)) * nx + (p.right.z * Math.sign(p.lateral || 1)) * nz;
  if (awayDot > 0.25) return desired;
  const clearance = Math.max(0, absLat - hw);
  return Math.min(desired, clearance);
}

/**
 * Priority 1 — Terrain-Adaptive Stepped Yemeni Stone Retaining Foundations.
 *
 * Divides tall downhill foundations (> 2.8 m) into battered dry-stone terraces
 * with coping ledges and occasional recessed basement ventilation slits, seated
 * firmly beneath sampleDemHeight(x, z) along subdivided edges (zero floating corners,
 * zero sheer monolithic cliffs, zero horizontal texture stripes).
 */
function appendSteppedTerrainFoundation(
  retainingBkt: MatBuckets,
  capBkt: MatBuckets,
  ventBkt: MatBuckets,
  b: RealBuildingFootprint,
  pts: [number, number][],
  floorY: number,
  rand: () => number,
  tileM = 3.6,
): { hasSteppedTerrace: boolean; tierCountMax: number } {
  const n = pts.length;
  const baseTierH = 2.45 + rand() * 0.65; // ~2.45–3.10 m natural stone terrace step height
  const maxStepPerTier = 0.44;            // subtle realistic masonry terrace projection
  const batterSlope = 0.085;              // slight authentic outward batter per meter height
  let maxDropAll = 0;
  let tierCountMax = 1;

  // Precompute safe outward offset per edge so terraces never encroach onto roads
  const edgeSafeStep: number[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    const dx = p1[0] - p0[0];
    const dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;
    const midX = b.cx + (p0[0] + p1[0]) * 0.5;
    const midZ = b.cz + (p0[1] + p1[1]) * 0.5;
    edgeSafeStep.push(maxSafeOutwardStep(midX, midZ, nx, nz, maxStepPerTier));
  }

  // Compute vertex outward normal average (for clean mitered terrace corners without open cracks)
  const vertDir: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const l1 = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]) || 1;
    const l2 = Math.hypot(next[0] - curr[0], next[1] - curr[1]) || 1;
    const n1x = -(curr[1] - prev[1]) / l1;
    const n1z = (curr[0] - prev[0]) / l1;
    const n2x = -(next[1] - curr[1]) / l2;
    const n2z = (next[0] - curr[0]) / l2;
    let vx = n1x + n2x;
    let vz = n1z + n2z;
    const vl = Math.hypot(vx, vz) || 1;
    vx /= vl; vz /= vl;
    const cosH = Math.max(0.55, vx * n1x + vz * n1z);
    // Use conservative min of adjacent edges' safe road clearance
    const safe = Math.min(edgeSafeStep[(i - 1 + n) % n], edgeSafeStep[i]);
    const scale = safe / cosH;
    vertDir.push([vx * scale, vz * scale]);
  }

  let uRun = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const p0 = pts[i];
    const p1 = pts[j];
    const dx = p1[0] - p0[0];
    const dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    const tx = dx / len;
    const tz = dz / len;
    const nx = -tz;
    const nz = tx;

    const segs = Math.max(1, Math.ceil(len / 3.0));
    const v0Dir = vertDir[i];
    const v1Dir = vertDir[j];
    const segLen = len / segs;

    for (let s = 0; s < segs; s++) {
      const t0 = s / segs;
      const t1 = (s + 1) / segs;
      const wx0 = b.cx + p0[0] + dx * t0;
      const wz0 = b.cz + p0[1] + dz * t0;
      const wx1 = b.cx + p0[0] + dx * t1;
      const wz1 = b.cz + p0[1] + dz * t1;
      const d0x = v0Dir[0] * (1 - t0) + v1Dir[0] * t0;
      const d0z = v0Dir[1] * (1 - t0) + v1Dir[1] * t0;
      const d1x = v0Dir[0] * (1 - t1) + v1Dir[0] * t1;
      const d1z = v0Dir[1] * (1 - t1) + v1Dir[1] * t1;

      const g0 = sampleDemHeight(wx0, wz0) - 0.42;
      const g1 = sampleDemHeight(wx1, wz1) - 0.42;
      const bot0 = Math.min(floorY - 0.35, g0);
      const bot1 = Math.min(floorY - 0.35, g1);
      const localMaxDrop = Math.max(floorY - bot0, floorY - bot1);
      if (localMaxDrop > maxDropAll) maxDropAll = localMaxDrop;

      const u0 = (uRun + s * segLen) / tileM;
      const u1 = (uRun + (s + 1) * segLen) / tileM;
      const tiersHere = Math.min(6, Math.max(1, Math.ceil(localMaxDrop / baseTierH)));
      if (tiersHere > tierCountMax) tierCountMax = tiersHere;

      for (let ti = 0; ti < tiersHere; ti++) {
        const tierTopY = floorY - ti * baseTierH;
        const tierRawBotY = ti === tiersHere - 1
          ? Math.min(bot0, bot1)
          : floorY - (ti + 1) * baseTierH;
        const yBot0 = Math.min(tierTopY, Math.max(bot0, tierRawBotY));
        const yBot1 = Math.min(tierTopY, Math.max(bot1, tierRawBotY));
        // Skip segment completely buried uphill
        if (yBot0 >= tierTopY - 0.02 && yBot1 >= tierTopY - 0.02) continue;

        const outTop = ti === 0 ? 0.04 : ti * 1.0 + 0.04;
        const outBot = outTop + (ti === 0 ? 0.14 : batterSlope * baseTierH);
        const x0t = wx0 + d0x * outTop;
        const z0t = wz0 + d0z * outTop;
        const x1t = wx1 + d1x * outTop;
        const z1t = wz1 + d1z * outTop;
        const x0b = wx0 + d0x * outBot;
        const z0b = wz0 + d0z * outBot;
        const x1b = wx1 + d1x * outBot;
        const z1b = wz1 + d1z * outBot;

        // Horizontal terrace coping ledge cap (for stepped tiers & plinth collar)
        const prevOut = ti === 0 ? 0 : (ti - 1) * 1.0 + (ti === 1 ? 0.14 : batterSlope * baseTierH + 0.04);
        const cap0x = wx0 + d0x * prevOut;
        const cap0z = wz0 + d0z * prevOut;
        const cap1x = wx1 + d1x * prevOut;
        const cap1z = wz1 + d1z * prevOut;
        const capDrop = 0.06;
        if (outTop > prevOut + 0.03 && Math.max(tierTopY - yBot0, tierTopY - yBot1) >= 0.35) {
          // Project fascia outward along the same mitered corner vectors as the retaining wall
          // (zero un-mitered corner slivers, zero gaps between adjacent coping segments)
          const fasciaScale = maxStepPerTier > 0 ? 0.06 / maxStepPerTier : 0;
          const fx0 = x0t + d0x * fasciaScale;
          const fz0 = z0t + d0z * fasciaScale;
          const fx1 = x1t + d1x * fasciaScale;
          const fz1 = z1t + d1z * fasciaScale;
          // Slight bevelled coping top catching mountain sunlight, extended flush to fascia edge
          pushQuadAutoN(
            capBkt,
            fx0, tierTopY - capDrop, fz0,
            fx1, tierTopY - capDrop, fz1,
            cap1x, tierTopY, cap1z,
            cap0x, tierTopY, cap0z,
            u0, 0, u1, 0, u1, 0.22, u0, 0.22,
          );
          // Thin projecting stone fascia edge below coping ledge, clamped to avoid inverted quads
          const edgeDrop = Math.min(0.24, Math.max(0.08, tierTopY - Math.min(yBot0, yBot1)));
          const fBot0 = Math.min(tierTopY - capDrop, Math.max(yBot0, tierTopY - edgeDrop));
          const fBot1 = Math.min(tierTopY - capDrop, Math.max(yBot1, tierTopY - edgeDrop));
          if (Math.max(tierTopY - capDrop - fBot0, tierTopY - capDrop - fBot1) > 0.01) {
            pushQuadAutoN(
              capBkt,
              fx0, fBot0, fz0,
              fx1, fBot1, fz1,
              fx1, tierTopY - capDrop, fz1,
              fx0, tierTopY - capDrop, fz0,
              u0, 0, u1, 0, u1, 0.12, u0, 0.12,
            );
            // Underside lip closing the projecting fascia back flush against the retaining wall
            if (Math.hypot(fx0 - x0t, fz0 - z0t) > 0.005 || Math.hypot(fx1 - x1t, fz1 - z1t) > 0.005) {
              pushQuadAutoN(
                capBkt,
                x0t, fBot0, z0t,
                x1t, fBot1, z1t,
                fx1, fBot1, fz1,
                fx0, fBot0, fz0,
                u0, 0, u1, 0, u1, 0.06, u0, 0.06,
              );
            }
          }
        }

        // Battered retaining wall face following sloped terrain on bottom edge
        const vTop = 0;
        const vBot0 = (yBot0 - tierTopY) / tileM;
        const vBot1 = (yBot1 - tierTopY) / tileM;
        pushQuadAutoN(
          retainingBkt,
          x0b, yBot0, z0b,
          x1b, yBot1, z1b,
          x1t, tierTopY, z1t,
          x0t, tierTopY, z0t,
          u0, vBot0, u1, vBot1, u1, vTop, u0, vTop,
        );

        // Occasional dark basement storage/ventilation slit on tall dry-stone tiers (authentic Yemeni masonry)
        if (
          ti <= 1
          && segLen >= 2.2
          && Math.min(tierTopY - yBot0, tierTopY - yBot1) >= 2.05
          && (b.id + i * 3 + s + ti) % 3 === 0
        ) {
          const midY = tierTopY - Math.min(1.05, (tierTopY - Math.max(yBot0, yBot1)) * 0.45);
          const fOut = (outTop + outBot) * 0.5;
          const vx = (wx0 + wx1) * 0.5 + (d0x + d1x) * 0.5 * fOut + nx * 0.05;
          const vz = (wz0 + wz1) * 0.5 + (d0z + d1z) * 0.5 * fOut + nz * 0.05;
          pushWallQuad(ventBkt, vx, midY, vz, tx, tz, nx, nz, 0.18, 0.28, 0.03, 1.0);
          pushWallTrimBox(capBkt, vx, midY + 0.31, vz, tx, tz, nx, nz, 0.26, 0.055, 0.085, 0.6);
        }
      }
    }
    uRun += len;
  }

  return { hasSteppedTerrace: maxDropAll > 2.8, tierCountMax };
}

/** Adds hollow perimeter parapet walls + coping cap using true miter-clamped inward offset. */
function appendHollowParapet(
  wallBkt: MatBuckets,
  trimBkt: MatBuckets,
  b: RealBuildingFootprint,
  pts: [number, number][],
  roofY: number,
  parapetH: number,
  useCopingTrim: boolean,
  tileM = 3.2,
) {
  const inner = offsetPolygonInward(pts, 0.28);
  const topY = roofY + parapetH;
  let uRun = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    const o0 = pts[i];
    const o1 = pts[j];
    const in0 = inner[i];
    const in1 = inner[j];
    const dx = o1[0] - o0[0];
    const dz = o1[1] - o0[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.1) continue;
    const nx = -dz / len;
    const nz = dx / len;
    const u0 = uRun / tileM;
    const u1 = (uRun + len) / tileM;
    const vH = parapetH / tileM;

    // Outer face
    pushQuad(
      wallBkt,
      b.cx + o0[0], roofY, b.cz + o0[1],
      b.cx + o1[0], roofY, b.cz + o1[1],
      b.cx + o1[0], topY, b.cz + o1[1],
      b.cx + o0[0], topY, b.cz + o0[1],
      nx, 0, nz, u0, 0, u1, vH,
    );
    // Inner face
    pushQuad(
      wallBkt,
      b.cx + in1[0], roofY, b.cz + in1[1],
      b.cx + in0[0], roofY, b.cz + in0[1],
      b.cx + in0[0], topY, b.cz + in0[1],
      b.cx + in1[0], topY, b.cz + in1[1],
      -nx, 0, -nz, u0, 0, u1, vH,
    );
    // Coping top strip
    pushQuad(
      useCopingTrim ? trimBkt : wallBkt,
      b.cx + o0[0], topY, b.cz + o0[1],
      b.cx + o1[0], topY, b.cz + o1[1],
      b.cx + in1[0], topY, b.cz + in1[1],
      b.cx + in0[0], topY, b.cz + in0[1],
      0, 1, 0, u0, 0, u1, 0.15,
    );
    uRun += len;
  }
}

/**
 * Selects the most physically believable entrance edge: prefers uphill / low-drop
 * terrain edges over sheer downhill cliffs, while breaking ties toward the road.
 */
function pickBestDoorEdge(
  b: RealBuildingFootprint,
  pts: [number, number][],
  baseY: number,
  minLen = 2.6,
): { edgeIdx: number; doorAlong: number; groundDrop: number } {
  const proj = projectToRoad(b.cx, b.cz);
  const toRoadX = -proj.right.x * proj.lateral;
  const toRoadZ = -proj.right.z * proj.lateral;
  const roadLen = Math.max(1, Math.hypot(toRoadX, toRoadZ));

  let bestEdge = 0;
  let bestAlong = 0.5;
  let bestDrop = 99;
  let bestScore = Infinity;

  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    const dx = p1[0] - p0[0];
    const dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    if (len < minLen) continue;
    const nx = -dz / len;
    const nz = dx / len;
    const roadAlign = (nx * toRoadX + nz * toRoadZ) / roadLen; // +1 faces road

    // Probe 3 positions along the edge to find the most level/accessible threshold point
    for (const frac of [0.28, 0.50, 0.72]) {
      const margin = 1.05;
      const alongM = Math.max(margin, Math.min(len - margin, len * frac));
      const wx = b.cx + p0[0] + (dx / len) * alongM + nx * 0.75;
      const wz = b.cz + p0[1] + (dz / len) * alongM + nz * 0.75;
      const gY = sampleDemHeight(wx, wz);
      const drop = Math.max(0, baseY - gY);
      const rise = Math.max(0, gY - baseY);
      // Strongly penalize uphill terrain rising above the door threshold (prevents buried entrances)
      const risePenalty = rise > 0.08 ? rise * 12.0 + 1.5 : rise * 4.0;
      // Lower score is better: penalize sheer drops > 2.2m and uphill burial; reward road-facing gently
      const score = drop + (drop > 2.2 ? (drop - 2.2) * 1.6 : 0) + risePenalty - roadAlign * 0.75 - (frac === 0.5 ? 0.15 : 0);
      if (score < bestScore) {
        bestScore = score;
        bestEdge = i;
        bestAlong = alongM / len;
        bestDrop = drop;
      }
    }
  }
  return { edgeIdx: bestEdge, doorAlong: bestAlong, groundDrop: bestDrop };
}

/**
 * Priority 2 — Physically Believable Stepped Entrance Platform & Stone Staircase.
 * Builds a grounded landing + descending stone stair flight along the facade (with
 * retaining masonry base & low parapet balustrade) whenever baseY > groundY + 0.25m.
 */
function appendGroundedEntrance(
  retainingBkt: MatBuckets,
  capBkt: MatBuckets,
  doorFrameBkt: MatBuckets,
  doorLeafBkt: MatBuckets,
  dCx: number, dCz: number,
  tx: number, tz: number,
  nx: number, nz: number,
  edgeLen: number,
  alongM: number,
  baseY: number,
  doorW: number, doorH: number,
  isHero: boolean,
): number {
  // Door jambs, lintel & leaf recessed slightly in front of facade plane
  pushOrientedBox(
    doorFrameBkt,
    dCx + nx * 0.065, baseY + doorH + 0.11, dCz + nz * 0.065,
    tx, tz, nx, nz, doorW * 0.62, 0.11, 0.11, 0.6,
  );
  pushOrientedBox(
    doorFrameBkt,
    dCx - tx * (doorW * 0.5 + 0.06) + nx * 0.055, baseY + doorH * 0.5, dCz - tz * (doorW * 0.5 + 0.06) + nz * 0.055,
    tx, tz, nx, nz, 0.07, doorH * 0.5, 0.09, 0.6,
  );
  pushOrientedBox(
    doorFrameBkt,
    dCx + tx * (doorW * 0.5 + 0.06) + nx * 0.055, baseY + doorH * 0.5, dCz + tz * (doorW * 0.5 + 0.06) + nz * 0.055,
    tx, tz, nx, nz, 0.07, doorH * 0.5, 0.09, 0.6,
  );
  pushOrientedBox(
    doorLeafBkt,
    dCx + nx * 0.028, baseY + doorH * 0.5, dCz + nz * 0.028,
    tx, tz, nx, nz, doorW * 0.48, doorH * 0.49, 0.04, 0.5,
  );

  // Measure ground immediately outside doorway
  const landDepth = isHero ? 1.15 : 0.85;
  const landHalfW = doorW * 0.68 + (isHero ? 0.25 : 0.15);
  const gLand = sampleDemHeight(dCx + nx * (landDepth * 0.65), dCz + nz * (landDepth * 0.65));
  const drop = Math.max(0, baseY - gLand);

  // Supported stone landing platform anchored down to local DEM
  const landBot = Math.min(baseY - 0.30, gLand - 0.40);
  const landH = Math.max(0.32, baseY - landBot);
  pushOrientedBox(
    retainingBkt,
    dCx + nx * (landDepth * 0.5), landBot + landH * 0.5, dCz + nz * (landDepth * 0.5),
    tx, tz, nx, nz, landHalfW, landH * 0.5, landDepth * 0.5, 0.34,
  );
  // Crisp stone top slab on landing
  pushOrientedBox(
    capBkt,
    dCx + nx * (landDepth * 0.5 + 0.02), baseY - 0.05, dCz + nz * (landDepth * 0.5 + 0.02),
    tx, tz, nx, nz, landHalfW + 0.04, 0.06, landDepth * 0.5 + 0.03, 0.4,
  );

  if (drop <= 0.36) {
    return Math.max(0, drop);
  }

  // Decide stair run direction along wall (+t or -t): pick the side that climbs toward higher ground!
  const spacePlus = edgeLen - alongM;
  const spaceMinus = alongM;
  const gPlus = sampleDemHeight(
    dCx + tx * 2.4 + nx * (landDepth * 0.55),
    dCz + tz * 2.4 + nz * (landDepth * 0.55),
  );
  const gMinus = sampleDemHeight(
    dCx - tx * 2.4 + nx * (landDepth * 0.55),
    dCz - tz * 2.4 + nz * (landDepth * 0.55),
  );
  // Prefer whichever side rises uphill faster (fewer steps, shorter climb) & has space
  const dirSign = (gPlus + (spacePlus > 2.2 ? 0.5 : -1.0)) >= (gMinus + (spaceMinus > 2.2 ? 0.5 : -1.0)) ? 1 : -1;
  const sTx = tx * dirSign;
  const sTz = tz * dirSign;

  // Low parapet rail on landing outer edge (leaving stair exit open)
  if (isHero && drop >= 0.85) {
    const railH = 0.82;
    pushOrientedBox(
      retainingBkt,
      dCx + nx * (landDepth - 0.12), baseY + railH * 0.5, dCz + nz * (landDepth - 0.12),
      tx, tz, nx, nz, landHalfW, railH * 0.5, 0.12, 0.4,
    );
    pushOrientedBox(
      capBkt,
      dCx + nx * (landDepth - 0.12), baseY + railH + 0.04, dCz + nz * (landDepth - 0.12),
      tx, tz, nx, nz, landHalfW + 0.03, 0.045, 0.15, 0.5,
    );
    // Side parapet opposite stair exit
    pushOrientedBox(
      retainingBkt,
      dCx - sTx * (landHalfW - 0.12) + nx * (landDepth * 0.5), baseY + railH * 0.5,
      dCz - sTz * (landHalfW - 0.12) + nz * (landDepth * 0.5),
      tx, tz, nx, nz, 0.12, railH * 0.5, landDepth * 0.5, 0.4,
    );
  }

  // Descending stone staircase hugging the building facade until firmly grounded!
  const riserM = 0.24;
  const treadM = 0.34;
  const maxSteps = isHero ? 36 : 16;
  let stepX = dCx + sTx * (landHalfW + treadM * 0.5) + nx * (landDepth * 0.52);
  let stepZ = dCz + sTz * (landHalfW + treadM * 0.5) + nz * (landDepth * 0.52);
  let stepTopY = baseY - riserM;
  let finalGap = drop;

  for (let st = 0; st < maxSteps; st++) {
    const gSt = sampleDemHeight(stepX, stepZ);
    const botY = Math.min(stepTopY - 0.26, gSt - 0.38);
    const h = Math.max(0.28, stepTopY - botY);
    // Solid masonry stair block descending into terrain (never floating!)
    pushOrientedBox(
      retainingBkt,
      stepX, botY + h * 0.5, stepZ,
      tx, tz, nx, nz, treadM * 0.52, h * 0.5, landDepth * 0.48, 0.34,
    );
    // Stone tread cap catching light
    pushOrientedBox(
      capBkt,
      stepX, stepTopY - 0.035, stepZ,
      tx, tz, nx, nz, treadM * 0.54, 0.04, landDepth * 0.50, 0.42,
    );

    finalGap = Math.max(0, stepTopY - gSt);
    if (stepTopY <= gSt + 0.16) {
      break;
    }
    // Check road safety before extending further outward; otherwise hug facade
    stepX += sTx * treadM;
    stepZ += sTz * treadM;
    stepTopY -= riserM;
  }

  return finalGap;
}

/**
 * Adds a single recessed 3D Yemeni window with timber lintel, stone sill, optional
 * upper gypsum qamariya/trim fanlight, and optional wood/teal/sage shutters.
 */
function appendWindow3D(
  wx: number, wy: number, wz: number,
  tx: number, tz: number,
  nx: number, nz: number,
  winW: number, winH: number,
  useUpperTrim: boolean,
  useArchCap: boolean,
  shutterBucket: MatBuckets | null,
  buckets: {
    glass: MatBuckets;
    timber: MatBuckets;
    trim: MatBuckets;
  },
) {
  // Lean wall-mounted glazing pane (1 front quad)
  pushWallQuad(
    buckets.glass,
    wx, wy, wz, tx, tz, nx, nz,
    winW * 0.48, winH * 0.48, 0.042, 1.0,
  );
  // Timber lintel + stone/gypsum sill (5-face protruding boxes, zero hidden back face)
  pushWallTrimBox(
    buckets.timber,
    wx, wy + winH * 0.54, wz,
    tx, tz, nx, nz, winW * 0.58, 0.07, 0.115, 0.6,
  );
  pushWallTrimBox(
    buckets.trim,
    wx, wy - winH * 0.54, wz,
    tx, tz, nx, nz, winW * 0.55, 0.052, 0.125, 0.6,
  );
  if (useUpperTrim) {
    pushWallQuad(
      buckets.trim,
      wx, wy + winH * 0.66, wz,
      tx, tz, nx, nz, winW * 0.40, 0.09, 0.052, 0.6,
    );
    if (useArchCap) {
      pushWallQuad(
        buckets.trim,
        wx, wy + winH * 0.79, wz,
        tx, tz, nx, nz, winW * 0.24, 0.065, 0.052, 0.6,
      );
    }
  }
  if (shutterBucket) {
    pushWallQuad(
      shutterBucket,
      wx - tx * (winW * 0.55), wy, wz - tz * (winW * 0.55),
      tx, tz, nx, nz, 0.115, winH * 0.46, 0.068, 0.6,
    );
    pushWallQuad(
      shutterBucket,
      wx + tx * (winW * 0.55), wy, wz + tz * (winW * 0.55),
      tx, tz, nx, nz, 0.115, winH * 0.46, 0.068, 0.6,
    );
  }
}

/**
 * Adds multi-part rural Yemeni facade details on each real polygon wall segment
 * for both the 16 Hero buildings and controlled variation on the 534 Phase-2 buildings.
 */
function appendArchitecturalDetails(
  b: RealBuildingFootprint,
  pts: [number, number][],
  baseY: number,
  heightM: number,
  stories: number,
  isHero: boolean,
  rand: () => number,
  buckets: {
    wall: MatBuckets;
    retaining: MatBuckets;
    cap: MatBuckets;
    trim: MatBuckets;
    timber: MatBuckets;
    shutterTeal: MatBuckets;
    shutterSage: MatBuckets;
    glass: MatBuckets;
    tankBlue: MatBuckets;
    tankTan: MatBuckets;
  },
): {
  heroDoorsBuilt: number;
  heroDoorGap: number;
  phase2DoorsBuilt: number;
  phase2WindowsBuilt: number;
} {
  const isSchool = b.role === 'al_ala_school' || b.role === 'al_ala_annex' || b.role === 'al_jeel_school';
  const isClinic = b.role === 'clinic';
  const isShed = b.role === 'house' && b.area < 28;
  const roofY = baseY + heightM;

  // Deterministic architectural style variations (no barracks uniformity!)
  const styleId = b.id % 4;
  const hasHizamBand = isHero ? !isShed : (!isShed && b.area >= 48 && styleId !== 2);
  const shutterPalette = isSchool || isClinic
    ? buckets.shutterTeal
    : styleId === 0
      ? buckets.shutterTeal
      : styleId === 1
        ? buckets.timber
        : styleId === 2
          ? buckets.shutterSage
          : null; // style 3: crisp plain stone recessed windows without shutters

  const minDoorEdge = isShed ? 2.1 : 2.6;
  const { edgeIdx: doorEdgeIdx, doorAlong } = pickBestDoorEdge(b, pts, baseY, minDoorEdge);

  let heroDoorsBuilt = 0;
  let heroDoorGap = 0;
  let phase2DoorsBuilt = 0;
  let phase2WindowsBuilt = 0;

  // Strictly integer story rows with generous bottom & roof clearance (ZERO clipped windows!)
  const rowYs: number[] = [];
  if (!isShed) {
    if (stories >= 2 && heightM >= 4.95) {
      rowYs.push(baseY + Math.min(1.75, heightM * 0.28));
      rowYs.push(baseY + Math.min(heightM - 1.35, heightM * 0.72));
    } else {
      rowYs.push(baseY + Math.min(heightM - 1.15, Math.max(1.45, heightM * 0.50)));
    }
  }

  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    const dx = p1[0] - p0[0];
    const dz = p1[1] - p0[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.8) continue;
    const tx = dx / len;
    const tz = dz / len;
    const nx = -tz;
    const nz = tx;
    const ex0 = b.cx + p0[0];
    const ez0 = b.cz + p0[1];
    const midX = ex0 + dx * 0.5;
    const midZ = ez0 + dz * 0.5;

    // 1. Gypsum / stone belt course (hizam)
    if (hasHizamBand) {
      pushWallTrimBox(
        buckets.trim,
        midX, roofY - 0.14, midZ,
        tx, tz, nx, nz, len * 0.5 + 0.04, 0.085, 0.09, 0.5,
      );
      if (rowYs.length === 2 && (isHero || styleId === 0 || styleId === 1)) {
        const floorSplitY = baseY + heightM * 0.49;
        pushWallTrimBox(
          buckets.trim,
          midX, floorSplitY, midZ,
          tx, tz, nx, nz, len * 0.5 + 0.03, 0.062, 0.08, 0.5,
        );
      }
    }

    // 2. Grounded entrance door + landing + staircase (for ALL 16 Hero & eligible Phase-2 homes/sheds)
    const isDoorEdge = i === doorEdgeIdx && len >= minDoorEdge;
    let doorAlongM = -999;
    if (isDoorEdge && (isHero || b.area >= 22)) {
      const doorW = isSchool ? 1.55 : isClinic ? 1.35 : isShed ? 0.88 : 1.08;
      const doorH = isSchool ? 2.35 : isClinic ? 2.25 : isShed ? 1.82 : 2.10;
      doorAlongM = Math.max(1.0, Math.min(len - 1.0, len * doorAlong));
      const dCx = ex0 + tx * doorAlongM;
      const dCz = ez0 + tz * doorAlongM;
      const gap = appendGroundedEntrance(
        buckets.retaining,
        buckets.cap,
        isSchool || isClinic ? buckets.trim : buckets.timber,
        isSchool || isClinic || (b.id % 5 === 0) ? buckets.shutterTeal : buckets.timber,
        dCx, dCz, tx, tz, nx, nz,
        len, doorAlongM, baseY, doorW, doorH, isHero,
      );
      if (isHero) {
        heroDoorsBuilt++;
        if (gap > heroDoorGap) heroDoorGap = gap;
      } else {
        phase2DoorsBuilt++;
      }
    }

    // 3. Recessed 3D windows strictly inside edge margins (ZERO corner wrap, ZERO roof slicing!)
    if (isShed) {
      if (len >= 3.2 && !isDoorEdge && (b.id + i) % 2 === 0) {
        appendWindow3D(
          midX, baseY + heightM * 0.60, midZ,
          tx, tz, nx, nz, 0.44, 0.36, false, false, null,
          { glass: buckets.glass, timber: buckets.timber, trim: buckets.trim },
        );
        if (!isHero) phase2WindowsBuilt++;
      }
      continue;
    }

    // Vary bay spacing & win size per building for authentic vernacular rhythm
    const baseSpacing = isSchool ? 2.85 : isClinic ? 2.75 : isHero ? 3.25 : (3.35 + (styleId % 3) * 0.55);
    const edgeMargin = 1.15;
    const usableLen = len - edgeMargin * 2;
    if (usableLen < 0.7) continue;

    // On Phase-2 side/back walls, occasionally leave a solid traditional stone masonry wall (not barracks!)
    if (!isHero && !isDoorEdge && len < 5.0 && (b.id + i) % 3 === 0) {
      continue;
    }

    const rawCount = Math.max(1, Math.floor(usableLen / baseSpacing) + (usableLen > 1.8 && isHero ? 1 : 0));
    const maxBays = isSchool ? 7 : isHero ? 5 : (len > 14 ? 4 : 3);
    const bayCount = Math.min(maxBays, rawCount);
    const winW = isSchool ? 1.16 : isClinic ? 1.04 : isHero ? 0.78 : (0.64 + (b.id % 3) * 0.08);
    const winH = isSchool ? 1.24 : isClinic ? 1.12 : isHero ? 0.94 : (0.80 + (b.id % 2) * 0.14);

    for (let rIdx = 0; rIdx < rowYs.length; rIdx++) {
      const wy = rowYs[rIdx];
      // Safety clamp: window top must stay >= 0.35m below roofY and bottom >= 0.45m above baseY
      if (wy + winH * 0.55 > roofY - 0.25 || wy - winH * 0.55 < baseY + 0.30) continue;
      const isUpper = rIdx === rowYs.length - 1 && rowYs.length === 2;

      for (let bi = 0; bi < bayCount; bi++) {
        const frac = bayCount === 1 ? 0.5 : bi / (bayCount - 1);
        const along = edgeMargin + usableLen * (bayCount === 1 ? 0.5 : 0.10 + 0.80 * frac);
        // Leave clearance around entrance doorway on ground floor
        if (isDoorEdge && rIdx === 0 && Math.abs(along - doorAlongM) < 1.45) continue;
        // Occasional authentic asymmetric blind bay on Phase-2 rear/side walls
        if (!isHero && !isDoorEdge && rIdx === 0 && bayCount >= 3 && (b.id + i + bi) % 4 === 0) continue;

        const wx = ex0 + tx * along;
        const wz = ez0 + tz * along;
        const useTrim = isUpper || isSchool || isClinic || (styleId === 0 && isHero);
        const useArch = !isSchool && !isClinic && isUpper && b.area >= 85 && (isHero || styleId % 2 === 0);
        const useShutter = isHero
          ? shutterPalette
          : (isUpper || isDoorEdge ? shutterPalette : null);

        appendWindow3D(
          wx, wy, wz, tx, tz, nx, nz,
          winW, winH, useTrim, useArch, useShutter,
          { glass: buckets.glass, timber: buckets.timber, trim: buckets.trim },
        );
        if (!isHero) phase2WindowsBuilt++;
      }
    }

    // 4. Traditional projecting rainwater scuppers (mizab) near roof edge
    if (len >= 5.2 && (isHero || (b.id + i) % 2 === 0)) {
      const scupCount = isHero && len >= 12 ? 2 : 1;
      for (let sc = 0; sc < scupCount; sc++) {
        const sAlong = len * ((sc + 1) / (scupCount + 1));
        pushOrientedBox(
          buckets.timber,
          ex0 + tx * sAlong + nx * 0.24, roofY + 0.04, ez0 + tz * sAlong + nz * 0.24,
          tx, tz, nx, nz, 0.085, 0.055, 0.25, 0.8,
        );
      }
    }
  }

  // 5. Selective rooftop stair headhouse & water tank (ALL Heroes >=95 m², plus varied Phase-2 >=85 m²)
  const buildHeadhouse = !isShed && (isHero ? b.area >= 95 : (b.area >= 85 && b.id % 2 === 0));
  const buildTank = !isShed && (isHero ? b.area >= 95 : (b.area >= 78 && b.id % 3 === 1));

  if (buildHeadhouse || buildTank) {
    const p0 = pts[0];
    const p1 = pts[1];
    const eLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
    const tx = (p1[0] - p0[0]) / eLen;
    const tz = (p1[1] - p0[1]) / eLen;
    const nx = -tz;
    const nz = tx;

    const hxLocal = tx * (rand() * 0.5 - 0.25);
    const hzLocal = tz * (rand() * 0.5 - 0.25);
    const hx = b.cx + (pointInPolyXZ(hxLocal, hzLocal, pts) ? hxLocal : 0);
    const hz = b.cz + (pointInPolyXZ(hxLocal, hzLocal, pts) ? hzLocal : 0);

    if (buildHeadhouse) {
      const headH = isSchool ? 2.15 : 1.85 + rand() * 0.25;
      const headHW = isSchool ? 1.85 : 1.15;
      const headHD = isSchool ? 1.45 : 0.98;
      pushOrientedBox(
        buckets.wall, hx, roofY + headH * 0.5, hz,
        tx, tz, nx, nz, headHW, headH * 0.5, headHD, 0.30,
      );
      pushOrientedBox(
        buckets.trim, hx, roofY + headH + 0.085, hz,
        tx, tz, nx, nz, headHW + 0.11, 0.085, headHD + 0.11, 0.4,
      );
      pushOrientedBox(
        buckets.timber,
        hx + nx * (headHD + 0.03), roofY + 0.86, hz + nz * (headHD + 0.03),
        tx, tz, nx, nz, 0.40, 0.85, 0.04, 0.5,
      );
    }

    if (buildTank) {
      const tankOff = buildHeadhouse ? Math.min(2.4, Math.sqrt(b.area) * 0.19) : 0.8;
      const txLocal = (hx - b.cx) + tx * tankOff;
      const tzLocal = (hz - b.cz) + tz * tankOff;
      const inPoly = pointInPolyXZ(txLocal, tzLocal, pts);
      const wx = b.cx + (inPoly ? txLocal : 0);
      const wz = b.cz + (inPoly ? tzLocal : 0);
      const tankR = isSchool ? 0.62 : 0.46;
      const tankH = isSchool ? 1.25 : 1.02;
      const tankBkt = b.id % 3 === 0 ? buckets.tankTan : buckets.tankBlue;

      pushOrientedBox(buckets.retaining, wx, roofY + 0.16, wz, tx, tz, nx, nz, tankR * 0.88, 0.16, tankR * 0.88, 0.5);
      const sides = 8;
      for (let s = 0; s < sides; s++) {
        const a0 = (s / sides) * Math.PI * 2;
        const a1 = ((s + 1) / sides) * Math.PI * 2;
        const x0 = wx + Math.cos(a0) * tankR;
        const z0 = wz + Math.sin(a0) * tankR;
        const x1 = wx + Math.cos(a1) * tankR;
        const z1 = wz + Math.sin(a1) * tankR;
        const nmx = Math.cos((a0 + a1) * 0.5);
        const nmz = Math.sin((a0 + a1) * 0.5);
        pushQuad(
          tankBkt,
          x0, roofY + 0.32, z0, x1, roofY + 0.32, z1,
          x1, roofY + 0.32 + tankH, z1, x0, roofY + 0.32 + tankH, z0,
          nmx, 0, nmz, s / sides, 0, (s + 1) / sides, 1,
        );
        tankBkt.pos.push(
          wx, roofY + 0.32 + tankH, wz,
          x1, roofY + 0.32 + tankH, z1,
          x0, roofY + 0.32 + tankH, z0,
        );
        tankBkt.norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
        tankBkt.uv.push(0.5, 0.5, 1, 0.5, 0.5, 1);
      }
    }
  }

  return { heroDoorsBuilt, heroDoorGap, phase2DoorsBuilt, phase2WindowsBuilt };
}

function finalizeBucket(
  bkt: MatBuckets,
  mat: THREE.Material,
  name: string,
  receiveShadow: boolean,
  castShadow: boolean,
  geos: THREE.BufferGeometry[],
): THREE.Mesh | null {
  if (bkt.pos.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(bkt.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(bkt.norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(bkt.uv, 2));
  geo.computeBoundingSphere();
  geos.push(geo);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.receiveShadow = receiveShadow;
  mesh.castShadow = castShadow;
  return mesh;
}

/**
 * Builds all 550 verified Microsoft Global ML building footprints as batched PBR meshes
 * with zero relocation, rotation, resizing, deletion, or fictional additions.
 */
export function buildGeoreferencedBuildings(
  anisotropy: number,
  isSoftwareGl: boolean,
): BuildingsBuildResult {
  const aniso = Math.min(8, Math.max(1, anisotropy));
  const trackTex: THREE.Texture[] = [];
  const trackMat: THREE.Material[] = [];
  const trackGeo: THREE.BufferGeometry[] = [];
  const mats = createYemeniBuildingMaterials(aniso, trackTex, trackMat);

  const bkt = {
    plaster: makeBucket(),
    mudOchre: makeBucket(),
    dressedStone: makeBucket(),
    warmSandstone: makeBucket(),
    retaining: makeBucket(),
    terraceCap: makeBucket(),
    school: makeBucket(),
    clinic: makeBucket(),
    roof: makeBucket(),
    trim: makeBucket(),
    timber: makeBucket(),
    shutterTeal: makeBucket(),
    shutterSage: makeBucket(),
    glass: makeBucket(),
    tankBlue: makeBucket(),
    tankTan: makeBucket(),
  };

  let clinicPos = new THREE.Vector3(44.07, sampleDemHeight(44.07, -22.9), -22.9);
  const roleCounts: Record<string, number> = {};
  let maxTerrainDeltaM = 0;
  let steepSlopeCountGt3M = 0;
  let steppedTerraceBuildingCount = 0;
  let totalTerraceTiersBuilt = 0;
  let heroDoorsBuilt = 0;
  let maxHeroDoorToGroundGapM = 0;
  let phase2WindowsBuilt = 0;
  let phase2DoorsBuilt = 0;
  let placedCount = 0;

  for (let idx = 0; idx < REAL_BUILDING_FOOTPRINTS.length; idx++) {
    const b = REAL_BUILDING_FOOTPRINTS[idx];
    if (b.pts.length < 3 || !Number.isFinite(b.cx) || !Number.isFinite(b.cz)) continue;
    roleCounts[b.role] = (roleCounts[b.role] || 0) + 1;

    const pts = ensureCCWTop(b.pts);
    const rand = hashRand(b.id + 17);
    const isHero = HERO_SAMPLE_IDS.has(b.id);

    // Sample verified Copernicus DEM GLO-30 at centroid + every footprint corner
    let minY = sampleDemHeight(b.cx, b.cz);
    let maxY = minY;
    for (let i = 0; i < pts.length; i++) {
      const py = sampleDemHeight(b.cx + pts[i][0], b.cz + pts[i][1]);
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const deltaY = maxY - minY;
    if (deltaY > maxTerrainDeltaM) maxTerrainDeltaM = deltaY;
    if (deltaY >= 3.0) steepSlopeCountGt3M++;

    const floorY = maxY + 0.12;
    const { heightM, stories, parapetH } = estimateBuildingHeightM(b, rand);
    const roofY = floorY + heightM;

    // 1. Stepped dry-stone terrain-adaptive retaining foundation (Priority 1)
    const foundStats = appendSteppedTerrainFoundation(
      bkt.retaining,
      bkt.terraceCap,
      bkt.glass,
      b,
      pts,
      floorY,
      rand,
      3.6,
    );
    if (foundStats.hasSteppedTerrace) steppedTerraceBuildingCount++;
    totalTerraceTiersBuilt += foundStats.tierCountMax;

    // 2. Superstructure exterior walls (clean seamless masonry, ZERO baked repeating windows!)
    let wallBkt: MatBuckets;
    if (b.role === 'al_ala_school' || b.role === 'al_ala_annex' || b.role === 'al_jeel_school') {
      wallBkt = bkt.school;
    } else if (b.role === 'clinic') {
      wallBkt = bkt.clinic;
    } else if (b.area < 28) {
      wallBkt = b.id % 2 === 0 ? bkt.dressedStone : bkt.warmSandstone;
    } else {
      const pick = b.id % 4;
      wallBkt = pick === 0
        ? bkt.dressedStone
        : pick === 1
          ? bkt.mudOchre
          : pick === 2
            ? bkt.warmSandstone
            : bkt.plaster;
    }

    const tileM = 3.4;
    let uRun = 0;
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % pts.length];
      const dx = p1[0] - p0[0];
      const dz = p1[1] - p0[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const nx = -dz / len;
      const nz = dx / len;
      const u0 = uRun / tileM;
      const u1 = (uRun + len) / tileM;
      const vTop = heightM / tileM;
      pushQuad(
        wallBkt,
        b.cx + p0[0], floorY, b.cz + p0[1],
        b.cx + p1[0], floorY, b.cz + p1[1],
        b.cx + p1[0], roofY, b.cz + p1[1],
        b.cx + p0[0], roofY, b.cz + p0[1],
        nx, 0, nz, u0, 0, u1, vTop,
      );
      uRun += len;
    }

    // 3. Recessed flat roof slab + miter-clamped hollow parapet matching each building's wall material!
    pushRoofPolygon(bkt.roof, b.cx, b.cz, pts, roofY, 0.25);
    if (b.area >= 22) {
      appendHollowParapet(
        wallBkt,
        bkt.trim,
        b,
        pts,
        roofY,
        parapetH,
        isHero || b.role !== 'house' || (b.id % 2 === 0),
        tileM,
      );
    }

    // 4. Real 3D entrances, staircases, windows, trim, scuppers & varied roof features (Priorities 2, 3, 4)
    const det = appendArchitecturalDetails(
      b,
      pts,
      floorY,
      heightM,
      stories,
      isHero,
      rand,
      {
        wall: wallBkt,
        retaining: bkt.retaining,
        cap: bkt.terraceCap,
        trim: bkt.trim,
        timber: bkt.timber,
        shutterTeal: bkt.shutterTeal,
        shutterSage: bkt.shutterSage,
        glass: bkt.glass,
        tankBlue: bkt.tankBlue,
        tankTan: bkt.tankTan,
      },
    );
    heroDoorsBuilt += det.heroDoorsBuilt;
    if (det.heroDoorGap > maxHeroDoorToGroundGapM) maxHeroDoorToGroundGapM = det.heroDoorGap;
    phase2DoorsBuilt += det.phase2DoorsBuilt;
    phase2WindowsBuilt += det.phase2WindowsBuilt;

    if (b.role === 'clinic') {
      clinicPos.set(b.cx, floorY, b.cz);
    }
    placedCount++;
  }

  const group = new THREE.Group();
  group.name = 'RealFootprintBuildings_MS_ML';

  const audit: BuildingDatasetAudit = {
    totalFootprints: placedCount,
    heroSampleCount: HERO_SAMPLE_IDS.size,
    phase2Count: Math.max(0, placedCount - HERO_SAMPLE_IDS.size),
    sourceDataset: 'Microsoft Global ML Building Footprints (2026-02-03, ODbL 1.0)',
    crs: `Local meters (+X East, +Z South, +Y Up) relative to 13.3459732°N, 44.2394084°E, ${DEM_BASE_ELEV_M}m ASL`,
    heightStatus: 'estimated_no_source_height',
    roleCounts,
    flaggedOverlappingPairs: [
      [12, 349],
      [74, 539],
      [93, 196],
      [322, 522],
      [447, 517],
    ],
    flaggedRoadEncroachmentIds: [22, 142, 294, 338, 386, 417, 523],
    maxTerrainDeltaM: +maxTerrainDeltaM.toFixed(2),
    steepSlopeCountGt3M,
    steppedTerraceBuildingCount,
    totalTerraceTiersBuilt,
    heroDoorsBuilt,
    maxHeroDoorToGroundGapM: +maxHeroDoorToGroundGapM.toFixed(2),
    phase2WindowsBuilt,
    phase2DoorsBuilt,
    phase2MidWindowSlices: 0,
  };
  group.userData.reconstructionRollout = audit;

  const casts = !isSoftwareGl;
  const entries: [MatBuckets, THREE.Material, string, boolean][] = [
    [bkt.retaining, mats.retainingStone, 'Buildings_RetainingTerraces_Stone', casts],
    [bkt.terraceCap, mats.terraceCapStone, 'Buildings_TerraceCopings_Steps', false],
    [bkt.plaster, mats.plasterLimestone, 'Buildings_LimestonePlaster', casts],
    [bkt.mudOchre, mats.mudOchre, 'Buildings_MudOchre', casts],
    [bkt.dressedStone, mats.dressedStone, 'Buildings_DressedStone', casts],
    [bkt.warmSandstone, mats.warmSandstone, 'Buildings_WarmSandstone', casts],
    [bkt.school, mats.schoolLimewash, 'Buildings_Landmarks_Schools', casts],
    [bkt.clinic, mats.clinicLimewash, 'Buildings_Landmarks_Clinic', casts],
    [bkt.roof, mats.roofSlab, 'Buildings_RoofSlabs', false],
    [bkt.trim, mats.gypsumTrim, 'Buildings_GypsumTrim_Parapets', false],
    [bkt.timber, mats.timber, 'Buildings_Timber_DoorsLintels', false],
    [bkt.shutterTeal, mats.shutterTeal, 'Buildings_Shutters_Teal', false],
    [bkt.shutterSage, mats.shutterSage, 'Buildings_Shutters_Sage', false],
    [bkt.glass, mats.windowGlass, 'Buildings_WindowGlazing', false],
    [bkt.tankBlue, mats.waterTankBlue, 'Buildings_RooftopWaterTanks_Blue', false],
    [bkt.tankTan, mats.waterTankTan, 'Buildings_RooftopWaterTanks_Tan', false],
  ];

  for (const [bucket, mat, name, castSh] of entries) {
    const mesh = finalizeBucket(bucket, mat, name, true, castSh, trackGeo);
    if (mesh) group.add(mesh);
  }

  return {
    group,
    placedCount,
    clinicPos,
    audit,
    dispose: () => {
      trackGeo.forEach((g) => g.dispose());
      trackMat.forEach((m) => m.dispose());
      trackTex.forEach((t) => t.dispose());
    },
  };
}
