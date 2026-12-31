import * as THREE from 'three';
import { getCorridorBounds, groundHeightAt, projectToRoad, ROAD_LENGTH, roadHalfWidthsAt, sampleRoad } from './road';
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
  roadPitch: number;    // ground plane pitch radians
  roadRoll: number;     // ground plane roll radians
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
  brakeHoldAtStop: number; // Hold timer at 0 km/h before engaging Reverse
}

export function createInitialVehicleState(
  startS = 14,
  lateralOffset?: number,
  config: VehiclePhysicsConfig = DEFAULT_FJ60_PHYSICS,
): VehiclePhysicsState {
  const sample = sampleRoad(startS);
  const hws = roadHalfWidthsAt(startS);
  const defaultStartLat = startS < 120 ? Math.max(0, Math.min(0.75, hws.right - 1.45)) : 0;
  const startOffset = lateralOffset !== undefined ? lateralOffset : defaultStartLat;
  const x = sample.point.x + sample.right.x * startOffset;
  const z = sample.point.z + sample.right.z * startOffset;
  const yaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);

  const wheelbase = config.wheelbase || WHEELBASE;
  const trackHalf = config.trackHalf || TRACK_HALF;
  const halfWb = wheelbase * 0.5;
  const fwdX = -Math.sin(yaw);
  const fwdZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);

  const gFL = groundHeightAt(x + fwdX * halfWb - rightX * trackHalf, z + fwdZ * halfWb - rightZ * trackHalf, startS);
  const gFR = groundHeightAt(x + fwdX * halfWb + rightX * trackHalf, z + fwdZ * halfWb + rightZ * trackHalf, startS);
  const gRL = groundHeightAt(x - fwdX * halfWb - rightX * trackHalf, z - fwdZ * halfWb - rightZ * trackHalf, startS);
  const gRR = groundHeightAt(x - fwdX * halfWb + rightX * trackHalf, z - fwdZ * halfWb + rightZ * trackHalf, startS);

  const avgY = (gFL.y + gFR.y + gRL.y + gRR.y) * 0.25;
  const frontY = (gFL.y + gFR.y) * 0.5;
  const rearY = (gRL.y + gRR.y) * 0.5;
  const leftY = (gFL.y + gRL.y) * 0.5;
  const rightY = (gFR.y + gRR.y) * 0.5;
  const roadPitch = Math.atan2(frontY - rearY, wheelbase);
  const roadRoll = Math.atan2(rightY - leftY, trackHalf * 2);
  const frontHalfDelta = (frontY - rearY) * 0.5;
  const rightHalfDelta = (rightY - leftY) * 0.5;
  const pFL = frontHalfDelta - rightHalfDelta;
  const pFR = frontHalfDelta + rightHalfDelta;
  const pRL = -frontHalfDelta - rightHalfDelta;
  const pRR = -frontHalfDelta + rightHalfDelta;

  return {
    x,
    y: avgY,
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
    pitch: roadPitch,
    roll: roadRoll,
    roadPitch,
    roadRoll,
    heave: 0,
    wheelY: [
      pFL + THREE.MathUtils.clamp(gFL.y - (avgY + pFL), -0.14, 0.18),
      pFR + THREE.MathUtils.clamp(gFR.y - (avgY + pFR), -0.14, 0.18),
      pRL + THREE.MathUtils.clamp(gRL.y - (avgY + pRL), -0.14, 0.18),
      pRR + THREE.MathUtils.clamp(gRR.y - (avgY + pRR), -0.14, 0.18),
    ],
    luggagePitch: 0,
    luggageRoll: 0,
    slopeAngle: sample.pitch,
    surface: gFL.surface,
    s: startS,
    lateral: startOffset,
    collisionFlash: 0,
    reachedSpeedMax: 0,
    bumpCooldown: 0,
    brakeHoldAtStop: 0,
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
  directionChanged: boolean;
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

  // Automatic Two-Pedal Direction State Machine (D / R / N managed automatically behind the scenes)
  // Preserves existing 4-speed torque-converter physics across ALL vehicles.
  state.transmissionMode = 'auto';
  const STOP_EPS = 0.22;        // m/s (~0.8 km/h) stop threshold before any direction change
  const REVERSE_HOLD_SEC = 0.22; // Brief safety pause after reaching 0 before shifting into R
  const MAX_REVERSE_SPEED = 7.5; // m/s (~27 km/h) controlled reverse speed limit

  let effectiveThrottle = 0;
  let effectiveBrake = 0;
  let isBrakingLight = false;
  let autoHoldStop = false;
  let directionChanged = false;
  const prevSelector = state.gearSelector;

  if (!canDrive || !state.engineOn || state.stalled) {
    // Non-driving showcase/arrived or engine off: keep existing safe behavior
    state.brakeHoldAtStop = 0;
    effectiveBrake = !canDrive ? 1.0 : brakeInput;
    effectiveThrottle = 0;
    if (canDrive && (brakeInput > 0 || controls.handbrake)) {
      isBrakingLight = true;
    }
  } else if (throttleInput > 0 && brakeInput > 0) {
    // Safety priority when both pedals are pressed: brake smoothly to stop without flipping direction
    state.brakeHoldAtStop = 0;
    effectiveBrake = 1.0;
    isBrakingLight = true;
  } else if (throttleInput > 0) {
    state.brakeHoldAtStop = 0;
    if (state.speed < -STOP_EPS) {
      // Currently reversing -> MUST decelerate to 0 first before shifting to D!
      effectiveBrake = 0.92;
      isBrakingLight = true;
    } else {
      // Reached stop from reverse -> settle strictly at 0 before engaging D
      if (state.gearSelector === 'R') {
        state.speed = 0;
      }
      if (state.gearSelector !== 'D') {
        state.gearSelector = 'D';
        state.gear = 1;
        directionChanged = prevSelector !== 'D';
      }
      effectiveThrottle = throttleInput;
    }
  } else if (brakeInput > 0) {
    if (state.speed > STOP_EPS) {
      // Currently moving forward -> brake progressively to 0 first before engaging R!
      state.brakeHoldAtStop = 0;
      effectiveBrake = brakeInput;
      isBrakingLight = true;
    } else if (state.gearSelector !== 'R') {
      // Reached 0 km/h -> brief safety hold before shifting automatically into Reverse
      state.speed = 0;
      effectiveBrake = 1.0;
      isBrakingLight = true;
      state.brakeHoldAtStop += safeDt;
      if (state.brakeHoldAtStop >= REVERSE_HOLD_SEC) {
        state.gearSelector = 'R';
        state.gear = -1;
        directionChanged = true;
      }
    } else {
      // Already in Reverse and user continues holding Brake -> gradual limited reverse acceleration
      effectiveThrottle = 0.45;
      effectiveBrake = 0;
      isBrakingLight = false;
    }
  } else {
    // Both pedals released
    state.brakeHoldAtStop = 0;
    if (controls.cruiseEnabled && state.gearSelector === 'D') {
      // Cruise control keeps driving forward when active and brake is untouched
      effectiveThrottle = 0;
    } else if (Math.abs(state.speed) <= STOP_EPS) {
      // Completely stopped with no input -> settle cleanly into Neutral with light anti-rollback hold
      state.speed = 0;
      if (state.gearSelector !== 'N' && state.gearSelector !== 'P') {
        state.gearSelector = 'N';
        state.gear = 0;
      }
      autoHoldStop = true;
    } else if (state.speed < -STOP_EPS) {
      // Releasing brake while reversing -> stop reverse acceleration and decelerate gradually to 0
      effectiveThrottle = 0;
      effectiveBrake = 0;
    }
  }

  const selector = state.gearSelector;
  let reversing = selector === 'R';
  const slopeDeg = THREE.MathUtils.radToDeg(state.slopeAngle);

  // Slope-aware automatic Cruise Control (السرعة التلقائية)
  if (
    canDrive &&
    controls.cruiseEnabled &&
    selector === 'D' &&
    state.engineOn &&
    !state.stalled &&
    brakeInput === 0 &&
    !controls.handbrake
  ) {
    const targetMs = Math.max(4.5, Math.min(31.0, controls.cruiseTargetMs ?? state.speed));
    const speedErr = targetMs - state.speed;
    if (speedErr < -1.4) {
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
      // Strong low-speed torque-converter multiplication in 1st so loaded mountain hill starts climb confidently
      const maxMult = state.gear === 1 ? 1.85 : state.gear === -1 ? 1.35 : 1.25;
      const converterMult = THREE.MathUtils.lerp(maxMult, 1.0, launchSlip);
      driveForce = (torque * ratio * FINAL_DRIVE * eff * converterMult * effectiveThrottle) / wheelR;
      // Keep Reverse acceleration smooth, gradual & predictable across high-torque SUVs too
      if (state.gear === -1) {
        const revMaxForce = 6400 * (mass / VEHICLE_MASS);
        driveForce = Math.max(-revMaxForce, driveForce);
      }
      // Soft rev limiter near redline
      if (state.rpm > MAX_RPM - 150) {
        driveForce *= 0.25;
      }
      // Subtle fuel consumption
      state.fuelPct = Math.max(4, state.fuelPct - safeDt * 0.015 * (0.5 + effectiveThrottle));
    } else {
      // Proportional inline-6 compression engine braking
      if (speedAbs > STOP_EPS) {
        if (selector === 'R') {
          // Smooth gradual deceleration when releasing brake during Reverse
          driveForce =
            -Math.sign(state.speed) * Math.min(5400 * (mass / VEHICLE_MASS), (2100 + speedAbs * 520) * (mass / VEHICLE_MASS));
        } else {
          driveForce = -Math.sign(state.speed) * Math.min(980, speedAbs * 58 + Math.abs(ratio) * 95);
        }
      }
      // Two-pedal mode: ZERO unintended idle creep when neither pedal is pressed!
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

  if ((isParked && speedAbs < 0.8) || (autoHoldStop && speedAbs <= STOP_EPS)) {
    // Hard parking pawl lock or gentle auto-hold at complete standstill (zero slope rollback while idle in N)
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
  if ((isParked && speedAbs < 0.8) || (autoHoldStop && speedAbs <= STOP_EPS)) {
    state.speed = 0;
  } else {
    const netForce = driveForce + slopeForce + rollingForce + aeroDrag + brakeForce;
    const accel = netForce / mass;
    state.speed += accel * safeDt;
  }

  // Strictly prevent direction flip during braking, throttle-braking from Reverse, or parking
  if ((effectiveBrake > 0 || isParked) && Math.sign(prevSpeed) !== Math.sign(state.speed) && Math.abs(prevSpeed) < 3.5) {
    state.speed = 0;
  }
  // When coasting backward with pedals released, settle cleanly at 0 instead of overshooting forward
  if (selector === 'R' && effectiveThrottle === 0 && prevSpeed < 0 && state.speed > 0) {
    state.speed = 0;
  }

  // Smooth limited reverse speed & realistic top forward speed scaled by vehicle torque
  const maxFwd = THREE.MathUtils.clamp(30.0 * (0.9 + torqueScale * 0.14), 26.0, 44.0);
  state.speed = THREE.MathUtils.clamp(state.speed, -MAX_REVERSE_SPEED, maxFwd);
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
  if (state.s < 0.1) {
    state.s = 0.1;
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

  // Keep vehicle base synchronized directly to the 4-wheel road average height so fast descents
  // and concave slope bowls never lag behind or force wheelY against suspension clamp stops.
  // Sprung chassis inertia travels cleanly on `heave` and weight-transfer body angles.
  const prevY = state.y;
  state.y = avgY;
  const compliance = 1 / Math.max(0.65, suspStiff);
  const dyDelta = Math.abs(avgY - prevY) < 1.5 ? avgY - prevY : 0;
  state.heave = THREE.MathUtils.clamp(
    THREE.MathUtils.damp(state.heave - dyDelta * 0.42 * compliance, 0, 12.5, safeDt),
    -0.065,
    0.065,
  );

  // Weight transfer: squat on acceleration, dive on braking, body roll on high cornering
  const longAccel = (state.speed - prevSpeed) / Math.max(0.001, safeDt);
  const squatPitch = THREE.MathUtils.clamp(longAccel * 0.011 * compliance, -0.055, 0.055);
  const cornerRoll = THREE.MathUtils.clamp(-latAccel * 0.014 * compliance, -0.075, 0.075);

  const dynPitch = THREE.MathUtils.clamp(
    THREE.MathUtils.damp(state.pitch - state.roadPitch, squatPitch, 8.5, safeDt),
    -0.06,
    0.06,
  );
  const dynRoll = THREE.MathUtils.clamp(
    THREE.MathUtils.damp(state.roll - state.roadRoll, cornerRoll, 8.5, safeDt),
    -0.08,
    0.08,
  );
  state.roadPitch = roadPitch;
  state.roadRoll = roadRoll;
  state.pitch = roadPitch + dynPitch;
  state.roll = roadRoll + dynRoll;

  // Secondary spring sway on the roof rack travel luggage
  state.luggagePitch = THREE.MathUtils.damp(state.luggagePitch, -squatPitch * 1.4, 5.2, safeDt);
  state.luggageRoll = THREE.MathUtils.damp(state.luggageRoll, cornerRoll * 1.55, 5.2, safeDt);

  // Individual wheel vertical offsets: road-plane slope offset + clamped local ground warp/suspension travel
  const frontHalfDelta = (frontY - rearY) * 0.5;
  const rightHalfDelta = (rightY - leftY) * 0.5;
  const pFL = frontHalfDelta - rightHalfDelta;
  const pFR = frontHalfDelta + rightHalfDelta;
  const pRL = -frontHalfDelta - rightHalfDelta;
  const pRR = -frontHalfDelta + rightHalfDelta;
  state.wheelY[0] = pFL + THREE.MathUtils.clamp(gFL.y - (state.y + pFL), -0.14, 0.18);
  state.wheelY[1] = pFR + THREE.MathUtils.clamp(gFR.y - (state.y + pFR), -0.14, 0.18);
  state.wheelY[2] = pRL + THREE.MathUtils.clamp(gRL.y - (state.y + pRL), -0.14, 0.18);
  state.wheelY[3] = pRR + THREE.MathUtils.clamp(gRR.y - (state.y + pRR), -0.14, 0.18);

  // Wheel rotation synchronized with vehicle linear movement
  state.wheelSpin -= (state.speed / wheelR) * safeDt;

  return {
    braking: isBrakingLight || controls.handbrake,
    reversing,
    throttleAmount: effectiveThrottle,
    thudStrength,
    directionChanged,
  };
}
