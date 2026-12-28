import * as THREE from 'three';
import { getCorridorBounds, groundHeightAt, projectToRoad, sampleRoad } from './road';
import type { SimulationControls, TransmissionMode } from './types';

// Realistic 1985 Toyota Land Cruiser FJ60 (2F 4.2L Inline-6, 4-speed manual H42 gearbox)
const GEAR_RATIOS: Record<number, number> = {
  [-1]: -3.58, // Reverse
  0: 0,        // Neutral
  1: 3.555,
  2: 2.292,
  3: 1.410,
  4: 1.000,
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
  gear: number;         // -1, 0, 1..4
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

export function createInitialVehicleState(startS = 14): VehiclePhysicsState {
  const sample = sampleRoad(startS);
  const startOffset = 2.6; // Parked cleanly on the right side leaving fuel station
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
    gear: 1,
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
): PhysicsStepOutput {
  const safeDt = Math.min(0.05, dt);
  state.collisionFlash = Math.max(0, state.collisionFlash - safeDt * 2.8);
  state.bumpCooldown = Math.max(0, state.bumpCooldown - safeDt);

  const throttleInput = canDrive && controls.throttle ? 1 : 0;
  const brakeInput = canDrive && controls.brake ? 1 : 0;
  const steerInput = canDrive ? (controls.left ? 1 : 0) - (controls.right ? 1 : 0) : 0;

  // Steering resistance scales naturally with speed
  const speedAbs = Math.abs(state.speed);
  const maxSteer = THREE.MathUtils.lerp(0.56, 0.24, Math.min(1, speedAbs / 28));
  const steerRate = steerInput !== 0 ? 2.1 : 3.2;
  const targetSteer = steerInput * maxSteer;
  state.steerAngle = THREE.MathUtils.damp(state.steerAngle, targetSteer, steerRate * 2.0, safeDt);

  // Automatic transmission helper mode
  let reversing = state.gear === -1;
  let effectiveThrottle = throttleInput;
  let effectiveBrake = brakeInput;

  if (state.transmissionMode === 'auto' && state.engineOn && !state.stalled) {
    if (brakeInput > 0 && state.speed < 0.8 && throttleInput === 0) {
      state.gear = -1;
      reversing = true;
      effectiveThrottle = brakeInput;
      effectiveBrake = 0;
    } else if (throttleInput > 0 && state.gear === -1 && state.speed > -0.6) {
      state.gear = 1;
      reversing = false;
    } else if (state.gear >= 1 && throttleInput > 0) {
      const kmh = speedAbs * 3.6;
      if (state.gear === 1 && kmh > 20) state.gear = 2;
      else if (state.gear === 2 && kmh > 38) state.gear = 3;
      else if (state.gear === 3 && kmh > 62) state.gear = 4;
      else if (state.gear === 4 && kmh < 50) state.gear = 3;
      else if (state.gear === 3 && kmh < 30) state.gear = 2;
      else if (state.gear === 2 && kmh < 12) state.gear = 1;
    } else if (state.gear >= 2 && speedAbs < 2.2) {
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
  const isNeutral = state.gear === 0;
  const clutchOpen = controls.clutch || !state.engineOn || isNeutral;

  let driveForce = 0;
  if (state.engineOn && !state.stalled && !clutchOpen && ratio !== 0) {
    const wheelOmega = state.speed / WHEEL_RADIUS;
    const coupledRpm = Math.abs(wheelOmega * ratio * FINAL_DRIVE) * (60 / (Math.PI * 2));
    // Gentle automatic clutch slip at crawl speeds so launching feels smooth & realistic
    const launchSlip = Math.min(1, speedAbs / 3.2);
    const targetRpm = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(IDLE_RPM + effectiveThrottle * 1450, coupledRpm, launchSlip),
      IDLE_RPM,
      MAX_RPM,
    );
    state.rpm = THREE.MathUtils.damp(state.rpm, targetRpm, 9.0, safeDt);

    if (effectiveThrottle > 0) {
      const torque = engineTorqueNm(state.rpm);
      const eff = 0.84;
      driveForce = (torque * ratio * FINAL_DRIVE * eff * effectiveThrottle) / WHEEL_RADIUS;
      // Soft rev limiter near redline
      if (state.rpm > MAX_RPM - 150) {
        driveForce *= 0.25;
      }
      // Subtle fuel consumption
      state.fuelPct = Math.max(4, state.fuelPct - safeDt * 0.015 * (0.5 + effectiveThrottle));
    } else {
      // Classic inline-6 engine braking
      driveForce = -Math.sign(state.speed) * Math.min(1800, Math.abs(ratio) * 420) * (speedAbs > 0.6 ? 1 : 0);
    }
  } else if (state.engineOn && !state.stalled) {
    const freeRev = IDLE_RPM + effectiveThrottle * 3100;
    state.rpm = THREE.MathUtils.damp(state.rpm, freeRev, 6.5, safeDt);
  } else {
    state.rpm = THREE.MathUtils.damp(state.rpm, 0, 5.0, safeDt);
  }

  // Resistive forces: gravity on real Sana'a slope, rolling resistance, aerodynamic drag, brakes
  const slopeForce = -VEHICLE_MASS * GRAVITY * Math.sin(state.slopeAngle);
  const rollingCoeff = state.surface === 'dust' ? 0.028 : 0.017;
  const rollingForce = -Math.sign(state.speed) * rollingCoeff * VEHICLE_MASS * GRAVITY * Math.min(1, speedAbs / 0.8);
  const aeroDrag = -0.5 * 1.15 * 0.56 * 2.95 * state.speed * speedAbs; // High boxy SUV Cd*A!
  let brakeForce = 0;
  const brakePower = (effectiveBrake > 0 ? 11500 * effectiveBrake : 0) + (controls.handbrake ? 13500 : 0);
  if (brakePower > 0) {
    if (speedAbs > 0.15) {
      brakeForce = -Math.sign(state.speed) * brakePower;
    } else {
      state.speed = 0;
      driveForce *= 0.15;
    }
  }

  const netForce = driveForce + slopeForce + rollingForce + aeroDrag + brakeForce;
  const accel = netForce / VEHICLE_MASS;
  const prevSpeed = state.speed;
  state.speed += accel * safeDt;

  // Prevent coasting backwards past zero when braking
  if (effectiveBrake > 0 && Math.sign(prevSpeed) !== Math.sign(state.speed) && Math.abs(prevSpeed) < 2.2) {
    state.speed = 0;
  }

  // Top realistic speed for loaded 1985 Land Cruiser (~108 km/h forward, 26 km/h reverse)
  state.speed = THREE.MathUtils.clamp(state.speed, -7.2, 30.0);
  state.reachedSpeedMax = Math.max(state.reachedSpeedMax, Math.abs(state.speed) * 3.6);

  // Bicycle kinematics turning + dusty lateral grip slip
  const yawRate = (state.speed / WHEELBASE) * Math.tan(state.steerAngle);
  state.yaw += yawRate * safeDt;

  // Slight natural lateral slide on dusty corners
  const latAccel = state.speed * yawRate;
  const grip = state.surface === 'dust' ? 6.2 : 9.4;
  state.latVel = THREE.MathUtils.damp(state.latVel, latAccel * 0.032, grip, safeDt);

  state.x += (fwdX * state.speed + rightX * state.latVel) * safeDt;
  state.z += (fwdZ * state.speed + rightZ * state.latVel) * safeDt;

  // Road corridor collision boundary (curbs, shops, station perimeter)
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
  } else if (state.s > 1138) {
    state.s = 1138;
    state.speed = Math.min(0, state.speed);
  }

  // Sample 4 individual wheel ground contact heights for authentic suspension movement!
  const halfWb = WHEELBASE * 0.5;
  const gFL = groundHeightAt(state.x + fwdX * halfWb - rightX * TRACK_HALF, state.z + fwdZ * halfWb - rightZ * TRACK_HALF, state.s);
  const gFR = groundHeightAt(state.x + fwdX * halfWb + rightX * TRACK_HALF, state.z + fwdZ * halfWb + rightZ * TRACK_HALF, state.s);
  const gRL = groundHeightAt(state.x - fwdX * halfWb - rightX * TRACK_HALF, state.z - fwdZ * halfWb - rightZ * TRACK_HALF, state.s);
  const gRR = groundHeightAt(state.x - fwdX * halfWb + rightX * TRACK_HALF, state.z - fwdZ * halfWb + rightZ * TRACK_HALF, state.s);

  const avgY = (gFL.y + gFR.y + gRL.y + gRR.y) * 0.25;
  const frontY = (gFL.y + gFR.y) * 0.5;
  const rearY = (gRL.y + gRR.y) * 0.5;
  const leftY = (gFL.y + gRL.y) * 0.5;
  const rightY = (gFR.y + gRR.y) * 0.5;

  const roadPitch = Math.atan2(frontY - rearY, WHEELBASE);
  const roadRoll = Math.atan2(leftY - rightY, TRACK_HALF * 2);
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
  const squatPitch = THREE.MathUtils.clamp(longAccel * 0.011, -0.055, 0.055);
  const cornerRoll = THREE.MathUtils.clamp(-latAccel * 0.014, -0.075, 0.075);

  state.pitch = THREE.MathUtils.damp(state.pitch, roadPitch + squatPitch, 8.5, safeDt);
  state.roll = THREE.MathUtils.damp(state.roll, roadRoll + cornerRoll, 8.5, safeDt);

  // Secondary spring sway on the roof rack travel luggage!
  state.luggagePitch = THREE.MathUtils.damp(state.luggagePitch, -squatPitch * 1.4, 5.2, safeDt);
  state.luggageRoll = THREE.MathUtils.damp(state.luggageRoll, cornerRoll * 1.55, 5.2, safeDt);

  // Individual wheel vertical offsets relative to chassis center height
  state.wheelY[0] = THREE.MathUtils.clamp(gFL.y - state.y, -0.14, 0.18);
  state.wheelY[1] = THREE.MathUtils.clamp(gFR.y - state.y, -0.14, 0.18);
  state.wheelY[2] = THREE.MathUtils.clamp(gRL.y - state.y, -0.14, 0.18);
  state.wheelY[3] = THREE.MathUtils.clamp(gRR.y - state.y, -0.14, 0.18);

  // Wheel rotation synchronized with vehicle linear movement
  state.wheelSpin -= (state.speed / WHEEL_RADIUS) * safeDt;

  return {
    braking: effectiveBrake > 0 || controls.handbrake,
    reversing,
    throttleAmount: effectiveThrottle,
    thudStrength,
  };
}
