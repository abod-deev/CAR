import * as THREE from 'three';
import { ROAD_LENGTH, roadWidthAt, sampleRoad } from './road';
import type { TextureLibrary } from './textures';
import { loadTrafficVehicleGlbTemplate } from './vehicleLoader';

export type TrafficModelId = 'fj60_1985' | 'lc2018_vxr' | 'lc300_2022';

export interface TrafficActor {
  mesh: THREE.Group;
  modelAttached: boolean;
  headlightMat: THREE.MeshStandardMaterial;
  s: number;
  dir: 1 | -1;          // 1 = North toward school (right lane), -1 = South toward station (left lane)
  laneOffset: number;
  speed: number;
  baseSpeed: number;
  modelId: TrafficModelId;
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
  dispose?: () => void;
}

const TRAFFIC_MODEL_SPECS: Record<TrafficModelId, { url: string; lengthM: number }> = {
  fj60_1985: { url: '/models/fj60_1985.glb', lengthM: 4.675 },
  lc2018_vxr: { url: '/models/lc2018_vxr.glb', lengthM: 4.95 },
  lc300_2022: { url: '/models/lc300_2022.glb', lengthM: 4.985 },
};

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

export function createStreetActors(tex: TextureLibrary, maxAnisotropy = 4): StreetActorsSystem {
  const group = new THREE.Group();
  const traffic: TrafficActor[] = [];
  const pedestrians: PedestrianActor[] = [];
  let disposed = false;

  // Reduced realistic traffic (5 well-spaced real 3D GLB vehicles — ZERO boxes/cubes, ZERO luggage!)
  const trafficPlan: { modelId: TrafficModelId; dir: 1 | -1; s: number; baseSpeed: number }[] = [
    { modelId: 'lc2018_vxr', dir: -1, s: 175, baseSpeed: 10.2 },
    { modelId: 'fj60_1985', dir: 1, s: 310, baseSpeed: 9.2 },
    { modelId: 'lc300_2022', dir: -1, s: 470, baseSpeed: 11.0 },
    { modelId: 'lc2018_vxr', dir: 1, s: 650, baseSpeed: 9.6 },
    { modelId: 'fj60_1985', dir: -1, s: 840, baseSpeed: 9.8 },
  ];
  const WINDOW_HALF = 620;

  trafficPlan.forEach((slot) => {
    const holder = new THREE.Group();
    holder.visible = false; // Stay hidden until real 3D GLB finishes loading (no placeholder boxes!)
    const headlightMat = new THREE.MeshStandardMaterial({
      color: 0xf6f1e4,
      emissive: 0xffe4a0,
      emissiveIntensity: 0,
      roughness: 0.25,
    });
    const tailMat = new THREE.MeshStandardMaterial({
      color: 0xaa1d1d,
      emissive: 0xee2010,
      emissiveIntensity: 0.25,
      roughness: 0.3,
    });

    // Subtle soft contact shadow under vehicle footprint
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.5, 5.4).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: tex.contactShadowMap, transparent: true, opacity: 0.52, depthWrite: false }),
    );
    shadow.position.y = 0.04;
    holder.add(shadow);

    // Subtle night headlight / taillight markers mounted after GLB bounds are measured
    holder.userData.headlightMat = headlightMat;
    holder.userData.tailMat = tailMat;

    group.add(holder);
    traffic.push({
      mesh: holder,
      modelAttached: false,
      headlightMat,
      s: slot.s,
      dir: slot.dir,
      laneOffset: slot.dir === 1 ? 2.1 : -2.1,
      speed: slot.baseSpeed,
      baseSpeed: slot.baseSpeed,
      modelId: slot.modelId,
    });
  });

  // Load each unique GLB template once and share geometry/material references across traffic clones
  const uniqueIds: TrafficModelId[] = ['fj60_1985', 'lc2018_vxr', 'lc300_2022'];
  uniqueIds.forEach((modelId) => {
    const spec = TRAFFIC_MODEL_SPECS[modelId];
    void loadTrafficVehicleGlbTemplate(spec.url, maxAnisotropy, spec.lengthM).then((tpl) => {
      if (disposed || !tpl) return;
      traffic.forEach((actor) => {
        if (actor.modelId !== modelId || actor.modelAttached) return;
        const clone = tpl.scene.clone(true);
        // Ensure zero travel luggage ever appears on traffic vehicles
        const rack = clone.getObjectByName('FJ60_RoofRackAndLuggage');
        if (rack) rack.visible = false;
        actor.mesh.add(clone);

        // Attach subtle night glow discs aligned to measured GLB nose & tail
        const hlMat = actor.mesh.userData.headlightMat as THREE.MeshStandardMaterial;
        const tlMat = actor.mesh.userData.tailMat as THREE.MeshStandardMaterial;
        const lampY = tpl.heightM * 0.45;
        const lampX = tpl.widthM * 0.34;
        [-lampX, lampX].forEach((lx) => {
          const hl = new THREE.Mesh(new THREE.CircleGeometry(0.11, 14), hlMat);
          hl.position.set(lx, lampY, -tpl.lengthM * 0.495);
          hl.rotation.y = Math.PI;
          actor.mesh.add(hl);
          const tl = new THREE.Mesh(new THREE.CircleGeometry(0.09, 12), tlMat);
          tl.position.set(lx, lampY + 0.08, tpl.lengthM * 0.495);
          actor.mesh.add(tl);
        });

        actor.modelAttached = true;
        actor.mesh.visible = true;
      });
    });
  });

  // Pedestrians authentically clustered at real settlements along the route
  const pedSpots = [
    // الراهِدة (حلويات بن أنعم والأسواق)
    58, 92, 128, 174, 225, 290, 360, 445, 535, 620,
    // مفرق الصلو
    2795, 2835, 2865, 2905, 2950, 3010,
    // قرى الصلو الوسطى
    5920, 5975, 8860, 8920,
    // تفرع الظهرين
    11610, 11665, 11725, 11790,
    // الوصول: مدرسة العلاء — الظهرين
    Math.max(100, ROAD_LENGTH - 220),
    Math.max(100, ROAD_LENGTH - 165),
    Math.max(100, ROAD_LENGTH - 115),
    Math.max(100, ROAD_LENGTH - 82),
  ];
  for (let i = 0; i < pedSpots.length; i++) {
    const ped = buildPedestrian(i);
    const side: 1 | -1 = i % 2 === 0 ? 1 : -1;
    const dir: 1 | -1 = i % 3 === 0 ? -1 : 1;
    const s = Math.min(ROAD_LENGTH - 65, pedSpots[i]);
    group.add(ped.mesh);
    pedestrians.push({
      ...ped,
      s,
      side,
      dir,
      walkSpeed: 1.0 + (i % 4) * 0.2,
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
      if (a.dir === 1 && dS < -2 && dS > -20 && latGap < 2.2) {
        targetSpeed = Math.max(0, Math.min(a.baseSpeed, playerSpeed * 0.9));
      } else if (honking && Math.abs(dS) < 22 && latGap < 2.8) {
        targetSpeed = a.baseSpeed * 0.5;
      }

      a.speed = THREE.MathUtils.lerp(a.speed, targetSpeed, 2.5 * dt);
      a.s += a.dir * a.speed * dt;

      // Keep the 5 traffic cars spaced smoothly around the player within +/- WINDOW_HALF
      if (a.s - playerS > WINDOW_HALF) {
        a.s = Math.max(60, playerS - WINDOW_HALF + ((i * 87) % 160));
      } else if (playerS - a.s > WINDOW_HALF) {
        a.s = Math.min(ROAD_LENGTH - 55, playerS + WINDOW_HALF - ((i * 93) % 160));
      }
      if (a.s > ROAD_LENGTH - 45) a.s = Math.max(65, playerS - WINDOW_HALF * 0.65);
      if (a.s < 55) a.s = Math.min(ROAD_LENGTH - 60, playerS + WINDOW_HALF * 0.65);

      // Adapt lane offset cleanly to narrow 6.8 m mountain hairpins vs wide 10.6 m highway
      const halfW = roadWidthAt(a.s) * 0.5;
      const targetLaneMag = Math.min(halfW - 1.4, 2.2);
      a.laneOffset = a.dir === 1 ? targetLaneMag : -targetLaneMag;

      const sample = sampleRoad(a.s);
      const bankOffset = Math.sin(sample.bank) * a.laneOffset;
      a.mesh.position.set(
        sample.point.x + sample.right.x * a.laneOffset,
        sample.point.y + bankOffset + 0.04,
        sample.point.z + sample.right.z * a.laneOffset,
      );
      const roadYaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
      a.mesh.rotation.order = 'YXZ';
      a.mesh.rotation.y = a.dir === 1 ? roadYaw : roadYaw + Math.PI;
      a.mesh.rotation.x = a.dir === 1 ? sample.pitch : -sample.pitch;
      a.mesh.rotation.z = a.dir === 1 ? sample.bank : -sample.bank;

      a.headlightMat.emissiveIntensity = nightFactor > 0.25 ? 2.4 : 0.0;

      // Soft proximity collision check with player's vehicle (only active once 3D model is visible)
      if (a.modelAttached && Math.abs(a.s - playerS) < 4.2 && Math.abs(a.laneOffset - playerLat) < 1.95) {
        collisionBounce = true;
      }
    }

    for (let i = 0; i < pedestrians.length; i++) {
      const p = pedestrians[i];
      const distPlayer = Math.abs(p.s - playerS);
      if (distPlayer > 360) {
        p.mesh.visible = false;
        continue;
      }
      p.mesh.visible = true;

      if (honking && distPlayer < 12) {
        p.extraOffset = THREE.MathUtils.damp(p.extraOffset, 0.75, 5, dt);
      } else {
        p.extraOffset = THREE.MathUtils.damp(p.extraOffset, 0, 2, dt);
      }

      p.s += p.dir * p.walkSpeed * dt;
      if (p.s > ROAD_LENGTH - 55) p.dir = -1;
      if (p.s < 52) p.dir = 1;

      p.stridePhase += p.walkSpeed * 4.8 * dt;
      const swing = Math.sin(p.stridePhase) * 0.42;
      p.leftLeg.rotation.x = swing;
      p.rightLeg.rotation.x = -swing;
      p.leftArm.rotation.x = -swing * 0.7;
      p.rightArm.rotation.x = swing * 0.7;

      const sample = sampleRoad(p.s);
      const halfW = roadWidthAt(p.s) * 0.5;
      const lat = p.side * (halfW + 0.85 + p.extraOffset);
      const bankEdgeY = Math.sin(sample.bank) * p.side * halfW;
      p.mesh.position.set(
        sample.point.x + sample.right.x * lat,
        sample.point.y + bankEdgeY + 0.14,
        sample.point.z + sample.right.z * lat,
      );
      const roadYaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
      p.mesh.rotation.y = p.dir === 1 ? roadYaw : roadYaw + Math.PI;
    }

    return { collisionBounce };
  };

  return {
    group,
    traffic,
    pedestrians,
    update,
    dispose: () => {
      disposed = true;
    },
  };
}
