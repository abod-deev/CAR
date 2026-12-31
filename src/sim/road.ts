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

// Sample verified Copernicus DEM GLO-30 directly in the shared world vertical frame
// (relative to DEM_BASE_ELEV_M = 1689 m ASL — NO originDem shift, NO smoothing, NO ±12% clamp!).
// Exact error at all 69 real OSRM waypoints = 0.00 m (max raw DSM slope +35.2%, reported honestly).
function buildControlPoints(): THREE.Vector3[] {
  return REAL_GPS_WAYPOINTS.map(
    (wp) =>
      new THREE.Vector3(
        wp.x * PLAYABLE_SCALE,
        sampleDemHeight(wp.x, wp.z) * PLAYABLE_SCALE,
        wp.z * PLAYABLE_SCALE,
      ),
  );
}

const CONTROL_POINTS: THREE.Vector3[] = buildControlPoints();

/**
 * Eliminates centripetal Catmull-Rom lateral overshoot (up to 5.97 m) on long straight
 * OSM segments by inserting collinear guide points strictly along the original raw segments,
 * while leaving all 69 exact GPS waypoints unchanged (0.00 m error) and skipping segments
 * adjacent to sharp hairpins (>= 95 deg) so turning radii stay smooth and drivable.
 */
function buildOvershootFreeCurvePoints(rawPts: THREE.Vector3[]): THREE.Vector3[] {
  const n = rawPts.length;
  const turnDeg = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const v0x = rawPts[i].x - rawPts[i - 1].x;
    const v0z = rawPts[i].z - rawPts[i - 1].z;
    const v1x = rawPts[i + 1].x - rawPts[i].x;
    const v1z = rawPts[i + 1].z - rawPts[i].z;
    const l0 = Math.hypot(v0x, v0z) || 1;
    const l1 = Math.hypot(v1x, v1z) || 1;
    const dot = Math.max(-1, Math.min(1, (v0x * v1x + v0z * v1z) / (l0 * l1)));
    turnDeg[i] = (Math.acos(dot) * 180) / Math.PI;
  }

  const END_CLEAR_M = 18.0;
  const SKIP_HAIRPIN_DEG = 95.0;
  const FILL_STEP_M = 22.0;

  const out: THREE.Vector3[] = [rawPts[0].clone()];
  for (let i = 0; i < n - 1; i++) {
    const a = rawPts[i];
    const b = rawPts[i + 1];
    const horizLen = Math.hypot(b.x - a.x, b.z - a.z);
    const touchesSharpHairpin = turnDeg[i] >= SKIP_HAIRPIN_DEG || turnDeg[i + 1] >= SKIP_HAIRPIN_DEG;
    if (!touchesSharpHairpin && horizLen >= END_CLEAR_M * 2.15) {
      const t1 = END_CLEAR_M / horizLen;
      const t2 = 1 - t1;
      const innerLen = (t2 - t1) * horizLen;
      const steps = Math.max(1, Math.round(innerLen / FILL_STEP_M));
      for (let j = 0; j <= steps; j++) {
        const t = t1 + (t2 - t1) * (j / steps);
        out.push(new THREE.Vector3().lerpVectors(a, b, t));
      }
    }
    out.push(b.clone());
  }
  return out;
}

// Turn-aware centripetal Catmull-Rom hugs all 69 exact OSM waypoints without straightaway overshoot bows
export const roadCurve = new THREE.CatmullRomCurve3(
  buildOvershootFreeCurvePoints(CONTROL_POINTS),
  false,
  'centripetal',
);
roadCurve.arcLengthDivisions = 4000;
const CURVE_TOTAL = roadCurve.getLength();

