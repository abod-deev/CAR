import * as THREE from 'three';
import { sampleDemHeight } from './demData';
import { REAL_GPS_WAYPOINTS, REAL_ROUTE_DISTANCE_M } from './routeData';

/**
 * TRUE 1:1 REAL-WORLD SEGMENT Reconstruction (Testing Foundation):
 *   Start:       مدرسة العلاء – الظهرين – الصلو (OSM node/5392775208: 13.3459732°N, 44.2394084°E, 1,689 m GLO-30)
 *   Destination: مدرسة الجيل الجديد (User exact GPS: 13.3550315°N, 44.2445297°E, 1,676 m GLO-30)
 *
 * Geometry:  OpenStreetMap / OSRM driving route (3,120 m, 69 exact points — ways 398368174 & 398361405).
 * Elevation: ESA Copernicus DEM GLO-30 (30.08×30.72 m native, verified vs Open-Meteo GLO-90 & ASTER 30m).
 * Scale:     PLAYABLE_SCALE = 1.0 (1 Three.js unit = 1 real meter).
 */
export const PLAYABLE_SCALE = 1.0;
export const REAL_DISTANCE_METERS = REAL_ROUTE_DISTANCE_M;

// Sample verified Copernicus DEM GLO-30 directly along the real OSRM points (zero artificial mountain raising!)
function buildControlPoints(): THREE.Vector3[] {
  const n = REAL_GPS_WAYPOINTS.length;
  const originDem = sampleDemHeight(REAL_GPS_WAYPOINTS[0].x, REAL_GPS_WAYPOINTS[0].z);
  let elev = REAL_GPS_WAYPOINTS.map((wp) => sampleDemHeight(wp.x, wp.z) - originDem);

  // Gentle 2-pass smoothing to reduce discrete 30m radar-DSM steps while preserving true ridge/saddle profile
  for (let pass = 0; pass < 2; pass++) {
    const next = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let wsum = 0;
      for (let k = -1; k <= 1; k++) {
        const idx = Math.max(0, Math.min(n - 1, i + k));
        const w = 2 - Math.abs(k);
        sum += elev[idx] * w;
        wsum += w;
      }
      next[i] = sum / wsum;
    }
    elev = next;
  }

  // Clamp isolated radar building spikes so drivable slope stays realistic (+/- 12%)
  const finalY = new Float32Array(n);
  finalY[0] = 0;
  for (let i = 1; i < n; i++) {
    const a = REAL_GPS_WAYPOINTS[i - 1];
    const b = REAL_GPS_WAYPOINTS[i];
    const horiz = Math.hypot((b.x - a.x) * PLAYABLE_SCALE, (b.z - a.z) * PLAYABLE_SCALE);
    const targetY = (elev[i] - elev[0]) * PLAYABLE_SCALE;
    const maxStep = Math.max(0.45, horiz * 0.12);
    finalY[i] = finalY[i - 1] + THREE.MathUtils.clamp(targetY - finalY[i - 1], -maxStep, maxStep);
  }

  return REAL_GPS_WAYPOINTS.map(
    (wp, i) => new THREE.Vector3(wp.x * PLAYABLE_SCALE, finalY[i], wp.z * PLAYABLE_SCALE),
  );
}

const CONTROL_POINTS: THREE.Vector3[] = buildControlPoints();

// Tension 0.28 hugs exact OSM track angles without creating artificial overshoot loops
export const roadCurve = new THREE.CatmullRomCurve3(CONTROL_POINTS, false, 'catmullrom', 0.28);
const CURVE_TOTAL = roadCurve.getLength();

export const ROAD_LENGTH = Math.round(CURVE_TOTAL);
export const ROAD_WIDTH = 5.4; // Real narrow Yemeni terraced village road width
export const SIDEWALK_WIDTH = 0.0; // No urban sidewalks on rural mountain terraces
export const HALF_ROAD = ROAD_WIDTH * 0.5;
export const START_S = 14;
export const DESTINATION_S = Math.max(120, Math.round(CURVE_TOTAL - 26));

