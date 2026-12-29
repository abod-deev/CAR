import * as THREE from 'three';
import { getCorridorBounds, groundHeightAt, projectToRoad, ROAD_LENGTH, sampleRoad } from './road';
import type { GearSelector, SimulationControls, TransmissionMode } from './types';

export interface VehiclePhysicsConfig {
  massKg: number;
  wheelRadius: number;
  wheelbase: number;
  trackHalf: number;
  maxSteerRad: number;
  torqueScale: number;
  suspensionStiffness: number;
}

export const DEFAULT_FJ60_PHYSICS: VehiclePhysicsConfig = {
  massKg: 2180,
  wheelRadius: 0.42,
  wheelbase: 2.74,
  trackHalf: 0.86,
  maxSteerRad: 0.56,
  torqueScale: 1.0,
  suspensionStiffness: 1.0,
};

// Realistic 1985 Toyota Land Cruiser FJ60 (2F 4.2L Inline-6, automatic mountain-calibrated 4-speed + torque converter)
const GEAR_RATIOS: Record<number, number> = {
  [-1]: -3.58, // Reverse
  0: 0,        // Park / Neutral
  1: 4.55,     // Deep crawler 1st ratio (authentic low-end mountain grade climb loaded with roof luggage)
  2: 2.48,
  3: 1.48,
  4: 1.00,
};
const FINAL_DRIVE = 3.7;
const WHEEL_RADIUS = 0.42;
const VEHICLE_MASS = 2180; // kg loaded with travel luggage on roof!
const IDLE_RPM = 750;
const MAX_RPM = 4600;
const WHEELBASE = 2.74;
const TRACK_HALF = 0.86;
const GRAVITY = 9.81;

export interface VehiclePhysicsState {
  x: number;
  y: number;
  z: number;
  yaw: number;          // radians, 0 faces -Z
  speed: number;        // m/s along heading (negative = reversing)
  latVel: number;       // slight lateral tire slide
  steerAngle: number;   // front wheel steer angle radians
  rpm: number;
  gear: number;         // -1 (R), 0 (P/N), 1..4 internal auto gears
  gearSelector: GearSelector; // 'P' | 'R' | 'N' | 'D'
  transmissionMode: TransmissionMode;
  engineOn: boolean;
  stalled: boolean;
  fuelPct: number;
  wheelSpin: number;
  pitch: number;        // body pitch radians
  roll: number;         // body roll radians
  heave: number;        // suspension heave meters
  wheelY: [number, number, number, number]; // FL, FR, RL, RR world offset from body base
  luggagePitch: number;
  luggageRoll: number;
  slopeAngle: number;
  surface: 'asphalt' | 'bump' | 'pothole' | 'dust';
  s: number;
  lateral: number;
  collisionFlash: number;
  reachedSpeedMax: number;
  bumpCooldown: number;
}

export function createInitialVehicleState(startS = 14, lateralOffset?: number): VehiclePhysicsState {
  const sample = sampleRoad(startS);
  const startOffset = lateralOffset !== undefined ? lateralOffset : startS < 120 ? 2.6 : 0;
  const x = sample.point.x + sample.right.x * startOffset;
  const z = sample.point.z + sample.right.z * startOffset;
  const yaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
  const g = groundHeightAt(x, z, startS);
  return {
    x,
    y: g.y,
    z,
    yaw,
    speed: 0,
    latVel: 0,
    steerAngle: 0,
    rpm: IDLE_RPM,
    gear: 0,
    gearSelector: 'P',
    transmissionMode: 'auto',
    engineOn: true,
    stalled: false,
    fuelPct: 86,
    wheelSpin: 0,
    pitch: sample.pitch,
    roll: 0,
    heave: 0,
    wheelY: [0, 0, 0, 0],
    luggagePitch: 0,
    luggageRoll: 0,
    slopeAngle: sample.pitch,
    surface: g.surface,
    s: startS,
    lateral: startOffset,
    collisionFlash: 0,
    reachedSpeedMax: 0,
    bumpCooldown: 0,
  };
}

function engineTorqueNm(rpm: number): number {
  // Classic 2F inline-6 low-end tractor-like torque curve (~285 Nm peak at 1800-2200 rpm)
  const r = Math.max(IDLE_RPM, Math.min(MAX_RPM, rpm));
  const peak = 295;
  const norm = (r - 2050) / 2150;
  return Math.max(110, peak * (1 - 0.52 * norm * norm));
}

