import * as THREE from 'three';
import { HALF_ROAD, ROAD_LENGTH, sampleRoad } from './road';
import type { TextureLibrary } from './textures';

export interface TrafficActor {
  mesh: THREE.Group;
  wheels: THREE.Mesh[];
  headlightMat: THREE.MeshStandardMaterial;
  s: number;
  dir: 1 | -1;          // 1 = North toward school (right lane), -1 = South toward station (left lane)
  laneOffset: number;
  speed: number;
  baseSpeed: number;
  kind: 'taxi' | 'minibus' | 'pickup' | 'motorcycle';
}

export interface PedestrianActor {
  mesh: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
  s: number;
  side: 1 | -1;
  dir: 1 | -1;
  walkSpeed: number;
  stridePhase: number;
  extraOffset: number;
}

export interface StreetActorsSystem {
  group: THREE.Group;
  traffic: TrafficActor[];
  pedestrians: PedestrianActor[];
  update: (dt: number, playerS: number, playerLat: number, playerSpeed: number, honking: boolean, nightFactor: number) => {
    collisionBounce: boolean;
  };
}

function buildTrafficVehicle(
  kind: TrafficActor['kind'],
  tex: TextureLibrary,
  idx: number,
): { mesh: THREE.Group; wheels: THREE.Mesh[]; headlightMat: THREE.MeshStandardMaterial } {
  const g = new THREE.Group();
  const wheels: THREE.Mesh[] = [];
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e1d1b, roughness: 0.9 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xc8c3b8, roughness: 0.38, metalness: 0.65 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x2a3942, roughness: 0.2, metalness: 0.3 });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xf4eee0,
    emissive: 0xffe4a0,
    emissiveIntensity: 0,
  });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0xaa1d1d, emissive: 0xee2010, emissiveIntensity: 0.2 });

  const makeWheel = (x: number, y: number, z: number, r = 0.34, w = 0.22) => {
    const geo = new THREE.CylinderGeometry(r, r, w, 12);
    geo.rotateZ(Math.PI / 2);
    const m = new THREE.Mesh(geo, darkMat);
    m.position.set(x, y, z);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.55, r * 0.55, w + 0.02, 8).rotateZ(Math.PI / 2), rimMat);
    m.add(hub);
    g.add(m);
    wheels.push(m);
  };

  if (kind === 'taxi') {
    // Classic Sana'a white & yellow taxi sedan
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf0ece2, roughness: 0.48, metalness: 0.14 });
    const yellowMat = new THREE.MeshStandardMaterial({ color: 0xe3a829, roughness: 0.48, metalness: 0.12 });
    const lower = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.54, 4.25), bodyMat);
    lower.position.y = 0.62;
    lower.castShadow = true;
    g.add(lower);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.22, 4.22), yellowMat);
    stripe.position.y = 0.56;
    g.add(stripe);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.52, 2.05), bodyMat);
    cab.position.set(0, 1.12, 0.15);
    g.add(cab);
    const win = new THREE.Mesh(new THREE.BoxGeometry(1.54, 0.36, 1.82), glassMat);
    win.position.set(0, 1.14, 0.15);
    g.add(win);
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.18), yellowMat);
    sign.position.set(0, 1.46, 0.1);
    g.add(sign);
    [[-0.82, -1.32], [0.82, -1.32], [-0.82, 1.32], [0.82, 1.32]].forEach(([x, z]) => makeWheel(x, 0.34, z, 0.34));
    [-0.58, 0.58].forEach((hx) => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.16, 0.05), headlightMat);
      hl.position.set(hx, 0.68, -2.14);
      g.add(hl);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, 0.05), tailMat);
      tl.position.set(hx, 0.68, 2.14);
      g.add(tl);
    });
  } else if (kind === 'minibus') {
    // Classic Yemeni white minibus (دباب / باص صغير) with colored side band
    const vanColors = [0x1c5c43, 0x9b3a2e, 0x264b73];
    const vanMat = new THREE.MeshStandardMaterial({ color: 0xf2eee6, roughness: 0.55 });
    const bandMat = new THREE.MeshStandardMaterial({ color: vanColors[idx % vanColors.length], roughness: 0.5 });
    const hull = new THREE.Mesh(new THREE.BoxGeometry(1.78, 1.45, 4.35), vanMat);
    hull.position.y = 1.08;
    hull.castShadow = true;
    g.add(hull);
    const band = new THREE.Mesh(new THREE.BoxGeometry(1.80, 0.24, 4.37), bandMat);
    band.position.y = 0.86;
    g.add(band);
    const win = new THREE.Mesh(new THREE.BoxGeometry(1.81, 0.48, 3.85), glassMat);
    win.position.set(0, 1.42, 0.0);
    g.add(win);
    const rack = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.12, 2.8), darkMat);
    rack.position.set(0, 1.88, 0.35);
    g.add(rack);
    [[-0.84, -1.35], [0.84, -1.35], [-0.84, 1.35], [0.84, 1.35]].forEach(([x, z]) => makeWheel(x, 0.35, z, 0.35));
    [-0.62, 0.62].forEach((hx) => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.18, 0.05), headlightMat);
      hl.position.set(hx, 0.66, -2.18);
      g.add(hl);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.26, 0.05), tailMat);
      tl.position.set(hx, 0.72, 2.18);
      g.add(tl);
    });
  } else if (kind === 'pickup') {
    // Classic Hilux-style Yemeni pickup carrying cargo
    const pColors = [0xd9d2c5, 0x8f432b, 0x3b586e];
    const bodyMat = new THREE.MeshStandardMaterial({ color: pColors[idx % pColors.length], roughness: 0.55 });
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.76, 1.15, 1.95), bodyMat);
    cab.position.set(0, 0.98, -0.78);
    cab.castShadow = true;
    g.add(cab);
    const cabWin = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.44, 1.55), glassMat);
    cabWin.position.set(0, 1.30, -0.78);
    g.add(cabWin);
    const bed = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.56, 2.25), bodyMat);
    bed.position.set(0, 0.72, 1.32);
    bed.castShadow = true;
    g.add(bed);
    // Cargo crate inside bed
    const cargo = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.62, 1.35),
      new THREE.MeshStandardMaterial({ color: 0xa67f4d, roughness: 0.92 }),
    );
    cargo.position.set(0, 1.15, 1.28);
    g.add(cargo);
    [[-0.84, -1.36], [0.84, -1.36], [-0.84, 1.44], [0.84, 1.44]].forEach(([x, z]) => makeWheel(x, 0.37, z, 0.37));
    [-0.60, 0.60].forEach((hx) => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, 0.05), headlightMat);
      hl.position.set(hx, 0.78, -1.77);
      g.add(hl);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.24, 0.05), tailMat);
      tl.position.set(hx, 0.78, 2.46);
      g.add(tl);
    });
  } else {
    // Yemeni street motorcycle + rider
    const bikeMat = new THREE.MeshStandardMaterial({ color: idx % 2 === 0 ? 0x8f2424 : 0x222220, roughness: 0.5 });
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.44, 1.65), bikeMat);
    frame.position.y = 0.64;
    g.add(frame);
    const riderBody = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.68, 0.34),
      new THREE.MeshStandardMaterial({ color: 0x3b444b, roughness: 0.88 }),
    );
    riderBody.position.set(0, 1.22, 0.12);
    g.add(riderBody);
    const riderHead = new THREE.Mesh(
      new THREE.SphereGeometry(0.15, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xd9b38c, roughness: 0.75 }),
    );
    riderHead.position.set(0, 1.68, 0.08);
    g.add(riderHead);
    makeWheel(0, 0.31, -0.68, 0.31, 0.12);
    makeWheel(0, 0.31, 0.68, 0.31, 0.12);
    const hl = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), headlightMat);
    hl.position.set(0, 0.92, -0.86);
    g.add(hl);
  }

  // Soft contact shadow below traffic actor
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(kind === 'motorcycle' ? 1.1 : 2.3, kind === 'motorcycle' ? 2.4 : 4.8).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: tex.contactShadowMap, transparent: true, opacity: 0.5, depthWrite: false }),
  );
  shadow.position.y = 0.04;
  g.add(shadow);

  return { mesh: g, wheels, headlightMat };
}

