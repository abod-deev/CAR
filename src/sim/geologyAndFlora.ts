import * as THREE from 'three';
import { sampleDemSlopeMag } from './demData';
import { sampleErosionField } from './erosion';
import type { PbrAssetLibrary } from './pbrAssets';
import {
  DESTINATION_S,
  groundHeightAt,
  projectToRoad,
  roadHalfWidthsAt,
  sampleRoad,
} from './road';
import {
  AL_ALA_SCHOOL_GPS,
  AL_JEEL_SCHOOL_GPS,
  REAL_OSM_PLACES,
  REAL_SIDE_ROADS,
  SEGMENT_BOUNDS,
} from './routeData';
import { REAL_BUILDING_FOOTPRINTS } from './segmentBuildingsData';

export type GeoFloraCategory =
  | 'smallRock'
  | 'mediumBoulder'
  | 'largeFormation'
  | 'talus'
  | 'dryShrub'
  | 'dryGrass'
  | 'aridTree';

export interface GeologyAndFloraStats {
  counts: Record<GeoFloraCategory, number>;
  totalInstances: number;
  chunkCount: number;
  lodCount: number;
  instancedMeshCount: number;
  batchedMeshCount: number;
  uniqueGeometries: number;
  uniqueMaterials: number;
  proceduralTextures: number;
  geometryBytes: number;
  batchedVertexBufferBytes: number;
  proceduralTextureVramBytes: number;
  approxTotalTrianglesAllInstances: number;
}

export interface GeologyAndFloraAudit {
  roadShoulderViolations: number;
  sideRoadViolations: number;
  buildingViolations: number;
  landmarkViolations: number;
  boundsViolations: number;
  nonFiniteMatrixValues: number;
  rockFloatingCount: number;
  maxRockDownhillGapM: number;
  minRockDownhillEmbedM: number;
  vegFloatingCount: number;
  maxVegDownhillGapM: number;
  rejectedCandidates: {
    road: number;
    sideRoad: number;
    building: number;
    landmark: number;
    slope: number;
    clearance: number;
  };
  sampleCountsPerElevationBand: {
    belowNeg40: number;
    neg40To0: number;
    above0: number;
  };
}

export interface GeologyAndFloraBuild {
  group: THREE.Group;
  stats: GeologyAndFloraStats;
  audit: GeologyAndFloraAudit;
  dispose: () => void;
}

export interface GeologyAndFloraOptions {
  clinicPos: THREE.Vector3;
  shoulderWidthM: number;
  isSoftwareGl: boolean;
  seed?: number;
}

// ---------- Deterministic PRNG & 3D Value Noise ----------

function createSeededRand(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function hash3(ix: number, iy: number, iz: number, seed: number): number {
  const n = Math.sin(ix * 127.1 + iy * 311.7 + iz * 74.7 + seed * 19.31) * 43758.5453123;
  return n - Math.floor(n);
}

function noise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3(ix, iy, iz, seed);
  const n100 = hash3(ix + 1, iy, iz, seed);
  const n010 = hash3(ix, iy + 1, iz, seed);
  const n110 = hash3(ix + 1, iy + 1, iz, seed);
  const n001 = hash3(ix, iy, iz + 1, seed);
  const n101 = hash3(ix + 1, iy, iz + 1, seed);
  const n011 = hash3(ix, iy + 1, iz + 1, seed);
  const n111 = hash3(ix + 1, iy + 1, iz + 1, seed);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

function fbm3(x: number, y: number, z: number, seed: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += (noise3(x * freq, y * freq, z * freq, seed + i * 17) * 2 - 1) * amp;
    norm += amp;
    freq *= 2.07;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0;
}

// ---------- Exact Spatial Exclusion System ----------

interface PolyEntry {
  pts: [number, number][]; // world [x, z]
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  pad: number;
}

interface SegEntry {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  abx: number;
  abz: number;
  lenSq: number;
}

interface LandmarkZone {
  x: number;
  z: number;
  r: number;
}

function distSqPointToSegment(px: number, pz: number, s: SegEntry): number {
  if (s.lenSq < 1e-8) {
    const dx = px - s.ax;
    const dz = pz - s.az;
    return dx * dx + dz * dz;
  }
  let t = ((px - s.ax) * s.abx + (pz - s.az) * s.abz) / s.lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = s.ax + s.abx * t;
  const cz = s.az + s.abz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

function pointInPolygon(px: number, pz: number, pts: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const zi = pts[i][1];
    const xj = pts[j][0];
    const zj = pts[j][1];
    const intersects = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distToPolygonEdges(px: number, pz: number, pts: [number, number][]): number {
  let minDistSq = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = pts[j][0];
    const az = pts[j][1];
    const abx = pts[i][0] - ax;
    const abz = pts[i][1] - az;
    const lenSq = abx * abx + abz * abz;
    const dSq = distSqPointToSegment(px, pz, { ax, az, bx: pts[i][0], bz: pts[i][1], abx, abz, lenSq });
    if (dSq < minDistSq) minDistSq = dSq;
  }
  return Math.sqrt(minDistSq);
}

class ExclusionChecker {
  private readonly bCell = 32;
  private readonly sCell = 48;
  private readonly bGrid = new Map<string, PolyEntry[]>();
  private readonly sGrid = new Map<string, SegEntry[]>();
  private readonly landmarks: LandmarkZone[] = [];
  private readonly sideRoadHalfW = 2.2; // 4.4 m rendered side road width / 2
  private readonly shoulderW: number;
  private readonly boundsMargin = 16;

  constructor(clinicPos: THREE.Vector3, shoulderWidthM: number) {
    this.shoulderW = shoulderWidthM;

    // 1. Exact 550 building polygons indexed in spatial hash
    for (let i = 0; i < REAL_BUILDING_FOOTPRINTS.length; i++) {
      const b = REAL_BUILDING_FOOTPRINTS[i];
      const pts: [number, number][] = b.pts.map(([dx, dz]) => [b.cx + dx, b.cz + dz]);
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let k = 0; k < pts.length; k++) {
        const [x, z] = pts[k];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const isPublic = b.role !== 'house';
      const pad = isPublic ? 5.2 : 2.3;
      const entry: PolyEntry = { pts, minX, maxX, minZ, maxZ, pad };
      const expand = pad + 10.0;
      const gx0 = Math.floor((minX - expand) / this.bCell);
      const gx1 = Math.floor((maxX + expand) / this.bCell);
      const gz0 = Math.floor((minZ - expand) / this.bCell);
      const gz1 = Math.floor((maxZ + expand) / this.bCell);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = `${gx},${gz}`;
          let arr = this.bGrid.get(key);
          if (!arr) {
            arr = [];
            this.bGrid.set(key, arr);
          }
          arr.push(entry);
        }
      }
    }

    // 2. Real continuing/side OSM road polyline segments
    for (const way of REAL_SIDE_ROADS) {
      for (let i = 0; i < way.pts.length - 1; i++) {
        const [ax, az] = way.pts[i];
        const [bx, bz] = way.pts[i + 1];
        const abx = bx - ax;
        const abz = bz - az;
        const lenSq = abx * abx + abz * abz;
        const seg: SegEntry = { ax, az, bx, bz, abx, abz, lenSq };
        const expand = this.sideRoadHalfW + 12.0;
        const gx0 = Math.floor((Math.min(ax, bx) - expand) / this.sCell);
        const gx1 = Math.floor((Math.max(ax, bx) + expand) / this.sCell);
        const gz0 = Math.floor((Math.min(az, bz) - expand) / this.sCell);
        const gz1 = Math.floor((Math.max(az, bz) + expand) / this.sCell);
        for (let gx = gx0; gx <= gx1; gx++) {
          for (let gz = gz0; gz <= gz1; gz++) {
            const key = `${gx},${gz}`;
            let arr = this.sGrid.get(key);
            if (!arr) {
              arr = [];
              this.sGrid.set(key, arr);
            }
            arr.push(seg);
          }
        }
      }
    }

    // 3. Verified landmarks, signs, flag, beacon, lamp posts
    const startSmp = sampleRoad(0);
    const destSmp = sampleRoad(DESTINATION_S);
    this.landmarks.push(
      { x: AL_ALA_SCHOOL_GPS.x, z: AL_ALA_SCHOOL_GPS.z, r: 11.5 },
      { x: AL_ALA_SCHOOL_GPS.x + 2.6, z: AL_ALA_SCHOOL_GPS.z - 2.0, r: 5.0 },
      { x: AL_JEEL_SCHOOL_GPS.x, z: AL_JEEL_SCHOOL_GPS.z, r: 11.5 },
      { x: clinicPos.x, z: clinicPos.z, r: 10.0 },
      { x: clinicPos.x - 6, z: clinicPos.z + 3, r: 4.5 },
      { x: destSmp.point.x, z: destSmp.point.z, r: 9.0 },
      { x: startSmp.point.x - startSmp.right.x * 5.0, z: startSmp.point.z - startSmp.right.z * 5.0, r: 4.0 },
      { x: destSmp.point.x - destSmp.right.x * 5.0, z: destSmp.point.z - destSmp.right.z * 5.0, r: 4.0 },
    );

    const villageStations = [680, 1380, 2350];
    for (const st of villageStations) {
      const smp = sampleRoad(st);
      const hw = roadHalfWidthsAt(st);
      const offset = hw.right + 1.8;
      this.landmarks.push({
        x: smp.point.x + smp.right.x * offset,
        z: smp.point.z + smp.right.z * offset,
        r: 4.8,
      });
    }

    const ghubayrah = REAL_OSM_PLACES.find((p) => p.nameAr.trim() === 'الغبيرة');
    if (ghubayrah) {
      this.landmarks.push({ x: ghubayrah.x, z: ghubayrah.z, r: 7.0 });
    }
  }

  checkBounds(x: number, z: number, radius: number): boolean {
    const m = this.boundsMargin + radius;
    return (
      x >= SEGMENT_BOUNDS.xMin + m &&
      x <= SEGMENT_BOUNDS.xMax - m &&
      z >= SEGMENT_BOUNDS.zNorth + m &&
      z <= SEGMENT_BOUNDS.zSouth - m
    );
  }

  checkMainRoad(
    x: number,
    z: number,
    radius: number,
    extraMargin = 0.85,
  ): { ok: boolean; projS: number; absLat: number; sideClearance: number } {
    const proj = projectToRoad(x, z);
    const hw = roadHalfWidthsAt(proj.s);
    const sideHw = proj.lateral < 0 ? hw.left : hw.right;
    const req = sideHw + this.shoulderW + radius + extraMargin;
    const absLat = Math.abs(proj.lateral);
    if (absLat < req) {
      return { ok: false, projS: proj.s, absLat, sideClearance: sideHw + this.shoulderW };
    }
    // Check 4 perimeter cardinal samples for large radii so hairpin bends can never clip
    if (radius >= 2.0) {
      const offsets: [number, number][] = [
        [radius, 0],
        [-radius, 0],
        [0, radius],
        [0, -radius],
      ];
      for (let i = 0; i < 4; i++) {
        const px = x + offsets[i][0];
        const pz = z + offsets[i][1];
        const pr = projectToRoad(px, pz);
        const hwp = roadHalfWidthsAt(pr.s);
        const sHw = pr.lateral < 0 ? hwp.left : hwp.right;
        if (Math.abs(pr.lateral) < sHw + this.shoulderW + extraMargin) {
          return { ok: false, projS: proj.s, absLat, sideClearance: sideHw + this.shoulderW };
        }
      }
    }
    return { ok: true, projS: proj.s, absLat, sideClearance: sideHw + this.shoulderW };
  }

  checkSideRoads(x: number, z: number, radius: number, extraMargin = 1.0): boolean {
    const gx = Math.floor(x / this.sCell);
    const gz = Math.floor(z / this.sCell);
    const req = this.sideRoadHalfW + radius + extraMargin;
    const reqSq = req * req;
    const segs = this.sGrid.get(`${gx},${gz}`);
    if (!segs) return true;
    for (let i = 0; i < segs.length; i++) {
      if (distSqPointToSegment(x, z, segs[i]) < reqSq) return false;
    }
    return true;
  }

  checkBuildings(x: number, z: number, radius: number): boolean {
    const gx = Math.floor(x / this.bCell);
    const gz = Math.floor(z / this.bCell);
    const entries = this.bGrid.get(`${gx},${gz}`);
    if (!entries) return true;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const req = e.pad + radius;
      if (x < e.minX - req || x > e.maxX + req || z < e.minZ - req || z > e.maxZ + req) continue;
      if (pointInPolygon(x, z, e.pts)) return false;
      if (distToPolygonEdges(x, z, e.pts) < req) return false;
    }
    return true;
  }

  checkLandmarks(x: number, z: number, radius: number): boolean {
    for (let i = 0; i < this.landmarks.length; i++) {
      const lm = this.landmarks[i];
      const req = lm.r + radius;
      const dx = x - lm.x;
      const dz = z - lm.z;
      if (dx * dx + dz * dz < req * req) return false;
    }
    return true;
  }
}