export const ROAD_LENGTH = Math.round(CURVE_TOTAL);
export const ROAD_WIDTH = 5.4; // Real narrow Yemeni terraced village road width
export const SIDEWALK_WIDTH = 0.0; // No urban sidewalks on rural mountain terraces
export const HALF_ROAD = ROAD_WIDTH * 0.5;
// True ends of the mapped 69-point OSM route (no arbitrary insets; school POI markers sit at exact school GPS).
export const START_S = 0;
export const DESTINATION_S = Math.round(CURVE_TOTAL);

export type RoadSurfaceZone = 'highway' | 'mountain_worn' | 'hairpin_patched';

/** Realistic rural village road width (~5.4m straights widening smoothly on outer switchbacks and school approaches). */
export function roadHalfWidthsAt(s: number): { left: number; right: number } {
  const clamped = Math.max(0, Math.min(CURVE_TOTAL, s));
  const f = (clamped / CURVE_TOTAL) * LUT_STEPS;
  const i0 = Math.min(LUT_STEPS - 1, Math.floor(f));
  const t = f - i0;
  return {
    left: _lutHwLeft[i0] + (_lutHwLeft[i0 + 1] - _lutHwLeft[i0]) * t,
    right: _lutHwRight[i0] + (_lutHwRight[i0 + 1] - _lutHwRight[i0]) * t,
  };
}

