import * as THREE from 'three';
import {
  DEM_X_MAX,
  DEM_X_MIN,
  DEM_Z_NORTH,
  DEM_Z_SOUTH,
  sampleDemHeight,
  sampleDemSlopeMag,
} from './demData';
import {
  DESTINATION_S,
  ROAD_LENGTH,
  evalCutFillTransitionY,
  evalRoadSurfaceAtStation,
  groundHeightAt,
  projectToRoad,
  roadHalfWidthsAt,
  roadLateralClearanceAt,
  roadWidthAt,
  sampleRoad,
} from './road';
import {
  AL_ALA_SCHOOL_GPS,
  AL_JEEL_SCHOOL_GPS,
  REAL_OSM_PLACES,
  REAL_SIDE_ROADS,
  SEGMENT_BOUNDS,
  type SideRoadData,
} from './routeData';
import { buildGeoreferencedBuildings } from './buildings';
import {
  buildGeologyAndFlora,
  type GeologyAndFloraAudit,
  type GeologyAndFloraStats,
} from './geologyAndFlora';
import type { PbrAssetLibrary } from './pbrAssets';
import type { TextureLibrary } from './textures';

export interface TerrainStats {
  demChunks: number;
  demVerts: number;
  demTris: number;
  corridorTiles: number;
  corridorLod0Verts: number;
  corridorLod0Tris: number;
  corridorLod1Verts: number;
  corridorLod1Tris: number;
  realBuildingsPlaced: number;
  sideRoadWays: number;
}

export interface EnvironmentBuild {
  group: THREE.Group;
  flagMesh: THREE.Mesh;
  destinationBeacon: THREE.Group;
  terrainStats: TerrainStats;
  geologyAndFloraStats?: GeologyAndFloraStats;
  geologyAndFloraAudit?: GeologyAndFloraAudit;
  setNightFactor: (night: number) => void;
  dispose?: () => void;
}

