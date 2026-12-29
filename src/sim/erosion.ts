/**
 * Deterministic Hydraulic / Thermal Erosion Noise & Ridged Multifractal Synthesis
 * Used to sculpt natural Yemeni highland gullies, volcanic strata, talus scree aprons,
 * and angular basalt outcrops without touching the drivable road spline.
 */

function hash2D(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/** Value noise with analytic spatial derivatives [value, dv/dx, dv/dz] for slope-damped erosion fBM. */
export function valueNoise2DWithDeriv(x: number, z: number): [number, number, number] {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;

  // Quintic smoothstep & its derivative for C2-continuous erosion channels
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const dux = 30 * fx * fx * (fx * (fx - 2) + 1);
  const duz = 30 * fz * fz * (fz * (fz - 2) + 1);

  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);

  const k0 = a;
  const k1 = b - a;
  const k2 = c - a;
  const k3 = a - b - c + d;

  const val = k0 + k1 * ux + k2 * uz + k3 * ux * uz;
  const dx = dux * (k1 + k3 * uz);
  const dz = duz * (k2 + k3 * ux);
  return [val, dx, dz];
}

/** Classic smooth tileable value noise on [0..period) for seamless 2D PBR heightfields. */
export function tileableValueNoise(x: number, y: number, period: number, seed = 0): number {
  const px = ((x % period) + period) % period;
  const py = ((y % period) + period) % period;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const ix1 = (ix + 1) % period;
  const iy1 = (iy + 1) % period;

  const a = hash2D(ix + seed * 37.3, iy + seed * 19.7);
  const b = hash2D(ix1 + seed * 37.3, iy + seed * 19.7);
  const c = hash2D(ix + seed * 37.3, iy1 + seed * 19.7);
  const d = hash2D(ix1 + seed * 37.3, iy1 + seed * 19.7);

  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Tileable multi-octave erosion fBM used for seamless PBR normal/roughness/AO maps. */
export function tileableErosionFbm(u: number, v: number, basePeriod = 8, octaves = 5, seed = 1): number {
  let sum = 0;
  let amp = 0.52;
  let period = basePeriod;
  let derivAcc = 0;
  let norm = 0;

  for (let i = 0; i < octaves; i++) {
    const n = tileableValueNoise(u * period, v * period, period, seed + i * 11);
    const eps = 0.08;
    const nx = tileableValueNoise(u * period + eps, v * period, period, seed + i * 11) - n;
    const ny = tileableValueNoise(u * period, v * period + eps, period, seed + i * 11) - n;
    derivAcc += (nx * nx + ny * ny) * 18;
    // Steep derivative areas retain sharper ridges while basins flatten like deposited silt
    const eroded = 1 - Math.abs(n * 2 - 1);
    const ridge = eroded * eroded;
    const weight = 1 / (1 + derivAcc * 1.4);
    sum += (n * 0.55 + ridge * 0.45) * amp * weight;
    norm += amp * weight;
    period *= 2;
    amp *= 0.52;
  }
  return norm > 0 ? Math.max(0, Math.min(1, sum / norm)) : 0.5;
}

export interface ErosionSample {
  /** Signed height offset in meters suitable for rocky crags & gullies */
  height: number;
  /** 0..1 ridge mask (1 = sharp eroded basalt ridge) */
  ridge: number;
  /** 0..1 gully / sediment flow channel mask (1 = washed wadi crevice / scree chute) */
  gully: number;
  /** 0..1 exposed stratified rock band intensity */
  strata: number;
}

/**
 * Analytic derivative-attenuated eroded highland terrain field (world meters).
 * Approximates hydraulic gully carving + thermal talus deposition in real time.
 */
export function sampleErosionField(x: number, z: number, slopeMag: number): ErosionSample {
  // Subtle domain warp bends erosion gullies naturally downhill along basalt contours
  const [wx0, , ] = valueNoise2DWithDeriv(x * 0.0045 + 11.3, z * 0.0045 - 7.1);
  const [wz0, , ] = valueNoise2DWithDeriv(x * 0.0045 - 19.7, z * 0.0045 + 5.9);
  const wx = x * 0.011 + (wx0 - 0.5) * 1.45;
  const wz = z * 0.011 + (wz0 - 0.5) * 1.45;

  let h = 0;
  let dSumX = 0;
  let dSumZ = 0;
  let amp = 1.0;
  let freq = 1.0;
  let ridgeAcc = 0;
  let weightNorm = 0;

  // 4 rotated derivative-weighted octaves (fast & sharp)
  const cosR = 0.8;
  const sinR = 0.6;
  let px = wx;
  let pz = wz;

  for (let i = 0; i < 4; i++) {
    const [n, dx, dz] = valueNoise2DWithDeriv(px * freq, pz * freq);
    // Ridged crease formation simulating water-carved ravines
    const centered = n * 2 - 1;
    const ridge = 1 - Math.abs(centered);
    const sharpRidge = ridge * ridge;

    // Accumulate gradient magnitude -> authentic eroded valley/ridge asymmetry
    const gx = dx * (centered < 0 ? 1 : -1) * freq;
    const gz = dz * (centered < 0 ? 1 : -1) * freq;
    dSumX += gx * 0.45;
    dSumZ += gz * 0.45;

    const erosionDamp = 1 / (1 + dSumX * dSumX + dSumZ * dSumZ);
    h += (sharpRidge * 0.68 + n * 0.32 - 0.5) * amp * erosionDamp;
    ridgeAcc += sharpRidge * amp;
    weightNorm += amp;

    // Rotate domain between octaves to eliminate grid artifacts
    const nx = px * cosR - pz * sinR + 3.17;
    const nz = px * sinR + pz * cosR - 2.43;
    px = nx;
    pz = nz;
    freq *= 2.08;
    amp *= 0.49;
  }

  const normalizedH = weightNorm > 0 ? h / weightNorm : 0;
  const ridge = weightNorm > 0 ? Math.max(0, Math.min(1, ridgeAcc / weightNorm)) : 0;

  // Fine gully chutes appear strongest on steep mountain walls
  const [gNoise] = valueNoise2DWithDeriv(x * 0.032 + wx0 * 2.2, z * 0.032 + wz0 * 2.2);
  const gullyRaw = 1 - Math.abs(gNoise * 2 - 1);
  const slopeBoost = Math.max(0, Math.min(1, (slopeMag - 0.14) / 0.35));
  const gully = Math.pow(Math.max(0, gullyRaw), 3.0) * (0.25 + slopeBoost * 0.75);

  // Horizontal volcanic strata steps modulated by erosion noise
  const strata = 0.5 + 0.5 * Math.sin(x * 0.015 + z * 0.013 + normalizedH * 6.5);

  // Scale height smoothly by real DEM slope so flat valley towns remain clean & mountains get dramatic relief
  const reliefAmp = slopeMag > 0.16 ? Math.min(9.5, (slopeMag - 0.12) * 14.5) : 0.45;
  const carvedHeight = (normalizedH * 1.15 - gully * 0.55) * reliefAmp;

  return {
    height: carvedHeight,
    ridge,
    gully,
    strata,
  };
}

/** 3D pseudo-random value noise for angular volcanic boulder & cliff displacement. */
export function erosionRockNoise3D(x: number, y: number, z: number, seed: number): number {
  const [n1] = valueNoise2DWithDeriv(x * 1.45 + seed, z * 1.45 - seed * 0.6);
  const [n2] = valueNoise2DWithDeriv(y * 2.1 - x * 0.8 + seed * 1.7, z * 1.7 + y * 0.6);
  // Ridged facets give fractured basalt stone edges instead of puffy blobs
  const r1 = 1 - Math.abs(n1 * 2 - 1);
  const r2 = 1 - Math.abs(n2 * 2 - 1);
  const step = Math.sin(y * 6.0 + n1 * 2.4) * 0.06;
  return r1 * 0.55 + r2 * 0.45 + step - 0.5;
}