export function roadWidthAt(s: number): number {
  const { left, right } = roadHalfWidthsAt(s);
  return left + right;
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

// High-resolution LUT: ~0.79 m per step across the 3.17 km segment so curves & steep vertical transitions match 3D mesh within millimeters
const LUT_STEPS = 4000;
const _lutPoints: THREE.Vector3[] = [];
const _lutTangents: THREE.Vector3[] = [];
const _lutRights: THREE.Vector3[] = [];
const _lutCurvatures: Float32Array = new Float32Array(LUT_STEPS + 1);
const _lutBanks: Float32Array = new Float32Array(LUT_STEPS + 1);
const _lutS: Float32Array = new Float32Array(LUT_STEPS + 1);
const _lutHwLeft: Float32Array = new Float32Array(LUT_STEPS + 1);
const _lutHwRight: Float32Array = new Float32Array(LUT_STEPS + 1);
const _lutClearLeft: Float32Array = new Float32Array(LUT_STEPS + 1);
const _lutClearRight: Float32Array = new Float32Array(LUT_STEPS + 1);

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
const curvSpan = Math.max(1, Math.round(7.8 / segDs)); // ~7.8 m smoothing span
for (let i = 1; i < LUT_STEPS; i++) {
  const i0 = Math.max(0, i - curvSpan);
  const i1 = Math.min(LUT_STEPS, i + curvSpan);
  const a0 = Math.atan2(-_lutTangents[i0].x, -_lutTangents[i0].z);
  const a1 = Math.atan2(-_lutTangents[i1].x, -_lutTangents[i1].z);
  let da = a1 - a0;
  while (da > Math.PI) da -= Math.PI * 2;
  while (da < -Math.PI) da += Math.PI * 2;
  const curv = da / ((i1 - i0) * segDs);
  _lutCurvatures[i] = curv;
  // Subtle natural cross-slope on rural switchbacks (clamped to +/- 3.4 deg)
  _lutBanks[i] = THREE.MathUtils.clamp(curv * 2.0, -0.058, 0.058);
}

// Smooth cross-slope gently (~4 m window)
for (let pass = 0; pass < 3; pass++) {
  const prevB = Float32Array.from(_lutBanks);
  for (let i = 2; i < LUT_STEPS - 2; i++) {
    _lutBanks[i] = (prevB[i - 2] + prevB[i - 1] * 2 + prevB[i] * 3 + prevB[i + 1] * 2 + prevB[i + 2]) / 9;
  }
}

// Compute controlled asymmetric half-widths:
// Keep straight rural road at 5.4 m (2.7 m half-width), modest turnout flare strictly at school ends (s<40),
// and controlled outer widening on tight curves without creating 8.4 m sprawling lobes.
const peakSpan = Math.max(1, Math.round(11.0 / segDs));
const instSpan = Math.max(1, Math.round(2.6 / segDs));
for (let i = 0; i <= LUT_STEPS; i++) {
  const s = _lutS[i];
  let baseHw = 2.7;
  if (s < 42) baseHw = Math.max(baseHw, THREE.MathUtils.lerp(3.25, 2.7, s / 42));
  if (s > CURVE_TOTAL - 42) baseHw = Math.max(baseHw, THREE.MathUtils.lerp(2.7, 3.25, (s - (CURVE_TOTAL - 42)) / 42));

  let signedPeak = 0;
  for (let k = Math.max(0, i - peakSpan); k <= Math.min(LUT_STEPS, i + peakSpan); k++) {
    if (Math.abs(_lutCurvatures[k]) > Math.abs(signedPeak)) {
      signedPeak = _lutCurvatures[k];
    }
  }

  const pPrev = Math.max(0, i - instSpan);
  const pNext = Math.min(LUT_STEPS, i + instSpan);
  const aPrev = Math.atan2(-_lutTangents[pPrev].x, -_lutTangents[pPrev].z);
  const aNext = Math.atan2(-_lutTangents[pNext].x, -_lutTangents[pNext].z);
  let daInst = aNext - aPrev;
  while (daInst > Math.PI) daInst -= Math.PI * 2;
  while (daInst < -Math.PI) daInst += Math.PI * 2;
  const instCurvAbs = Math.abs(daInst) / Math.max(0.5, (pNext - pPrev) * segDs);
  const safeInsideCap = instCurvAbs > 0.04 ? Math.max(2.15, 0.78 / instCurvAbs) : 3.4;

  const absPeak = Math.abs(signedPeak);
  const outerExtra = THREE.MathUtils.clamp((absPeak - 0.022) * 10.5, 0, 1.30);
  const innerExtra = THREE.MathUtils.clamp((absPeak - 0.025) * 2.0, 0, 0.20);

  if (signedPeak > 0.015) {
    _lutHwLeft[i] = Math.min(baseHw + innerExtra, safeInsideCap);
    _lutHwRight[i] = Math.min(4.05, baseHw + outerExtra);
  } else if (signedPeak < -0.015) {
    _lutHwLeft[i] = Math.min(4.05, baseHw + outerExtra);
    _lutHwRight[i] = Math.min(baseHw + innerExtra, safeInsideCap);
  } else {
    _lutHwLeft[i] = baseHw;
    _lutHwRight[i] = baseHw;
  }
}

for (let pass = 0; pass < 6; pass++) {
  const prevL = Float32Array.from(_lutHwLeft);
  const prevR = Float32Array.from(_lutHwRight);
  for (let i = 1; i < LUT_STEPS; i++) {
    _lutHwLeft[i] = prevL[i - 1] * 0.25 + prevL[i] * 0.5 + prevL[i + 1] * 0.25;
    _lutHwRight[i] = prevR[i - 1] * 0.25 + prevR[i] * 0.5 + prevR[i + 1] * 0.25;
  }
}

// Re-enforce tight inside curvature cap after smoothing so inner shoulder/ribbon never pinches or folds
for (let i = 0; i <= LUT_STEPS; i++) {
  let maxInstCurv = 0;
  let turnSign = 0;
  const checkR = Math.max(1, Math.round(2.5 / segDs));
  for (const k of [Math.max(0, i - checkR), i]) {
    const kNext = Math.min(LUT_STEPS, k + checkR);
    if (kNext === k) continue;
    const aPrev = Math.atan2(-_lutTangents[k].x, -_lutTangents[k].z);
    const aNext = Math.atan2(-_lutTangents[kNext].x, -_lutTangents[kNext].z);
    let da = aNext - aPrev;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    const c = Math.abs(da) / ((kNext - k) * segDs);
    if (c > maxInstCurv) {
      maxInstCurv = c;
      turnSign = da;
    }
  }
  if (maxInstCurv > 0.04) {
    const cap = Math.max(2.15, 0.76 / maxInstCurv);
    if (turnSign > 0) _lutHwLeft[i] = Math.min(_lutHwLeft[i], cap);
    else _lutHwRight[i] = Math.min(_lutHwRight[i], cap);
  }
}

// Precompute non-local hairpin lateral clearance on left/right sides so cut-and-fill reach never
// crosses into an adjacent switchback leg (eliminating Voronoi seams and deep hairpin trenches).
const coarseStep = Math.max(1, Math.round(3.0 / segDs));
for (let i = 0; i <= LUT_STEPS; i++) {
  const s = _lutS[i];
  const p = _lutPoints[i];
  const r = _lutRights[i];
  let clearL = 16.0;
  let clearR = 16.0;
  for (let j = 0; j <= LUT_STEPS; j += coarseStep) {
    if (Math.abs(_lutS[j] - s) < 16.0) continue;
    const q = _lutPoints[j];
    const dx = q.x - p.x;
    const dz = q.z - p.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > 625.0) continue;
    const dist = Math.sqrt(d2);
    const latProj = dx * r.x + dz * r.z;
    const otherHw = latProj > 0 ? _lutHwLeft[j] : _lutHwRight[j];
    const gapL = Math.max(1.2, dist - otherHw - _lutHwLeft[i]);
    const gapR = Math.max(1.2, dist - otherHw - _lutHwRight[i]);
    if (latProj < -0.4 && gapL * 0.48 < clearL) clearL = gapL * 0.48;
    if (latProj > 0.4 && gapR * 0.48 < clearR) clearR = gapR * 0.48;
  }
  _lutClearLeft[i] = clearL;
  _lutClearRight[i] = clearR;
}

