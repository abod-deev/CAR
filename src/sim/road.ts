import * as THREE from 'three';

export const ROAD_LENGTH = 1160; // meters total playable corridor (station at 0, school at 1095)
export const ROAD_WIDTH = 10.6; // two generous Yemeni lanes + slight dusty shoulder
export const SIDEWALK_WIDTH = 2.6;
export const HALF_ROAD = ROAD_WIDTH * 0.5;
export const DESTINATION_S = 1095;
export const START_S = 14;

export interface SpeedBump {
  s: number;
  length: number;
  height: number;
}

export interface Pothole {
  s: number;
  offset: number; // lateral offset from road center
  radius: number;
  depth: number;
}

export interface Intersection {
  s: number;
  side: 'left' | 'right' | 'both';
  width: number;
  nameAr: string;
}

export const SPEED_BUMPS: SpeedBump[] = [
  { s: 95, length: 2.8, height: 0.14 },
  { s: 255, length: 2.6, height: 0.15 },
  { s: 410, length: 3.0, height: 0.13 },
  { s: 540, length: 2.8, height: 0.16 },
  { s: 705, length: 2.6, height: 0.14 },
  { s: 855, length: 2.8, height: 0.15 },
  { s: 1015, length: 3.2, height: 0.16 },
  { s: 1068, length: 2.8, height: 0.14 },
];

export const POTHOLES: Pothole[] = [
  { s: 68, offset: 2.1, radius: 0.9, depth: 0.08 },
  { s: 152, offset: -1.8, radius: 1.0, depth: 0.09 },
  { s: 215, offset: 2.7, radius: 1.1, depth: 0.07 },
  { s: 332, offset: -2.5, radius: 0.85, depth: 0.1 },
  { s: 465, offset: 1.5, radius: 1.05, depth: 0.08 },
  { s: 618, offset: -1.2, radius: 0.95, depth: 0.09 },
  { s: 745, offset: 2.3, radius: 1.15, depth: 0.08 },
  { s: 912, offset: -2.1, radius: 0.9, depth: 0.09 },
  { s: 972, offset: 1.9, radius: 1.0, depth: 0.07 },
];

export const INTERSECTIONS: Intersection[] = [
  { s: 280, side: 'both', width: 8.4, nameAr: 'شارع السوق' },
  { s: 560, side: 'both', width: 9.0, nameAr: 'جولة المسجد' },
  { s: 820, side: 'right', width: 8.0, nameAr: 'حارة الظهرين' },
];

export interface RoadSample {
  s: number;
  point: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  pitch: number; // slope angle in radians
}

// Hand-crafted continuous spline preserving authentic Sana'a neighborhood bends & gentle highland slopes
// Travels roughly North (-Z) with realistic lateral curves and climbing toward Al-Dhahrain.
const CONTROL_POINTS: THREE.Vector3[] = [
  new THREE.Vector3(0, 0, 25),
  new THREE.Vector3(0, 0, -40),
  new THREE.Vector3(4, 0.3, -120),
  new THREE.Vector3(16, 1.4, -210),
  new THREE.Vector3(24, 2.2, -300),
  new THREE.Vector3(14, 1.8, -395),
  new THREE.Vector3(-8, 1.2, -490),
  new THREE.Vector3(-22, 2.6, -585),
  new THREE.Vector3(-18, 4.8, -685),
  new THREE.Vector3(-2, 7.2, -785),
  new THREE.Vector3(16, 9.6, -880),
  new THREE.Vector3(22, 11.4, -975),
  new THREE.Vector3(12, 12.1, -1065),
  new THREE.Vector3(4, 12.2, -1145),
  new THREE.Vector3(2, 12.2, -1220),
];

export const roadCurve = new THREE.CatmullRomCurve3(CONTROL_POINTS, false, 'catmullrom', 0.5);
const CURVE_TOTAL = roadCurve.getLength();

const LUT_STEPS = 1200;
const _lutPoints: THREE.Vector3[] = [];
const _lutTangents: THREE.Vector3[] = [];
const _lutRights: THREE.Vector3[] = [];
const _lutS: number[] = [];

for (let i = 0; i <= LUT_STEPS; i++) {
  const u = i / LUT_STEPS;
  const pt = roadCurve.getPointAt(u);
  const tan = roadCurve.getTangentAt(u).normalize();
  const right = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
  _lutPoints.push(pt);
  _lutTangents.push(tan);
  _lutRights.push(right);
  _lutS.push(u * CURVE_TOTAL);
}

const _tmpPt = new THREE.Vector3();
const _tmpTan = new THREE.Vector3();
const _tmpRight = new THREE.Vector3();

export function getCurveLength(): number {
  return CURVE_TOTAL;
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

  if (out) {
    out.s = clamped;
    out.pitch = pitch;
    return out;
  }
  return { s: clamped, point: pt, tangent: tan, right, pitch };
}

export interface RoadProjection {
  s: number;
  lateral: number; // positive = right of travel direction, negative = left
  roadY: number;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  pitch: number;
  distSq: number;
}