function smootherstepEnv(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Evaluates a point on the rural road + graded shoulder cross-section matching road.ts
 * authoritative surface and cut-and-fill heightfield without snapping to adjacent hairpin legs.
 */
function evalRuralCrossPoint(
  s: number,
  lat: number,
  hwLeft: number,
  hwRight: number,
  edgeFade: number,
): { x: number; y: number; z: number } {
  const sample = sampleRoad(s);
  const x = sample.point.x + sample.right.x * lat;
  const z = sample.point.z + sample.right.z * lat;
  const absLat = Math.abs(lat);
  const sideHw = lat < 0 ? hwLeft : hwRight;

  let y: number;
  if (absLat <= sideHw) {
    y = evalRoadSurfaceAtStation(s, lat, hwLeft, hwRight, sample);
  } else {
    y = evalCutFillTransitionY(x, z, s, lat, 0, hwLeft, hwRight, sample) - edgeFade;
  }
  return { x, y, z };
}

/** Computes analytical cut-and-fill terrain normal via central finite differences for seamless shoulder shading. */
function sampleTerrainNormalAt(x: number, z: number, hintS: number, out: THREE.Vector3): THREE.Vector3 {
  const h = 1.6;
  const hL = groundHeightAt(x - h, z, hintS).y;
  const hR = groundHeightAt(x + h, z, hintS).y;
  const hD = groundHeightAt(x, z - h, hintS).y;
  const hU = groundHeightAt(x, z + h, hintS).y;
  out.set(hL - hR, 2.0 * h, hD - hU).normalize();
  return out;
}

/**
 * Builds one frustum-culled chunk of the unified rural Yemeni unpaved road + graded roadside shoulder.
 * Uses 0.8 m station resolution, controlled 1.65 m graded shoulder (no 11.5 m polygonal apron lobes),
 * exact shared cut-and-fill vertex heights, and matched terrain normals at outer shoulder edges.
 */
function buildRuralRoadRibbonChunk(
  startS: number,
  endS: number,
  stepS: number,
  shoulderWidthM: number,
  material: THREE.Material,
): THREE.Mesh {
  const coreFracs = [-1.0, -0.76, -0.50, -0.25, 0.0, 0.25, 0.50, 0.76, 1.0];
  const shoulderFracs = [0.20, 0.46, 0.74, 1.0]; // 4 smooth graded shoulder columns per side
  const cols = shoulderFracs.length + coreFracs.length + shoulderFracs.length; // 17 columns

  const positions: number[] = [];
  const uvs: number[] = [];
  const roadMeta: number[] = [];
  const shoulderExtra: number[] = [];
  const terrainNormals: number[] = [];
  const indices: number[] = [];

  const count = Math.max(1, Math.ceil((endS - startS) / stepS));
  const rowLats: number[][] = [];
  const rowS: number[] = [];
  const rowHws: { left: number; right: number }[] = [];
  const rowLeftShoulder = new Float32Array(count + 1);
  const rowRightShoulder = new Float32Array(count + 1);

  for (let i = 0; i <= count; i++) {
    const s = Math.min(endS, startS + i * stepS);
    const hws = roadHalfWidthsAt(s);
    const clear = roadLateralClearanceAt(s);
    rowS.push(s);
    rowHws.push(hws);

    // Check local curvature on both sides so inner graded shoulder never folds inside tight bends
    let maxLeftCurv = 0;
    let maxRightCurv = 0;
    for (const ds of [-5.0, -2.5, 0, 2.5, 5.0]) {
      const sc = Math.max(0, Math.min(ROAD_LENGTH, s + ds));
      const sPrev = Math.max(0, sc - 1.5);
      const sNext = Math.min(ROAD_LENGTH, sc + 1.5);
      const tanSpan = Math.max(0.5, sNext - sPrev);
      const sp = sampleRoad(sPrev).tangent;
      const sn = sampleRoad(sNext).tangent;
      const dtx = sn.x - sp.x;
      const dtz = sn.z - sp.z;
      const instCurv = Math.hypot(dtx, dtz) / tanSpan;
      const scRight = sampleRoad(sc).right;
      const dotR = dtx * scRight.x + dtz * scRight.z;
      if (dotR > 0 && instCurv > maxRightCurv) maxRightCurv = instCurv;
      if (dotR < 0 && instCurv > maxLeftCurv) maxLeftCurv = instCurv;
    }

    let leftSh = Math.min(shoulderWidthM, Math.max(0.55, clear.left * 0.78));
    let rightSh = Math.min(shoulderWidthM, Math.max(0.55, clear.right * 0.78));
    if (maxRightCurv > 0.02) {
      rightSh = Math.max(0.45, Math.min(rightSh, 0.72 / maxRightCurv - hws.right));
    }
    if (maxLeftCurv > 0.02) {
      leftSh = Math.max(0.45, Math.min(leftSh, 0.72 / maxLeftCurv - hws.left));
    }

    rowLeftShoulder[i] = leftSh;
    rowRightShoulder[i] = rightSh;
  }

  for (let pass = 0; pass < 3; pass++) {
    const pL = Float32Array.from(rowLeftShoulder);
    const pR = Float32Array.from(rowRightShoulder);
    for (let i = 1; i < count; i++) {
      rowLeftShoulder[i] = Math.min(pL[i], pL[i - 1] * 0.25 + pL[i] * 0.5 + pL[i + 1] * 0.25);
      rowRightShoulder[i] = Math.min(pR[i], pR[i - 1] * 0.25 + pR[i] * 0.5 + pR[i + 1] * 0.25);
    }
  }

  const tmpTNorm = new THREE.Vector3();

  for (let i = 0; i <= count; i++) {
    const s = rowS[i];
    const sample = sampleRoad(s);
    const hws = rowHws[i];
    const absSlope = Math.abs(Math.tan(sample.pitch));
    const absCurv = Math.abs(sample.curvature);
    const leftSh = rowLeftShoulder[i];
    const rightSh = rowRightShoulder[i];

    const lats: number[] = [];
    for (let k = shoulderFracs.length - 1; k >= 0; k--) {
      lats.push(-(hws.left + shoulderFracs[k] * leftSh));
    }
    for (let k = 0; k < coreFracs.length; k++) {
      const f = coreFracs[k];
      lats.push(f < 0 ? f * hws.left : f * hws.right);
    }
    for (let k = 0; k < shoulderFracs.length; k++) {
      lats.push(hws.right + shoulderFracs[k] * rightSh);
    }

    rowLats.push(lats);

    for (let c = 0; c < cols; c++) {
      const lat = lats[c];
      const sideHw = lat < 0 ? hws.left : hws.right;
      const sideSh = lat < 0 ? leftSh : rightSh;
      // Subtle 3 cm outer seam fade ONLY at the outermost edge column where material is 100% terrain
      const edgeFade = c === 0 || c === cols - 1 ? 0.03 : c === 1 || c === cols - 2 ? 0.01 : 0.0;
      const pt = evalRuralCrossPoint(s, lat, hws.left, hws.right, edgeFade);
      positions.push(pt.x, pt.y, pt.z);
      uvs.push(lat / 4.2, s / 4.2);
      roadMeta.push(lat, sideHw, absSlope, absCurv);
      shoulderExtra.push(sideSh);

      sampleTerrainNormalAt(pt.x, pt.z, s, tmpTNorm);
      terrainNormals.push(tmpTNorm.x, tmpTNorm.y, tmpTNorm.z);
    }

    if (i < count) {
      const row0 = i * cols;
      const row1 = (i + 1) * cols;
      for (let c = 0; c < cols - 1; c++) {
        indices.push(row0 + c, row0 + c + 1, row1 + c);
        indices.push(row0 + c + 1, row1 + c + 1, row1 + c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aRoadMeta', new THREE.Float32BufferAttribute(roadMeta, 4));
  geo.setAttribute('aShoulderWidth', new THREE.Float32BufferAttribute(shoulderExtra, 1));
  geo.setAttribute('aTerrainNormal', new THREE.Float32BufferAttribute(terrainNormals, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Blend outer shoulder vertex normals cleanly toward terrain normal & fix end-row chunk seam normals
  const nAttr = geo.getAttribute('normal') as THREE.BufferAttribute;
  const vL = new THREE.Vector3();
  const vR = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vF = new THREE.Vector3();
  const eLat = new THREE.Vector3();
  const eTan = new THREE.Vector3();
  const nVec = new THREE.Vector3();
  const seamRows = [0, count];
  for (const r of seamRows) {
    const s = rowS[r];
    const hws = rowHws[r];
    const sBack = Math.max(0, s - stepS);
    const sFwd = Math.min(ROAD_LENGTH, s + stepS);
    const hwsBack = roadHalfWidthsAt(sBack);
    const hwsFwd = roadHalfWidthsAt(sFwd);
    const lats = rowLats[r];
    for (let c = 0; c < cols; c++) {
      const lat = lats[c];
      const edgeFade = c === 0 || c === cols - 1 ? 0.03 : c === 1 || c === cols - 2 ? 0.01 : 0.0;
      const cPrev = Math.max(0, c - 1);
      const cNext = Math.min(cols - 1, c + 1);
      const fadePrev = cPrev === 0 ? 0.03 : cPrev === 1 ? 0.01 : 0.0;
      const fadeNext = cNext === cols - 1 ? 0.03 : cNext === cols - 2 ? 0.01 : 0.0;
      const pL = evalRuralCrossPoint(s, lats[cPrev], hws.left, hws.right, fadePrev);
      const pR = evalRuralCrossPoint(s, lats[cNext], hws.left, hws.right, fadeNext);
      const pB = evalRuralCrossPoint(sBack, lat, hwsBack.left, hwsBack.right, edgeFade);
      const pF = evalRuralCrossPoint(sFwd, lat, hwsFwd.left, hwsFwd.right, edgeFade);
      vL.set(pL.x, pL.y, pL.z);
      vR.set(pR.x, pR.y, pR.z);
      vB.set(pB.x, pB.y, pB.z);
      vF.set(pF.x, pF.y, pF.z);
      eLat.subVectors(vR, vL);
      eTan.subVectors(vF, vB);
      nVec.crossVectors(eLat, eTan).normalize();
      if (nVec.y < 0) nVec.negate();
      nAttr.setXYZ(r * cols + c, nVec.x, nVec.y, nVec.z);
    }
  }

  for (let r = 0; r <= count; r++) {
    for (let c = 0; c < cols; c++) {
      const idxV = r * cols + c;
      const lat = rowLats[r][c];
      const hws = rowHws[r];
      const sideHw = lat < 0 ? hws.left : hws.right;
      const sideSh = lat < 0 ? rowLeftShoulder[r] : rowRightShoulder[r];
      const edgeDist = Math.max(0, Math.abs(lat) - sideHw);
      if (edgeDist > 0.05) {
        const w = smootherstepEnv(0.05, Math.max(0.25, sideSh * 0.85), edgeDist);
        const nx = nAttr.getX(idxV) * (1 - w) + terrainNormals[idxV * 3] * w;
        const ny = nAttr.getY(idxV) * (1 - w) + terrainNormals[idxV * 3 + 1] * w;
        const nz = nAttr.getZ(idxV) * (1 - w) + terrainNormals[idxV * 3 + 2] * w;
        const len = Math.hypot(nx, ny, nz) || 1;
        nAttr.setXYZ(idxV, nx / len, ny / len, nz / len);
      }
    }
  }
  nAttr.needsUpdate = true;

  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  return mesh;
}

/** Builds a clean terrain-hugging ribbon along any real OSM continuing/side way. */
function buildSideRoadMesh(way: SideRoadData, material: THREE.Material, width: number): THREE.Mesh | null {
  const rawPts = way.pts;
  if (rawPts.length < 2) return null;

  // Subdivide long segments lightly so the track hugs the real DEM cleanly without floating over crests
  const dense: THREE.Vector3[] = [];
  const breaks = new Set<number>();
  let skippedOutside = false;

  for (let i = 0; i < rawPts.length - 1; i++) {
    const [x0, z0] = rawPts[i];
    const [x1, z1] = rawPts[i + 1];
    const segLen = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.ceil(segLen / 10));
    const isLastSeg = i === rawPts.length - 2;
    const kMax = isLastSeg ? steps : steps - 1;
    for (let k = 0; k <= kMax; k++) {
      const t = k / steps;
      const x = x0 + (x1 - x0) * t;
      const z = z0 + (z1 - z0) * t;
      if (
        x < SEGMENT_BOUNDS.xMin - 180 ||
        x > SEGMENT_BOUNDS.xMax + 180 ||
        z < SEGMENT_BOUNDS.zNorth - 180 ||
        z > SEGMENT_BOUNDS.zSouth + 180
      ) {
        skippedOutside = true;
        continue;
      }
      // Strictly exclude any portion of OSM ways that duplicates the 3.16km main drivable route
      const mainProj = projectToRoad(x, z);
      const mainHw = roadHalfWidthsAt(mainProj.s);
      const sideLimit = (mainProj.lateral < 0 ? mainHw.left : mainHw.right) + 5.0;
      if (Math.abs(mainProj.lateral) < sideLimit && Math.abs(mainProj.alongErr) < 6.0) {
        skippedOutside = true;
        continue;
      }
      if (dense.length > 0 && (skippedOutside || Math.hypot(x - dense[dense.length - 1].x, z - dense[dense.length - 1].z) > 65)) {
        breaks.add(dense.length);
      }
      skippedOutside = false;
      dense.push(new THREE.Vector3(x, sampleDemHeight(x, z) + 0.04, z));
    }
  }
  if (dense.length < 2) return null;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const hw = width * 0.5;
  let distAcc = 0;

  for (let i = 0; i < dense.length; i++) {
    const p = dense[i];
    const isBreak = i > 0 && breaks.has(i);
    if (i > 0 && !isBreak) distAcc += dense[i - 1].distanceTo(p);

    const pPrev = isBreak ? p : dense[Math.max(0, i - 1)];
    const pNext = i + 1 < dense.length && !breaks.has(i + 1) ? dense[i + 1] : p;
    let tx = pNext.x - pPrev.x;
    let tz = pNext.z - pPrev.z;
    let tLen = Math.hypot(tx, tz);
    if (tLen < 0.001) {
      const fallbackPrev = dense[Math.max(0, i - 1)];
      const fallbackNext = dense[Math.min(dense.length - 1, i + 1)];
      tx = fallbackNext.x - fallbackPrev.x;
      tz = fallbackNext.z - fallbackPrev.z;
      tLen = Math.hypot(tx, tz) || 1;
    }
    const rx = -tz / tLen;
    const rz = tx / tLen;

    positions.push(p.x - rx * hw, p.y, p.z - rz * hw);
    positions.push(p.x + rx * hw, p.y, p.z + rz * hw);
    uvs.push(0, distAcc / 4.2, width / 4.2, distAcc / 4.2);

    if (i > 0 && !isBreak) {
      const r0 = (i - 1) * 2;
      const r1 = i * 2;
      // CCW upward-facing winding: (+right) x (+tangent) = +Y
      indices.push(r0, r0 + 1, r1);
      indices.push(r0 + 1, r1 + 1, r1);
    }
  }

  if (indices.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  return mesh;
}

/**
 * Real Copernicus DEM GLO-30 Outer Horizon Terrain (ZERO fake peaks or erosion exaggeration!).
 * Clamped strictly to authentic DEM elevation surrounding the Al-Ala -> Al-Jeel Al-Jadeed segment.
 */
function buildOuterDemHorizon(material: THREE.Material): {
  group: THREE.Group;
  chunks: number;
  verts: number;
  tris: number;
  bounds: { xMin: number; xMax: number; zNorth: number; zSouth: number };
} {
  const demGroup = new THREE.Group();
  demGroup.name = 'Copernicus_GLO30_RealHorizon';

  // Cover real neighboring Copernicus DEM GLO-30 ridges up to camera.far (~3.6 km),
  // strictly clamped within authentic DEM data bounds (ZERO fake mountains or DEM deformation).
  const hMinX = Math.max(DEM_X_MIN, SEGMENT_BOUNDS.xMin - 2400);
  const hMaxX = Math.min(DEM_X_MAX, SEGMENT_BOUNDS.xMax + 2600);
  const hNorth = Math.max(DEM_Z_NORTH, SEGMENT_BOUNDS.zNorth - 2600);
  const hSouth = Math.min(DEM_Z_SOUTH, SEGMENT_BOUNDS.zSouth + 1400);

  const chunkRows = 2;
  const chunkCols = 2;
  const subR = 56;
  const subC = 56;
  let verts = 0;
  let tris = 0;

  for (let cr = 0; cr < chunkRows; cr++) {
    for (let cc = 0; cc < chunkCols; cc++) {
      const x0 = hMinX + ((hMaxX - hMinX) * cc) / chunkCols;
      const x1 = hMinX + ((hMaxX - hMinX) * (cc + 1)) / chunkCols;
      const zNorth = hNorth + ((hSouth - hNorth) * cr) / chunkRows;
      const zSouth = hNorth + ((hSouth - hNorth) * (cr + 1)) / chunkRows;

      const pos: number[] = [];
      const uv: number[] = [];
      const slopeAttr: number[] = [];
      const idx: number[] = [];

      for (let r = 0; r <= subR; r++) {
        const z = zNorth + ((zSouth - zNorth) * r) / subR;
        for (let c = 0; c <= subC; c++) {
          const x = x0 + ((x1 - x0) * c) / subC;
          let y = sampleDemHeight(x, z);
          const slope = sampleDemSlopeMag(x, z);

          // Smoothly tuck beneath the georeferenced high-res corridor terrain mesh
          // (avoids hard vertical step seam and z-fighting along SEGMENT_BOUNDS)
          const insetX = Math.min(x - SEGMENT_BOUNDS.xMin, SEGMENT_BOUNDS.xMax - x);
          const insetZ = Math.min(z - SEGMENT_BOUNDS.zNorth, SEGMENT_BOUNDS.zSouth - z);
          const inset = Math.min(insetX, insetZ);
          if (inset > 4) {
            const t = THREE.MathUtils.smoothstep(inset, 4, 120);
            y -= t * 10.0;
          }

          pos.push(x, y, z);
          uv.push(x / 36, z / 36);
          slopeAttr.push(slope);
        }
        if (r < subR) {
          const cols = subC + 1;
          const r0 = r * cols;
          const r1 = (r + 1) * cols;
          for (let c = 0; c < subC; c++) {
            idx.push(r0 + c, r1 + c, r0 + c + 1);
            idx.push(r0 + c + 1, r1 + c, r1 + c + 1);
          }
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setAttribute('aOuterSlope', new THREE.Float32BufferAttribute(slopeAttr, 1));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      geo.computeBoundingSphere();

      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      demGroup.add(mesh);
      verts += (subR + 1) * (subC + 1);
      tris += subR * subC * 2;
    }
  }
  return {
    group: demGroup,
    chunks: chunkRows * chunkCols,
    verts,
    tris,
    bounds: { xMin: hMinX, xMax: hMaxX, zNorth: hNorth, zSouth: hSouth },
  };
}

/**
 * Exact Georeferenced Segment Terrain Mesh with Natural Cut-and-Fill Integration.
 * 480 x 480 subdivisions (~4.3 m grid spacing) — monotonic X/Z grid preserving original Copernicus DEM
 * everywhere outside the compact cut/fill transition zone, with ONLY 16 cm sub-carriageway clearance
 * directly underneath the road surface (ZERO minNearRoadY trenches, ZERO vertical cut walls).
 */
function buildSegmentOrthoTerrain(material: THREE.Material): {
  group: THREE.Group;
  tiles: number;
  verts: number;
  tris: number;
} {
  const group = new THREE.Group();
  group.name = 'Copernicus_GLO30_SegmentCorridor';

  const { xMin, xMax, zNorth, zSouth } = SEGMENT_BOUNDS;
  const segX = 480;
  const segZ = 480;
  const sub = 4; // 4x4 refinement (~1.08 m) in cells near road; 100% watertight center-fan stitching at borders
  const fineStride = segX * sub + 1;

  // Classify coarse cells near the road corridor (within 6.5 m of road edge) for local 1.08 m refinement
  const coarseCols = segX + 1;
  const coarseRadialDist = new Float32Array((segX + 1) * (segZ + 1));
  for (let rz = 0; rz <= segZ; rz++) {
    const z = zNorth + (zSouth - zNorth) * (rz / segZ);
    for (let cx = 0; cx <= segX; cx++) {
      const x = xMin + (xMax - xMin) * (cx / segX);
      const proj = projectToRoad(x, z);
      const hws = roadHalfWidthsAt(proj.s);
      const sideHw = proj.lateral < 0 ? hws.left : hws.right;
      const edgeLat = Math.max(0, Math.abs(proj.lateral) - sideHw);
      const edgeAlong = Math.max(0, Math.abs(proj.alongErr) - 0.5);
      coarseRadialDist[rz * coarseCols + cx] = Math.hypot(edgeLat, edgeAlong);
    }
  }

  const refineCell = new Uint8Array(segX * segZ);
  for (let rz = 0; rz < segZ; rz++) {
    for (let cx = 0; cx < segX; cx++) {
      const d00 = coarseRadialDist[rz * coarseCols + cx];
      const d01 = coarseRadialDist[rz * coarseCols + cx + 1];
      const d10 = coarseRadialDist[(rz + 1) * coarseCols + cx];
      const d11 = coarseRadialDist[(rz + 1) * coarseCols + cx + 1];
      if (Math.min(d00, d01, d10, d11) < 6.8) {
        refineCell[rz * segX + cx] = 1;
      }
    }
  }

  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const fineVertMap = new Map<number, number>();

  const _tmpTerrainSample = {
    s: 0,
    point: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    right: new THREE.Vector3(),
    pitch: 0,
    bank: 0,
    curvature: 0,
  };

  const evalTerrainVert = (ux: number, vz: number): [number, number, number] => {
    const x = xMin + (xMax - xMin) * ux;
    const z = zNorth + (zSouth - zNorth) * vz;
    const proj = projectToRoad(x, z);
    const hws = roadHalfWidthsAt(proj.s);
    const absLat = Math.abs(proj.lateral);
    const sideHw = proj.lateral < 0 ? hws.left : hws.right;
    const absAlong = Math.abs(proj.alongErr);
    const edgeLat = Math.max(0, absLat - sideHw);
    const edgeAlong = Math.max(0, absAlong - 0.5);
    const radialEdgeDist = Math.hypot(edgeLat, edgeAlong);

    _tmpTerrainSample.s = proj.s;
    _tmpTerrainSample.point.set(0, proj.roadY, 0);
    _tmpTerrainSample.tangent.copy(proj.tangent);
    _tmpTerrainSample.right.copy(proj.right);
    _tmpTerrainSample.pitch = proj.pitch;
    _tmpTerrainSample.bank = proj.bank;
    _tmpTerrainSample.curvature = proj.curvature;

    const baseY =
      absLat <= sideHw && absAlong <= 0.8
        ? evalRoadSurfaceAtStation(proj.s, proj.lateral, hws.left, hws.right, _tmpTerrainSample)
        : evalCutFillTransitionY(x, z, proj.s, proj.lateral, proj.alongErr, hws.left, hws.right, _tmpTerrainSample);

    // Minimal sub-carriageway clearance strictly underneath road + inner shoulder ribbon (1.65 m)
    // so steep inside-hairpin chord slopes (e.g. s=441.5) never clip above the driving surface.
    const subClear = radialEdgeDist < 1.65 ? 0.28 * (1.0 - smootherstepEnv(0.0, 1.65, radialEdgeDist)) : 0.0;
    return [x, baseY - subClear, z];
  };

  const getFineVert = (sx: number, sz: number): number => {
    const key = sz * fineStride + sx;
    const existing = fineVertMap.get(key);
    if (existing !== undefined) return existing;
    const ux = sx / (segX * sub);
    const vz = sz / (segZ * sub);
    const [x, y, z] = evalTerrainVert(ux, vz);
    const vid = pos.length / 3;
    pos.push(x, y, z);
    uv.push(ux, 1 - vz);
    fineVertMap.set(key, vid);
    return vid;
  };

  const addCenterVert = (cx: number, rz: number): number => {
    const ux = (cx + 0.5) / segX;
    const vz = (rz + 0.5) / segZ;
    const [x, y, z] = evalTerrainVert(ux, vz);
    const vid = pos.length / 3;
    pos.push(x, y, z);
    uv.push(ux, 1 - vz);
    return vid;
  };

  for (let rz = 0; rz < segZ; rz++) {
    for (let cx = 0; cx < segX; cx++) {
      const sx0 = cx * sub;
      const sz0 = rz * sub;
      if (refineCell[rz * segX + cx]) {
        for (let iz = 0; iz < sub; iz++) {
          for (let ix = 0; ix < sub; ix++) {
            const v00 = getFineVert(sx0 + ix, sz0 + iz);
            const v01 = getFineVert(sx0 + ix + 1, sz0 + iz);
            const v10 = getFineVert(sx0 + ix, sz0 + iz + 1);
            const v11 = getFineVert(sx0 + ix + 1, sz0 + iz + 1);
            idx.push(v00, v10, v01);
            idx.push(v01, v10, v11);
          }
        }
      } else {
        const refN = rz > 0 && refineCell[(rz - 1) * segX + cx] === 1;
        const refS = rz < segZ - 1 && refineCell[(rz + 1) * segX + cx] === 1;
        const refW = cx > 0 && refineCell[rz * segX + (cx - 1)] === 1;
        const refE = cx < segX - 1 && refineCell[rz * segX + (cx + 1)] === 1;

        const v00 = getFineVert(sx0, sz0);
        const v01 = getFineVert(sx0 + sub, sz0);
        const v10 = getFineVert(sx0, sz0 + sub);
        const v11 = getFineVert(sx0 + sub, sz0 + sub);

        if (!refN && !refS && !refW && !refE) {
          idx.push(v00, v10, v01);
          idx.push(v01, v10, v11);
        } else {
          // Watertight transition fan from cell center to all perimeter vertices (handles any refined neighbors cleanly)
          const vc = addCenterVert(cx, rz);
          // Left edge (top -> bottom)
          if (refW) {
            for (let iz = 0; iz < sub; iz++) idx.push(vc, getFineVert(sx0, sz0 + iz), getFineVert(sx0, sz0 + iz + 1));
          } else {
            idx.push(vc, v00, v10);
          }
          // Bottom edge (left -> right)
          if (refS) {
            for (let ix = 0; ix < sub; ix++) idx.push(vc, getFineVert(sx0 + ix, sz0 + sub), getFineVert(sx0 + ix + 1, sz0 + sub));
          } else {
            idx.push(vc, v10, v11);
          }
          // Right edge (bottom -> top)
          if (refE) {
            for (let iz = sub; iz > 0; iz--) idx.push(vc, getFineVert(sx0 + sub, sz0 + iz), getFineVert(sx0 + sub, sz0 + iz - 1));
          } else {
            idx.push(vc, v11, v01);
          }
          // Top edge (right -> left)
          if (refN) {
            for (let ix = sub; ix > 0; ix--) idx.push(vc, getFineVert(sx0 + ix, sz0), getFineVert(sx0 + ix - 1, sz0));
          } else {
            idx.push(vc, v01, v00);
          }
        }
      }
    }
  }

  const vertCount = pos.length / 3;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  group.add(mesh);

  return { group, tiles: 1, verts: vertCount, tris: Math.floor(idx.length / 3) };
}

export function buildSanaaEnvironment(
  tex: TextureLibrary,
  pbr: PbrAssetLibrary,
  isSoftwareGl: boolean,
): EnvironmentBuild {
  const group = new THREE.Group();
  const streetLampMaterials: THREE.MeshStandardMaterial[] = [];

  // --- 1a. Outer Real Copernicus DEM GLO-30 Horizon (ZERO fake peaks!) ---
  const outerMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pbr.soil.albedo,
    normalMap: pbr.soil.normal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: pbr.soil.roughness,
    vertexColors: false,
    roughness: 0.97,
    metalness: 0.02,
    envMapIntensity: 0.16,
  });
  const outerDem = buildOuterDemHorizon(outerMat);
  outerMat.customProgramCacheKey = () => 'outer_dem_arid_horizon_v1';
  outerMat.onBeforeCompile = (shader) => {
    shader.uniforms.uOuterRockMap = { value: pbr.rockMountain.albedo };
    shader.uniforms.uOuterBounds = {
      value: new THREE.Vector4(
        outerDem.bounds.xMin,
        outerDem.bounds.xMax,
        outerDem.bounds.zNorth,
        outerDem.bounds.zSouth,
      ),
    };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aOuterSlope;
varying vec3 vOuterWp;
varying vec3 vOuterWn;
varying float vOuterSlope;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vOuterWp = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vOuterWn = normalize( mat3( modelMatrix ) * objectNormal );
vOuterSlope = aOuterSlope;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uOuterRockMap;
uniform vec4 uOuterBounds;
varying vec3 vOuterWp;
varying vec3 vOuterWn;
varying float vOuterSlope;

float oHash21( vec2 p ) {
  p = fract( p * vec2( 234.34, 435.345 ) );
  p += dot( p, p + 34.23 );
  return fract( p.x * p.y );
}
float oNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( oHash21( i ), oHash21( i + vec2( 1.0, 0.0 ) ), u.x ),
    mix( oHash21( i + vec2( 0.0, 1.0 ) ), oHash21( i + vec2( 1.0, 1.0 ) ), u.x ),
    u.y
  );
}
float oFbm2( vec2 p ) {
  float v = 0.55 * oNoise( p );
  p = p * 2.07 + vec2( 17.3, 31.1 );
  v += 0.30 * oNoise( p );
  p = p * 2.03 + vec2( 11.7, 23.9 );
  v += 0.15 * oNoise( p );
  return v;
}
vec2 oRot2( vec2 p, float c, float s ) {
  return vec2( p.x * c - p.y * s, p.x * s + p.y * c );
}`,
      )
      .replace(
        '#include <map_fragment>',
        `vec3 oN = vOuterWn / max( length( vOuterWn ), 1e-5 );
float oSlope = max( 1.0 - clamp( oN.y, 0.0, 1.0 ), clamp( vOuterSlope * 0.42, 0.0, 0.85 ) );
float oToRock = smoothstep( 0.14, 0.36, oSlope );
float oToCliff = smoothstep( 0.34, 0.58, oSlope );

// Anti-tiled dual-angle world-space macro sampling (eliminates outer hillside stripe banding)
const float O_RC = 0.7986355;
const float O_RS = 0.6018150;
vec2 oUvS0 = vOuterWp.xz * ( 1.0 / 64.0 );
vec2 oUvS1 = oRot2( oUvS0, O_RC, O_RS ) * 0.71 + vec2( 0.37, 0.61 );
vec2 oUvR0 = vOuterWp.xz * ( 1.0 / 82.0 );
vec2 oUvR1 = oRot2( oUvR0, O_RS, -O_RC ) * 0.77 + vec2( 0.53, 0.29 );

float oMacroA = oFbm2( vOuterWp.xz * 0.0045 + vec2( 3.7, 9.2 ) );
float oMacroB = oFbm2( vOuterWp.xz * 0.0028 + vec2( 41.2, 13.5 ) );
float oMix = smoothstep( 0.25, 0.75, oMacroA );

vec3 oSoilCol = mix( texture2D( map, oUvS0 ).rgb, texture2D( map, oUvS1 ).rgb, oMix );
vec3 oRockCol = mix( texture2D( uOuterRockMap, oUvR0 ).rgb, texture2D( uOuterRockMap, oUvR1 ).rgb, 1.0 - oMix );
vec3 oBase = mix( oSoilCol, oRockCol, oToRock );
oBase *= mix( 0.92, 1.08, oMacroB );

// Match Phase 4A-2 dry Al-Silw mineral calibration seamlessly across SEGMENT_BOUNDS
float oLum = dot( oBase, vec3( 0.2126, 0.7152, 0.0722 ) );
float oGoR = oBase.g / max( oBase.r, 1e-4 );
float oGoB = oBase.g / max( oBase.b, 1e-4 );
float oMoss = smoothstep( 0.60, 0.78, oGoR ) * smoothstep( 1.22, 1.65, oGoB );
oBase = mix( oBase, vec3( oLum * 1.03, oLum * 0.99, oLum * 0.92 ), oMoss * 0.94 );
float oAridLum = dot( oBase, vec3( 0.2126, 0.7152, 0.0722 ) );
oBase = mix( vec3( oAridLum ), oBase, mix( 0.76, 0.84, oToRock ) );

// Match corridor DEM elevation palette (-433 m .. +235 m)
float oElev = clamp( ( vOuterWp.y + 433.0 ) / 668.0, 0.0, 1.0 );
vec3 oWadi = vec3( 0.90, 0.87, 0.81 );
vec3 oValley = vec3( 0.88, 0.84, 0.78 );
vec3 oMid = vec3( 0.89, 0.83, 0.77 );
vec3 oPeak = vec3( 0.84, 0.84, 0.85 );
vec3 oTerrace = mix( oWadi, oValley, smoothstep( 0.0, 0.38, oElev ) );
oTerrace = mix( oTerrace, oMid, smoothstep( 0.34, 0.68, oElev ) );
oTerrace = mix( oTerrace, oPeak, smoothstep( 0.64, 1.0, oElev ) );
vec3 oRockTint = mix( vec3( 0.87, 0.86, 0.84 ), vec3( 0.79, 0.80, 0.82 ), oToCliff );
vec3 oGeoTint = mix( vec3( 0.94, 0.97, 1.03 ), vec3( 1.06, 0.98, 0.93 ), smoothstep( 0.22, 0.78, oMacroB ) );
diffuseColor.rgb *= oBase * mix( oTerrace, oRockTint, oToRock * 0.68 ) * oGeoTint;`,
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
#ifdef USE_FOG
  // Fade outer rectangular DEM boundary smoothly into active aerial horizon fog
  // so no abrupt slab cutoff or floating ridge ever appears against the sky dome
  float edgeDistX = min( vOuterWp.x - uOuterBounds.x, uOuterBounds.y - vOuterWp.x );
  float edgeDistZ = min( vOuterWp.z - uOuterBounds.z, uOuterBounds.w - vOuterWp.z );
  float edgeDist = min( edgeDistX, edgeDistZ );
  float borderFade = 1.0 - smoothstep( 10.0, 420.0, edgeDist );
  float distCam = length( vOuterWp - cameraPosition );
  float farHaze = smoothstep( 2000.0, 3550.0, distCam ) * 0.65;
  float hazeMix = clamp( max( borderFade, farHaze ), 0.0, 1.0 );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, hazeMix );
#endif`,
      );
  };
  group.add(outerDem.group);

  // --- 1b. Exact Georeferenced Segment Terrain (100% CC0 Poly Haven Multi-Layer PBR — zero Esri imagery!) ---
  const corridorTerrainMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pbr.soil.albedo,
    normalMap: pbr.soil.normal,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughnessMap: pbr.soil.roughness,
    roughness: 0.96,
    metalness: 0.02,
    envMapIntensity: 0.16,
  });
  corridorTerrainMat.customProgramCacheKey = () => 'cc0_multilayer_dem_pbr_v3';
  corridorTerrainMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSoilDetail = { value: pbr.soil.albedo };
    shader.uniforms.uRockDetail = { value: pbr.rockMountain.albedo };
    shader.uniforms.uCliffDetail = { value: pbr.rockCliff.albedo };
    shader.uniforms.uRockNormal = { value: pbr.rockMountain.normal };
    shader.uniforms.uCliffNormal = { value: pbr.rockCliff.normal };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vOrthoWp;
varying vec3 vOrthoWn;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vOrthoWp = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vOrthoWn = normalize( mat3( modelMatrix ) * objectNormal );`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uSoilDetail;
uniform sampler2D uRockDetail;
uniform sampler2D uCliffDetail;
uniform sampler2D uRockNormal;
uniform sampler2D uCliffNormal;
varying vec3 vOrthoWp;
varying vec3 vOrthoWn;

#if __VERSION__ >= 300
  #define TERRAIN_TEX_GRAD( tex, uv, dx, dy ) textureGrad( tex, uv, dx, dy )
#else
  #define TERRAIN_TEX_GRAD( tex, uv, dx, dy ) texture2D( tex, uv )
#endif

float tHash21( vec2 p ) {
  p = fract( p * vec2( 234.34, 435.345 ) );
  p += dot( p, p + 34.23 );
  return fract( p.x * p.y );
}

float tNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  float a = tHash21( i );
  float b = tHash21( i + vec2( 1.0, 0.0 ) );
  float c = tHash21( i + vec2( 0.0, 1.0 ) );
  float d = tHash21( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}

float tFbm2( vec2 p ) {
  float v = 0.55 * tNoise( p );
  p = p * 2.07 + vec2( 17.3, 31.1 );
  v += 0.30 * tNoise( p );
  p = p * 2.03 + vec2( 11.7, 23.9 );
  v += 0.15 * tNoise( p );
  return v;
}

vec2 tRot2( vec2 p, float c, float s ) {
  return vec2( p.x * c - p.y * s, p.x * s + p.y * c );
}

// Whiteout world-space normal perturbation for each projection plane (OpenGL tangent-space normal maps)
vec3 tWhiteoutY( vec3 wN, vec3 tN ) {
  return vec3( wN.x + tN.x, wN.y * tN.z, wN.z + tN.y );
}

vec3 tWhiteoutYRot( vec3 wN, vec3 tN, float c, float s ) {
  float rx = c * tN.x + s * tN.y;
  float rz = -s * tN.x + c * tN.y;
  return vec3( wN.x + rx, wN.y * tN.z, wN.z + rz );
}

vec3 tWhiteoutX( vec3 wN, vec3 tN ) {
  return vec3( wN.x * tN.z, wN.y + tN.y, wN.z + tN.x );
}

vec3 tWhiteoutZ( vec3 wN, vec3 tN ) {
  return vec3( wN.x + tN.x, wN.y + tN.y, wN.z * tN.z );
}`,
      )
      .replace(
        '#include <map_fragment>',
        `vec3 wN = vOrthoWn / max( length( vOrthoWn ), 1e-5 );
float slope = 1.0 - clamp( wN.y, 0.0, 1.0 );

// Preserve exact existing soil / rock / cliff slope masks
float toRock = smoothstep( 0.14, 0.34, slope );
float toCliff = smoothstep( 0.32, 0.56, slope );
float wSoil = ( 1.0 - toRock ) * ( 1.0 - toCliff );
float wRock = toRock * ( 1.0 - toCliff );
float wCliff = toCliff;

// Slope-aware blend between top-down (gentle terrain) and tight triplanar (steep slopes & cut banks)
float triFactor = smoothstep( 0.08, 0.26, slope );
vec3 nPow = pow( abs( wN ), vec3( 4.0 ) );
vec3 triW = nPow / max( nPow.x + nPow.y + nPow.z, 1e-5 );
vec3 projW = mix( vec3( 0.0, 1.0, 0.0 ), triW, triFactor );

// Consistent world-space scales across all projection axes
const float S_SOIL = 1.0 / 24.0;
const float S_ROCK = 1.0 / 28.0;
const float S_CLIFF = 0.8 / 28.0;

// Unrotated & rotated secondary top-down UVs for anti-tiling (36.9 deg & 53.1 deg, non-harmonic scale ratios)
const float ROT_C = 0.7986355;
const float ROT_S = 0.6018150;
vec2 uvSoilY0 = vOrthoWp.xz * S_SOIL;
vec2 uvSoilY1 = tRot2( uvSoilY0, ROT_C, ROT_S ) * 0.73 + vec2( 0.37, 0.61 );
vec2 uvSoilX  = vOrthoWp.zy * S_SOIL;
vec2 uvSoilZ  = vOrthoWp.xy * S_SOIL;

vec2 uvRockY0 = vOrthoWp.xz * S_ROCK;
vec2 uvRockY1 = tRot2( uvRockY0, ROT_S, -ROT_C ) * 0.77 + vec2( 0.53, 0.29 );
vec2 uvRockX  = vOrthoWp.zy * S_ROCK;
vec2 uvRockZ  = vOrthoWp.xy * S_ROCK;

vec2 uvCliffY = vOrthoWp.xz * S_CLIFF;
vec2 uvCliffX = vOrthoWp.zy * S_CLIFF;
vec2 uvCliffZ = vOrthoWp.xy * S_CLIFF;

// Screen-space derivatives computed unconditionally outside branches for quad-coherent textureGrad
vec2 dSoilY0x = dFdx( uvSoilY0 ), dSoilY0y = dFdy( uvSoilY0 );
vec2 dSoilY1x = dFdx( uvSoilY1 ), dSoilY1y = dFdy( uvSoilY1 );
vec2 dSoilXx  = dFdx( uvSoilX ),  dSoilXy  = dFdy( uvSoilX );
vec2 dSoilZx  = dFdx( uvSoilZ ),  dSoilZy  = dFdy( uvSoilZ );

vec2 dRockY0x = dFdx( uvRockY0 ), dRockY0y = dFdy( uvRockY0 );
vec2 dRockY1x = dFdx( uvRockY1 ), dRockY1y = dFdy( uvRockY1 );
vec2 dRockXx  = dFdx( uvRockX ),  dRockXy  = dFdy( uvRockX );
vec2 dRockZx  = dFdx( uvRockZ ),  dRockZy  = dFdy( uvRockZ );

vec2 dCliffYx = dFdx( uvCliffY ), dCliffYy = dFdy( uvCliffY );
vec2 dCliffXx = dFdx( uvCliffX ), dCliffXy = dFdy( uvCliffX );
vec2 dCliffZx = dFdx( uvCliffZ ), dCliffZy = dFdy( uvCliffZ );

// Smooth low-frequency organic masks (~45-90m wavelengths) without high-frequency procedural noise
float fbmSoil = tFbm2( vOrthoWp.xz * 0.021 + vec2( 3.7, 9.2 ) );
float fbmRock = tFbm2( vOrthoWp.xz * 0.019 + vec2( 21.4, 5.8 ) );
float macroVar = tFbm2( vOrthoWp.xz * 0.011 + vec2( 41.2, 13.5 ) );
float soilMix = smoothstep( 0.28, 0.72, fbmSoil );
float rockMix = smoothstep( 0.28, 0.72, fbmRock );

vec3 baseCol = vec3( 0.0 );
vec3 accumWorldN = vec3( 0.0 );

// --- Layer 1: Soil (slope-aware triplanar + dual-angle anti-tiling on Y) ---
if ( wSoil > 0.002 ) {
  vec3 lCol = vec3( 0.0 );
  vec3 lNorm = vec3( 0.0 );
  if ( projW.y > 0.002 ) {
    vec3 cY, nY;
    if ( soilMix <= 0.002 ) {
      cY = TERRAIN_TEX_GRAD( uSoilDetail, uvSoilY0, dSoilY0x, dSoilY0y ).rgb;
      vec3 tNA = TERRAIN_TEX_GRAD( normalMap, uvSoilY0, dSoilY0x, dSoilY0y ).xyz * 2.0 - 1.0;
      tNA.xy *= normalScale;
      nY = tWhiteoutY( wN, tNA );
    } else if ( soilMix >= 0.998 ) {
      cY = TERRAIN_TEX_GRAD( uSoilDetail, uvSoilY1, dSoilY1x, dSoilY1y ).rgb;
      vec3 tNB = TERRAIN_TEX_GRAD( normalMap, uvSoilY1, dSoilY1x, dSoilY1y ).xyz * 2.0 - 1.0;
      tNB.xy *= normalScale;
      nY = tWhiteoutYRot( wN, tNB, ROT_C, ROT_S );
    } else {
      vec3 cA = TERRAIN_TEX_GRAD( uSoilDetail, uvSoilY0, dSoilY0x, dSoilY0y ).rgb;
      vec3 tNA = TERRAIN_TEX_GRAD( normalMap, uvSoilY0, dSoilY0x, dSoilY0y ).xyz * 2.0 - 1.0;
      tNA.xy *= normalScale;
      vec3 nA = tWhiteoutY( wN, tNA );
      vec3 cB = TERRAIN_TEX_GRAD( uSoilDetail, uvSoilY1, dSoilY1x, dSoilY1y ).rgb;
      vec3 tNB = TERRAIN_TEX_GRAD( normalMap, uvSoilY1, dSoilY1x, dSoilY1y ).xyz * 2.0 - 1.0;
      tNB.xy *= normalScale;
      vec3 nB = tWhiteoutYRot( wN, tNB, ROT_C, ROT_S );
      cY = mix( cA, cB, soilMix );
      nY = mix( nA, nB, soilMix );
    }
    lCol += projW.y * cY;
    lNorm += projW.y * nY;
  }
  if ( projW.x > 0.002 ) {
    lCol += projW.x * TERRAIN_TEX_GRAD( uSoilDetail, uvSoilX, dSoilXx, dSoilXy ).rgb;
    vec3 tNX = TERRAIN_TEX_GRAD( normalMap, uvSoilX, dSoilXx, dSoilXy ).xyz * 2.0 - 1.0;
    tNX.xy *= normalScale;
    lNorm += projW.x * tWhiteoutX( wN, tNX );
  }
  if ( projW.z > 0.002 ) {
    lCol += projW.z * TERRAIN_TEX_GRAD( uSoilDetail, uvSoilZ, dSoilZx, dSoilZy ).rgb;
    vec3 tNZ = TERRAIN_TEX_GRAD( normalMap, uvSoilZ, dSoilZx, dSoilZy ).xyz * 2.0 - 1.0;
    tNZ.xy *= normalScale;
    lNorm += projW.z * tWhiteoutZ( wN, tNZ );
  }
  baseCol += wSoil * lCol;
  accumWorldN += wSoil * lNorm;
}

// --- Layer 2: Mountain Rock (triplanar + rotated anti-tiling on Y) ---
if ( wRock > 0.002 ) {
  vec3 lCol = vec3( 0.0 );
  vec3 lNorm = vec3( 0.0 );
  if ( projW.y > 0.002 ) {
    vec3 cY, nY;
    if ( rockMix <= 0.002 ) {
      cY = TERRAIN_TEX_GRAD( uRockDetail, uvRockY0, dRockY0x, dRockY0y ).rgb;
      vec3 tNA = TERRAIN_TEX_GRAD( uRockNormal, uvRockY0, dRockY0x, dRockY0y ).xyz * 2.0 - 1.0;
      tNA.xy *= normalScale;
      nY = tWhiteoutY( wN, tNA );
    } else if ( rockMix >= 0.998 ) {
      cY = TERRAIN_TEX_GRAD( uRockDetail, uvRockY1, dRockY1x, dRockY1y ).rgb;
      vec3 tNB = TERRAIN_TEX_GRAD( uRockNormal, uvRockY1, dRockY1x, dRockY1y ).xyz * 2.0 - 1.0;
      tNB.xy *= normalScale;
      nY = tWhiteoutYRot( wN, tNB, ROT_S, -ROT_C );
    } else {
      vec3 cA = TERRAIN_TEX_GRAD( uRockDetail, uvRockY0, dRockY0x, dRockY0y ).rgb;
      vec3 tNA = TERRAIN_TEX_GRAD( uRockNormal, uvRockY0, dRockY0x, dRockY0y ).xyz * 2.0 - 1.0;
      tNA.xy *= normalScale;
      vec3 nA = tWhiteoutY( wN, tNA );
      vec3 cB = TERRAIN_TEX_GRAD( uRockDetail, uvRockY1, dRockY1x, dRockY1y ).rgb;
      vec3 tNB = TERRAIN_TEX_GRAD( uRockNormal, uvRockY1, dRockY1x, dRockY1y ).xyz * 2.0 - 1.0;
      tNB.xy *= normalScale;
      vec3 nB = tWhiteoutYRot( wN, tNB, ROT_S, -ROT_C );
      cY = mix( cA, cB, rockMix );
      nY = mix( nA, nB, rockMix );
    }
    lCol += projW.y * cY;
    lNorm += projW.y * nY;
  }
  if ( projW.x > 0.002 ) {
    lCol += projW.x * TERRAIN_TEX_GRAD( uRockDetail, uvRockX, dRockXx, dRockXy ).rgb;
    vec3 tNX = TERRAIN_TEX_GRAD( uRockNormal, uvRockX, dRockXx, dRockXy ).xyz * 2.0 - 1.0;
    tNX.xy *= normalScale;
    lNorm += projW.x * tWhiteoutX( wN, tNX );
  }
  if ( projW.z > 0.002 ) {
    lCol += projW.z * TERRAIN_TEX_GRAD( uRockDetail, uvRockZ, dRockZx, dRockZy ).rgb;
    vec3 tNZ = TERRAIN_TEX_GRAD( uRockNormal, uvRockZ, dRockZx, dRockZy ).xyz * 2.0 - 1.0;
    tNZ.xy *= normalScale;
    lNorm += projW.z * tWhiteoutZ( wN, tNZ );
  }
  baseCol += wRock * lCol;
  accumWorldN += wRock * lNorm;
}

// --- Layer 3: Steep Cliff (full triplanar preserving natural rock stratification) ---
if ( wCliff > 0.002 ) {
  vec3 lCol = vec3( 0.0 );
  vec3 lNorm = vec3( 0.0 );
  if ( projW.y > 0.002 ) {
    lCol += projW.y * TERRAIN_TEX_GRAD( uCliffDetail, uvCliffY, dCliffYx, dCliffYy ).rgb;
    vec3 tNY = TERRAIN_TEX_GRAD( uCliffNormal, uvCliffY, dCliffYx, dCliffYy ).xyz * 2.0 - 1.0;
    tNY.xy *= normalScale;
    lNorm += projW.y * tWhiteoutY( wN, tNY );
  }
  if ( projW.x > 0.002 ) {
    lCol += projW.x * TERRAIN_TEX_GRAD( uCliffDetail, uvCliffX, dCliffXx, dCliffXy ).rgb;
    vec3 tNX = TERRAIN_TEX_GRAD( uCliffNormal, uvCliffX, dCliffXx, dCliffXy ).xyz * 2.0 - 1.0;
    tNX.xy *= normalScale;
    lNorm += projW.x * tWhiteoutX( wN, tNX );
  }
  if ( projW.z > 0.002 ) {
    lCol += projW.z * TERRAIN_TEX_GRAD( uCliffDetail, uvCliffZ, dCliffZx, dCliffZy ).rgb;
    vec3 tNZ = TERRAIN_TEX_GRAD( uCliffNormal, uvCliffZ, dCliffZx, dCliffZy ).xyz * 2.0 - 1.0;
    tNZ.xy *= normalScale;
    lNorm += projW.z * tWhiteoutZ( wN, tNZ );
  }
  baseCol += wCliff * lCol;
  accumWorldN += wCliff * lNorm;
}

vec3 terrainWorldPerturbedN = accumWorldN / max( length( accumWorldN ), 1e-5 );

// Gentle macro tonal modulation (~90m) strictly to break regional uniformity while preserving albedo detail
baseCol *= mix( 0.93, 1.07, macroVar );

// Phase 4A-2: Neutralize damp mossy/olive green cast into dry weathered limestone-buff mineral tones
float pLum = dot( baseCol, vec3( 0.2126, 0.7152, 0.0722 ) );
float gOverR = baseCol.g / max( baseCol.r, 1e-4 );
float gOverB = baseCol.g / max( baseCol.b, 1e-4 );
float mossFactor = smoothstep( 0.60, 0.78, gOverR ) * smoothstep( 1.22, 1.65, gOverB );
baseCol = mix( baseCol, vec3( pLum * 1.03, pLum * 0.99, pLum * 0.92 ), mossFactor * 0.94 );

// Ease excessive warm-brown texture saturation toward dry Al-Silw mineral tones while preserving albedo detail
float aridLum = dot( baseCol, vec3( 0.2126, 0.7152, 0.0722 ) );
baseCol = mix( vec3( aridLum ), baseCol, mix( 0.76, 0.84, toRock ) );

// Actual corridor DEM elevation range (-433 m to +235 m, span 668 m) — avoids +/-70 m saturation
float elevNorm = clamp( ( vOrthoWp.y + 433.0 ) / 668.0, 0.0, 1.0 );
float elevGeo = clamp( elevNorm + ( fbmRock - 0.5 ) * 0.04, 0.0, 1.0 );

// Lightweight fragment-level erosion color masks (0 extra texture reads, 0 loops, 0 branches; mirrors src/sim/erosion.ts)
float eWarp = fbmRock - 0.5;
float channelRaw = 1.0 - abs( tNoise( vOrthoWp.xz * 0.024 + vec2( eWarp * 1.4, -eWarp * 1.1 ) ) * 2.0 - 1.0 );
float wadiChannel = pow( clamp( channelRaw, 0.0, 1.0 ), 3.2 );
float ridgeRaw = 1.0 - abs( tNoise( vOrthoWp.xz * 0.015 + vec2( 12.4, -7.8 ) ) * 2.0 - 1.0 );
float ridgeExpose = smoothstep( 0.40, 0.88, ridgeRaw * ridgeRaw ) * smoothstep( 0.08, 0.32, slope );
float strataWave = 0.5 + 0.5 * sin( vOrthoWp.y * 0.28 + vOrthoWp.x * 0.012 - vOrthoWp.z * 0.010 + eWarp * 3.8 );
float rockStrata = mix( 0.90, 1.10, strataWave );
float sedimentMask = ( 1.0 - smoothstep( 0.04, 0.24, slope ) ) * ( 1.0 - smoothstep( 0.25, 0.78, elevNorm ) );

// Apply erosion-driven color variation: weathered rock strata, alluvial sediment, dry wadi washes, basalt crests
baseCol *= mix( 1.0, rockStrata, toRock );
float lumAfterStrata = dot( baseCol, vec3( 0.2126, 0.7152, 0.0722 ) );
vec3 limestoneLoess = vec3( lumAfterStrata * 1.08, lumAfterStrata * 1.02, lumAfterStrata * 0.93 );
baseCol = mix( baseCol, limestoneLoess, sedimentMask * 0.28 );
baseCol = mix( baseCol, baseCol * vec3( 1.09, 1.09, 1.10 ), wadiChannel * ( 1.0 - toRock ) * 0.52 );
baseCol = mix( baseCol, baseCol * vec3( 0.84, 0.84, 0.86 ), wadiChannel * toRock * 0.46 );
vec3 basaltCrest = vec3( lumAfterStrata * 0.99, lumAfterStrata * 0.99, lumAfterStrata * 1.01 );
baseCol = mix( baseCol, basaltCrest, ridgeExpose * 0.44 );

// Continuous arid Al-Silw elevation transitions: limestone wadi -> ochre-buff valley -> muted mineral mid -> basalt peak
vec3 elevWadi = vec3( 0.90, 0.87, 0.81 );
vec3 elevValley = vec3( 0.88, 0.84, 0.78 );
vec3 elevMid = vec3( 0.89, 0.83, 0.77 );
vec3 elevPeak = vec3( 0.84, 0.84, 0.85 );
vec3 terraceTint = mix( elevWadi, elevValley, smoothstep( 0.0, 0.38, elevGeo ) );
terraceTint = mix( terraceTint, elevMid, smoothstep( 0.34, 0.68, elevGeo ) );
terraceTint = mix( terraceTint, elevPeak, smoothstep( 0.64, 1.0, elevGeo ) );

// Weathered limestone-to-basalt rock tint + subtle regional iron-oxide vs cool gray geological variation
vec3 rockMineralTint = mix( vec3( 0.87, 0.86, 0.84 ), vec3( 0.79, 0.80, 0.82 ), toCliff );
vec3 geoTint = mix( vec3( 0.94, 0.97, 1.03 ), vec3( 1.06, 0.98, 0.93 ), smoothstep( 0.22, 0.78, macroVar ) );
diffuseColor.rgb *= baseCol * mix( terraceTint, rockMineralTint, toRock * 0.68 ) * geoTint;`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 vSpaceTerrainN = ( viewMatrix * vec4( terrainWorldPerturbedN, 0.0 ) ).xyz;
  normal = vSpaceTerrainN / max( length( vSpaceTerrainN ), 1e-5 );
#endif`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  roughnessFactor *= clamp( texture2D( roughnessMap, vOrthoWp.xz * ( 1.0 / 20.0 ) ).g, 0.86, 1.0 );
#endif`,
      );
  };

  const corridorTerrain = buildSegmentOrthoTerrain(corridorTerrainMat);
  group.add(corridorTerrain.group);

  // --- 2. Unified Rural Yemeni Unpaved Mountain Road (CC0 Poly Haven Multi-Layer PBR — matches OSM surface=unpaved!) ---
  // Combines compacted dirt/gravel track, driven wheel ruts (±0.86m), loose edge windrows, slope-coupled rock grit,
  // organic fBM edge irregularity, and seamless apron transition matching corridorTerrainMat pixel-for-pixel.
  const ruralRoadMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pbr.gravel.albedo,
    normalMap: pbr.gravel.normal,
    normalScale: new THREE.Vector2(1.35, 1.35),
    roughnessMap: pbr.gravel.roughness,
    roughness: 0.96,
    metalness: 0.02,
    envMapIntensity: 0.16,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -1,
  });
  ruralRoadMat.customProgramCacheKey = () => 'rural_yemen_unpaved_road_pbr_v4';
  ruralRoadMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSoilAlbedo = { value: pbr.soil.albedo };
    shader.uniforms.uRockAlbedo = { value: pbr.rockMountain.albedo };
    shader.uniforms.uCliffAlbedo = { value: pbr.rockCliff.albedo };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec4 aRoadMeta;