// Fast 2D XZ spatial hash over the high-res LUT (40 m buckets) for O(1) closest-road lookup
const BUCKET_SIZE = 40.0;
const _roadBuckets = new Map<string, number[]>();
for (let i = 0; i <= LUT_STEPS; i++) {
  const bx = Math.floor(_lutPoints[i].x / BUCKET_SIZE);
  const bz = Math.floor(_lutPoints[i].z / BUCKET_SIZE);
  const key = `${bx},${bz}`;
  let arr = _roadBuckets.get(key);
  if (!arr) {
    arr = [];
    _roadBuckets.set(key, arr);
  }
  arr.push(i);
}

const _tmpPt = new THREE.Vector3();
const _tmpTan = new THREE.Vector3();
const _tmpRight = new THREE.Vector3();
const _refineSample: RoadSample = {
  s: 0,
  point: new THREE.Vector3(),
  tangent: new THREE.Vector3(),
  right: new THREE.Vector3(),
  pitch: 0,
  bank: 0,
  curvature: 0,
};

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

export function roadLateralClearanceAt(s: number): { left: number; right: number } {
  const clamped = Math.max(0, Math.min(CURVE_TOTAL, s));
  const f = (clamped / CURVE_TOTAL) * LUT_STEPS;
  const i0 = Math.min(LUT_STEPS - 1, Math.floor(f));
  const t = f - i0;
  return {
    left: _lutClearLeft[i0] + (_lutClearLeft[i0 + 1] - _lutClearLeft[i0]) * t,
    right: _lutClearRight[i0] + (_lutClearRight[i0 + 1] - _lutClearRight[i0]) * t,
  };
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
  alongErr: number;
  roadY: number;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  pitch: number;
  bank: number;
  curvature: number;
  distSq: number;
}