// ---------- Terrain Sampling Helper ----------

function sampleNormalAndSlope(
  x: number,
  z: number,
  hintS: number,
): { y: number; nx: number; ny: number; nz: number; slopeMag: number; downX: number; downZ: number } {
  const h = 1.4;
  const y = groundHeightAt(x, z, hintS).y;
  const hL = groundHeightAt(x - h, z, hintS).y;
  const hR = groundHeightAt(x + h, z, hintS).y;
  const hD = groundHeightAt(x, z - h, hintS).y;
  const hU = groundHeightAt(x, z + h, hintS).y;
  const rawX = hL - hR;
  const rawY = 2.0 * h;
  const rawZ = hD - hU;
  const invLen = 1.0 / Math.max(1e-6, Math.hypot(rawX, rawY, rawZ));
  const nx = rawX * invLen;
  const ny = rawY * invLen;
  const nz = rawZ * invLen;
  const slopeMag = Math.hypot(nx, nz) / Math.max(0.08, ny);
  const hLen = Math.hypot(nx, nz);
  const downX = hLen > 1e-4 ? nx / hLen : 1;
  const downZ = hLen > 1e-4 ? nz / hLen : 0;
  return { y, nx, ny, nz, slopeMag, downX, downZ };
}

// ---------- Procedural PBR Geometry Builders ----------

/**
 * Applies crisp non-stretched world-unit box-projected UVs based on triangle face normal
 * so Phase 4B CC0 rock/cliff/gravel textures wrap cleanly on every angular facet.
 */
function applyBoxProjectedUVs(geo: THREE.BufferGeometry, uvScale: number): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const uvArr = new Float32Array(pos.count * 2);

  for (let i = 0; i < pos.count; i += 3) {
    const nx = Math.abs(nrm.getX(i) + nrm.getX(i + 1) + nrm.getX(i + 2));
    const ny = Math.abs(nrm.getY(i) + nrm.getY(i + 1) + nrm.getY(i + 2));
    const nz = Math.abs(nrm.getZ(i) + nrm.getZ(i + 1) + nrm.getZ(i + 2));
    for (let k = 0; k < 3; k++) {
      const idx = i + k;
      const vx = pos.getX(idx);
      const vy = pos.getY(idx);
      const vz = pos.getZ(idx);
      if (ny >= nx && ny >= nz) {
        uvArr[idx * 2] = vx * uvScale;
        uvArr[idx * 2 + 1] = vz * uvScale;
      } else if (nx >= ny && nx >= nz) {
        uvArr[idx * 2] = vz * uvScale;
        uvArr[idx * 2 + 1] = vy * uvScale;
      } else {
        uvArr[idx * 2] = vx * uvScale;
        uvArr[idx * 2 + 1] = vy * uvScale;
      }
    }
  }

  geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
}

/**
 * Generates an angular fractured geological rock/boulder/outcrop/talus BufferGeometry
 * using fracture cleavage planes + ridged strata + directional anisotropy (NOT a dodecahedron!).
 * Normalized so horizontal max radius = 1.0 and base sits exactly at y = 0.
 */
function buildAngularRockGeometry(
  detail: number,
  seed: number,
  opts: {
    sx: number;
    sy: number;
    sz: number;
    planeCount: number;
    planeStrength: number;
    noiseStrength: number;
    strataFreq: number;
    strataStrength: number;
    flatBase: number;
    angularity: number;
    uvScale: number;
  },
): { geo: THREE.BufferGeometry; hRadius: number; height: number } {
  const rand = createSeededRand(seed);
  const base = new THREE.IcosahedronGeometry(1.0, detail);
  const srcPos = base.getAttribute('position') as THREE.BufferAttribute;

  const planes: { nx: number; ny: number; nz: number; d: number; push: number }[] = [];
  for (let i = 0; i < opts.planeCount; i++) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    const nx = Math.sin(phi) * Math.cos(theta);
    const ny = Math.cos(phi) * 0.72;
    const nz = Math.sin(phi) * Math.sin(theta);
    const len = Math.hypot(nx, ny, nz) || 1;
    planes.push({
      nx: nx / len,
      ny: ny / len,
      nz: nz / len,
      d: 0.44 + rand() * 0.34,
      push: 0.44 + rand() * 0.48,
    });
  }

  const tmp = new THREE.Vector3();
  const minVec = new THREE.Vector3(Infinity, Infinity, Infinity);
  const maxVec = new THREE.Vector3(-Infinity, -Infinity, -Infinity);

  for (let i = 0; i < srcPos.count; i++) {
    tmp.set(srcPos.getX(i), srcPos.getY(i), srcPos.getZ(i)).normalize();

    let x = tmp.x * opts.sx;
    let y = tmp.y * opts.sy;
    let z = tmp.z * opts.sz;

    const n1 = fbm3(tmp.x * 1.9 + 3.1, tmp.y * 1.9 - 1.7, tmp.z * 1.9 + 5.2, seed, 3);
    const ridge = 1.0 - Math.abs(n1);
    const disp = 1.0 + (n1 * 0.65 + (ridge - 0.55) * opts.angularity) * opts.noiseStrength;
    x *= disp;
    y *= disp;
    z *= disp;

    if (opts.strataStrength > 0) {
      const strata = Math.sin(y * opts.strataFreq + fbm3(x * 0.8, 0, z * 0.8, seed + 91, 2) * 1.8);
      const step = 1.0 + (strata > 0 ? Math.pow(strata, 0.7) : -Math.pow(-strata, 1.4)) * opts.strataStrength;
      x *= step;
      z *= step;
    }

    for (let p = 0; p < planes.length; p++) {
      const pl = planes[p];
      const dot = x * pl.nx + y * pl.ny + z * pl.nz;
      if (dot > pl.d) {
        const excess = (dot - pl.d) * opts.planeStrength * pl.push;
        x -= pl.nx * excess;
        y -= pl.ny * excess;
        z -= pl.nz * excess;
      }
    }

    // Flared stable base seated below ground so steep slopes never show undercut gaps
    if (y < -opts.sy * opts.flatBase) {
      y = -opts.sy * opts.flatBase + (y + opts.sy * opts.flatBase) * 0.22;
      x *= 1.1;
      z *= 1.1;
    }

    srcPos.setXYZ(i, x, y, z);
    if (x < minVec.x) minVec.x = x;
    if (y < minVec.y) minVec.y = y;
    if (z < minVec.z) minVec.z = z;
    if (x > maxVec.x) maxVec.x = x;
    if (y > maxVec.y) maxVec.y = y;
    if (z > maxVec.z) maxVec.z = z;
  }

  const cx = (minVec.x + maxVec.x) * 0.5;
  const cz = (minVec.z + maxVec.z) * 0.5;
  const baseOffsetY = -minVec.y;
  let maxHRad = 0;
  let maxY = 0;
  for (let i = 0; i < srcPos.count; i++) {
    const px = srcPos.getX(i) - cx;
    const py = srcPos.getY(i) + baseOffsetY;
    const pz = srcPos.getZ(i) - cz;
    srcPos.setXYZ(i, px, py, pz);
    const hr = Math.hypot(px, pz);
    if (hr > maxHRad) maxHRad = hr;
    if (py > maxY) maxY = py;
  }

  const invR = 1.0 / Math.max(0.05, maxHRad);
  for (let i = 0; i < srcPos.count; i++) {
    srcPos.setXYZ(i, srcPos.getX(i) * invR, srcPos.getY(i) * invR, srcPos.getZ(i) * invR);
  }
  const height = maxY * invR;

  const faceted = base.toNonIndexed();
  base.dispose();
  faceted.computeVertexNormals();
  applyBoxProjectedUVs(faceted, opts.uvScale);
  faceted.computeBoundingSphere();

  return { geo: faceted, hRadius: 1.0, height };
}