attribute float aShoulderWidth;
attribute vec3 aTerrainNormal;
varying vec4 vRoadMeta;
varying float vShoulderWidth;
varying vec3 vTerrainNormal;
varying vec3 vRoadWp;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vRoadMeta = aRoadMeta;
vShoulderWidth = aShoulderWidth;
vTerrainNormal = normalize( mat3( modelMatrix ) * aTerrainNormal );
vRoadWp = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uSoilAlbedo;
uniform sampler2D uRockAlbedo;
uniform sampler2D uCliffAlbedo;
varying vec4 vRoadMeta;
varying float vShoulderWidth;
varying vec3 vTerrainNormal;
varying vec3 vRoadWp;

float rHash21( vec2 p ) {
  p = fract( p * vec2( 234.34, 435.345 ) );
  p += dot( p, p + 34.23 );
  return fract( p.x * p.y );
}

float rNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  float a = rHash21( i );
  float b = rHash21( i + vec2( 1.0, 0.0 ) );
  float c = rHash21( i + vec2( 0.0, 1.0 ) );
  float d = rHash21( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y );
}

float rFbm( vec2 p ) {
  float v = 0.0;
  float amp = 0.5;
  for ( int i = 0; i < 3; i++ ) {
    v += amp * rNoise( p );
    p = p * 2.03 + vec2( 17.1, 31.7 );
    amp *= 0.5;
  }
  return v;
}