function buildPedestrian(idx: number): {
  mesh: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
} {
  const g = new THREE.Group();
  const robeColors = [0xf2ece0, 0xd8cdb8, 0x394b5e, 0x6b5848, 0x455943];
  const scarfColors = [0xb91c1c, 0xf4eee0, 0x1e293b, 0xc7954a];
  const robeMat = new THREE.MeshStandardMaterial({ color: robeColors[idx % robeColors.length], roughness: 0.9 });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xb98b63, roughness: 0.78 });
  const scarfMat = new THREE.MeshStandardMaterial({ color: scarfColors[idx % scarfColors.length], roughness: 0.9 });

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.72, 0.24), robeMat);
  torso.position.y = 1.15;
  torso.castShadow = true;
  g.add(torso);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), skinMat);
  head.position.y = 1.66;
  g.add(head);

  // Authentic Yemeni headwrap / shemagh / cap
  const headwrap = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.16, 0.12, 10), scarfMat);
  headwrap.position.y = 1.72;
  g.add(headwrap);

  const legGeo = new THREE.BoxGeometry(0.16, 0.78, 0.16);
  legGeo.translate(0, -0.39, 0);
  const leftLeg = new THREE.Mesh(legGeo, robeMat);
  leftLeg.position.set(-0.11, 0.78, 0);
  g.add(leftLeg);
  const rightLeg = new THREE.Mesh(legGeo, robeMat);
  rightLeg.position.set(0.11, 0.78, 0);
  g.add(rightLeg);

  const armGeo = new THREE.BoxGeometry(0.11, 0.56, 0.12);
  armGeo.translate(0, -0.26, 0);
  const leftArm = new THREE.Mesh(armGeo, robeMat);
  leftArm.position.set(-0.27, 1.44, 0);
  g.add(leftArm);
  const rightArm = new THREE.Mesh(armGeo, robeMat);
  rightArm.position.set(0.27, 1.44, 0);
  g.add(rightArm);

  return { mesh: g, leftLeg, rightLeg, leftArm, rightArm };
}