export type RoadSurfaceZone = 'highway' | 'mountain_worn' | 'hairpin_patched';

/** Realistic rural village road width matching Esri z17 imagery (~4.8m..5.6m, wider 7.8m near both schools). */
export function roadWidthAt(s: number): number {
  const clamped = Math.max(0, Math.min(CURVE_TOTAL, s));
  if (clamped < 85) return THREE.MathUtils.lerp(7.6, 5.4, clamped / 85);
  if (clamped > DESTINATION_S - 85) {
    return THREE.MathUtils.lerp(5.4, 7.6, Math.min(1, (clamped - (DESTINATION_S - 85)) / 85));
  }
  const curv = Math.abs(roadCurvatureAt(clamped));
  return THREE.MathUtils.clamp(5.4 - curv * 10, 4.8, 5.6);
}

export function roadSurfaceZoneAt(s: number): RoadSurfaceZone {
  const curv = Math.abs(roadCurvatureAt(s));
  if (curv > 0.015) return 'hairpin_patched';
  if (s < 110 || s > DESTINATION_S - 110) return 'highway';
  return 'mountain_worn';
}

export interface SpeedBump {
  s: number;
  length: number;
  height: number;
}

export interface Pothole {
  s: number;
  offset: number;
  radius: number;
  depth: number;
}

export interface Intersection {
  s: number;
  side: 'left' | 'right' | 'both';
  width: number;
  nameAr: string;
}

// No fabricated urban speed bumps or random potholes on this real-data test segment
export const SPEED_BUMPS: SpeedBump[] = [];
export const POTHOLES: Pothole[] = [];

export const INTERSECTIONS: Intersection[] = [
  { s: 0, side: 'both', width: 7.5, nameAr: 'طريق الظهرين الجنوبي' },
  { s: DESTINATION_S, side: 'both', width: 7.5, nameAr: 'طريق الشمال (الصلو)' },
];

export interface RoadSample {
  s: number;
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  pitch: number;
  bank: number;
  curvature: number;
}

// High-resolution LUT: ~2.6 m per step across the 3.12 km segment
const LUT_STEPS = 1200;
const _lutPoints: THREE.Vector3[] = [];
const _lutTangents: THREE.Vector3[] = [];
const _lutRights: THREE.Vector3[] = [];
const _lutCurvatures: Float32Array = new Float32Array(LUT_STEPS + 1);
const _lutBanks: Float32Array = new Float32Array(LUT_STEPS + 1);
const _lutS: Float32Array = new Float32Array(LUT_STEPS + 1);

for (let i = 0; i <= LUT_STEPS; i++) {
  const u = i / LUT_STEPS;
  const pt = roadCurve.getPointAt(u);
  const tan = roadCurve.getTangentAt(u).normalize();
  const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
  _lutPoints.push(pt);
  _lutTangents.push(tan);
  _lutRights.push(right);
  _lutS[i] = u * CURVE_TOTAL;
}

const segDs = CURVE_TOTAL / LUT_STEPS;
for (let i = 1; i < LUT_STEPS; i++) {
  const i0 = Math.max(0, i - 3);
  const i1 = Math.min(LUT_STEPS, i + 3);
  const a0 = Math.atan2(-_lutTangents[i0].x, -_lutTangents[i0].z);
  const a1 = Math.atan2(-_lutTangents[i1].x, -_lutTangents[i1].z);
  let da = a1 - a0;
  while (da > Math.PI) da -= Math.PI * 2;
  while (da < -Math.PI) da += Math.PI * 2;
  const curv = da / ((i1 - i0) * segDs);
  _lutCurvatures[i] = curv;
  // Subtle natural cross-slope on rural switchbacks (clamped to +/- 3.5 deg)
  _lutBanks[i] = THREE.MathUtils.clamp(curv * 2.1, -0.06, 0.06);
}