vec2 rRot( vec2 p, float c, float s ) {
  return vec2( p.x * c - p.y * s, p.x * s + p.y * c );
}

vec4 computeRoadWeights( vec2 wpXz, vec4 meta, float shW ) {
  float hw = max( 0.5, meta.y );
  float latM = meta.x;
  float absSlope = meta.z;
  float maxFade = max( 0.30, shW * 0.88 );

  // Low-frequency organic wander keeps GPS centerline true while staying strictly inside ribbon shoulder bounds
  float edgeNoise = ( rFbm( wpXz * 0.16 ) - 0.5 ) * 0.42 + ( rNoise( wpXz * 0.65 ) - 0.5 ) * 0.18;
  float effAbsLat = max( 0.0, abs( latM ) + edgeNoise * smoothstep( hw * 0.45, hw + 0.35, abs( latM ) ) );

  // Two subtle driven wheel tracks spaced near ±0.86m (rural 4x4 axle width)
  float rutWander = ( rFbm( wpXz * 0.08 + vec2( 11.4, 5.2 ) ) - 0.5 ) * 0.24;
  float dLeft = abs( ( latM - rutWander ) + 0.86 );
  float dRight = abs( ( latM - rutWander ) - 0.86 );
  float trackMask = 1.0 - smoothstep( 0.18, 0.56, min( dLeft, dRight ) );
  trackMask *= ( 1.0 - smoothstep( hw - 0.35, hw + 0.12, effAbsLat ) );

  // Compacted running surface -> graded gravel shoulder -> 0.0 strictly inside ribbon outer boundary
  float coreMask = 1.0 - smoothstep( hw - 0.30, hw + 0.25, effAbsLat );
  float shoulderMask = 1.0 - smoothstep( hw + 0.15, hw + maxFade, effAbsLat );
  float gradeRock = smoothstep( 0.09, 0.28, absSlope );
  return vec4( coreMask, shoulderMask, trackMask, gradeRock );
}`,
      )
      .replace(
        '#include <map_fragment>',
        `vec4 rw = computeRoadWeights( vRoadWp.xz, vRoadMeta, vShoulderWidth );