export function projectToRoad(x: number, z: number, hintS?: number): RoadProjection {
  let startIdx = 0;
  let endIdx = LUT_STEPS;

  if (hintS !== undefined) {
    const centerIdx = Math.round((Math.max(0, Math.min(CURVE_TOTAL, hintS)) / CURVE_TOTAL) * LUT_STEPS);
    startIdx = Math.max(0, centerIdx - 60);
    endIdx = Math.min(LUT_STEPS, centerIdx + 60);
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

  // Fallback global search if hint was too far
  if (bestDistSq > 900 && hintS !== undefined) {
    for (let i = 0; i <= LUT_STEPS; i += 2) {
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

  // Sub-segment refinement
  const p0 = _lutPoints[bestIdx];
  const tan0 = _lutTangents[bestIdx];
  const deltaAlong = (x - p0.x) * tan0.x + (z - p0.z) * tan0.z;
  const refinedS = Math.max(0, Math.min(CURVE_TOTAL, _lutS[bestIdx] + deltaAlong));

  const sample: RoadSample = { s: refinedS, point: _tmpPt, tangent: _tmpTan, right: _tmpRight, pitch: 0 };
  sampleRoad(refinedS, sample);

  const lateral = (x - sample.point.x) * sample.right.x + (z - sample.point.z) * sample.right.z;
  return {
    s: refinedS,
    lateral,
    roadY: sample.point.y,
    tangent: sample.tangent.clone(),
    right: sample.right.clone(),
    pitch: sample.pitch,
    distSq: bestDistSq,
  };
}

export function getBumpDelta(s: number): { height: number; onBump: boolean } {
  for (let i = 0; i < SPEED_BUMPS.length; i++) {
    const b = SPEED_BUMPS[i];
    const half = b.length * 0.5;
    const d = s - b.s;
    if (Math.abs(d) < half) {
      const norm = d / half; // -1..1
      const h = b.height * Math.cos(norm * Math.PI * 0.5) ** 2;
      return { height: h, onBump: true };
    }
  }
  return { height: 0, onBump: false };
}

export function getPotholeDelta(s: number, lateral: number): { depth: number; inPothole: boolean } {
  for (let i = 0; i < POTHOLES.length; i++) {
    const p = POTHOLES[i];
    const ds = s - p.s;
    const dl = lateral - p.offset;
    const d2 = ds * ds + dl * dl;
    const r2 = p.radius * p.radius;
    if (d2 < r2) {
      const ratio = 1 - Math.sqrt(d2) / p.radius;
      return { depth: -p.depth * ratio * ratio, inPothole: true };
    }
  }
  return { depth: 0, inPothole: false };
}

export function isAtIntersection(s: number, lateral: number): boolean {
  for (let i = 0; i < INTERSECTIONS.length; i++) {
    const inter = INTERSECTIONS[i];
    if (Math.abs(s - inter.s) < inter.width * 0.55) {
      if (inter.side === 'both') return true;
      if (inter.side === 'right' && lateral > 0) return true;
      if (inter.side === 'left' && lateral < 0) return true;
    }
  }
  return false;
}

// Fast terrain height query for grounding props, buildings, trees, and vehicle wheels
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

  // Wide flat pull-off apron for Start Fuel Station (right side s=0..55)
  const inStationApron = proj.s >= -5 && proj.s <= 60 && proj.lateral >= -2 && proj.lateral <= 24;
  // Wide flat entry courtyard in front of School (s=1055..1140)
  const inSchoolApron = proj.s >= 1055 && proj.s <= 1140 && Math.abs(proj.lateral) <= 26;

  if (absLat <= HALF_ROAD) {
    // Subtle asphalt road crown + speed bumps + potholes
    const crown = 0.045 * (1 - (absLat / HALF_ROAD) ** 2);
    const bump = getBumpDelta(proj.s);
    const pothole = getPotholeDelta(proj.s, proj.lateral);
    const surface = bump.onBump ? 'bump' : pothole.inPothole ? 'pothole' : 'asphalt';
    return {
      y: base + crown + bump.height + pothole.depth,
      surface,
      roadDist: absLat,
      s: proj.s,
      lateral: proj.lateral,
    };
  }

  if (inStationApron || inSchoolApron || isAtIntersection(proj.s, proj.lateral)) {
    return { y: base, surface: 'dust', roadDist: absLat, s: proj.s, lateral: proj.lateral };
  }

  if (absLat <= HALF_ROAD + SIDEWALK_WIDTH) {
    return { y: base + 0.14, surface: 'dust', roadDist: absLat, s: proj.s, lateral: proj.lateral };
  }

  // Surrounding Yemen highland terrain gently rising into basalt hills / mountains
  const d = absLat - (HALF_ROAD + SIDEWALK_WIDTH);
  const hillStart = Math.max(0, d - 18);
  const ridgeWave =
    Math.sin(x * 0.011 + z * 0.008) * 14 +
    Math.cos(x * 0.006 - z * 0.012) * 20 +
    Math.sin(z * 0.021) * 6;
  const eastMountainBoost = x > 60 ? Math.min(85, ((x - 60) / 140) ** 1.45 * 62) : 0; // Jabal Nuqum feel on east
  const westHillBoost = x < -70 ? Math.min(60, ((-x - 70) / 160) ** 1.4 * 46) : 0;
  const gentleSlope = Math.min(1.0, hillStart / 95);
  const terrainRise =
    gentleSlope * (16 + Math.max(0, ridgeWave)) +
    eastMountainBoost +
    westHillBoost +
    Math.sin(x * 0.04 + z * 0.03) * Math.min(1.2, d * 0.03);

  return {
    y: base + Math.max(0, terrainRise),
    surface: 'dust',
    roadDist: absLat,
    s: proj.s,
    lateral: proj.lateral,
  };
}

// Compute approximate lateral road barrier boundary so the player stays on the real neighborhood corridor
export function getCorridorBounds(s: number): { minLat: number; maxLat: number } {
  if (s < 58) {
    return { minLat: -HALF_ROAD - 0.8, maxLat: 18.5 }; // Open station pull-in apron
  }
  if (s > 1058 && s < 1132) {
    return { minLat: -16.5, maxLat: 16.5 }; // Open school arrival square
  }
  return { minLat: -HALF_ROAD - 1.9, maxLat: HALF_ROAD + 1.9 };
}