for (let i = 2; i < LUT_STEPS - 2; i++) {
  _lutBanks[i] =
    (_lutBanks[i - 2] + _lutBanks[i - 1] * 2 + _lutBanks[i] * 3 + _lutBanks[i + 1] * 2 + _lutBanks[i + 2]) / 9;
}

const _tmpPt = new THREE.Vector3();
const _tmpTan = new THREE.Vector3();
const _tmpRight = new THREE.Vector3();

export function getCurveLength(): number {
  return CURVE_TOTAL;
}

export function roadCurvatureAt(s: number): number {
  const clamped = Math.max(0, Math.min(CURVE_TOTAL, s));
  const idx = Math.min(LUT_STEPS, Math.round((clamped / CURVE_TOTAL) * LUT_STEPS));
  return _lutCurvatures[idx];
}

export function roadBankAt(s: number): number {
  const clamped = Math.max(0, Math.min(CURVE_TOTAL, s));
  const idx = Math.min(LUT_STEPS, Math.round((clamped / CURVE_TOTAL) * LUT_STEPS));
  return _lutBanks[idx];
}

/** Accurate real GPS coordinate & elevation along the 3.12 km Al-Ala -> Al-Jeel Al-Jadeed segment. */
export function getRealGpsAtS(s: number): { lat: number; lon: number; elevM: number } {
  const u = Math.max(0, Math.min(1, s / CURVE_TOTAL));
  const f = u * (REAL_GPS_WAYPOINTS.length - 1);
  const i0 = Math.min(REAL_GPS_WAYPOINTS.length - 2, Math.floor(f));
  const t = f - i0;
  const a = REAL_GPS_WAYPOINTS[i0];
  const b = REAL_GPS_WAYPOINTS[i0 + 1];
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lon: a.lon + (b.lon - a.lon) * t,
    elevM: Math.round(a.elev + (b.elev - a.elev) * t),
  };
}

export function sampleRoad(s: number, out?: RoadSample): RoadSample {
  const clamped = Math.max(0, Math.min(CURVE_TOTAL, s));
  const f = (clamped / CURVE_TOTAL) * LUT_STEPS;
  const i0 = Math.min(LUT_STEPS - 1, Math.floor(f));
  const t = f - i0;

  const pt = out ? out.point : new THREE.Vector3();
  const tan = out ? out.tangent : new THREE.Vector3();
  const right = out ? out.right : new THREE.Vector3();

  pt.lerpVectors(_lutPoints[i0], _lutPoints[i0 + 1], t);
  tan.lerpVectors(_lutTangents[i0], _lutTangents[i0 + 1], t).normalize();
  right.lerpVectors(_lutRights[i0], _lutRights[i0 + 1], t).normalize();

  const horiz = Math.sqrt(tan.x * tan.x + tan.z * tan.z);
  const pitch = Math.atan2(tan.y, horiz || 1);
  const bank = _lutBanks[i0] + (_lutBanks[i0 + 1] - _lutBanks[i0]) * t;
  const curvature = _lutCurvatures[i0] + (_lutCurvatures[i0 + 1] - _lutCurvatures[i0]) * t;

  if (out) {
    out.s = clamped;
    out.pitch = pitch;
    out.bank = bank;
    out.curvature = curvature;
    return out;
  }
  return { s: clamped, point: pt, tangent: tan, right, pitch, bank, curvature };
}

export interface RoadProjection {
  s: number;
  lateral: number;
  roadY: number;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  pitch: number;
  bank: number;
  curvature: number;
  distSq: number;
}