float coreMask = rw.x;
float shoulderMask = rw.y;
float trackMask = rw.z;
float gradeRock = rw.w;

// Multi-scale world-space anti-tiling for gravel (crisp stone/pebble grain at driving distance)
vec2 gUvA = vRoadWp.xz * ( 1.0 / 3.4 );
vec2 gUvB = rRot( vRoadWp.xz, 0.7986, 0.6018 ) * ( 1.0 / 11.3 ) + vec2( 0.37, 0.61 );
float gMix = smoothstep( 0.25, 0.75, rFbm( vRoadWp.xz * 0.055 ) );
vec3 gravelA = texture2D( map, gUvA ).rgb;
vec3 gravelB = texture2D( map, gUvB ).rgb;
vec3 gravelCol = mix( gravelA, gravelB, 0.34 + 0.24 * gMix );

// Exact matching terrain soil/rock/cliff formula using vTerrainNormal so outer shoulder merges invisibly into terrain!
vec2 soilUv = vRoadWp.xz * ( 1.0 / 24.0 );
vec2 rockUv = vRoadWp.xz * ( 1.0 / 28.0 );
vec2 macroUv = vRoadWp.xz * ( 1.0 / 160.0 );
float terrainSlope = 1.0 - clamp( vTerrainNormal.y, 0.0, 1.0 );
vec3 soilCol = mix(
  texture2D( uSoilAlbedo, soilUv ).rgb,
  texture2D( uSoilAlbedo, macroUv ).rgb,
  0.32
);
vec3 rockCol = texture2D( uRockAlbedo, rockUv ).rgb;
vec3 cliffCol = texture2D( uCliffAlbedo, rockUv * 0.8 ).rgb;
float toRock = smoothstep( 0.14, 0.34, terrainSlope );
float toCliff = smoothstep( 0.32, 0.56, terrainSlope );
vec3 terrainBase = mix( mix( soilCol, rockCol, toRock ), cliffCol, toCliff );
float elevBand = clamp( ( vRoadWp.y + 70.0 ) / 120.0, 0.0, 1.0 );
vec3 terraceTint = mix( vec3( 0.72, 0.68, 0.52 ), vec3( 0.86, 0.82, 0.72 ), elevBand );
vec3 exactTerrainCol = terrainBase * mix( terraceTint, vec3( 0.82, 0.76, 0.70 ), toRock );