/** Safety interlock preventing hazardous shifting into P or R at driving speeds. */
export function canShiftSelectorTo(currentSpeedMs: number, next: GearSelector): boolean {
  if (next === 'P') return Math.abs(currentSpeedMs) <= 1.2;
  if (next === 'R') return currentSpeedMs <= 1.4;
  if (next === 'D') return currentSpeedMs >= -1.8;
  return true; // 'N' is always safe
}

export interface PhysicsStepOutput {
  braking: boolean;
  reversing: boolean;
  throttleAmount: number;
  thudStrength: number;
}

export function stepVehiclePhysics(
  state: VehiclePhysicsState,
  controls: SimulationControls,
  dt: number,
  canDrive: boolean,
  config: VehiclePhysicsConfig = DEFAULT_FJ60_PHYSICS,
): PhysicsStepOutput {
  const safeDt = Math.min(0.05, dt);
  const mass = config.massKg || VEHICLE_MASS;
  const wheelR = config.wheelRadius || WHEEL_RADIUS;
  const wheelbase = config.wheelbase || WHEELBASE;
  const trackHalf = config.trackHalf || TRACK_HALF;
  const maxSteerLow = config.maxSteerRad || 0.56;
  const torqueScale = config.torqueScale || 1.0;
  const suspStiff = config.suspensionStiffness || 1.0;

  state.collisionFlash = Math.max(0, state.collisionFlash - safeDt * 2.8);
  state.bumpCooldown = Math.max(0, state.bumpCooldown - safeDt);

  const throttleInput = canDrive && controls.throttle ? 1 : 0;
  const brakeInput = canDrive && controls.brake ? 1 : 0;
  const steerInput = canDrive
    ? controls.steerAxis !== null && controls.steerAxis !== undefined && Number.isFinite(controls.steerAxis)
      ? THREE.MathUtils.clamp(controls.steerAxis, -1, 1)
      : (controls.left ? 1 : 0) - (controls.right ? 1 : 0)
    : 0;

  // Steering resistance scales naturally with speed
  const speedAbs = Math.abs(state.speed);
  const maxSteer = THREE.MathUtils.lerp(maxSteerLow, maxSteerLow * 0.43, Math.min(1, speedAbs / 28));
  const steerRate = steerInput !== 0 ? 2.1 : 3.2;
  const targetSteer = steerInput * maxSteer;
  state.steerAngle = THREE.MathUtils.damp(state.steerAngle, targetSteer, steerRate * 2.0, safeDt);

  // Full Automatic Transmission (P / R / N / D)
  // Always enforces real selector behavior across all vehicles (no manual shifting required)
  const selector = state.gearSelector;
  state.transmissionMode = 'auto';

  let reversing = false;
  let effectiveThrottle = throttleInput;
  const effectiveBrake = brakeInput;

  const slopeDeg = THREE.MathUtils.radToDeg(state.slopeAngle);

  // Slope-aware automatic Cruise Control (السرعة التلقائية)
  if (
    canDrive &&
    controls.cruiseEnabled &&
    selector === 'D' &&
    state.engineOn &&
    !state.stalled &&
    effectiveBrake === 0 &&
    !controls.handbrake
  ) {
    const targetMs = Math.max(4.5, Math.min(31.0, controls.cruiseTargetMs ?? state.speed));
    const speedErr = targetMs - state.speed;
    if (speedErr < -1.4) {
      // Going downhill faster than target -> release throttle for engine braking
      effectiveThrottle = Math.max(throttleInput, 0);
    } else {
      const slopeFf = Math.max(0, Math.sin(state.slopeAngle) * 2.35);
      const cruiseThrottle = THREE.MathUtils.clamp(0.16 + speedErr * 0.44 + slopeFf, 0, 1);
      effectiveThrottle = Math.max(throttleInput, cruiseThrottle);
    }
  }

  const uphillBoost = slopeDeg > 2.5 ? Math.min(14, (slopeDeg - 2.5) * 1.9) : 0;
  const loadBoost = effectiveThrottle > 0.7 ? 6 : 0;

  if (selector === 'P') {
    state.gear = 0;
    reversing = false;
  } else if (selector === 'N') {
    state.gear = 0;
    reversing = false;
  } else if (selector === 'R') {
    state.gear = -1;
    reversing = true;
  } else {
    // 'D' — Automatic 4-speed torque-converter logic with slope & load awareness
    reversing = false;
    if (state.gear < 1) {
      state.gear = 1;
    }
    const kmh = speedAbs * 3.6;
    if (state.engineOn && !state.stalled) {
      if (state.gear === 1 && kmh > 19 + uphillBoost * 0.65 + loadBoost * 0.6) state.gear = 2;
      else if (state.gear === 2 && kmh > 36 + uphillBoost * 0.85 + loadBoost * 0.9) state.gear = 3;
      else if (state.gear === 3 && kmh > 60 + uphillBoost * 1.0 + loadBoost * 1.1) state.gear = 4;
      else if (state.gear === 4 && kmh < 48 + uphillBoost * 0.9) state.gear = 3;
      else if (state.gear === 3 && kmh < 28 + uphillBoost * 0.75) state.gear = 2;
      else if (state.gear === 2 && kmh < 11 + uphillBoost * 0.45) state.gear = 1;
    }
    if (speedAbs < 1.6) {
      state.gear = 1;
    }
  }

  // Forward direction & slope angle
  const fwdX = -Math.sin(state.yaw);
  const fwdZ = -Math.cos(state.yaw);
  const rightX = Math.cos(state.yaw);
  const rightZ = -Math.sin(state.yaw);

  // Gear ratio & RPM coupling
  const ratio = GEAR_RATIOS[state.gear] ?? 0;
  const isParked = selector === 'P';
  const isNeutral = selector === 'N';
  const clutchOpen = !state.engineOn || isParked || isNeutral;

  let driveForce = 0;
  if (state.engineOn && !state.stalled && !clutchOpen && ratio !== 0) {
    const wheelOmega = state.speed / wheelR;
    const coupledRpm = Math.abs(wheelOmega * ratio * FINAL_DRIVE) * (60 / (Math.PI * 2));
    // Smooth torque-converter stall slip at crawl speeds so mountain hill starts never stall
    const launchSlip = Math.min(1, speedAbs / 3.4);
    const stallRpm = IDLE_RPM + effectiveThrottle * 1550;
    const targetRpm = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(stallRpm, coupledRpm, launchSlip),
      IDLE_RPM,
      MAX_RPM,
    );
    state.rpm = THREE.MathUtils.damp(state.rpm, targetRpm, 9.0, safeDt);

    if (effectiveThrottle > 0) {
      const torque = engineTorqueNm(state.rpm) * torqueScale;
      const eff = 0.86;
      // Strong low-speed torque-converter multiplication in 1st/R so loaded mountain hill starts climb confidently
      const maxMult = state.gear === 1 || state.gear === -1 ? 1.85 : 1.25;
      const converterMult = THREE.MathUtils.lerp(maxMult, 1.0, launchSlip);
      driveForce = (torque * ratio * FINAL_DRIVE * eff * converterMult * effectiveThrottle) / wheelR;
      // Soft rev limiter near redline
      if (state.rpm > MAX_RPM - 150) {
        driveForce *= 0.25;
      }
      // Subtle fuel consumption
      state.fuelPct = Math.max(4, state.fuelPct - safeDt * 0.015 * (0.5 + effectiveThrottle));
    } else {
      // Proportional inline-6 compression engine braking downhill (holds speed naturally instead of halting!)
      if (speedAbs > 1.2) {
        driveForce = -Math.sign(state.speed) * Math.min(980, speedAbs * 58 + Math.abs(ratio) * 95);
      } else if (effectiveBrake === 0 && !controls.handbrake) {
        // Light realistic idle torque-converter creep forward in D or backward in R
        driveForce = Math.sign(ratio) * 680 * torqueScale;
      }
    }
  } else if (state.engineOn && !state.stalled) {
    // Free-rev smoothly in P or N without applying any drive force
    const freeRev = IDLE_RPM + effectiveThrottle * 3100;
    state.rpm = THREE.MathUtils.damp(state.rpm, freeRev, 6.5, safeDt);
  } else {
    state.rpm = THREE.MathUtils.damp(state.rpm, 0, 5.0, safeDt);
  }

  // Resistive forces: gravity on real Al-Silw mountain slope, rolling resistance, aerodynamic drag, brakes
  const slopeForce = -mass * GRAVITY * Math.sin(state.slopeAngle);
  const rollingCoeff = state.surface === 'dust' ? 0.028 : 0.017;
  const rollingForce = -Math.sign(state.speed) * rollingCoeff * mass * GRAVITY * Math.min(1, speedAbs / 0.8);
  const aeroDrag = -0.5 * 1.15 * 0.56 * 2.95 * state.speed * speedAbs; // High boxy SUV Cd*A
  let brakeForce = 0;
  const brakeScale = mass / VEHICLE_MASS;
  const parkLock = isParked ? 28000 * brakeScale : 0;
  const brakePower =
    parkLock +
    (effectiveBrake > 0 ? 12000 * brakeScale * effectiveBrake : 0) +
    (controls.handbrake ? 14000 * brakeScale : 0);

  if (isParked && speedAbs < 0.8) {
    // Hard parking pawl lock: zero rolling even on steep 11° mountain slope
    state.speed = 0;
    driveForce = 0;
    brakeForce = 0;
  } else if (brakePower > 0) {
    if (speedAbs > 0.15) {
      brakeForce = -Math.sign(state.speed) * brakePower;
    } else {
      state.speed = 0;
      driveForce *= 0.1;
    }
  }

  const prevSpeed = state.speed;
  if (isParked && speedAbs < 0.8) {
    state.speed = 0;
  } else {
    const netForce = driveForce + slopeForce + rollingForce + aeroDrag + brakeForce;
    const accel = netForce / mass;
    state.speed += accel * safeDt;
  }

  // Prevent unintended direction flip when braking to a stop or parking
  if ((effectiveBrake > 0 || isParked) && Math.sign(prevSpeed) !== Math.sign(state.speed) && Math.abs(prevSpeed) < 2.5) {
    state.speed = 0;
  }

  // Prevent rolling backward when actively throttling in D on moderate stops, or vice versa in R
  if (selector === 'D' && effectiveThrottle > 0.25 && state.speed < -0.5) {
    state.speed = Math.min(0, state.speed + 8 * safeDt);
  } else if (selector === 'R' && effectiveThrottle > 0.25 && state.speed > 0.5) {
    state.speed = Math.max(0, state.speed - 8 * safeDt);
  }

  // Realistic top speed scaled gently by engine torque ratio
  const maxFwd = THREE.MathUtils.clamp(30.0 * (0.9 + torqueScale * 0.14), 26.0, 44.0);
  state.speed = THREE.MathUtils.clamp(state.speed, -8.5, maxFwd);
  state.reachedSpeedMax = Math.max(state.reachedSpeedMax, Math.abs(state.speed) * 3.6);

  // Bicycle kinematics turning + dusty lateral grip slip
  const yawRate = (state.speed / wheelbase) * Math.tan(state.steerAngle);
  state.yaw += yawRate * safeDt;

  // Slight natural lateral slide on dusty corners
  const latAccel = state.speed * yawRate;
  const grip = state.surface === 'dust' ? 6.2 : 9.4;
  state.latVel = THREE.MathUtils.damp(state.latVel, latAccel * 0.032, grip, safeDt);

  state.x += (fwdX * state.speed + rightX * state.latVel) * safeDt;
  state.z += (fwdZ * state.speed + rightZ * state.latVel) * safeDt;

  // Road corridor collision boundary (curbs, cliffs, retaining walls)
  const proj = projectToRoad(state.x, state.z, state.s);
  state.s = proj.s;
  state.lateral = proj.lateral;
  let thudStrength = 0;

  const bounds = getCorridorBounds(state.s);
  if (proj.lateral < bounds.minLat) {
    const push = bounds.minLat - proj.lateral;
    state.x += proj.right.x * push;
    state.z += proj.right.z * push;
    if (Math.abs(state.speed) > 2.2 && state.bumpCooldown <= 0) {
      thudStrength = Math.min(1, Math.abs(state.speed) / 14);
      state.collisionFlash = 0.55;
      state.bumpCooldown = 0.35;
    }
    state.speed *= 0.86;
  } else if (proj.lateral > bounds.maxLat) {
    const push = proj.lateral - bounds.maxLat;
    state.x -= proj.right.x * push;
    state.z -= proj.right.z * push;
    if (Math.abs(state.speed) > 2.2 && state.bumpCooldown <= 0) {
      thudStrength = Math.min(1, Math.abs(state.speed) / 14);
      state.collisionFlash = 0.55;
      state.bumpCooldown = 0.35;
    }
    state.speed *= 0.86;
  }

  // Clamp along start/end of route smoothly
  if (state.s < 2) {
    state.s = 2;
    state.speed = Math.max(0, state.speed);
  } else if (state.s > ROAD_LENGTH - 18) {
    state.s = ROAD_LENGTH - 18;
    state.speed = Math.min(0, state.speed);
  }

  // Sample 4 individual wheel ground contact heights for authentic suspension movement
  const halfWb = wheelbase * 0.5;
  const gFL = groundHeightAt(state.x + fwdX * halfWb - rightX * trackHalf, state.z + fwdZ * halfWb - rightZ * trackHalf, state.s);
  const gFR = groundHeightAt(state.x + fwdX * halfWb + rightX * trackHalf, state.z + fwdZ * halfWb + rightZ * trackHalf, state.s);
  const gRL = groundHeightAt(state.x - fwdX * halfWb - rightX * trackHalf, state.z - fwdZ * halfWb - rightZ * trackHalf, state.s);
  const gRR = groundHeightAt(state.x - fwdX * halfWb + rightX * trackHalf, state.z - fwdZ * halfWb + rightZ * trackHalf, state.s);

  const avgY = (gFL.y + gFR.y + gRL.y + gRR.y) * 0.25;
  const frontY = (gFL.y + gFR.y) * 0.5;
  const rearY = (gRL.y + gRR.y) * 0.5;
  const leftY = (gFL.y + gRL.y) * 0.5;
  const rightY = (gFR.y + gRR.y) * 0.5;

  const roadPitch = Math.atan2(frontY - rearY, wheelbase);
  // Three.js ZXY rotation.z > 0 lifts +X (right side) upward; so rightY > leftY => positive roll
  const roadRoll = Math.atan2(rightY - leftY, trackHalf * 2);
  state.slopeAngle = proj.pitch * Math.cos(state.yaw - Math.atan2(-proj.tangent.x, -proj.tangent.z));

  // Bump/pothole thud audio trigger
  const onRough = gFL.surface === 'bump' || gFR.surface === 'bump' || gFL.surface === 'pothole' || gFR.surface === 'pothole';
  if (onRough && speedAbs > 3.5 && state.bumpCooldown <= 0) {
    thudStrength = Math.max(thudStrength, Math.min(0.85, speedAbs / 18));
    state.bumpCooldown = 0.28;
  }

  state.surface = gFL.surface !== 'asphalt' ? gFL.surface : gRL.surface !== 'asphalt' ? gRL.surface : gFR.surface;
  state.y = THREE.MathUtils.damp(state.y, avgY, 16, safeDt);

  // Weight transfer: squat on acceleration, dive on braking, body roll on high cornering
  const longAccel = (state.speed - prevSpeed) / Math.max(0.001, safeDt);
  const compliance = 1 / Math.max(0.65, suspStiff);
  const squatPitch = THREE.MathUtils.clamp(longAccel * 0.011 * compliance, -0.055, 0.055);
  const cornerRoll = THREE.MathUtils.clamp(-latAccel * 0.014 * compliance, -0.075, 0.075);

  state.pitch = THREE.MathUtils.damp(state.pitch, roadPitch + squatPitch, 8.5, safeDt);
  state.roll = THREE.MathUtils.damp(state.roll, roadRoll + cornerRoll, 8.5, safeDt);

  // Secondary spring sway on the roof rack travel luggage
  state.luggagePitch = THREE.MathUtils.damp(state.luggagePitch, -squatPitch * 1.4, 5.2, safeDt);
  state.luggageRoll = THREE.MathUtils.damp(state.luggageRoll, cornerRoll * 1.55, 5.2, safeDt);

  // Individual wheel vertical offsets relative to chassis center height
  state.wheelY[0] = THREE.MathUtils.clamp(gFL.y - state.y, -0.14, 0.18);
  state.wheelY[1] = THREE.MathUtils.clamp(gFR.y - state.y, -0.14, 0.18);
  state.wheelY[2] = THREE.MathUtils.clamp(gRL.y - state.y, -0.14, 0.18);
  state.wheelY[3] = THREE.MathUtils.clamp(gRR.y - state.y, -0.14, 0.18);

  // Wheel rotation synchronized with vehicle linear movement
  state.wheelSpin -= (state.speed / wheelR) * safeDt;

  return {
    braking: effectiveBrake > 0 || controls.handbrake,
    reversing,
    throttleAmount: effectiveThrottle,
    thudStrength,
  };
}