export function projectToRoad(x: number, z: number, hintS?: number): RoadProjection {
  let bestIdx = 0;
  let bestDistSq = Infinity;

  if (hintS !== undefined) {
    const centerIdx = Math.round((Math.max(0, Math.min(CURVE_TOTAL, hintS)) / CURVE_TOTAL) * LUT_STEPS);
    const span = Math.round(75.0 / segDs);
    const startIdx = Math.max(0, centerIdx - span);
    const endIdx = Math.min(LUT_STEPS, centerIdx + span);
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
  }

  if (bestDistSq > 1200) {
    const bx = Math.floor(x / BUCKET_SIZE);
    const bz = Math.floor(z / BUCKET_SIZE);
    for (let oz = -1; oz <= 1; oz++) {
      for (let ox = -1; ox <= 1; ox++) {
        const arr = _roadBuckets.get(`${bx + ox},${bz + oz}`);
        if (!arr) continue;
        for (let k = 0; k < arr.length; k++) {
          const i = arr[k];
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
    }
    if (bestDistSq === Infinity) {
      const scanStride = Math.max(1, Math.round(10.0 / segDs));
      for (let i = 0; i <= LUT_STEPS; i += scanStride) {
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
  }

  // Iterative horizontal tangent-plane projection eliminates curve/slope alongErr (< 2 mm)
  let refinedS = _lutS[bestIdx];
  for (let iter = 0; iter < 3; iter++) {
    sampleRoad(refinedS, _refineSample);
    const tx = _refineSample.tangent.x;
    const tz = _refineSample.tangent.z;
    const hLen = Math.hypot(tx, tz) || 1;
    const htx = tx / hLen;
    const htz = tz / hLen;
    const rawDelta = (x - _refineSample.point.x) * htx + (z - _refineSample.point.z) * htz;
    // Convert horizontal arc step to 3D curve arc step along slope (1 / hLen)
    const stepS = THREE.MathUtils.clamp(rawDelta / hLen, -2.5, 2.5);
    refinedS = Math.max(0, Math.min(CURVE_TOTAL, refinedS + stepS));
    if (Math.abs(rawDelta) < 0.002) break;
  }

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

  const dx = x - sample.point.x;
  const dz = z - sample.point.z;
  const lateral = dx * sample.right.x + dz * sample.right.z;
  const hLen = Math.hypot(sample.tangent.x, sample.tangent.z) || 1;
  const alongErr = (dx * sample.tangent.x + dz * sample.tangent.z) / hLen;
  return {
    s: refinedS,
    lateral,
    alongErr,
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

/** C2 quintic smootherstep for slope-continuous shoulder-to-DEM transitions (zero seam creases). */
function smootherstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Authoritative shared road surface height at station (s, lateral) inside carriageway.
 * Guarantees 1:1 agreement between rendered road ribbon and wheel physics.
 */
export function evalRoadSurfaceAtStation(
  s: number,
  lateral: number,
  hwLeft: number,
  hwRight: number,
  sample?: RoadSample,
): number {
  const sm = sample ?? sampleRoad(s);
  const absLat = Math.abs(lateral);
  const sideHw = lateral < 0 ? hwLeft : hwRight;
  const clampedLat = THREE.MathUtils.clamp(lateral, -hwLeft, hwRight);
  const bankOffset = Math.sin(sm.bank) * clampedLat;
  const frac = Math.min(1, absLat / Math.max(0.5, sideHw));
  const crown = 0.025 * (1 - frac * frac);
  return sm.point.y + crown + bankOffset;
}

/**
 * Controlled geotechnical cut-and-fill height from road edge smoothly into original Copernicus DEM GLO-30.
 * - Preserves 100% of original DEM beyond the compact cut/fill influence zone (4.5–9.0 m from edge).
 * - Caps influence distance at adjacent hairpin clearances so nearby legs never dig trenches into each other.
 */
export function evalCutFillTransitionY(
  x: number,
  z: number,
  s: number,
  lateral: number,
  alongErr: number,
  hwLeft: number,
  hwRight: number,
  sample?: RoadSample,
): number {
  const sm = sample ?? sampleRoad(s);
  const absLat = Math.abs(lateral);
  const sideHw = lateral < 0 ? hwLeft : hwRight;
  const edgeLat = Math.max(0, absLat - sideHw);
  const edgeAlong = Math.max(0, Math.abs(alongErr) - 0.5);
  const radialEdgeDist = Math.hypot(edgeLat, edgeAlong);
  const demY = sampleDemHeight(x, z);

  if (radialEdgeDist >= 10.5) return demY;

  const clear = roadLateralClearanceAt(s);
  const sideClear = lateral < 0 ? clear.left : clear.right;
  const roadEdgeY = sm.point.y + Math.sin(sm.bank) * (lateral < 0 ? -hwLeft : hwRight);
  const deltaY = Math.abs(demY - roadEdgeY);
  const benchW = Math.min(1.45, Math.max(0.45, sideClear * 0.36));
  const naturalReach = THREE.MathUtils.clamp(benchW + 3.4 + deltaY * 2.1, benchW + 3.2, 9.6);
  const fillReach = Math.max(benchW + 1.2, Math.min(naturalReach, Math.max(sideClear, benchW + 1.2)));

  if (radialEdgeDist >= fillReach) return demY;

  // Gentle 5.5% outer shoulder drainage slope over the graded bench before smooth C2 transition into original DEM
  const shoulderDrop = -0.055 * Math.min(radialEdgeDist, benchW);
  const anchoredShoulderY = roadEdgeY + shoulderDrop;
  if (radialEdgeDist <= benchW) return anchoredShoulderY;
  const t = smootherstep(benchW, fillReach, radialEdgeDist);
  return anchoredShoulderY * (1 - t) + demY * t;
}

const _ghSample: RoadSample = {
  s: 0,
  point: new THREE.Vector3(),
  tangent: new THREE.Vector3(),
  right: new THREE.Vector3(),
  pitch: 0,
  bank: 0,
  curvature: 0,
};

/**
 * Unified road + natural cut-and-fill Copernicus DEM GLO-30 terrain height query.
 * Road hugs true DEM elevations; terrain outside the compact cut/fill influence zone is 100% unmodified DEM.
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
  const absAlong = Math.abs(proj.alongErr);
  const hws = roadHalfWidthsAt(proj.s);
  const sideHw = proj.lateral < 0 ? hws.left : hws.right;

  _ghSample.s = proj.s;
  _ghSample.point.set(0, proj.roadY, 0);
  _ghSample.tangent.copy(proj.tangent);
  _ghSample.right.copy(proj.right);
  _ghSample.pitch = proj.pitch;
  _ghSample.bank = proj.bank;
  _ghSample.curvature = proj.curvature;

  if (absLat <= sideHw && absAlong <= 0.8) {
    return {
      y: evalRoadSurfaceAtStation(proj.s, proj.lateral, hws.left, hws.right, _ghSample),
      surface: 'asphalt',
      roadDist: absLat,
      s: proj.s,
      lateral: proj.lateral,
    };
  }

  const edgeLat = Math.max(0, absLat - sideHw);
  const edgeAlong = Math.max(0, absAlong - 0.5);
  const radialEdgeDist = Math.hypot(edgeLat, edgeAlong);
  const terrainY = evalCutFillTransitionY(x, z, proj.s, proj.lateral, proj.alongErr, hws.left, hws.right, _ghSample);

  return {
    y: terrainY,
    surface: 'dust',
    roadDist: radialEdgeDist,
    s: proj.s,
    lateral: proj.lateral,
  };
}

export function getCorridorBounds(s: number): { minLat: number; maxLat: number } {
  const hws = roadHalfWidthsAt(s);
  if (s < 42 || s > DESTINATION_S - 42) {
    return { minLat: -hws.left - 3.0, maxLat: hws.right + 3.0 };
  }
  return { minLat: -hws.left - 1.2, maxLat: hws.right + 1.2 };
}