// Rural Yemeni compacted unpaved limestone/basalt-gravel road: readable brighter packed aggregate + darker driven tire ruts
float macroVar = 0.90 + 0.22 * rFbm( vRoadWp.xz * 0.032 + vec2( 4.1, 9.7 ) );
vec3 fineDirt = mix( soilCol, gravelCol, 0.56 ) * vec3( 1.04, 0.96, 0.83 );
vec3 looseScree = mix( gravelCol, rockCol, 0.42 + 0.28 * gradeRock ) * vec3( 1.08, 1.02, 0.92 );
vec3 roadSurface = mix( fineDirt, looseScree, 0.52 + 0.30 * gradeRock ) * macroVar;

// Darker, firmer compacted wheel tracks & looser slightly brighter center crown / shoulder berms
float hwL = max( 0.5, vRoadMeta.y );
float centerSpine = 1.0 - smoothstep( 0.0, 0.48, abs( vRoadMeta.x ) );
roadSurface = mix( roadSurface, roadSurface * vec3( 0.66, 0.63, 0.60 ), trackMask * 0.88 );
roadSurface = mix( roadSurface, mix( roadSurface, gravelCol * vec3( 1.15, 1.06, 0.94 ), 0.50 ), centerSpine * 0.38 );

// Gravel-and-dust compacted shoulder bridging road edge clearly into surrounding highland soil
vec3 shoulderCol = mix( exactTerrainCol, gravelCol * vec3( 1.04, 0.96, 0.84 ), 0.42 );
vec3 roadWithShoulder = mix( shoulderCol, roadSurface, coreMask );