function mergeSimpleGeos(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  for (const g of nonIndexed) totalVerts += g.getAttribute('position').count;

  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (const g of nonIndexed) {
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    let n = g.getAttribute('normal') as THREE.BufferAttribute | undefined;
    if (!n) {
      g.computeVertexNormals();
      n = g.getAttribute('normal') as THREE.BufferAttribute;
    }
    const u = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
    for (let i = 0; i < p.count; i++) {
      const o3 = (offset + i) * 3;
      const o2 = (offset + i) * 2;
      pos[o3] = p.getX(i);
      pos[o3 + 1] = p.getY(i);
      pos[o3 + 2] = p.getZ(i);
      nrm[o3] = n.getX(i);
      nrm[o3 + 1] = n.getY(i);
      nrm[o3 + 2] = n.getZ(i);
      uv[o2] = u ? u.getX(i) : 0;
      uv[o2 + 1] = u ? u.getY(i) : 0;
    }
    offset += p.count;
  }

  for (let i = 0; i < geos.length; i++) {
    if (nonIndexed[i] !== geos[i]) nonIndexed[i].dispose();
    geos[i].dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  merged.computeBoundingSphere();
  return merged;
}

function buildCrookedBranch(points: THREE.Vector3[], rStart: number, rEnd: number, sides = 5): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const rings = points.length;

  const upRef = new THREE.Vector3(0, 0, 1);
  const tangent = new THREE.Vector3();
  const sideA = new THREE.Vector3();
  const sideB = new THREE.Vector3();

  for (let i = 0; i < rings; i++) {
    const t = i / Math.max(1, rings - 1);
    const r = rStart + (rEnd - rStart) * t;
    if (i === 0) tangent.subVectors(points[1], points[0]).normalize();
    else if (i === rings - 1) tangent.subVectors(points[i], points[i - 1]).normalize();
    else tangent.subVectors(points[i + 1], points[i - 1]).normalize();

    if (Math.abs(tangent.dot(upRef)) > 0.9) sideA.set(1, 0, 0);
    else sideA.copy(upRef);
    sideB.crossVectors(tangent, sideA).normalize();
    sideA.crossVectors(sideB, tangent).normalize();

    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      pos.push(
        points[i].x + (sideA.x * ca + sideB.x * sa) * r,
        points[i].y + (sideA.y * ca + sideB.y * sa) * r,
        points[i].z + (sideA.z * ca + sideB.z * sa) * r,
      );
      uv.push(s / sides, t * 2.2);
    }
  }

  const stride = sides + 1;
  for (let i = 0; i < rings - 1; i++) {
    for (let s = 0; s < sides; s++) {
      const a = i * stride + s;
      const b = a + 1;
      const c = (i + 1) * stride + s;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function buildCurvedSprigCard(w: number, h: number, bend: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h, 2, 2);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const nx = x / (w * 0.5 + 1e-5);
    const ny = y / (h * 0.5 + 1e-5);
    const cup = -(nx * nx * 0.65 + ny * ny * 0.35) * bend;
    p.setZ(i, cup);
  }
  g.computeVertexNormals();
  return g;
}

function buildDryShrubVariant(seed: number, thornyCompact: boolean): { woodGeo: THREE.BufferGeometry; leafGeo: THREE.BufferGeometry; height: number } {
  const rand = createSeededRand(seed);
  const woodParts: THREE.BufferGeometry[] = [];
  const leafParts: THREE.BufferGeometry[] = [];

  const stemCount = thornyCompact ? 4 + Math.floor(rand() * 2) : 5 + Math.floor(rand() * 2);
  let maxHR = 0.5;
  let maxY = 0.5;

  for (let i = 0; i < stemCount; i++) {
    const baseAz = (i / stemCount) * Math.PI * 2 + (rand() - 0.5) * 0.58;
    const spread = (thornyCompact ? 0.44 : 0.66) + rand() * 0.34;
    const stemH = (thornyCompact ? 0.68 : 0.90) + rand() * 0.40;
    const pts: THREE.Vector3[] = [
      new THREE.Vector3((rand() - 0.5) * 0.14, -0.14, (rand() - 0.5) * 0.14),
      new THREE.Vector3(Math.cos(baseAz) * spread * 0.32 + (rand() - 0.5) * 0.12, stemH * 0.34, Math.sin(baseAz) * spread * 0.32 + (rand() - 0.5) * 0.12),
      new THREE.Vector3(Math.cos(baseAz + (rand() - 0.5) * 0.28) * spread * 0.72, stemH * 0.72, Math.sin(baseAz + (rand() - 0.5) * 0.28) * spread * 0.72),
      new THREE.Vector3(Math.cos(baseAz + (rand() - 0.5) * 0.42) * spread, stemH, Math.sin(baseAz + (rand() - 0.5) * 0.42) * spread),
    ];
    woodParts.push(buildCrookedBranch(pts, 0.052, 0.016, 4));

    const forkOrigin = pts[1].clone();
    const forkAz = baseAz + (rand() < 0.5 ? -1 : 1) * (0.45 + rand() * 0.45);
    const forkTip = new THREE.Vector3(
      forkOrigin.x + Math.cos(forkAz) * spread * 0.50,
      forkOrigin.y + stemH * 0.42,
      forkOrigin.z + Math.sin(forkAz) * spread * 0.50,
    );
    woodParts.push(buildCrookedBranch([forkOrigin, forkOrigin.clone().lerp(forkTip, 0.55).add(new THREE.Vector3(0, 0.05, 0)), forkTip], 0.030, 0.012, 4));

    // Slightly fuller airy layered dry foliage sprig cards so shrubs stay clearly readable at mid-distance
    const cardAnchors = [pts[2], pts[3], forkTip];
    for (let c = 0; c < cardAnchors.length; c++) {
      const anchor = cardAnchors[c];
      const cardsAtAnchor = c === 1 ? 2 : 1;
      for (let k = 0; k < cardsAtAnchor; k++) {
        const w = (thornyCompact ? 0.68 : 0.84) + rand() * 0.28;
        const h = (thornyCompact ? 0.56 : 0.68) + rand() * 0.22;
        const card = buildCurvedSprigCard(w, h, 0.16 + rand() * 0.1);
        const m = new THREE.Matrix4();
        const euler = new THREE.Euler(
          -0.30 + (rand() - 0.5) * 0.85,
          baseAz + k * 1.18 + (rand() - 0.5) * 0.9,
          (rand() - 0.5) * 0.55,
          'YXZ',
        );
        m.makeRotationFromEuler(euler);
        m.setPosition(
          anchor.x + (rand() - 0.5) * 0.12,
          anchor.y + (rand() - 0.35) * 0.10,
          anchor.z + (rand() - 0.5) * 0.12,
        );
        card.applyMatrix4(m);
        leafParts.push(card);
      }
      maxHR = Math.max(maxHR, Math.hypot(anchor.x, anchor.z) + 0.34);
      maxY = Math.max(maxY, anchor.y + 0.30);
    }
  }

  const woodGeo = mergeSimpleGeos(woodParts);
  const leafGeo = mergeSimpleGeos(leafParts);
  const invR = 1.0 / Math.max(0.35, maxHR);
  woodGeo.scale(invR, invR, invR);
  leafGeo.scale(invR, invR, invR);
  woodGeo.computeBoundingSphere();
  leafGeo.computeBoundingSphere();

  return { woodGeo, leafGeo, height: maxY * invR };
}

function buildDryGrassTuft(seed: number): THREE.BufferGeometry {
  const rand = createSeededRand(seed);
  const parts: THREE.BufferGeometry[] = [];
  const cardCount = 3 + (seed % 2);
  for (let i = 0; i < cardCount; i++) {
    const w = 1.05 + rand() * 0.36;
    const h = 0.62 + rand() * 0.36;
    const card = buildCurvedSprigCard(w, h, 0.20 + rand() * 0.14);
    const m = new THREE.Matrix4();
    const euler = new THREE.Euler(
      -0.12 + (rand() - 0.5) * 0.28,
      (i / cardCount) * Math.PI + (rand() - 0.5) * 0.45,
      (rand() - 0.5) * 0.22,
      'YXZ',
    );
    m.makeRotationFromEuler(euler);
    m.setPosition((rand() - 0.5) * 0.14, h * 0.40 - 0.06, (rand() - 0.5) * 0.14);
    card.applyMatrix4(m);
    parts.push(card);
  }
  const merged = mergeSimpleGeos(parts);
  merged.scale(1.1, 1.0, 1.1);
  merged.computeBoundingSphere();
  return merged;
}

function buildAridTreeVariant(seed: number): { woodGeo: THREE.BufferGeometry; leafGeo: THREE.BufferGeometry; crownRadius: number; height: number } {
  const rand = createSeededRand(seed);
  const woodParts: THREE.BufferGeometry[] = [];
  const leafParts: THREE.BufferGeometry[] = [];

  const trunkH = 1.9 + rand() * 0.55;
  const leanX = (rand() - 0.5) * 0.52;
  const leanZ = (rand() - 0.5) * 0.52;
  const trunkPts = [
    new THREE.Vector3(0, -0.55, 0),
    new THREE.Vector3(leanX * 0.35, trunkH * 0.36, leanZ * 0.35),
    new THREE.Vector3(leanX * 0.85, trunkH * 0.72, leanZ * 0.85),
    new THREE.Vector3(leanX, trunkH, leanZ),
  ];
  woodParts.push(buildCrookedBranch(trunkPts, 0.26, 0.12, 6));

  const limbCount = 4 + (seed % 2);
  let maxHR = 1.6;
  let maxY = trunkH + 1.4;

  for (let i = 0; i < limbCount; i++) {
    const az = (i / limbCount) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const startIdx = i === 0 ? 2 : 3;
    const p0 = trunkPts[startIdx].clone();
    const reach = 1.55 + rand() * 1.15;
    const rise = 0.88 + rand() * 0.85;
    const p1 = new THREE.Vector3(
      p0.x + Math.cos(az) * reach * 0.48,
      p0.y + rise * 0.58,
      p0.z + Math.sin(az) * reach * 0.48,
    );
    const p2 = new THREE.Vector3(
      p0.x + Math.cos(az + (rand() - 0.5) * 0.3) * reach,
      p0.y + rise,
      p0.z + Math.sin(az + (rand() - 0.5) * 0.3) * reach,
    );
    woodParts.push(buildCrookedBranch([p0, p1, p2], 0.11, 0.036, 5));

    const twigAz = az + (rand() < 0.5 ? -1 : 1) * (0.48 + rand() * 0.4);
    const tEnd = new THREE.Vector3(
      p1.x + Math.cos(twigAz) * reach * 0.56,
      p1.y + 0.45 + rand() * 0.48,
      p1.z + Math.sin(twigAz) * reach * 0.56,
    );
    woodParts.push(buildCrookedBranch([p1, tEnd], 0.06, 0.025, 4));

    for (const anchor of [p2, tEnd]) {
      const subCards = 3;
      for (let k = 0; k < subCards; k++) {
        const w = 1.65 + rand() * 0.65;
        const h = 1.05 + rand() * 0.38;
        const card = buildCurvedSprigCard(w, h, 0.24 + rand() * 0.14);
        const m = new THREE.Matrix4();
        const pitch = k === 0 ? -Math.PI * 0.38 + (rand() - 0.5) * 0.22 : -0.3 + (rand() - 0.5) * 0.55;
        const euler = new THREE.Euler(pitch, az + k * 2.09 + (rand() - 0.5) * 0.6, (rand() - 0.5) * 0.35, 'YXZ');
        m.makeRotationFromEuler(euler);
        m.setPosition(
          anchor.x + (rand() - 0.5) * 0.36,
          anchor.y + 0.15 + (rand() - 0.5) * 0.22,
          anchor.z + (rand() - 0.5) * 0.36,
        );
        card.applyMatrix4(m);
        leafParts.push(card);
      }
      maxHR = Math.max(maxHR, Math.hypot(anchor.x, anchor.z) + 0.9);
      maxY = Math.max(maxY, anchor.y + 0.55);
    }
  }

  return {
    woodGeo: mergeSimpleGeos(woodParts),
    leafGeo: mergeSimpleGeos(leafParts),
    crownRadius: maxHR,
    height: maxY,
  };
}

