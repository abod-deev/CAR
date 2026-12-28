import * as THREE from 'three';
import type { HeadlightMode, IndicatorMode } from './types';
import type { TextureLibrary } from './textures';

export interface WheelRig {
  pivot: THREE.Group; // moves up/down with suspension, steers on front
  spin: THREE.Group;  // spins around local X
  restY: number;
  baseX: number;
  baseZ: number;
  isFront: boolean;
}

export interface LandCruiserRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;      // sprung chassis (heave, pitch, roll)
  luggageGroup: THREE.Group;   // secondary subtle sway over bumps
  steeringWheel: THREE.Group;
  gearShifter: THREE.Group;
  speedNeedle: THREE.Object3D;
  rpmNeedle: THREE.Object3D;
  wheels: WheelRig[];          // FL, FR, RL, RR
  exhaustTipLocal: THREE.Vector3;
  contactShadow: THREE.Mesh;
  updateLights: (opts: {
    headlights: HeadlightMode;
    braking: boolean;
    reversing: boolean;
    indicator: IndicatorMode;
    blinkOn: boolean;
    nightFactor: number;
  }) => void;
  updateGauges: (speedKmh: number, rpm: number, steerRad: number, gear: number) => void;
}

function makeCanvasGauge(isSpeed: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#181614';
  ctx.beginPath();
  ctx.arc(128, 128, 124, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#6c6257';
  ctx.lineWidth = 6;
  ctx.stroke();

  const maxVal = isSpeed ? 160 : 6;
  const steps = isSpeed ? 8 : 6;
  const startA = Math.PI * 0.75;
  const endA = Math.PI * 2.25;

  for (let i = 0; i <= steps * 2; i++) {
    const t = i / (steps * 2);
    const a = startA + t * (endA - startA);
    const major = i % 2 === 0;
    const rOut = 108;
    const rIn = major ? 86 : 96;
    ctx.strokeStyle = !isSpeed && t > 0.75 ? '#ef4444' : '#ece4d4';
    ctx.lineWidth = major ? 4 : 2;
    ctx.beginPath();
    ctx.moveTo(128 + Math.cos(a) * rIn, 128 + Math.sin(a) * rIn);
    ctx.lineTo(128 + Math.cos(a) * rOut, 128 + Math.sin(a) * rOut);
    ctx.stroke();

    if (major) {
      const val = Math.round((t * maxVal));
      ctx.fillStyle = !isSpeed && t > 0.75 ? '#f87171' : '#f5efe6';
      ctx.font = 'bold 20px IBM Plex Mono, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(val), 128 + Math.cos(a) * 68, 128 + Math.sin(a) * 68);
    }
  }

  ctx.fillStyle = '#c8a97e';
  ctx.font = 'bold 16px IBM Plex Mono, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(isSpeed ? 'KM/H' : 'x1000 RPM', 128, 182);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildLandCruiser1985(tex: TextureLibrary, isSoftwareGl: boolean): LandCruiserRig {
  const root = new THREE.Group();
  root.name = 'LandCruiser1985';

  // Classic 1985 Toyota Land Cruiser FJ60 palette: warm dusty desert beige / cream with classic subtle tan decal
  const bodyPaintMat = new THREE.MeshPhysicalMaterial({
    color: 0xd4c39e, // classic used 1985 beige
    roughness: 0.42,
    metalness: 0.14,
    clearcoat: isSoftwareGl ? 0.25 : 0.65,
    clearcoatRoughness: 0.28,
  });
  const lowerTrimMat = new THREE.MeshStandardMaterial({
    color: 0x7b5637, // classic two-tone warm brown stripe
    roughness: 0.52,
    metalness: 0.1,
  });
  const stripeAccentMat = new THREE.MeshStandardMaterial({
    color: 0xc26e2d, // vintage 80s Toyota amber-orange pinstripe
    roughness: 0.45,
    metalness: 0.12,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xdcdad5,
    roughness: 0.22,
    metalness: 0.92,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x2a2826,
    roughness: 0.62,
    metalness: 0.55,
  });
  const rubberMat = new THREE.MeshStandardMaterial({
    color: 0x1d1c1a,
    roughness: 0.92,
    metalness: 0.04,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x99b3be,
    transparent: true,
    opacity: 0.26,
    roughness: 0.08,
    metalness: 0.05,
    depthWrite: false,
  });
  const interiorBrownMat = new THREE.MeshStandardMaterial({
    color: 0x4b382a,
    roughness: 0.85,
    metalness: 0.02,
  });
  const seatClothMat = new THREE.MeshStandardMaterial({
    color: 0x6b523d,
    roughness: 0.92,
    metalness: 0.0,
  });
  const dashMat = new THREE.MeshStandardMaterial({
    color: 0x2b241f,
    roughness: 0.78,
    metalness: 0.06,
  });

  // Emissive lamp materials
  const headlightLensMat = new THREE.MeshStandardMaterial({
    color: 0xf4eee0,
    emissive: 0xffe4aa,
    emissiveIntensity: 0.0,
    roughness: 0.15,
    metalness: 0.2,
  });
  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0x7a1212,
    emissive: 0xff2412,
    emissiveIntensity: 0.05,
    roughness: 0.28,
  });
  const reverseLightMat = new THREE.MeshStandardMaterial({
    color: 0xd9d4cb,
    emissive: 0xfff5e0,
    emissiveIntensity: 0.0,
    roughness: 0.25,
  });
  const leftIndMat = new THREE.MeshStandardMaterial({
    color: 0xb86614,
    emissive: 0xff9a1a,
    emissiveIntensity: 0.0,
    roughness: 0.3,
  });
  const rightIndMat = new THREE.MeshStandardMaterial({
    color: 0xb86614,
    emissive: 0xff9a1a,
    emissiveIntensity: 0.0,
    roughness: 0.3,
  });

  const gaugeBackMat = new THREE.MeshStandardMaterial({
    map: makeCanvasGauge(true),
    emissive: 0xd99b43,
    emissiveIntensity: 0.12,
    roughness: 0.4,
  });
  const rpmBackMat = new THREE.MeshStandardMaterial({
    map: makeCanvasGauge(false),
    emissive: 0xd99b43,
    emissiveIntensity: 0.12,
    roughness: 0.4,
  });

  // Sprung body chassis group (vehicle faces -Z locally)
  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = 0.0;
  root.add(bodyGroup);

  // Underbody chassis frame rails & differentials
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.18, 4.35), steelMat);
  chassis.position.set(0, 0.56, 0);
  chassis.castShadow = true;
  bodyGroup.add(chassis);

  // Solid front & rear axle tubes (classic FJ60 hallmark)
  [-1.36, 1.38].forEach((az) => {
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.54, 10), steelMat);
    axle.rotation.z = Math.PI / 2;
    axle.position.set(0, 0.42, az);
    bodyGroup.add(axle);
    const diff = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), steelMat);
    diff.position.set(0.16, 0.42, az);
    bodyGroup.add(diff);
  });

  // Rear mounted spare tire under trunk floor
  const spare = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.22, 16), rubberMat);
  spare.position.set(0, 0.48, 1.88);
  bodyGroup.add(spare);

  // Lower body shell (split around wheel openings slightly elevated for realism)
  const mainTub = new THREE.Mesh(new THREE.BoxGeometry(1.80, 0.62, 4.54), bodyPaintMat);
  mainTub.position.set(0, 0.96, 0.0);
  mainTub.castShadow = true;
  mainTub.receiveShadow = true;
  bodyGroup.add(mainTub);

  // Engine hood slight bevel + center FJ60 power ridge
  const hood = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.11, 1.48), bodyPaintMat);
  hood.position.set(0, 1.29, -1.52);
  hood.rotation.x = 0.025;
  hood.castShadow = true;
  hood.receiveShadow = true;
  bodyGroup.add(hood);

  const hoodRidge = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.04, 1.24), bodyPaintMat);
  hoodRidge.position.set(0, 1.35, -1.50);
  hoodRidge.rotation.x = 0.025;
  bodyGroup.add(hoodRidge);

  // Classic two-tone side stripes running along both flanks
  [-0.905, 0.905].forEach((sx) => {
    const brownBand = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.19, 4.52), lowerTrimMat);
    brownBand.position.set(sx, 0.86, 0);
    bodyGroup.add(brownBand);
    const orangePin = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.04, 4.50), stripeAccentMat);
    orangePin.position.set(sx, 0.98, 0);
    bodyGroup.add(orangePin);
    // Chrome lower rocker trim
    const rocker = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.035, 1.72), chromeMat);
    rocker.position.set(sx, 0.66, 0.0);
    bodyGroup.add(rocker);
  });

  // Wheel arch fender flares
  const flarePositions: [number, number][] = [
    [-0.88, -1.36],
    [0.88, -1.36],
    [-0.88, 1.38],
    [0.88, 1.38],
  ];
  flarePositions.forEach(([fx, fz]) => {
    const arch = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.065, 8, 16, Math.PI), steelMat);
    arch.rotation.y = Math.PI / 2;
    arch.position.set(fx, 0.56, fz);
    bodyGroup.add(arch);
    // Mud flap behind each wheel
    const flap = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.02), rubberMat);
    flap.position.set(fx > 0 ? fx - 0.1 : fx + 0.1, 0.44, fz + 0.47);
    bodyGroup.add(flap);
  });

  // Cabin pillars & roof (hollow cabin so interior & first-person view feel authentic!)
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.70, 0.09, 2.98), bodyPaintMat);
  roof.position.set(0, 1.92, 0.72);
  roof.castShadow = true;
  roof.receiveShadow = true;
  bodyGroup.add(roof);

  // Roof inner headliner (so first-person view sees clean beige headliner)
  const headliner = new THREE.Mesh(new THREE.BoxGeometry(1.60, 0.03, 2.86), new THREE.MeshStandardMaterial({ color: 0xc2b29a, roughness: 0.95 }));
  headliner.position.set(0, 1.86, 0.72);
  bodyGroup.add(headliner);

  // Chrome drip rails along roof edges
  [-0.86, 0.86].forEach((rx) => {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.035, 3.0), chromeMat);
    rail.position.set(rx, 1.90, 0.72);
    bodyGroup.add(rail);
  });

  // Front A-pillars (sloped classic FJ60 angle)
  [-0.80, 0.80].forEach((px) => {
    const aPillar = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.74, 0.085), bodyPaintMat);
    aPillar.position.set(px, 1.57, -0.66);
    aPillar.rotation.x = -0.34;
    aPillar.castShadow = true;
    bodyGroup.add(aPillar);

    // B-pillars
    const bPillar = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.66, 0.11), bodyPaintMat);
    bPillar.position.set(px, 1.58, 0.34);
    bodyGroup.add(bPillar);

    // C-pillars
    const cPillar = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.66, 0.14), bodyPaintMat);
    cPillar.position.set(px, 1.58, 1.24);
    bodyGroup.add(cPillar);

    // Thick rear D-pillars
    const dPillar = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.66, 0.18), bodyPaintMat);
    dPillar.position.set(px, 1.58, 2.13);
    dPillar.rotation.x = 0.08;
    dPillar.castShadow = true;
    bodyGroup.add(dPillar);

    // Door chrome mirrors
    const mirrorArm = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.03, 0.03), chromeMat);
    mirrorArm.position.set(px + (px > 0 ? 0.1 : -0.1), 1.38, -0.46);
    bodyGroup.add(mirrorArm);
    const mirrorHead = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.18, 0.13), chromeMat);
    mirrorHead.position.set(px + (px > 0 ? 0.21 : -0.21), 1.41, -0.46);
    bodyGroup.add(mirrorHead);

    // Door handles (front + rear)
    [-0.08, 0.88].forEach((hz) => {
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.04, 0.14), chromeMat);
      handle.position.set(px + (px > 0 ? 0.11 : -0.11), 1.15, hz);
      bodyGroup.add(handle);
    });
  });

  // Side glass & rear tailgate glass
  const windshield = new THREE.Mesh(new THREE.PlaneGeometry(1.52, 0.68), glassMat);
  windshield.position.set(0, 1.58, -0.66);
  windshield.rotation.x = -0.34;
  windshield.renderOrder = 3;
  bodyGroup.add(windshield);

  // Windshield wipers resting near bottom edge
  [-0.36, 0.28].forEach((wx) => {
    const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.018, 0.02), rubberMat);
    wiper.position.set(wx, 1.33, -0.78);
    wiper.rotation.z = -0.12;
    bodyGroup.add(wiper);
  });

  [-0.82, 0.82].forEach((gx) => {
    const sideWin = new THREE.Mesh(new THREE.PlaneGeometry(2.65, 0.56), glassMat);
    sideWin.position.set(gx, 1.58, 0.80);
    sideWin.rotation.y = gx > 0 ? Math.PI / 2 : -Math.PI / 2;
    sideWin.renderOrder = 3;
    bodyGroup.add(sideWin);
  });

  const rearGlass = new THREE.Mesh(new THREE.PlaneGeometry(1.48, 0.56), glassMat);
  rearGlass.position.set(0, 1.58, 2.18);
  rearGlass.rotation.x = 0.08;
  rearGlass.renderOrder = 3;
  bodyGroup.add(rearGlass);

  // Front fascia: slatted chrome grille + TOYOTA badge + round classic headlights
  const grilleRecess = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.34, 0.08), steelMat);
  grilleRecess.position.set(0, 1.04, -2.26);
  bodyGroup.add(grilleRecess);

  const grilleFrame = new THREE.Mesh(new THREE.BoxGeometry(1.70, 0.36, 0.04), chromeMat);
  grilleFrame.position.set(0, 1.04, -2.28);
  bodyGroup.add(grilleFrame);
  const grilleInner = new THREE.Mesh(new THREE.BoxGeometry(1.60, 0.28, 0.05), steelMat);
  grilleInner.position.set(0, 1.04, -2.285);
  bodyGroup.add(grilleInner);
  for (let i = -2; i <= 2; i++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.022, 0.04), chromeMat);
    slat.position.set(0, 1.04 + i * 0.05, -2.30);
    bodyGroup.add(slat);
  }
  // Classic TOYOTA front emblem plate
  const emblemTex = tex.createSignTexture('TOYOTA', '', '#1d1b19', '#f2efe8', '#999288', 256, 64);
  const emblem = new THREE.Mesh(
    new THREE.PlaneGeometry(0.42, 0.10),
    new THREE.MeshStandardMaterial({ map: emblemTex, roughness: 0.3, metalness: 0.6 }),
  );
  emblem.position.set(0, 1.04, -2.325);
  emblem.rotation.y = Math.PI;
  bodyGroup.add(emblem);

  // Twin classic round halogen headlights (iconic 1985 FJ60 round lamps!)
  [-0.62, 0.62].forEach((hx, idx) => {
    const bezel = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.125, 0.06, 20), chromeMat);
    bezel.rotation.x = Math.PI / 2;
    bezel.position.set(hx, 1.05, -2.30);
    bodyGroup.add(bezel);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.106, 20), headlightLensMat);
    lens.position.set(hx, 1.05, -2.332);
    lens.rotation.y = Math.PI;
    bodyGroup.add(lens);

    // Corner amber turn indicators
    const indMat = idx === 0 ? leftIndMat : rightIndMat;
    const corner = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.16, 0.14), indMat);
    corner.position.set(hx + (hx > 0 ? 0.23 : -0.23), 1.04, -2.24);
    bodyGroup.add(corner);
  });

  // Heavy chrome/steel front & rear bumpers with black rubber end caps
  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.17, 0.18), chromeMat);
  frontBumper.position.set(0, 0.69, -2.36);
  frontBumper.castShadow = true;
  bodyGroup.add(frontBumper);
  [-0.90, 0.90].forEach((bx) => {
    const endCap = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.18, 0.26), rubberMat);
    endCap.position.set(bx, 0.69, -2.32);
    bodyGroup.add(endCap);
  });

  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.16, 0.16), chromeMat);
  rearBumper.position.set(0, 0.69, 2.34);
  rearBumper.castShadow = true;
  bodyGroup.add(rearBumper);

  // Authentic Yemen / Sana'a license plates
  const plateTex = tex.createPlateTexture('1/48215');
  const plateMat = new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.45, metalness: 0.18 });
  const frontPlate = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.02), plateMat);
  frontPlate.position.set(0, 0.69, -2.455);
  bodyGroup.add(frontPlate);
  const rearPlate = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.02), plateMat);
  rearPlate.position.set(0, 1.06, 2.285);
  bodyGroup.add(rearPlate);

  // Rear taillight clusters (brake + amber indicator + reverse light)
  [-0.81, 0.81].forEach((tx, idx) => {
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.34, 0.07), rubberMat);
    housing.position.set(tx, 1.05, 2.27);
    bodyGroup.add(housing);
    const brake = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.12, 0.025), brakeLightMat);
    brake.position.set(tx, 1.13, 2.30);
    bodyGroup.add(brake);
    const ind = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.09, 0.025), idx === 0 ? leftIndMat : rightIndMat);
    ind.position.set(tx, 1.02, 2.30);
    bodyGroup.add(ind);
    const rev = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.07, 0.025), reverseLightMat);
    rev.position.set(tx, 0.93, 2.30);
    bodyGroup.add(rev);
  });

  // Exhaust pipe under rear-left corner
  const exhaustPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.62, 10), steelMat);
  exhaustPipe.rotation.x = Math.PI / 2;
  exhaustPipe.position.set(-0.56, 0.44, 2.22);
  bodyGroup.add(exhaustPipe);

  // Real Headlight SpotLights (only lit when headlights on, economical shadowless)
  const leftBeam = new THREE.SpotLight(0xffe6b3, 0, 52, Math.PI * 0.24, 0.62, 1.4);
  leftBeam.position.set(-0.62, 1.05, -2.35);
  leftBeam.target.position.set(-0.5, 0.25, -24);
  bodyGroup.add(leftBeam);
  bodyGroup.add(leftBeam.target);

  const rightBeam = new THREE.SpotLight(0xffe6b3, 0, 52, Math.PI * 0.24, 0.62, 1.4);
  rightBeam.position.set(0.62, 1.05, -2.35);
  rightBeam.target.position.set(0.5, 0.25, -24);
  bodyGroup.add(rightBeam);
  bodyGroup.add(rightBeam.target);

  // --- Classic 1985 Interior ---
  const floor = new THREE.Mesh(new THREE.BoxGeometry(1.60, 0.08, 2.75), interiorBrownMat);
  floor.position.set(0, 0.72, 0.68);
  bodyGroup.add(floor);

  const dashboard = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.30, 0.44), dashMat);
  dashboard.position.set(0, 1.24, -0.44);
  bodyGroup.add(dashboard);

  const gaugeHood = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.14, 0.26), dashMat);
  gaugeHood.position.set(-0.42, 1.38, -0.34);
  bodyGroup.add(gaugeHood);

  // Speedometer & Tachometer dials facing driver (LHD — Yemen drives on the right!)
  const speedDial = new THREE.Mesh(new THREE.CircleGeometry(0.068, 20), gaugeBackMat);
  speedDial.position.set(-0.34, 1.34, -0.21);
  bodyGroup.add(speedDial);

  const speedNeedle = new THREE.Group();
  speedNeedle.position.set(-0.34, 1.34, -0.205);
  const sPin = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.052, 0.004), new THREE.MeshBasicMaterial({ color: 0xff5a26 }));
  sPin.position.y = 0.022;
  speedNeedle.add(sPin);
  bodyGroup.add(speedNeedle);

  const rpmDial = new THREE.Mesh(new THREE.CircleGeometry(0.062, 20), rpmBackMat);
  rpmDial.position.set(-0.50, 1.34, -0.21);
  bodyGroup.add(rpmDial);

  const rpmNeedle = new THREE.Group();
  rpmNeedle.position.set(-0.50, 1.34, -0.205);
  const rPin = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.048, 0.004), new THREE.MeshBasicMaterial({ color: 0xff5a26 }));
  rPin.position.y = 0.020;
  rpmNeedle.add(rPin);
  bodyGroup.add(rpmNeedle);

  // Classic 3-spoke Toyota steering wheel (left side driver)
  const steeringWheel = new THREE.Group();
  steeringWheel.position.set(-0.42, 1.29, -0.14);
  steeringWheel.rotation.x = -0.38;
  const swRim = new THREE.Mesh(new THREE.TorusGeometry(0.185, 0.020, 10, 26), rubberMat);
  steeringWheel.add(swRim);
  const swHub = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.05, 14), dashMat);
  swHub.rotation.x = Math.PI / 2;
  steeringWheel.add(swHub);
  [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3].forEach((a) => {
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.16, 0.018), dashMat);
    spoke.rotation.z = a;
    spoke.position.set(-Math.sin(a) * 0.085, Math.cos(a) * 0.085, 0);
    steeringWheel.add(spoke);
  });
  bodyGroup.add(steeringWheel);

  // Manual gear shifter + boot + knob on center tunnel
  const tunnel = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.22, 1.15), interiorBrownMat);
  tunnel.position.set(0, 0.84, 0.18);
  bodyGroup.add(tunnel);

  const gearShifter = new THREE.Group();
  gearShifter.position.set(-0.02, 0.94, 0.02);
  const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.016, 0.34, 8), steelMat);
  stick.position.y = 0.17;
  gearShifter.add(stick);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.032, 12, 10), rubberMat);
  knob.position.y = 0.35;
  gearShifter.add(knob);
  bodyGroup.add(gearShifter);

  // Foot pedals (clutch, brake, accelerator)
  [-0.54, -0.42, -0.31].forEach((px, i) => {
    const pedal = new THREE.Mesh(new THREE.BoxGeometry(0.055, i === 2 ? 0.12 : 0.075, 0.02), rubberMat);
    pedal.position.set(px, 0.90, -0.52);
    pedal.rotation.x = 0.4;
    bodyGroup.add(pedal);
  });

  // Front seats & rear bench
  [-0.42, 0.42].forEach((sx) => {
    const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.14, 0.52), seatClothMat);
    cushion.position.set(sx, 0.94, 0.18);
    bodyGroup.add(cushion);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.50, 0.56, 0.12), seatClothMat);
    back.position.set(sx, 1.28, 0.40);
    back.rotation.x = -0.14;
    bodyGroup.add(back);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.18, 0.09), seatClothMat);
    head.position.set(sx, 1.62, 0.45);
    bodyGroup.add(head);
  });
  const rearBench = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.16, 0.50), seatClothMat);
  rearBench.position.set(0, 0.96, 1.12);
  bodyGroup.add(rearBench);
  const rearBack = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.56, 0.14), seatClothMat);
  rearBack.position.set(0, 1.28, 1.38);
  bodyGroup.add(rearBack);

  // Rearview mirror hanging from top windshield frame
  const rvStem = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.10, 6), steelMat);
  rvStem.position.set(0, 1.82, -0.52);
  bodyGroup.add(rvStem);
  const rvMirror = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.075, 0.02), steelMat);
  rvMirror.position.set(0, 1.76, -0.52);
  bodyGroup.add(rvMirror);

  // --- Classic Black Roof Rack & Secured Travel Luggage ---
  const rackBaseY = 1.98;
  const rackGroup = new THREE.Group();
  rackGroup.position.set(0, rackBaseY, 0.80);
  bodyGroup.add(rackGroup);

  // Rack mounting feet & perimeter basket
  [-0.68, 0.68].forEach((rx) => {
    const railLow = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 2.24, 8), steelMat);
    railLow.rotation.x = Math.PI / 2;
    railLow.position.set(rx, 0.05, 0);
    rackGroup.add(railLow);
    const railHigh = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 2.24, 8), steelMat);
    railHigh.rotation.x = Math.PI / 2;
    railHigh.position.set(rx, 0.17, 0);
    rackGroup.add(railHigh);
    [-0.95, 0, 0.95].forEach((fz) => {
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.06), steelMat);
      foot.position.set(rx + (rx > 0 ? 0.08 : -0.08), -0.02, fz);
      rackGroup.add(foot);
      const upright = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.13, 6), steelMat);
      upright.position.set(rx, 0.11, fz);
      rackGroup.add(upright);
    });
  });
  [-1.11, 1.11].forEach((rz) => {
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 1.36, 8), steelMat);
    bar.rotation.z = Math.PI / 2;
    bar.position.set(0, 0.17, rz);
    rackGroup.add(bar);
    const barLow = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 1.36, 8), steelMat);
    barLow.rotation.z = Math.PI / 2;
    barLow.position.set(0, 0.05, rz);
    rackGroup.add(barLow);
  });
  // Cross slats
  for (let z = -0.9; z <= 0.9; z += 0.36) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.022, 0.04), steelMat);
    slat.position.set(0, 0.045, z);
    rackGroup.add(slat);
  }

  // Luggage group moves subtly with vehicle inertia & road bumps!
  const luggageGroup = new THREE.Group();
  luggageGroup.position.set(0, 0.06, 0);
  rackGroup.add(luggageGroup);

  // 1. Large weathered brown leather suitcase
  const leatherMat = new THREE.MeshStandardMaterial({ map: tex.leatherLuggageMap, roughness: 0.72, metalness: 0.08 });
  const suitcase1 = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.28, 0.56), leatherMat);
  suitcase1.position.set(-0.24, 0.14, -0.52);
  suitcase1.rotation.y = 0.06;
  suitcase1.castShadow = true;
  luggageGroup.add(suitcase1);
  // Handle
  const handle1 = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, 0.05), rubberMat);
  handle1.position.set(-0.24, 0.29, -0.52);
  luggageGroup.add(handle1);

  // 2. Vintage burgundy hard-shell suitcase
  const burgundyMat = new THREE.MeshStandardMaterial({ color: 0x6e2326, roughness: 0.48, metalness: 0.12 });
  const suitcase2 = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.26, 0.68), burgundyMat);
  suitcase2.position.set(0.32, 0.13, 0.18);
  suitcase2.rotation.y = -0.04;
  suitcase2.castShadow = true;
  luggageGroup.add(suitcase2);

  // 3. Heavy olive canvas duffel bag
  const canvasMat = new THREE.MeshStandardMaterial({ map: tex.canvasLuggageMap, roughness: 0.92, metalness: 0.0 });
  const duffel = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.56, 6, 14), canvasMat);
  duffel.rotation.z = Math.PI / 2;
  duffel.rotation.y = 0.12;
  duffel.position.set(-0.14, 0.18, 0.64);
  duffel.castShadow = true;
  luggageGroup.add(duffel);

  // 4. Stacked dark blue soft travel bag on top of leather suitcase
  const navyBagMat = new THREE.MeshStandardMaterial({ color: 0x26384d, roughness: 0.85, metalness: 0.02 });
  const navyBag = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.20, 0.40), navyBagMat);
  navyBag.position.set(-0.20, 0.37, -0.44);
  navyBag.rotation.y = -0.09;
  navyBag.castShadow = true;
  luggageGroup.add(navyBag);

  // 5. Rolled Yemeni traditional wool rug/blanket (Shamla)
  const rugMat = new THREE.MeshStandardMaterial({ map: tex.rugMap, roughness: 0.95, metalness: 0.0 });
  const rolledRug = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 1.18, 16), rugMat);
  rolledRug.rotation.z = Math.PI / 2;
  rolledRug.position.set(0.02, 0.20, 0.10);
  rolledRug.castShadow = true;
  luggageGroup.add(rolledRug);

  // 6. Classic roadside travel cardboard box wrapped in brown twine
  const boxMat = new THREE.MeshStandardMaterial({ color: 0xa68153, roughness: 0.9, metalness: 0.0 });
  const parcel = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.24, 0.42), boxMat);
  parcel.position.set(0.36, 0.12, -0.58);
  parcel.castShadow = true;
  luggageGroup.add(parcel);

  // 7. Blue plastic jerrycan (extra water for Yemen highland trips)
  const jerryMat = new THREE.MeshStandardMaterial({ color: 0x1f5b8f, roughness: 0.45, metalness: 0.05 });
  const jerrycan = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.34, 0.32), jerryMat);
  jerrycan.position.set(0.44, 0.17, 0.72);
  jerrycan.castShadow = true;
  luggageGroup.add(jerrycan);

  // Taut luggage ropes & yellow ratchet straps crisscrossing cleanly over the bags
  const strapMat = new THREE.MeshStandardMaterial({ color: 0xd99b26, roughness: 0.78 });
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0xc2a980, roughness: 0.94 });

  const makeStrap = (points: THREE.Vector3[], mat: THREE.Material, radius = 0.015) => {
    const curve = new THREE.CatmullRomCurve3(points);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 18, radius, 6, false), mat);
    luggageGroup.add(tube);
  };

  // Two yellow ratchet straps across X
  makeStrap(
    [
      new THREE.Vector3(-0.68, 0.08, -0.46),
      new THREE.Vector3(-0.52, 0.47, -0.46),
      new THREE.Vector3(0.08, 0.47, -0.46),
      new THREE.Vector3(0.58, 0.25, -0.46),
      new THREE.Vector3(0.68, 0.08, -0.46),
    ],
    strapMat,
    0.018,
  );
  makeStrap(
    [
      new THREE.Vector3(-0.68, 0.08, 0.18),
      new THREE.Vector3(-0.46, 0.36, 0.18),
      new THREE.Vector3(0.18, 0.35, 0.18),
      new THREE.Vector3(0.60, 0.27, 0.18),
      new THREE.Vector3(0.68, 0.08, 0.18),
    ],
    strapMat,
    0.018,
  );
  // Diagonal braided hemp ropes locking the luggage front-to-back
  makeStrap(
    [
      new THREE.Vector3(-0.66, 0.10, -1.04),
      new THREE.Vector3(-0.22, 0.48, -0.40),
      new THREE.Vector3(0.14, 0.36, 0.20),
      new THREE.Vector3(0.62, 0.12, 1.04),
    ],
    ropeMat,
    0.012,
  );
  makeStrap(
    [
      new THREE.Vector3(0.66, 0.10, -1.04),
      new THREE.Vector3(0.32, 0.28, -0.50),
      new THREE.Vector3(-0.10, 0.38, 0.20),
      new THREE.Vector3(-0.58, 0.12, 1.04),
    ],
    ropeMat,
    0.012,
  );
  makeStrap(
    [
      new THREE.Vector3(-0.68, 0.08, 0.68),
      new THREE.Vector3(-0.20, 0.37, 0.68),
      new THREE.Vector3(0.42, 0.35, 0.72),
      new THREE.Vector3(0.68, 0.08, 0.72),
    ],
    ropeMat,
    0.013,
  );

  // --- 4 Articulated Wheels & Suspension Rigs ---
  const wheelCoords: [number, number, boolean][] = [
    [-0.86, -1.36, true],  // FL
    [0.86, -1.36, true],   // FR
    [-0.86, 1.38, false],  // RL
    [0.86, 1.38, false],   // RR
  ];
  const tireMat = new THREE.MeshStandardMaterial({
    map: tex.tireTreadMap,
    roughness: 0.92,
    metalness: 0.04,
  });
  const sidewallMat = new THREE.MeshStandardMaterial({ color: 0x1e1d1b, roughness: 0.88, metalness: 0.05 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xded9d0, roughness: 0.32, metalness: 0.78 });

  const wheels: WheelRig[] = wheelCoords.map(([wx, wz, isFront]) => {
    const pivot = new THREE.Group();
    pivot.position.set(wx, 0.42, wz);
    root.add(pivot);

    const spin = new THREE.Group();
    pivot.add(spin);

    const tireGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.26, 22);
    tireGeo.rotateZ(Math.PI / 2);
    const tire = new THREE.Mesh(tireGeo, [tireMat, sidewallMat, sidewallMat]);
    tire.castShadow = true;
    spin.add(tire);

    // Classic 6-lug steel rim + chrome center hubcap
    const rimGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.272, 16);
    rimGeo.rotateZ(Math.PI / 2);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    spin.add(rim);

    const hubGeo = new THREE.CylinderGeometry(0.085, 0.10, 0.31, 12);
    hubGeo.rotateZ(Math.PI / 2);
    const hub = new THREE.Mesh(hubGeo, isFront ? steelMat : chromeMat); // Manual locking hub on front!
    spin.add(hub);

    // Lug nuts so wheel rotation reads crystal-clearly
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const lug = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.03, 6), steelMat);
      lug.rotation.z = Math.PI / 2;
      lug.position.set(wx > 0 ? 0.14 : -0.14, Math.sin(a) * 0.14, Math.cos(a) * 0.14);
      spin.add(lug);
    }

    return { pivot, spin, restY: 0.42, baseX: wx, baseZ: wz, isFront };
  });

  // Grounding contact shadow plane beneath the Land Cruiser
  const shadowGeo = new THREE.PlaneGeometry(2.7, 5.5);
  shadowGeo.rotateX(-Math.PI / 2);
  const contactShadow = new THREE.Mesh(
    shadowGeo,
    new THREE.MeshBasicMaterial({
      map: tex.contactShadowMap,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  contactShadow.position.y = 0.03;
  root.add(contactShadow);

  const updateLights: LandCruiserRig['updateLights'] = ({
    headlights,
    braking,
    reversing,
    indicator,
    blinkOn,
    nightFactor,
  }) => {
    const beamPower = headlights === 'high' ? 8.5 : headlights === 'low' ? 4.8 : 0;
    const beamDist = headlights === 'high' ? 85 : 54;
    const beamAngle = headlights === 'high' ? Math.PI * 0.3 : Math.PI * 0.22;
    leftBeam.intensity = beamPower * (0.35 + nightFactor * 0.95);
    rightBeam.intensity = beamPower * (0.35 + nightFactor * 0.95);
    leftBeam.distance = beamDist;
    rightBeam.distance = beamDist;
    leftBeam.angle = beamAngle;
    rightBeam.angle = beamAngle;

    headlightLensMat.emissiveIntensity = headlights === 'high' ? 2.6 : headlights === 'low' ? 1.5 : 0.0;
    brakeLightMat.emissiveIntensity = braking ? 2.6 : headlights !== 'off' ? 0.55 : 0.04;
    reverseLightMat.emissiveIntensity = reversing ? 2.2 : 0.0;

    const showL = blinkOn && (indicator === 'left' || indicator === 'hazard');
    const showR = blinkOn && (indicator === 'right' || indicator === 'hazard');
    leftIndMat.emissiveIntensity = showL ? 2.8 : 0.0;
    rightIndMat.emissiveIntensity = showR ? 2.8 : 0.0;

    const dashGlow = headlights !== 'off' || nightFactor > 0.35 ? 0.95 : 0.14;
    gaugeBackMat.emissiveIntensity = dashGlow;
    rpmBackMat.emissiveIntensity = dashGlow;
  };

  const updateGauges = (speedKmh: number, rpm: number, steerRad: number, gear: number) => {
    // Classic Toyota steering wheel turns ~2.2x wheel angle visually
    steeringWheel.rotation.z = steerRad * 3.1;

    // Speedometer needle (0..160 km/h across 270 degrees)
    const speedT = Math.min(1, Math.max(0, Math.abs(speedKmh) / 160));
    speedNeedle.rotation.z = Math.PI * 0.75 - speedT * Math.PI * 1.5;

    // Tachometer needle (0..6000 RPM)
    const rpmT = Math.min(1, Math.max(0, rpm / 6000));
    rpmNeedle.rotation.z = Math.PI * 0.75 - rpmT * Math.PI * 1.5;

    // Manual gear shifter H-pattern tilt
    const poses: Record<number, [number, number]> = {
      [-1]: [0.16, -0.18], // Reverse
      0: [0, 0],           // Neutral
      1: [-0.14, 0.18],
      2: [-0.14, -0.18],
      3: [0.02, 0.18],
      4: [0.02, -0.18],
    };
    const [tx, tz] = poses[gear] ?? [0, 0];
    gearShifter.rotation.z = THREE.MathUtils.lerp(gearShifter.rotation.z, -tx, 0.25);
    gearShifter.rotation.x = THREE.MathUtils.lerp(gearShifter.rotation.x, -tz, 0.25);
  };

  return {
    root,
    bodyGroup,
    luggageGroup,
    steeringWheel,
    gearShifter,
    speedNeedle,
    rpmNeedle,
    wheels,
    exhaustTipLocal: new THREE.Vector3(-0.56, 0.44, 2.55),
    contactShadow,
    updateLights,
    updateGauges,
  };
}