// Subtle loose dust/gravel pushed toward outer curve edge on sharper switchbacks
float curvEdge = smoothstep( 0.02, 0.09, vRoadMeta.w ) * smoothstep( hwL * 0.5, hwL + 0.4, abs( vRoadMeta.x ) );
roadWithShoulder = mix( roadWithShoulder, looseScree * 1.06, curvEdge * 0.30 );

diffuseColor.rgb *= mix( exactTerrainCol, roadWithShoulder, shoulderMask );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
  vec4 rwN = computeRoadWeights( vRoadWp.xz, vRoadMeta, vShoulderWidth );
  vec3 mapN1 = texture2D( normalMap, vRoadWp.xz * ( 1.0 / 3.4 ) ).xyz * 2.0 - 1.0;
  vec3 mapN2 = texture2D( normalMap, rRot( vRoadWp.xz, 0.7986, 0.6018 ) * ( 1.0 / 11.3 ) ).xyz * 2.0 - 1.0;
  vec3 mapN = normalize( mix( mapN1, mapN2, 0.35 ) );
  float bumpAmp = mix( 0.82, 1.25 + 0.28 * rwN.w, 1.0 - rwN.z * 0.55 ) * smoothstep( 0.0, 0.35, rwN.y );
  mapN.xy *= normalScale * bumpAmp;
  normal = normalize( tbn * mapN );
#endif`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  vec4 rwR = computeRoadWeights( vRoadWp.xz, vRoadMeta, vShoulderWidth );
  float baseR = clamp( texture2D( roughnessMap, vRoadWp.xz * ( 1.0 / 3.8 ) ).g, 0.76, 1.0 );
  roughnessFactor = mix( 0.94, mix( baseR * 0.98, 0.79, rwR.z * 0.74 ), rwR.y );