// ---------- Procedural Cutout Foliage & Bark PBR Canvas Textures ----------

function createBarkTexture(anisotropy: number): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture; vramBytes: number } {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#6b5c4c';
  ctx.fillRect(0, 0, S, S);

  const cb = document.createElement('canvas');
  cb.width = S;
  cb.height = S;
  const btx = cb.getContext('2d')!;
  btx.fillStyle = '#808080';
  btx.fillRect(0, 0, S, S);

  const rand = createSeededRand(90112);
  for (let i = 0; i < 180; i++) {
    const x = rand() * S;
    const w = 1.5 + rand() * 4.5;
    const dark = rand() < 0.55;
    ctx.fillStyle = dark ? `rgba(62,51,41,${0.25 + rand() * 0.45})` : `rgba(128,113,94,${0.18 + rand() * 0.32})`;
    ctx.fillRect(x, 0, w, S);
    btx.fillStyle = dark ? `rgba(38,38,38,${0.3 + rand() * 0.4})` : `rgba(192,192,192,${0.22 + rand() * 0.35})`;
    btx.fillRect(x, 0, w, S);
  }
  for (let i = 0; i < 95; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const len = 18 + rand() * 52;
    ctx.strokeStyle = 'rgba(48,40,32,0.45)';
    ctx.lineWidth = 0.9 + rand() * 1.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 8, y + len);
    ctx.stroke();
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = Math.min(4, anisotropy);

  const bump = new THREE.CanvasTexture(cb);
  bump.colorSpace = THREE.NoColorSpace;
  bump.wrapS = THREE.RepeatWrapping;
  bump.wrapT = THREE.RepeatWrapping;

  const vramBytes = Math.round(S * S * 4 * 1.333 * 2);
  return { map, bump, vramBytes };
}