export function createStreetActors(tex: TextureLibrary): StreetActorsSystem {
  const group = new THREE.Group();
  const traffic: TrafficActor[] = [];
  const pedestrians: PedestrianActor[] = [];

  const kinds: TrafficActor['kind'][] = ['taxi', 'minibus', 'pickup', 'taxi', 'motorcycle', 'pickup', 'minibus', 'taxi', 'motorcycle', 'taxi', 'pickup', 'minibus', 'taxi', 'pickup'];
  kinds.forEach((kind, i) => {
    const built = buildTrafficVehicle(kind, tex, i);
    const dir: 1 | -1 = i % 2 === 0 ? -1 : 1; // Rich oncoming flow + same-direction cars
    const laneOffset = dir === 1 ? (kind === 'motorcycle' ? 3.8 : 2.55) : (kind === 'motorcycle' ? -3.8 : -2.65);
    const s = 68 + i * 74;
    const baseSpeed = kind === 'motorcycle' ? 11.5 : kind === 'minibus' ? 8.2 : 9.4 + (i % 3) * 1.4;
    group.add(built.mesh);
    traffic.push({
      ...built,
      s,
      dir,
      laneOffset,
      speed: baseSpeed,
      baseSpeed,
      kind,
    });
  });

  // Pedestrians walking along both sidewalks naturally
  for (let i = 0; i < 24; i++) {
    const ped = buildPedestrian(i);
    const side: 1 | -1 = i % 2 === 0 ? 1 : -1;
    const dir: 1 | -1 = i % 3 === 0 ? -1 : 1;
    const s = 58 + i * 42;
    group.add(ped.mesh);
    pedestrians.push({
      ...ped,
      s,
      side,
      dir,
      walkSpeed: 1.05 + (i % 4) * 0.22,
      stridePhase: i * 0.9,
      extraOffset: 0,
    });
  }

  const update: StreetActorsSystem['update'] = (dt, playerS, playerLat, playerSpeed, honking, nightFactor) => {
    let collisionBounce = false;

    for (let i = 0; i < traffic.length; i++) {
      const a = traffic[i];
      const dS = a.s - playerS;
      const latGap = Math.abs(a.laneOffset - playerLat);

      // Polite Yemeni traffic yielding if close behind player in same lane
      let targetSpeed = a.baseSpeed;
      if (a.dir === 1 && dS < -2 && dS > -18 && latGap < 2.2) {
        targetSpeed = Math.max(0, Math.min(a.baseSpeed, playerSpeed * 0.9));
      } else if (honking && Math.abs(dS) < 20 && latGap < 2.8) {
        targetSpeed = a.kind === 'motorcycle' ? a.baseSpeed * 1.2 : a.baseSpeed * 0.5;
      }

      a.speed = THREE.MathUtils.lerp(a.speed, targetSpeed, 2.5 * dt);
      a.s += a.dir * a.speed * dt;
      if (a.s > ROAD_LENGTH - 35) a.s = 65;
      if (a.s < 55) a.s = ROAD_LENGTH - 40;

      const sample = sampleRoad(a.s);
      a.mesh.position.set(
        sample.point.x + sample.right.x * a.laneOffset,
        sample.point.y + 0.04,
        sample.point.z + sample.right.z * a.laneOffset,
      );
      const roadYaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
      a.mesh.rotation.y = a.dir === 1 ? roadYaw : roadYaw + Math.PI;
      a.mesh.rotation.x = a.dir === 1 ? sample.pitch : -sample.pitch;

      const spinDelta = (a.speed / 0.35) * dt;
      for (let w = 0; w < a.wheels.length; w++) {
        a.wheels[w].rotation.x -= spinDelta;
      }

      a.headlightMat.emissiveIntensity = nightFactor > 0.25 ? 2.2 : 0.0;

      // Soft proximity collision check with player's Land Cruiser
      const minLat = a.kind === 'motorcycle' ? 1.45 : 1.95;
      if (Math.abs(a.s - playerS) < 3.6 && Math.abs(a.laneOffset - playerLat) < minLat) {
        collisionBounce = true;
      }
    }

    for (let i = 0; i < pedestrians.length; i++) {
      const p = pedestrians[i];
      const nearPlayer = Math.abs(p.s - playerS) < 12;
      if (honking && nearPlayer) {
        p.extraOffset = THREE.MathUtils.damp(p.extraOffset, 0.75, 5, dt);
      } else {
        p.extraOffset = THREE.MathUtils.damp(p.extraOffset, 0, 2, dt);
      }

      p.s += p.dir * p.walkSpeed * dt;
      if (p.s > ROAD_LENGTH - 55) p.s = 68;
      if (p.s < 60) p.s = ROAD_LENGTH - 60;

      p.stridePhase += p.walkSpeed * 4.8 * dt;
      const swing = Math.sin(p.stridePhase) * 0.42;
      p.leftLeg.rotation.x = swing;
      p.rightLeg.rotation.x = -swing;
      p.leftArm.rotation.x = -swing * 0.7;
      p.rightArm.rotation.x = swing * 0.7;

      const sample = sampleRoad(p.s);
      const lat = p.side * (HALF_ROAD + 1.25 + p.extraOffset);
      p.mesh.position.set(
        sample.point.x + sample.right.x * lat,
        sample.point.y + 0.14,
        sample.point.z + sample.right.z * lat,
      );
      const roadYaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
      p.mesh.rotation.y = p.dir === 1 ? roadYaw : roadYaw + Math.PI;
    }

    return { collisionBounce };
  };

  return { group, traffic, pedestrians, update };
}