#endif`,
      );
  };

  // Build unified rural road in ~400m frustum-culled chunks at 0.8m longitudinal resolution
  // with controlled 1.65m graded shoulders bridging cleanly into the 480x480 cut-and-fill terrain mesh.
  const shoulderW = 1.65;
  const chunkStepS = 400;
  for (let rs = 0; rs < ROAD_LENGTH; rs += chunkStepS) {
    const re = Math.min(ROAD_LENGTH, rs + chunkStepS);
    const mesh = buildRuralRoadRibbonChunk(rs, re, 0.8, shoulderW, ruralRoadMat);
    mesh.name = `RuralYemenRoad_Chunk_${rs}_${re}`;
    group.add(mesh);
  }

  // --- 2c. Real Continuing OSM Rural Unpaved Ways (SW beyond Al-Ala & NE beyond Al-Jeel Al-Jadeed) ---
  // Exact 4.4 m geometry, width, and geographic alignment preserved 1:1; visual polish strictly via shader
  // (organic fBM edge feathering, subtle worn wheel tracks, and arid mineral color harmonization).
  const sideRoadMat = new THREE.MeshStandardMaterial({
    color: 0xe6d8c3,
    map: pbr.gravel.albedo,
    normalMap: pbr.gravel.normal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: pbr.gravel.roughness,
    roughness: 0.97,
    metalness: 0.02,
    envMapIntensity: 0.14,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  sideRoadMat.customProgramCacheKey = () => 'side_road_feathered_arid_v1';
  sideRoadMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vSideUv;
varying vec3 vSideWp;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vSideUv = uv;
vSideWp = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vSideUv;
varying vec3 vSideWp;

float sHash21( vec2 p ) {
  p = fract( p * vec2( 234.34, 435.345 ) );
  p += dot( p, p + 34.23 );
  return fract( p.x * p.y );
}
float sNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( sHash21( i ), sHash21( i + vec2( 1.0, 0.0 ) ), u.x ),
    mix( sHash21( i + vec2( 0.0, 1.0 ) ), sHash21( i + vec2( 1.0, 1.0 ) ), u.x ),
    u.y
  );
}`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
// Normalized cross-track coordinate derived directly from existing uv.x (0 .. 4.4/4.2)
float sU = clamp( vSideUv.x / ( 4.4 / 4.2 ), 0.0, 1.0 );
float edgeDist = min( sU, 1.0 - sU );

// Organic dust/soil noise breaks ribbon symmetry without altering road width or alignment
float edgeNoise = sNoise( vSideWp.xz * 0.42 ) * 0.6 + sNoise( vSideWp.xz * 1.15 ) * 0.4;
float dustPatch = sNoise( vSideWp.xz * 0.14 + vec2( 7.3, 19.1 ) );

// Neutralize dark damp/olive gravel cast into dry weathered Al-Silw mineral tones
float gLum = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
float gGoR = diffuseColor.g / max( diffuseColor.r, 1e-4 );
float gGoB = diffuseColor.g / max( diffuseColor.b, 1e-4 );
float gMoss = smoothstep( 0.58, 0.76, gGoR ) * smoothstep( 1.18, 1.62, gGoB );
vec3 aridRoad = mix( diffuseColor.rgb, vec3( gLum * 1.06, gLum * 0.96, gLum * 0.86 ), gMoss * 0.92 );
aridRoad = mix( vec3( dot( aridRoad, vec3( 0.2126, 0.7152, 0.0722 ) ) ), aridRoad, 0.78 );

// Subtle worn twin wheel tracks + warm dusty highland soil matching Phase 4A-2 terrain (linear RGB)
float rutL = exp( -pow( ( sU - 0.33 ) / 0.11, 2.0 ) );
float rutR = exp( -pow( ( sU - 0.67 ) / 0.11, 2.0 ) );
float ruts = clamp( rutL + rutR, 0.0, 1.0 );
vec3 soilDust = vec3( 0.23, 0.155, 0.112 );
vec3 trackCol = mix( aridRoad * 0.96, soilDust * 1.18, 0.42 + 0.18 * dustPatch );
trackCol *= mix( 1.06, 0.78, ruts * 0.85 );
float shoulderBlend = 1.0 - smoothstep( 0.04, 0.26, edgeDist );
diffuseColor.rgb = mix( trackCol, soilDust * 1.04, shoulderBlend * 0.54 );

// Soft organic alpha feathering along outer ~26% edges (zero cut-tape ribbon seam)
float alphaNoise = ( edgeNoise - 0.5 ) * 0.14;
float edgeAlpha = smoothstep( 0.02, 0.29, edgeDist + alphaNoise );
diffuseColor.a *= clamp( edgeAlpha * ( 0.86 + 0.12 * dustPatch ), 0.0, 0.94 );`,
      );
  };
  const sideRoadGroup = new THREE.Group();
  sideRoadGroup.name = 'OSM_SideAndContinuingRoads';
  let sideRoadWays = 0;
  REAL_SIDE_ROADS.forEach((way) => {
    const m = buildSideRoadMesh(way, sideRoadMat, 4.4);
    if (m) {
      sideRoadGroup.add(m);
      sideRoadWays++;
    }
  });
  group.add(sideRoadGroup);

  // --- 3. Georeferenced Real-World Building Reconstruction (550 MS Global ML footprints, ODbL 1.0) ---
  // Controlled rollout: 16 geographically representative Hero buildings with full 3D openings/roofs,
  // 534 Phase-2 footprints preserved 1:1 with sloped basalt foundations, parapet rims & window-bay facades.
  const buildingsBuild = buildGeoreferencedBuildings(
    tex.habashStoneMap.anisotropy || 4,
    isSoftwareGl,
  );
  const clinicPos = buildingsBuild.clinicPos.clone();
  const placedCount = buildingsBuild.placedCount;
  group.add(buildingsBuild.group);

  // --- 4. Verified Start/End Landmarks: Flag at مدرسة العلاء + Signs + Beacon at مدرسة الجيل الجديد ---
  const metalPoleMat = new THREE.MeshStandardMaterial({ color: 0x4d4c49, roughness: 0.45, metalness: 0.7 });
  const addBillboardSign = (
    x: number,
    y: number,
    z: number,
    rotY: number,
    title: string,
    sub: string,
    kind: 'direction' | 'warning' = 'direction',
    width = 3.2,
    height = 1.45,
  ) => {
    const sg = new THREE.Group();
    sg.position.set(x, y, z);
    sg.rotation.y = rotY;
    const postL = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 3.2, 8), metalPoleMat);
    postL.position.set(-width * 0.36, 1.6, 0);
    const postR = postL.clone();
    postR.position.x = width * 0.36;
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshStandardMaterial({
        map: tex.createRoadSignTexture(title, sub, kind),
        side: THREE.DoubleSide,
        roughness: 0.48,
        transparent: true,
      }),
    );
    plate.position.y = 3.25;
    sg.add(postL, postR, plate);
    group.add(sg);
  };

  // Start school sign & Yemeni flag anchored at EXACT true school coordinates (مدرسة العلاء — OSM node/5392775208)
  const startSample = sampleRoad(0);
  const startYaw = Math.atan2(-startSample.tangent.x, -startSample.tangent.z);
  const alAlaGroundY = sampleDemHeight(AL_ALA_SCHOOL_GPS.x, AL_ALA_SCHOOL_GPS.z);
  addBillboardSign(
    AL_ALA_SCHOOL_GPS.x,
    alAlaGroundY,
    AL_ALA_SCHOOL_GPS.z,
    startYaw,
    'مدرسة العلاء — الظهرين',
    '13.3460°N, 44.2394°E · OSM',
    'direction',
    3.6,
    1.55,
  );

  // Yemeni flag beside مدرسة العلاء exact coordinates
  const flagGroup = new THREE.Group();
  const flagX = AL_ALA_SCHOOL_GPS.x + 2.6;
  const flagZ = AL_ALA_SCHOOL_GPS.z - 2.0;
  flagGroup.position.set(flagX, sampleDemHeight(flagX, flagZ), flagZ);
  const flagPole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 7.6, 8), metalPoleMat);
  flagPole.position.y = 3.8;
  flagGroup.add(flagPole);
  const flagGeo = new THREE.PlaneGeometry(2.6, 1.5, 10, 6);
  const flagMesh = new THREE.Mesh(
    flagGeo,
    new THREE.MeshStandardMaterial({
      map: tex.yemenFlagMap,
      side: THREE.DoubleSide,
      roughness: 0.65,
    }),
  );
  flagMesh.position.set(1.3, 6.75, 0);
  flagGroup.add(flagMesh);
  group.add(flagGroup);

  // Clinic nameplate anchored beside مستوصف الظهرين الصحي
  addBillboardSign(
    clinicPos.x - 6,
    clinicPos.y,
    clinicPos.z + 3,
    0,
    'مستوصف الظهرين الصحي',
    'OSM node/5066244448',
    'direction',
    2.8,
    1.15,
  );

  // Destination school sign anchored at EXACT true school GPS coordinates (مدرسة الجيل الجديد — NOT shifted onto road!)
  const destSample = sampleRoad(DESTINATION_S);
  const destYaw = Math.atan2(-destSample.tangent.x, -destSample.tangent.z);
  const alJeelGroundY = sampleDemHeight(AL_JEEL_SCHOOL_GPS.x, AL_JEEL_SCHOOL_GPS.z);
  addBillboardSign(
    AL_JEEL_SCHOOL_GPS.x,
    alJeelGroundY,
    AL_JEEL_SCHOOL_GPS.z,
    destYaw,
    'مدرسة الجيل الجديد',
    '13.3550°N, 44.2445°E · الوجهة',
    'direction',
    3.6,
    1.55,
  );

  // Drivable arrival beacon sits honestly at the actual mapped OSM road end (DESTINATION_S, 67.26 m from school courtyard)
  const destinationBeacon = new THREE.Group();
  destinationBeacon.position.set(destSample.point.x, destSample.point.y + 0.08, destSample.point.z);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
  });
  const beaconRing = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.2, 32), ringMat);
  beaconRing.rotation.x = -Math.PI / 2;
  const pillarMat = new THREE.MeshBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.16,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const beaconPillar = new THREE.Mesh(new THREE.CylinderGeometry(2.9, 2.9, 22, 24, 1, true), pillarMat);
  beaconPillar.position.y = 11;
  destinationBeacon.add(beaconRing, beaconPillar);
  group.add(destinationBeacon);

  // Subtle verified OSM hamlet markers along the driving segment (only real places!)
  const villageSigns: [number, string, string][] = [
    [680, 'الحرف', 'قرية ريفية'],
    [1380, 'الظبيين — الأديبة', 'منعطفات صاعدة'],
    [2350, 'الإسناد — نجد علي', 'نحو مدرسة الجيل الجديد'],
  ];
  villageSigns.forEach(([s, title, sub]) => {
    const smp = sampleRoad(s);
    const yaw = Math.atan2(-smp.tangent.x, -smp.tangent.z);
    addBillboardSign(
      smp.point.x + smp.right.x * (roadWidthAt(s) * 0.5 + 1.8),
      smp.point.y,
      smp.point.z + smp.right.z * (roadWidthAt(s) * 0.5 + 1.8),
      yaw,
      title,
      sub,
      'direction',
      2.6,
      1.15,
    );
  });

  // Nearby off-road settlement marker for الغبيرة anchored at its EXACT OSM coordinates (~196 m east of s=444 m)
  const ghubayrahPlace = REAL_OSM_PLACES.find((p) => p.nameAr.trim() === 'الغبيرة');
  if (ghubayrahPlace) {
    const ghubY = sampleDemHeight(ghubayrahPlace.x, ghubayrahPlace.z);
    const ghubProj = projectToRoad(ghubayrahPlace.x, ghubayrahPlace.z);
    const ghubRoadPt = sampleRoad(ghubProj.s).point;
    const ghubYaw = Math.atan2(ghubRoadPt.x - ghubayrahPlace.x, ghubRoadPt.z - ghubayrahPlace.z);
    addBillboardSign(
      ghubayrahPlace.x,
      ghubY,
      ghubayrahPlace.z,
      ghubYaw,
      'الغبيرة',
      'قرية مجاورة',
      'direction',
      3.8,
      1.65,
    );
  }

  // --- 5. Phase 4C Geological Formations & Sparse Dry Highland Vegetation (InstancedMesh + LOD) ---
  const geoFlora = buildGeologyAndFlora(pbr, {
    clinicPos,
    shoulderWidthM: shoulderW,
    isSoftwareGl,
  });
  group.add(geoFlora.group);

  // Keep lighting helper compatible with time-of-day changes
  const lampRefMat = new THREE.MeshStandardMaterial({
    color: 0xe8dcc4,
    emissive: 0xffb347,
    emissiveIntensity: 0,
    roughness: 0.3,
  });
  streetLampMaterials.push(lampRefMat);
  // Subtle single solar lamp post at each school entrance (realistic rural Yemen)
  [startSample, destSample].forEach((smp) => {
    const px = smp.point.x - smp.right.x * 5.0;
    const pz = smp.point.z - smp.right.z * 5.0;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 5.6, 8), metalPoleMat);
    post.position.set(px, smp.point.y + 2.8, pz);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 0.28), lampRefMat);
    head.position.set(px + smp.right.x * 0.45, smp.point.y + 5.6, pz + smp.right.z * 0.45);
    group.add(post, head);
  });

  const terrainStats: TerrainStats = {
    demChunks: outerDem.chunks,
    demVerts: outerDem.verts,
    demTris: outerDem.tris,
    corridorTiles: corridorTerrain.tiles,
    corridorLod0Verts: corridorTerrain.verts,
    corridorLod0Tris: corridorTerrain.tris,
    corridorLod1Verts: 0,
    corridorLod1Tris: 0,
    realBuildingsPlaced: placedCount,
    sideRoadWays,
  };

  const setNightFactor = (night: number) => {
    const glow = Math.max(0, (night - 0.25) / 0.75);
    streetLampMaterials.forEach((m) => {
      m.emissiveIntensity = glow * 2.2;
    });
  };

  return {
    group,
    flagMesh,
    destinationBeacon,
    terrainStats,
    geologyAndFloraStats: geoFlora.stats,
    geologyAndFloraAudit: geoFlora.audit,
    setNightFactor,
    dispose: () => geoFlora.dispose(),
  };
}