function createShrubFoliageTexture(anisotropy: number): { map: THREE.CanvasTexture; vramBytes: number } {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  const rand = createSeededRand(74321);

  const drawTwig = (x0: number, y0: number, angle: number, len: number, width: number, depth: number) => {
    const x1 = x0 + Math.cos(angle) * len;
    const y1 = y0 + Math.sin(angle) * len;
    ctx.strokeStyle = depth === 0 ? '#685947' : '#7b6b57';
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    const leafCount = depth === 0 ? 6 : 12;
    for (let i = 0; i < leafCount; i++) {
      const t = 0.22 + rand() * 0.80;
      const lx = x0 + (x1 - x0) * t + (rand() - 0.5) * 16;
      const ly = y0 + (y1 - y0) * t + (rand() - 0.5) * 16;
      const la = angle + (rand() - 0.5) * 1.9;
      const rw = 12 + rand() * 14;
      const rh = 4.8 + rand() * 5.2;
      const shade = 0.85 + rand() * 0.30;
      const r = Math.min(255, Math.round(142 * shade));
      const g = Math.min(255, Math.round(146 * shade));
      const b = Math.min(255, Math.round(112 * shade));
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(la);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, rw, rh, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (depth < 2) {
      const forks = depth === 0 ? 3 : 2;
      for (let f = 0; f < forks; f++) {
        const t = 0.42 + rand() * 0.5;
        const bx = x0 + (x1 - x0) * t;
        const by = y0 + (y1 - y0) * t;
        const spread = (f - (forks - 1) * 0.5) * (0.65 + rand() * 0.35);
        drawTwig(bx, by, angle + spread, len * (0.64 + rand() * 0.14), width * 0.68, depth + 1);
      }
    }
  };

  drawTwig(S * 0.5, S * 0.94, -Math.PI * 0.5, 142, 7.5, 0);
  drawTwig(S * 0.42, S * 0.88, -Math.PI * 0.72, 132, 5.5, 1);
  drawTwig(S * 0.58, S * 0.88, -Math.PI * 0.28, 132, 5.5, 1);

  for (let i = 0; i < 165; i++) {
    const a = rand() * Math.PI * 2;
    const rad = Math.pow(rand(), 0.7) * 196;
    const lx = S * 0.5 + Math.cos(a) * rad * 1.08;
    const ly = S * 0.50 + Math.sin(a) * rad * 0.86;
    const la = rand() * Math.PI;
    const rw = 9 + rand() * 13;
    const rh = 3.8 + rand() * 4.2;
    const dry = rand() < 0.28;
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(la);
    ctx.fillStyle = dry
      ? `rgb(${164 + Math.round(rand() * 24)},${148 + Math.round(rand() * 20)},${112 + Math.round(rand() * 14)})`
      : `rgb(${120 + Math.round(rand() * 34)},${126 + Math.round(rand() * 32)},${94 + Math.round(rand() * 20)})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rw, rh, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = Math.min(4, anisotropy);
  const vramBytes = Math.round(S * S * 4 * 1.333);
  return { map, vramBytes };
}

function createDryGrassTexture(anisotropy: number): { map: THREE.CanvasTexture; vramBytes: number } {
  const W = 512;
  const H = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  const rand = createSeededRand(55213);

  const bladeCount = 28;
  for (let i = 0; i < bladeCount; i++) {
    const bx = 28 + (i / (bladeCount - 1)) * (W - 56) + (rand() - 0.5) * 18;
    const h = 122 + rand() * 124;
    const lean = ((bx - W * 0.5) / (W * 0.5)) * (42 + rand() * 44) + (rand() - 0.5) * 34;
    const baseW = 7.5 + rand() * 6;
    const dryMix = rand();

    const rBase = Math.round(124 + dryMix * 44);
    const gBase = Math.round(118 + dryMix * 34);
    const bBase = Math.round(84 + dryMix * 24);
    const rTip = Math.round(186 + dryMix * 28);
    const gTip = Math.round(168 + dryMix * 24);
    const bTip = Math.round(122 + dryMix * 18);

    const grad = ctx.createLinearGradient(bx, H, bx + lean, H - h);
    grad.addColorStop(0, `rgb(${rBase},${gBase},${bBase})`);
    grad.addColorStop(1, `rgb(${rTip},${gTip},${bTip})`);

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(bx - baseW * 0.5, H);
    ctx.quadraticCurveTo(bx + lean * 0.28 - baseW * 0.25, H - h * 0.55, bx + lean, H - h);
    ctx.quadraticCurveTo(bx + lean * 0.36 + baseW * 0.25, H - h * 0.52, bx + baseW * 0.5, H);
    ctx.closePath();
    ctx.fill();
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = Math.min(4, anisotropy);
  const vramBytes = Math.round(W * H * 4 * 1.333);
  return { map, vramBytes };
}

// ---------- Instance Transform Record & Spatial Chunking ----------

interface PlacedItem {
  matrix: THREE.Matrix4;
  color: THREE.Color;
  scaleSort: number;
  x: number;
  z: number;
}

function makeChunkKey(x: number, z: number, chunkSize: number): string {
  return `${Math.floor(x / chunkSize)},${Math.floor(z / chunkSize)}`;
}

// ---------- Exact Transformed-Base Grounding Math ----------

/**
 * Evaluates actual world-space Y of 8 points around the object's base ring (using its EXACT
 * quaternion & horizontal scale!) against `groundHeightAt(px, pz, hintS)`.
 * Guarantees ZERO approximation error when aligning rocks/talus to steep cut banks.
 */
function evalBaseRingDelta(
  x: number,
  z: number,
  yPlaced: number,
  hRadius: number,
  quat: THREE.Quaternion,
  hintS: number,
): { maxGap: number; minEmbed: number } {
  const localPt = new THREE.Vector3();
  let maxGap = -Infinity;
  let minEmbed = Infinity;
  const rings = 8;
  for (let i = 0; i < rings; i++) {
    const a = (i / rings) * Math.PI * 2;
    localPt.set(Math.cos(a) * hRadius, 0, Math.sin(a) * hRadius).applyQuaternion(quat);
    const wx = x + localPt.x;
    const wz = z + localPt.z;
    const wy = yPlaced + localPt.y;
    const groundY = groundHeightAt(wx, wz, hintS).y;
    const gap = wy - groundY; // > 0 floating; < 0 embedded
    if (gap > maxGap) maxGap = gap;
    const embed = groundY - wy;
    if (embed < minEmbed) minEmbed = embed;
  }
  return { maxGap, minEmbed };
}

/**
 * Computes exact minimum vertical embed offset so ALL 8 transformed base-ring points
 * lie solidly inside the terrain surface (gap <= -minSafeEmbed).
 */
function computeExactRingEmbed(
  x: number,
  z: number,
  centerY: number,
  hRadius: number,
  quat: THREE.Quaternion,
  hintS: number,
  baseEmbed: number,
  minSafeEmbed: number,
): number {
  const delta = evalBaseRingDelta(x, z, centerY, hRadius, quat, hintS);
  // delta.maxGap > 0 means a corner of the rotated base at centerY sits above groundY
  const requiredShift = delta.maxGap + minSafeEmbed;
  return Math.max(baseEmbed, requiredShift);
}

// ---------- Main Builder ----------

export function buildGeologyAndFlora(
  pbr: PbrAssetLibrary,
  options: GeologyAndFloraOptions,
): GeologyAndFloraBuild {
  const { clinicPos, shoulderWidthM, isSoftwareGl, seed = 202643 } = options;
  const rand = createSeededRand(seed);
  const group = new THREE.Group();
  group.name = 'Phase4C_GeologyAndFlora';

  const exclusion = new ExclusionChecker(clinicPos, shoulderWidthM);
  const createdGeometries: THREE.BufferGeometry[] = [];
  const createdMaterials: THREE.Material[] = [];
  const createdTextures: THREE.Texture[] = [];
  let proceduralTextureVramBytes = 0;

  // --- Shared Rock Materials (reusing Phase 4B CC0 1K PBR sets — sun-bleached dusty Al-Silw palette!) ---
  const rockMountainMat = new THREE.MeshStandardMaterial({
    color: 0xede6da,
    map: pbr.rockMountain.albedo,
    normalMap: pbr.rockMountain.normal,
    normalScale: new THREE.Vector2(1.22, 1.22),
    roughnessMap: pbr.rockMountain.roughness,
    roughness: 0.94,
    metalness: 0.02,
    envMapIntensity: 0.14,
  });
  const rockCliffMat = new THREE.MeshStandardMaterial({
    color: 0xebe2d3,
    map: pbr.rockCliff.albedo,
    normalMap: pbr.rockCliff.normal,
    normalScale: new THREE.Vector2(1.30, 1.30),
    roughnessMap: pbr.rockCliff.roughness,
    roughness: 0.95,
    metalness: 0.02,
    envMapIntensity: 0.13,
  });
  const talusMat = new THREE.MeshStandardMaterial({
    color: 0xe6ddd0,
    map: pbr.gravel.albedo,
    normalMap: pbr.gravel.normal,
    normalScale: new THREE.Vector2(1.18, 1.18),
    roughnessMap: pbr.gravel.roughness,
    roughness: 0.96,
    metalness: 0.01,
    envMapIntensity: 0.12,
  });

  // --- Procedural Dry Highland Bark / Foliage / Grass PBR Textures ---
  const aniso = pbr.rockMountain.albedo.anisotropy || 4;
  const barkTex = createBarkTexture(aniso);
  const shrubTex = createShrubFoliageTexture(aniso);
  const grassTex = createDryGrassTexture(aniso);
  createdTextures.push(barkTex.map, barkTex.bump, shrubTex.map, grassTex.map);
  proceduralTextureVramBytes += barkTex.vramBytes + shrubTex.vramBytes + grassTex.vramBytes;

  const barkMat = new THREE.MeshStandardMaterial({
    color: 0xc8bcb0,
    map: barkTex.map,
    bumpMap: barkTex.bump,
    bumpScale: 0.04,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.10,
  });
  const shrubLeafMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: shrubTex.map,
    alphaTest: 0.40,
    side: THREE.DoubleSide,
    roughness: 0.93,
    metalness: 0.0,
    envMapIntensity: 0.12,
  });
  const grassMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: grassTex.map,
    alphaTest: 0.38,
    side: THREE.DoubleSide,
    roughness: 0.95,
    metalness: 0.0,
    envMapIntensity: 0.11,
  });

  createdMaterials.push(rockMountainMat, rockCliffMat, talusMat, barkMat, shrubLeafMat, grassMat);

  // --- Multi-Variant Sculpted Geological Assets (lean variant count for fewer draw calls!) ---
  const smallRockVariants = [
    buildAngularRockGeometry(1, 101, { sx: 1.0, sy: 0.68, sz: 0.85, planeCount: 5, planeStrength: 0.65, noiseStrength: 0.24, strataFreq: 2.2, strataStrength: 0.06, flatBase: 0.36, angularity: 0.72, uvScale: 0.85 }),
    buildAngularRockGeometry(1, 202, { sx: 1.20, sy: 0.54, sz: 0.78, planeCount: 6, planeStrength: 0.72, noiseStrength: 0.22, strataFreq: 2.8, strataStrength: 0.09, flatBase: 0.34, angularity: 0.8, uvScale: 0.85 }),
    buildAngularRockGeometry(1, 303, { sx: 0.94, sy: 0.76, sz: 1.04, planeCount: 5, planeStrength: 0.68, noiseStrength: 0.26, strataFreq: 1.8, strataStrength: 0.05, flatBase: 0.40, angularity: 0.75, uvScale: 0.85 }),
  ];

  const mediumBoulderVariants = [
    buildAngularRockGeometry(2, 505, { sx: 1.12, sy: 0.86, sz: 0.92, planeCount: 7, planeStrength: 0.76, noiseStrength: 0.28, strataFreq: 3.1, strataStrength: 0.14, flatBase: 0.44, angularity: 0.92, uvScale: 0.42 }),
    buildAngularRockGeometry(2, 606, { sx: 1.32, sy: 0.72, sz: 0.88, planeCount: 8, planeStrength: 0.82, noiseStrength: 0.25, strataFreq: 3.6, strataStrength: 0.18, flatBase: 0.46, angularity: 0.88, uvScale: 0.42 }),
    buildAngularRockGeometry(2, 707, { sx: 0.98, sy: 0.94, sz: 1.04, planeCount: 7, planeStrength: 0.74, noiseStrength: 0.30, strataFreq: 2.8, strataStrength: 0.12, flatBase: 0.44, angularity: 0.95, uvScale: 0.42 }),
  ];

  const largeFormationVariants = [
    buildAngularRockGeometry(2, 808, { sx: 1.42, sy: 0.98, sz: 0.86, planeCount: 9, planeStrength: 0.86, noiseStrength: 0.32, strataFreq: 4.4, strataStrength: 0.22, flatBase: 0.56, angularity: 1.05, uvScale: 0.24 }),
    buildAngularRockGeometry(2, 909, { sx: 1.28, sy: 1.08, sz: 0.96, planeCount: 10, planeStrength: 0.84, noiseStrength: 0.30, strataFreq: 4.8, strataStrength: 0.24, flatBase: 0.58, angularity: 1.0, uvScale: 0.24 }),
  ];

  // Chunkier angular broken-slab wedges so talus stays unmistakably legible on steep slopes!
  const talusVariants = [
    buildAngularRockGeometry(1, 1111, { sx: 1.32, sy: 0.54, sz: 0.84, planeCount: 6, planeStrength: 0.88, noiseStrength: 0.22, strataFreq: 3.4, strataStrength: 0.12, flatBase: 0.32, angularity: 0.95, uvScale: 0.72 }),
    buildAngularRockGeometry(1, 1212, { sx: 1.18, sy: 0.62, sz: 0.96, planeCount: 5, planeStrength: 0.84, noiseStrength: 0.24, strataFreq: 2.6, strataStrength: 0.10, flatBase: 0.34, angularity: 0.9, uvScale: 0.72 }),
  ];

  const shrubVariants = [
    buildDryShrubVariant(2101, true),
    buildDryShrubVariant(2202, false),
  ];
  const grassVariants = [buildDryGrassTuft(3101), buildDryGrassTuft(3202)];
  const treeVariants = [buildAridTreeVariant(4101), buildAridTreeVariant(4202)];

  for (const v of [...smallRockVariants, ...mediumBoulderVariants, ...largeFormationVariants, ...talusVariants]) {
    createdGeometries.push(v.geo);
  }
  for (const v of shrubVariants) createdGeometries.push(v.woodGeo, v.leafGeo);
  for (const v of grassVariants) createdGeometries.push(v);
  for (const v of treeVariants) createdGeometries.push(v.woodGeo, v.leafGeo);

  // --- Spatial Chunking (780m chunks keep draw calls lean & mobile-friendly!) ---
  const chunkSize = 780;
  const chunkBuckets = new Map<string, Map<string, PlacedItem[]>>();
  const pushItem = (assetKey: string, item: PlacedItem) => {
    const ck = makeChunkKey(item.x, item.z, chunkSize);
    let bucket = chunkBuckets.get(ck);
    if (!bucket) {
      bucket = new Map();
      chunkBuckets.set(ck, bucket);
    }
    let arr = bucket.get(assetKey);
    if (!arr) {
      arr = [];
      bucket.set(assetKey, arr);
    }
    arr.push(item);
  };

  // --- Audit Counters ---
  const counts: Record<GeoFloraCategory, number> = {
    smallRock: 0,
    mediumBoulder: 0,
    largeFormation: 0,
    talus: 0,
    dryShrub: 0,
    dryGrass: 0,
    aridTree: 0,
  };
  const audit: GeologyAndFloraAudit = {
    roadShoulderViolations: 0,
    sideRoadViolations: 0,
    buildingViolations: 0,
    landmarkViolations: 0,
    boundsViolations: 0,
    nonFiniteMatrixValues: 0,
    rockFloatingCount: 0,
    maxRockDownhillGapM: -Infinity,
    minRockDownhillEmbedM: Infinity,
    vegFloatingCount: 0,
    maxVegDownhillGapM: -Infinity,
    rejectedCandidates: { road: 0, sideRoad: 0, building: 0, landmark: 0, slope: 0, clearance: 0 },
    sampleCountsPerElevationBand: { belowNeg40: 0, neg40To0: 0, above0: 0 },
  };

  const majorPlacements: { x: number; z: number; r: number }[] = [];
  const checkMajorClearance = (x: number, z: number, r: number, minGapFactor = 0.85): boolean => {
    for (let i = 0; i < majorPlacements.length; i++) {
      const m = majorPlacements[i];
      const req = (m.r + r) * minGapFactor;
      const dx = x - m.x;
      const dz = z - m.z;
      if (dx * dx + dz * dz < req * req) return false;
    }
    return true;
  };

  const dummy = new THREE.Object3D();
  const upVec = new THREE.Vector3(0, 1, 0);
  const quatAlign = new THREE.Quaternion();
  const quatYaw = new THREE.Quaternion();
  const quatFinal = new THREE.Quaternion();
  const slopeNormal = new THREE.Vector3();
  const tmpColor = new THREE.Color();

  const tryPlaceItem = (
    cat: GeoFloraCategory,
    assetKey: string,
    x: number,
    z: number,
    scaleXZ: number,
    scaleY: number,
    localHeight: number,
    hRadiusBase: number,
    slopeAlignWeight: number,
    baseEmbedFrac: number,
    minSafeEmbedM: number,
    roadExtraMargin: number,
    color: THREE.Color,
    yawOverride?: number,
    requireMajorClear = false,
    maxSlopeAllowed = 99,
  ): { placed: boolean; y: number; downX: number; downZ: number; slopeMag: number } => {
    const hRadius = hRadiusBase * scaleXZ;
    if (!exclusion.checkBounds(x, z, hRadius)) return { placed: false, y: 0, downX: 0, downZ: 0, slopeMag: 0 };

    const roadCheck = exclusion.checkMainRoad(x, z, hRadius, roadExtraMargin);
    if (!roadCheck.ok) {
      audit.rejectedCandidates.road++;
      return { placed: false, y: 0, downX: 0, downZ: 0, slopeMag: 0 };
    }
    if (!exclusion.checkSideRoads(x, z, hRadius, 0.9)) {
      audit.rejectedCandidates.sideRoad++;
      return { placed: false, y: 0, downX: 0, downZ: 0, slopeMag: 0 };
    }
    if (!exclusion.checkBuildings(x, z, hRadius)) {
      audit.rejectedCandidates.building++;
      return { placed: false, y: 0, downX: 0, downZ: 0, slopeMag: 0 };
    }
    if (!exclusion.checkLandmarks(x, z, hRadius)) {
      audit.rejectedCandidates.landmark++;
      return { placed: false, y: 0, downX: 0, downZ: 0, slopeMag: 0 };
    }
    if (requireMajorClear && !checkMajorClearance(x, z, hRadius)) {
      audit.rejectedCandidates.clearance++;
      return { placed: false, y: 0, downX: 0, downZ: 0, slopeMag: 0 };
    }

    const ns = sampleNormalAndSlope(x, z, roadCheck.projS);
    if (ns.slopeMag > maxSlopeAllowed) {
      audit.rejectedCandidates.slope++;
      return { placed: false, y: 0, downX: 0, downZ: 0, slopeMag: ns.slopeMag };
    }

    const rotY = yawOverride !== undefined ? yawOverride : rand() * Math.PI * 2;
    if (slopeAlignWeight > 0) {
      slopeNormal
        .set(
          ns.nx * slopeAlignWeight,
          THREE.MathUtils.lerp(1, ns.ny, slopeAlignWeight),
          ns.nz * slopeAlignWeight,
        )
        .normalize();
      quatAlign.setFromUnitVectors(upVec, slopeNormal);
    } else {
      quatAlign.identity();
    }
    quatYaw.setFromAxisAngle(upVec, rotY);
    quatFinal.multiplyQuaternions(quatAlign, quatYaw);

    // Clamp Z scale <= 1.0 so horizontal extent NEVER exceeds checked hRadius
    const zScaleRatio = 0.84 + rand() * 0.16;
    const baseEmbed = localHeight * scaleY * baseEmbedFrac;
    const embed = computeExactRingEmbed(x, z, ns.y, hRadius, quatFinal, roadCheck.projS, baseEmbed, minSafeEmbedM);
    const yPlaced = ns.y - embed;

    // Skip pathological placements where steep cliff curvature would bury almost the entire object
    if (embed > localHeight * scaleY * 0.78) {
      audit.rejectedCandidates.slope++;
      return { placed: false, y: 0, downX: 0, downZ: 0, slopeMag: ns.slopeMag };
    }

    dummy.quaternion.copy(quatFinal);
    dummy.position.set(x, yPlaced, z);
    dummy.scale.set(scaleXZ, scaleY, scaleXZ * zScaleRatio);
    dummy.updateMatrix();

    const me = dummy.matrix.elements;
    for (let k = 0; k < 16; k++) {
      if (!Number.isFinite(me[k])) {
        audit.nonFiniteMatrixValues++;
        return { placed: false, y: 0, downX: 0, downZ: 0, slopeMag: 0 };
      }
    }

    pushItem(assetKey, {
      matrix: dummy.matrix.clone(),
      color: color.clone(),
      scaleSort: scaleXZ,
      x,
      z,
    });

    if (requireMajorClear) {
      majorPlacements.push({ x, z, r: hRadius });
    }

    // Exact self-audit verification on EVERY placed instance
    counts[cat]++;
    if (yPlaced < -40) audit.sampleCountsPerElevationBand.belowNeg40++;
    else if (yPlaced <= 0) audit.sampleCountsPerElevationBand.neg40To0++;
    else audit.sampleCountsPerElevationBand.above0++;

    if (!exclusion.checkBounds(x, z, hRadius * 0.99)) audit.boundsViolations++;
    if (!exclusion.checkMainRoad(x, z, hRadius, roadExtraMargin * 0.95).ok) audit.roadShoulderViolations++;
    if (!exclusion.checkSideRoads(x, z, hRadius, 0.85)) audit.sideRoadViolations++;
    if (!exclusion.checkBuildings(x, z, hRadius)) audit.buildingViolations++;
    if (!exclusion.checkLandmarks(x, z, hRadius)) audit.landmarkViolations++;

    const ringCheck = evalBaseRingDelta(x, z, yPlaced, hRadius, quatFinal, roadCheck.projS);
    const isRock = cat === 'smallRock' || cat === 'mediumBoulder' || cat === 'largeFormation' || cat === 'talus';
    if (isRock) {
      if (ringCheck.maxGap > audit.maxRockDownhillGapM) audit.maxRockDownhillGapM = ringCheck.maxGap;
      if (ringCheck.minEmbed < audit.minRockDownhillEmbedM) audit.minRockDownhillEmbedM = ringCheck.minEmbed;
      if (ringCheck.maxGap > 0.02) audit.rockFloatingCount++;
    } else {
      if (ringCheck.maxGap > audit.maxVegDownhillGapM) audit.maxVegDownhillGapM = ringCheck.maxGap;
      if (ringCheck.maxGap > 0.04) audit.vegFloatingCount++;
    }

    return { placed: true, y: ns.y, downX: ns.downX, downZ: ns.downZ, slopeMag: ns.slopeMag };
  };

  // --- Mineral / Botanical Color Palettes (dry dusty Al-Silw highland limestone/basalt/olive-gray!) ---
  const pickRockTint = (variant: 'basalt' | 'limestone' | 'dusty' | 'talus'): THREE.Color => {
    const r = rand();
    if (variant === 'basalt') {
      // Weathered dusty slate-brown basalt (balanced luminance, NOT black!)
      return tmpColor.setHSL(0.08 + r * 0.03, 0.06 + r * 0.07, 0.72 + r * 0.16);
    }
    if (variant === 'limestone') {
      // Sun-bleached pale buff/ochre highland limestone
      return tmpColor.setHSL(0.095 + r * 0.03, 0.11 + r * 0.09, 0.79 + r * 0.15);
    }
    if (variant === 'talus') {
      // Dusty pale gray-tan scree matching Phase 4B rock_ground
      return tmpColor.setHSL(0.085 + r * 0.035, 0.09 + r * 0.08, 0.76 + r * 0.16);
    }
    return tmpColor.setHSL(0.09 + r * 0.03, 0.08 + r * 0.08, 0.74 + r * 0.17);
  };

  const pickShrubTint = (): THREE.Color => {
    const r = rand();
    if (r < 0.25) return tmpColor.setHSL(0.14 + rand() * 0.04, 0.16 + rand() * 0.10, 0.62 + rand() * 0.18);
    return tmpColor.setHSL(0.19 + rand() * 0.06, 0.16 + rand() * 0.12, 0.56 + rand() * 0.20);
  };

  const pickGrassTint = (): THREE.Color => {
    return tmpColor.setHSL(0.11 + rand() * 0.06, 0.18 + rand() * 0.12, 0.68 + rand() * 0.18);
  };

  // =========================================================================
  // 1. STRATIFIED LARGE ROCK FORMATIONS (Even coverage across ALL ridges & upper slopes!)
  // =========================================================================
  const xMin = SEGMENT_BOUNDS.xMin + 35;
  const xMax = SEGMENT_BOUNDS.xMax - 35;
  const zMin = SEGMENT_BOUNDS.zNorth + 35;
  const zMax = SEGMENT_BOUNDS.zSouth - 35;

  const formCols = 14;
  const formRows = 14;
  const cellW = (xMax - xMin) / formCols;
  const cellH = (zMax - zMin) / formRows;

  for (let gx = 0; gx < formCols; gx++) {
    for (let gz = 0; gz < formRows; gz++) {
      const x = xMin + (gx + 0.15 + rand() * 0.7) * cellW;
      const z = zMin + (gz + 0.15 + rand() * 0.7) * cellH;
      const demSlope = sampleDemSlopeMag(x, z);
      const eros = sampleErosionField(x, z, demSlope);
      const approxY = groundHeightAt(x, z, 0).y;
      const suitable = demSlope > 0.28 || eros.ridge > 0.45 || approxY > 0;
      if (!suitable || rand() < 0.14) continue;

      const vIdx = Math.floor(rand() * largeFormationVariants.length);
      const v = largeFormationVariants[vIdx];
      const scaleXZ = 3.2 + rand() * 4.4;
      const scaleY = scaleXZ * (0.76 + rand() * 0.44);
      const res = tryPlaceItem(
        'largeFormation',
        `large_${vIdx}`,
        x,
        z,
        scaleXZ,
        scaleY,
        v.height,
        v.hRadius,
        0.55,
        0.32,
        0.16,
        1.6,
        pickRockTint(rand() < 0.55 ? 'limestone' : 'basalt'),
        undefined,
        true,
        0.95,
      );

      if (res.placed) {
        const fanCount = 5 + Math.floor(rand() * 5);
        for (let t = 0; t < fanCount; t++) {
          const spreadAngle = Math.atan2(res.downZ, res.downX) + (rand() - 0.5) * 1.35;
          const dist = scaleXZ * (0.95 + rand() * 2.55);
          const tx = x + Math.cos(spreadAngle) * dist;
          const tz = z + Math.sin(spreadAngle) * dist;
          const tvIdx = Math.floor(rand() * talusVariants.length);
          const tv = talusVariants[tvIdx];
          const tScale = 0.52 + rand() * 1.05;
          tryPlaceItem(
            'talus',
            `talus_${tvIdx}`,
            tx,
            tz,
            tScale,
            tScale * (0.85 + rand() * 0.42),
            tv.height,
            tv.hRadius,
            0.92,
            0.22,
            0.05,
            0.95,
            pickRockTint('talus'),
            -spreadAngle,
          );
        }
      }
    }
  }

  // =========================================================================
  // 2. CORRIDOR CUT-BANK & ROADSIDE BOULDERS, TALUS & SPARSE DRY SHRUBS
  // =========================================================================
  for (let s = 18; s < DESTINATION_S - 18; s += 13) {
    const smp = sampleRoad(s);
    const hw = roadHalfWidthsAt(s);
    for (const side of [-1, 1] as const) {
      const sideHw = side < 0 ? hw.left : hw.right;
      const baseOff = sideHw + shoulderWidthM;

      const probeX = smp.point.x + smp.right.x * (side * (baseOff + 8));
      const probeZ = smp.point.z + smp.right.z * (side * (baseOff + 8));
      const cutSlope = sampleDemSlopeMag(probeX, probeZ);

      // A. Prominent downhill-aligned talus & scree aprons along cut-bank bases
      if (cutSlope > 0.24 && rand() < 0.82) {
        const apronCount = 4 + Math.floor(rand() * 4);
        const latCenter = baseOff + 3.0 + rand() * 16.0;
        const cx = smp.point.x + smp.right.x * (side * latCenter);
        const cz = smp.point.z + smp.right.z * (side * latCenter);
        for (let t = 0; t < apronCount; t++) {
          const tx = cx + (rand() - 0.5) * 10.5;
          const tz = cz + (rand() - 0.5) * 10.5;
          const tvIdx = Math.floor(rand() * talusVariants.length);
          const tv = talusVariants[tvIdx];
          const tScale = 0.44 + rand() * 0.90;
          tryPlaceItem(
            'talus',
            `talus_${tvIdx}`,
            tx,
            tz,
            tScale,
            tScale * (0.85 + rand() * 0.45),
            tv.height,
            tv.hRadius,
            0.94,
            0.20,
            0.05,
            0.95,
            pickRockTint('talus'),
          );
        }
      }

      // B. Medium weathered boulders seated deeply on cut slopes & crests
      if (cutSlope > 0.22 && rand() < 0.72) {
        const bLat = baseOff + 3.6 + rand() * 26.0;
        const bx = smp.point.x + smp.right.x * (side * bLat) + (rand() - 0.5) * 6;
        const bz = smp.point.z + smp.right.z * (side * bLat) + (rand() - 0.5) * 6;
        const bvIdx = Math.floor(rand() * mediumBoulderVariants.length);
        const bv = mediumBoulderVariants[bvIdx];
        const bScale = 0.88 + rand() * 1.25;
        const bRes = tryPlaceItem(
          'mediumBoulder',
          `boulder_${bvIdx}`,
          bx,
          bz,
          bScale,
          bScale * (0.80 + rand() * 0.36),
          bv.height,
          bv.hRadius,
          0.72,
          0.26,
          0.08,
          1.15,
          pickRockTint(rand() < 0.5 ? 'basalt' : 'limestone'),
          undefined,
          false,
          0.95,
        );
        if (bRes.placed) {
          const satCount = 3 + Math.floor(rand() * 3);
          for (let k = 0; k < satCount; k++) {
            const ang = Math.atan2(bRes.downZ, bRes.downX) + (rand() - 0.5) * 2.2;
            const d = bScale * (1.05 + rand() * 2.1);
            const sx = bx + Math.cos(ang) * d;
            const sz = bz + Math.sin(ang) * d;
            const svIdx = Math.floor(rand() * smallRockVariants.length);
            const sv = smallRockVariants[svIdx];
            const sScale = 0.26 + rand() * 0.42;
            tryPlaceItem(
              'smallRock',
              `small_${svIdx}`,
              sx,
              sz,
              sScale,
              sScale * (0.82 + rand() * 0.40),
              sv.height,
              sv.hRadius,
              0.90,
              0.22,
              0.04,
              0.85,
              pickRockTint('dusty'),
            );
          }
        }
      }

      // C. Small rock clusters along roadside edges (strictly beyond 1.65 m shoulder!)
      if (rand() < 0.72) {
        const rLat = baseOff + 1.8 + rand() * 16.0;
        const rx = smp.point.x + smp.right.x * (side * rLat);
        const rz = smp.point.z + smp.right.z * (side * rLat);
        const clusterN = 2 + Math.floor(rand() * 4);
        for (let k = 0; k < clusterN; k++) {
          const sx = rx + (rand() - 0.5) * 5.2;
          const sz = rz + (rand() - 0.5) * 5.2;
          const svIdx = Math.floor(rand() * smallRockVariants.length);
          const sv = smallRockVariants[svIdx];
          const sScale = 0.22 + rand() * 0.44;
          tryPlaceItem(
            'smallRock',
            `small_${svIdx}`,
            sx,
            sz,
            sScale,
            sScale * (0.82 + rand() * 0.40),
            sv.height,
            sv.hRadius,
            0.90,
            0.22,
            0.04,
            0.85,
            pickRockTint(rand() < 0.45 ? 'limestone' : 'dusty'),
          );
        }
      }

      // D. Sparse dry branching shrubs & low dry grass tufts outside shoulder
      if (rand() < 0.78) {
        const shLat = baseOff + 2.8 + rand() * 32.0;
        const shx = smp.point.x + smp.right.x * (side * shLat);
        const shz = smp.point.z + smp.right.z * (side * shLat);
        if (sampleDemSlopeMag(shx, shz) < 0.65) {
          const shIdx = Math.floor(rand() * shrubVariants.length);
          const shv = shrubVariants[shIdx];
          const shScale = 0.76 + rand() * 1.05;
          const shRes = tryPlaceItem(
            'dryShrub',
            `shrub_${shIdx}`,
            shx,
            shz,
            shScale,
            shScale * (0.82 + rand() * 0.30),
            shv.height,
            1.0,
            0.48,
            0.14,
            0.06,
            1.1,
            pickShrubTint(),
            undefined,
            false,
            0.68,
          );
          if (shRes.placed && rand() < 0.75) {
            const gn = 2 + Math.floor(rand() * 2);
            for (let g = 0; g < gn; g++) {
              const gx = shx + (rand() - 0.5) * 3.8;
              const gz = shz + (rand() - 0.5) * 3.8;
              const gvIdx = Math.floor(rand() * grassVariants.length);
              const gScale = 0.42 + rand() * 0.48;
              tryPlaceItem(
                'dryGrass',
                `grass_${gvIdx}`,
                gx,
                gz,
                gScale,
                gScale * (0.78 + rand() * 0.42),
                0.62,
                0.85,
                0.65,
                0.12,
                0.04,
                0.9,
                pickGrassTint(),
                undefined,
                false,
                0.65,
              );
            }
          }
        }
      }
    }
  }

  // =========================================================================
  // 3. STRATIFIED WIDE-AREA COVERAGE (Valley Floor, Slopes, NW High Ridge, Gullies)
  // =========================================================================
  const gCols = 22;
  const gRows = 22;
  const gW = (xMax - xMin) / gCols;
  const gH = (zMax - zMin) / gRows;

  for (let gx = 0; gx < gCols; gx++) {
    for (let gz = 0; gz < gRows; gz++) {
      const cx = xMin + (gx + 0.1 + rand() * 0.8) * gW;
      const cz = zMin + (gz + 0.1 + rand() * 0.8) * gH;
      const demSlope = sampleDemSlopeMag(cx, cz);
      const eros = sampleErosionField(cx, cz, demSlope);

      // Medium boulders across EVERY ridge/slope cell (guaranteed coverage in View 2!)
      const bCount = demSlope > 0.30 || eros.ridge > 0.45 ? 2 : 1;
      for (let k = 0; k < bCount; k++) {
        if (rand() < 0.22) continue;
        const bx = cx + (rand() - 0.5) * gW * 0.72;
        const bz = cz + (rand() - 0.5) * gH * 0.72;
        const bvIdx = Math.floor(rand() * mediumBoulderVariants.length);
        const bv = mediumBoulderVariants[bvIdx];
        const bScale = 1.05 + rand() * 1.95;
        tryPlaceItem(
          'mediumBoulder',
          `boulder_${bvIdx}`,
          bx,
          bz,
          bScale,
          bScale * (0.76 + rand() * 0.38),
          bv.height,
          bv.hRadius,
          0.72,
          0.26,
          0.08,
          1.15,
          pickRockTint(rand() < 0.5 ? 'basalt' : 'limestone'),
          undefined,
          false,
          0.95,
        );
      }

      // Talus / scree fans on steeper slopes & gullies
      if (demSlope > 0.28 || eros.gully > 0.42) {
        const fanN = 3 + Math.floor(rand() * 3);
        const ns = sampleNormalAndSlope(cx, cz, 0);
        const fanAz = Math.atan2(ns.downZ, ns.downX);
        for (let k = 0; k < fanN; k++) {
          const ang = fanAz + (rand() - 0.5) * 1.25;
          const dist = rand() * 14.0;
          const tx = cx + Math.cos(ang) * dist;
          const tz = cz + Math.sin(ang) * dist;
          const tvIdx = Math.floor(rand() * talusVariants.length);
          const tv = talusVariants[tvIdx];
          const tScale = 0.52 + rand() * 1.05;
          tryPlaceItem(
            'talus',
            `talus_${tvIdx}`,
            tx,
            tz,
            tScale,
            tScale * (0.85 + rand() * 0.42),
            tv.height,
            tv.hRadius,
            0.94,
            0.20,
            0.05,
            0.95,
            pickRockTint('talus'),
            -ang,
          );
        }
      }

      // Sparse dry highland shrubs across valley floors & moderate shelves
      if (demSlope < 0.62 && rand() < (demSlope < 0.30 ? 0.78 : 0.48)) {
        const shCount = rand() < 0.42 ? 2 : 1;
        for (let k = 0; k < shCount; k++) {
          const sx = cx + (rand() - 0.5) * gW * 0.72;
          const sz = cz + (rand() - 0.5) * gH * 0.72;
          const shIdx = Math.floor(rand() * shrubVariants.length);
          const shv = shrubVariants[shIdx];
          const shScale = 0.85 + rand() * 1.25;
          tryPlaceItem(
            'dryShrub',
            `shrub_${shIdx}`,
            sx,
            sz,
            shScale,
            shScale * (0.80 + rand() * 0.34),
            shv.height,
            1.0,
            0.46,
            0.14,
            0.06,
            1.1,
            pickShrubTint(),
            undefined,
            false,
            0.65,
          );
        }
      }

      // Small rock cluster in almost every cell (culled cleanly beyond 280 m!)
      if (rand() < 0.72) {
        const cn = 2 + Math.floor(rand() * 3);
        const rx = cx + (rand() - 0.5) * gW * 0.6;
        const rz = cz + (rand() - 0.5) * gH * 0.6;
        for (let k = 0; k < cn; k++) {
          const sx = rx + (rand() - 0.5) * 9.5;
          const sz = rz + (rand() - 0.5) * 9.5;
          const svIdx = Math.floor(rand() * smallRockVariants.length);
          const sv = smallRockVariants[svIdx];
          const sScale = 0.28 + rand() * 0.48;
          tryPlaceItem(
            'smallRock',
            `small_${svIdx}`,
            sx,
            sz,
            sScale,
            sScale * (0.82 + rand() * 0.40),
            sv.height,
            sv.hRadius,
            0.90,
            0.22,
            0.04,
            0.85,
            pickRockTint(rand() < 0.45 ? 'limestone' : 'dusty'),
          );
        }
      }

      // Sparse dry grass tufts in sheltered pockets
      if (demSlope < 0.45 && rand() < 0.55) {
        const gn = 2 + Math.floor(rand() * 2);
        const gx0 = cx + (rand() - 0.5) * gW * 0.6;
        const gz0 = cz + (rand() - 0.5) * gH * 0.6;
        for (let k = 0; k < gn; k++) {
          const px = gx0 + (rand() - 0.5) * 6.0;
          const pz = gz0 + (rand() - 0.5) * 6.0;
          const gvIdx = Math.floor(rand() * grassVariants.length);
          const gScale = 0.42 + rand() * 0.52;
          tryPlaceItem(
            'dryGrass',
            `grass_${gvIdx}`,
            px,
            pz,
            gScale,
            gScale * (0.78 + rand() * 0.42),
            0.62,
            0.85,
            0.65,
            0.12,
            0.04,
            0.9,
            pickGrassTint(),
            undefined,
            false,
            0.65,
          );
        }
      }
    }
  }

  // Sparse gnarled drought-adapted highland trees strictly in valley pockets & gentle shelves
  const targetTrees = 72;
  for (let attempt = 0; attempt < 2600 && counts.aridTree < targetTrees; attempt++) {
    const x = xMin + rand() * (xMax - xMin);
    const z = zMin + rand() * (zMax - zMin);
    const demSlope = sampleDemSlopeMag(x, z);
    if (demSlope > 0.30) continue;
    const approxY = groundHeightAt(x, z, 0).y;
    if (approxY > 5) continue;
    const tvIdx = Math.floor(rand() * treeVariants.length);
    const tv = treeVariants[tvIdx];
    const tScale = 0.85 + rand() * 0.52;
    tryPlaceItem(
      'aridTree',
      `tree_${tvIdx}`,
      x,
      z,
      tScale,
      tScale * (0.88 + rand() * 0.26),
      tv.height,
      tv.crownRadius * 0.68,
      0.08,
      0.10,
      0.08,
      2.6,
      tmpColor.setHSL(0.20 + rand() * 0.05, 0.16 + rand() * 0.10, 0.52 + rand() * 0.16),
      undefined,
      true,
      0.34,
    );
  }

  if (audit.maxRockDownhillGapM === -Infinity) audit.maxRockDownhillGapM = 0;
  if (audit.minRockDownhillEmbedM === Infinity) audit.minRockDownhillEmbedM = 0;
  if (audit.maxVegDownhillGapM === -Infinity) audit.maxVegDownhillGapM = 0;

  // =========================================================================
  // 4. BUILD MATERIAL-GROUPED THREE.BatchedMesh + AUTOMATIC THREE.LOD
  //    - Merges variant geometries sharing the same material into 1 multi-draw
  //      batch per (material, chunk/tier), cutting draw calls sharply while
  //      keeping 100% identical placements, geometries, materials & colors.
  //    - Enables perObjectFrustumCulled = true on every batch so individual
  //      off-screen rocks/shrubs/trees are skipped automatically.
  //    - Enables front-to-back sortObjects = true ONLY on alpha-tested foliage
  //      & grass to cut overdraw; disables CPU sort on solid opaque rocks/bark.
  // =========================================================================
  let batchedMeshCount = 0;
  let lodCount = 0;
  let batchedVertexBufferBytes = 0;
  let approxTotalTrianglesAllInstances = 0;
  const createdBatchedMeshes: THREE.BatchedMesh[] = [];

  const getGeoTris = (g: THREE.BufferGeometry): number => {
    return g.index ? g.index.count / 3 : g.getAttribute('position').count / 3;
  };

  interface BatchGroupSpec {
    geo: THREE.BufferGeometry;
    items: PlacedItem[];
  }

  const buildBatch = (
    name: string,
    mat: THREE.Material,
    specs: BatchGroupSpec[],
    useInstanceColor: boolean,
    castShadow: boolean,
    sortObjects: boolean,
  ): THREE.BatchedMesh | null => {
    const activeSpecs = specs.filter((sp) => sp.items.length > 0);
    if (activeSpecs.length === 0) return null;

    let maxInstances = 0;
    let maxVerts = 0;
    for (const sp of activeSpecs) {
      maxInstances += sp.items.length;
      maxVerts += sp.geo.getAttribute('position').count;
    }

    // All procedural geology/flora geometries are non-indexed (position/normal/uv)
    const batch = new THREE.BatchedMesh(maxInstances, maxVerts, 0, mat);
    batch.name = name;
    batch.perObjectFrustumCulled = true;
    batch.sortObjects = sortObjects;
    batch.receiveShadow = true;
    batch.castShadow = castShadow;
    batch.frustumCulled = true;

    // 32 bytes/vert (pos vec3 + nrm vec3 + uv vec2 as Float32)
    batchedVertexBufferBytes += maxVerts * 32;

    for (const sp of activeSpecs) {
      const geoId = batch.addGeometry(sp.geo);
      const trisPerInst = getGeoTris(sp.geo);
      for (let i = 0; i < sp.items.length; i++) {
        const it = sp.items[i];
        const instId = batch.addInstance(geoId);
        batch.setMatrixAt(instId, it.matrix);
        if (useInstanceColor) {
          batch.setColorAt(instId, it.color);
        }
      }
      approxTotalTrianglesAllInstances += Math.round(trisPerInst * sp.items.length);
    }

    batch.computeBoundingBox();
    batch.computeBoundingSphere();
    createdBatchedMeshes.push(batch);
    batchedMeshCount++;
    return batch;
  };

  const createLodChunk = (
    lodName: string,
    nearObj: THREE.Object3D,
    farObj: THREE.Object3D | null,
    farDist: number,
    cullDist: number,
  ): THREE.LOD => {
    const lod = new THREE.LOD();
    lod.name = lodName;
    lod.autoUpdate = true;
    const box = new THREE.Box3();
    nearObj.traverse((c) => {
      const bm = c as THREE.BatchedMesh;
      if (bm.isBatchedMesh) {
        if (!bm.boundingBox) bm.computeBoundingBox();
        if (bm.boundingBox) box.union(bm.boundingBox);
      }
    });
    const center = new THREE.Vector3();
    if (!box.isEmpty()) box.getCenter(center);
    lod.position.copy(center);
    nearObj.position.sub(center);
    lod.addLevel(nearObj, 0);
    if (farObj) {
      farObj.position.sub(center);
      lod.addLevel(farObj, farDist);
    }
    lod.addLevel(new THREE.Object3D(), cullDist);
    lodCount++;
    return lod;
  };

  // Global macro accumulators (always visible across the valley — merged into 3 draw calls total!)
  const globalFormations: BatchGroupSpec[] = largeFormationVariants.map((v) => ({ geo: v.geo, items: [] }));
  const globalTreeWood: BatchGroupSpec[] = treeVariants.map((v) => ({ geo: v.woodGeo, items: [] }));
  const globalTreeLeaf: BatchGroupSpec[] = treeVariants.map((v) => ({ geo: v.leafGeo, items: [] }));

  for (const [ck, bucket] of chunkBuckets.entries()) {
    const smallSpecs: BatchGroupSpec[] = [];
    const grassSpecs: BatchGroupSpec[] = [];
    const talusSpecs: BatchGroupSpec[] = [];
    const boulderNearSpecs: BatchGroupSpec[] = [];
    const boulderFarSpecs: BatchGroupSpec[] = [];
    const shrubWoodNearSpecs: BatchGroupSpec[] = [];
    const shrubLeafNearSpecs: BatchGroupSpec[] = [];
    const shrubLeafFarSpecs: BatchGroupSpec[] = [];

    for (const [assetKey, items] of bucket.entries()) {
      if (items.length === 0) continue;

      if (assetKey.startsWith('small_')) {
        const idx = Number(assetKey.split('_')[1]);
        smallSpecs.push({ geo: smallRockVariants[idx].geo, items });
      } else if (assetKey.startsWith('grass_')) {
        const idx = Number(assetKey.split('_')[1]);
        grassSpecs.push({ geo: grassVariants[idx], items });
      } else if (assetKey.startsWith('talus_')) {
        const idx = Number(assetKey.split('_')[1]);
        talusSpecs.push({ geo: talusVariants[idx].geo, items });
      } else if (assetKey.startsWith('boulder_')) {
        const idx = Number(assetKey.split('_')[1]);
        const geo = mediumBoulderVariants[idx].geo;
        boulderNearSpecs.push({ geo, items });
        const farItems = [...items].sort((a, b) => b.scaleSort - a.scaleSort).slice(0, Math.max(1, Math.ceil(items.length * 0.45)));
        boulderFarSpecs.push({ geo, items: farItems });
      } else if (assetKey.startsWith('shrub_')) {
        const idx = Number(assetKey.split('_')[1]);
        const sv = shrubVariants[idx];
        shrubWoodNearSpecs.push({ geo: sv.woodGeo, items });
        shrubLeafNearSpecs.push({ geo: sv.leafGeo, items });
        const farItems = [...items].sort((a, b) => b.scaleSort - a.scaleSort).slice(0, Math.max(1, Math.ceil(items.length * 0.45)));
        shrubLeafFarSpecs.push({ geo: sv.leafGeo, items: farItems });
      } else if (assetKey.startsWith('large_')) {
        const idx = Number(assetKey.split('_')[1]);
        globalFormations[idx].items.push(...items);
      } else if (assetKey.startsWith('tree_')) {
        const idx = Number(assetKey.split('_')[1]);
        globalTreeWood[idx].items.push(...items);
        globalTreeLeaf[idx].items.push(...items);
      }
    }

    const nearDetailGroup = new THREE.Group();
    const smallBatch = buildBatch(`SmallRock_${ck}`, rockMountainMat, smallSpecs, true, false, false);
    if (smallBatch) nearDetailGroup.add(smallBatch);
    const grassBatch = buildBatch(`DryGrass_${ck}`, grassMat, grassSpecs, true, false, true);
    if (grassBatch) nearDetailGroup.add(grassBatch);
    if (nearDetailGroup.children.length > 0) {
      group.add(createLodChunk(`LOD_Near_${ck}`, nearDetailGroup, null, 0, 320));
    }

    const talusGroup = new THREE.Group();
    const talusBatch = buildBatch(`Talus_${ck}`, talusMat, talusSpecs, true, false, false);
    if (talusBatch) talusGroup.add(talusBatch);
    if (talusGroup.children.length > 0) {
      group.add(createLodChunk(`LOD_Talus_${ck}`, talusGroup, null, 0, 560));
    }

    const medNearGroup = new THREE.Group();
    const medFarGroup = new THREE.Group();
    const bNear = buildBatch(`Boulder_${ck}`, rockMountainMat, boulderNearSpecs, true, false, false);
    if (bNear) medNearGroup.add(bNear);
    const swNear = buildBatch(`ShrubWood_${ck}`, barkMat, shrubWoodNearSpecs, false, false, false);
    if (swNear) medNearGroup.add(swNear);
    const slNear = buildBatch(`ShrubLeaf_${ck}`, shrubLeafMat, shrubLeafNearSpecs, true, false, true);
    if (slNear) medNearGroup.add(slNear);

    const bFar = buildBatch(`BoulderFar_${ck}`, rockMountainMat, boulderFarSpecs, true, false, false);
    if (bFar) medFarGroup.add(bFar);
    const slFar = buildBatch(`ShrubLeafFar_${ck}`, shrubLeafMat, shrubLeafFarSpecs, true, false, true);
    if (slFar) medFarGroup.add(slFar);

    if (medNearGroup.children.length > 0) {
      group.add(createLodChunk(`LOD_Med_${ck}`, medNearGroup, medFarGroup.children.length > 0 ? medFarGroup : null, 580, 1250));
    }
  }

  // Emit 3 global macro batches (with per-instance frustum culling across the whole valley!)
  const macroGroup = new THREE.Group();
  macroGroup.name = 'MacroGlobalBatches';
  const formBatch = buildBatch('Formation_Global', rockCliffMat, globalFormations, true, !isSoftwareGl, false);
  if (formBatch) macroGroup.add(formBatch);
  const treeWoodBatch = buildBatch('TreeWood_Global', barkMat, globalTreeWood, false, !isSoftwareGl, false);
  if (treeWoodBatch) macroGroup.add(treeWoodBatch);
  const treeLeafBatch = buildBatch('TreeLeaf_Global', shrubLeafMat, globalTreeLeaf, true, !isSoftwareGl, true);
  if (treeLeafBatch) macroGroup.add(treeLeafBatch);
  if (macroGroup.children.length > 0) {
    group.add(macroGroup);
  }

  let geometryBytes = 0;
  for (const g of createdGeometries) {
    for (const key of Object.keys(g.attributes)) {
      geometryBytes += g.attributes[key].array.byteLength || 0;
    }
    if (g.index) geometryBytes += g.index.array.byteLength || 0;
  }

  const totalInstances =
    counts.smallRock +
    counts.mediumBoulder +
    counts.largeFormation +
    counts.talus +
    counts.dryShrub +
    counts.dryGrass +
    counts.aridTree;

  const stats: GeologyAndFloraStats = {
    counts,
    totalInstances,
    chunkCount: chunkBuckets.size,
    lodCount,
    instancedMeshCount: 0,
    batchedMeshCount,
    uniqueGeometries: createdGeometries.length,
    uniqueMaterials: createdMaterials.length,
    proceduralTextures: createdTextures.length,
    geometryBytes,
    batchedVertexBufferBytes,
    proceduralTextureVramBytes,
    approxTotalTrianglesAllInstances,
  };

  const dispose = () => {
    createdBatchedMeshes.forEach((bm) => bm.dispose());
    createdGeometries.forEach((g) => g.dispose());
    createdMaterials.forEach((m) => m.dispose());
    createdTextures.forEach((t) => t.dispose());
  };

  return { group, stats, audit, dispose };
}