export function projectToRoad(x: number, z: number, hintS?: number): RoadProjection {
  let startIdx = 0;
  let endIdx = LUT_STEPS;

  if (hintS !== undefined) {
    const centerIdx = Math.round((Math.max(0, Math.min(CURVE_TOTAL, hintS)) / CURVE_TOTAL) * LUT_STEPS);
    startIdx = Math.max(0, centerIdx - 90);
    endIdx = Math.min(LUT_STEPS, centerIdx + 90);
  }

  let bestIdx = startIdx;
  let bestDistSq = Infinity;

  for (let i = startIdx; i <= endIdx; i++) {
    const p = _lutPoints[i];
    const dx = x - p.x;
    const dz = z - p.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestIdx = i;
    }
  }

  if (bestDistSq > 1200 && hintS !== undefined) {
    for (let i = 0; i <= LUT_STEPS; i += 3) {
      const p = _lutPoints[i];
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }
  }

  const p0 = _lutPoints[bestIdx];
  const tan0 = _lutTangents[bestIdx];
  const deltaAlong = (x - p0.x) * tan0.x + (z - p0.z) * tan0.z;
  const refinedS = Math.max(0, Math.min(CURVE_TOTAL, _lutS[bestIdx] + deltaAlong));

  const sample: RoadSample = {
    s: refinedS,
    point: _tmpPt,
    tangent: _tmpTan,
    right: _tmpRight,
    pitch: 0,
    bank: 0,
    curvature: 0,
  };
  sampleRoad(refinedS, sample);

  const lateral = (x - sample.point.x) * sample.right.x + (z - sample.point.z) * sample.right.z;
  return {
    s: refinedS,
    lateral,
    roadY: sample.point.y,
    tangent: sample.tangent.clone(),
    right: sample.right.clone(),
    pitch: sample.pitch,
    bank: sample.bank,
    curvature: sample.curvature,
    distSq: bestDistSq,
  };
}

export function getBumpDelta(_s: number): { height: number; onBump: boolean } {
  return { height: 0, onBump: false };
}

export function getPotholeDelta(_s: number, _lateral: number): { depth: number; inPothole: boolean } {
  return { depth: 0, inPothole: false };
}

export function isAtIntersection(s: number, lateral: number): boolean {
  for (let i = 0; i < INTERSECTIONS.length; i++) {
    const inter = INTERSECTIONS[i];
    if (Math.abs(s - inter.s) < inter.width * 0.65) {
      if (inter.side === 'both') return true;
      if (inter.side === 'right' && lateral > 0) return true;
      if (inter.side === 'left' && lateral < 0) return true;
    }
  }
  return false;
}

/**
 * Unified road + real Copernicus DEM GLO-30 terrain height query.
 * Road hugs the true terrain elevation tightly (no raised artificial embankments).
 */
export function groundHeightAt(x: number, z: number, hintS?: number): {
  y: number;
  surface: 'asphalt' | 'bump' | 'pothole' | 'dust';
  roadDist: number;
  s: number;
  lateral: number;
} {
  const proj = projectToRoad(x, z, hintS);
  const absLat = Math.abs(proj.lateral);
  const base = proj.roadY;
  const halfW = roadWidthAt(proj.s) * 0.5;
  const bankOffset = Math.sin(proj.bank) * proj.lateral;

  if (absLat <= halfW) {
    const crown = 0.03 * (1 - (absLat / halfW) ** 2);
    return {
      y: base + crown + bankOffset,
      surface: 'asphalt',
      roadDist: absLat,
      s: proj.s,
      lateral: proj.lateral,
    };
  }

  // Smooth tight blend from road shoulder straight into real Copernicus DEM GLO-30 surface
  const demY = sampleDemHeight(x, z);
  const edgeOffset = absLat - halfW;
  const blend = THREE.MathUtils.smoothstep(edgeOffset, 0.8, 22);
  const roadEdgeY = base + Math.sin(proj.bank) * Math.sign(proj.lateral) * halfW;
  const terrainY = roadEdgeY * (1 - blend) + demY * blend;

  return {
    y: terrainY,
    surface: 'dust',
    roadDist: absLat,
    s: proj.s,
    lateral: proj.lateral,
  };
}

export function getCorridorBounds(s: number): { minLat: number; maxLat: number } {
  const halfW = roadWidthAt(s) * 0.5;
  if (s < 55 || s > DESTINATION_S - 45) {
    return { minLat: -halfW - 4.0, maxLat: halfW + 4.0 };
  }
  return { minLat: -halfW - 1.4, maxLat: halfW + 1.4 };
}
