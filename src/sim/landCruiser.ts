import * as THREE from 'three';
import type { HeadlightMode, IndicatorMode } from './types';
import type { TextureLibrary } from './textures';
import { createVehiclePbrMaps } from './vehiclePbr';

export interface WheelRig {
  pivot: THREE.Group; // moves up/down with suspension, steers on front
  spin: THREE.Group;  // spins around local X
  restY: number;
  baseX: number;
  baseZ: number;
  isFront: boolean;
}

export interface VehicleGeometryStats {
  meshCount: number;
  triangleCount: number;
  textureCount: number;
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
  driverEyeLocal: THREE.Vector3;
  dashCamLocal: THREE.Vector3;
  lampMaterials: {
    headlight: THREE.MeshPhysicalMaterial;
    brake: THREE.MeshStandardMaterial;
    reverse: THREE.MeshStandardMaterial;
    indLeft: THREE.MeshStandardMaterial;
    indRight: THREE.MeshStandardMaterial;
  };
  contactShadow: THREE.Mesh;
  stats: VehicleGeometryStats;
  updateLights: (opts: {
    headlights: HeadlightMode;
    braking: boolean;
    reversing: boolean;
    indicator: IndicatorMode;
    blinkOn: boolean;
    nightFactor: number;
  }) => void;
  updateGauges: (speedKmh: number, rpm: number, steerRad: number, gear: number) => void;
  dispose: () => void;
}

// Exact constants aligned with src/sim/physics.ts
const WHEEL_RADIUS = 0.42;
const FRONT_AXLE_Z = -1.36;
const REAR_AXLE_Z = 1.38;
const TRACK_HALF = 0.86;
const TIRE_WIDTH = 0.275;

/**
 * Helper: Extrudes a 2D shape authored in (z_car, y_car) space across the X axis,
 * centered at `centerX` with total thickness `widthX`.
 * Rotation by -PI/2 around Y maps shape +X -> vehicle +Z, shape +Y -> vehicle +Y.
 */
function extrudeSideProfile(
  shape: THREE.Shape,
  widthX: number,
  centerX: number,
  bevelThickness = 0.015,
  bevelSize = 0.015,
  bevelSegments = 3,
  curveSegments = 16,
): THREE.ExtrudeGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: widthX,
    bevelEnabled: bevelThickness > 0 && bevelSize > 0,
    bevelThickness,
    bevelSize,
    bevelSegments,
    curveSegments,
  });
  geo.rotateY(-Math.PI / 2);
  // After rotateY(-PI/2), local extrusion [0, depth] spans x in [-depth, 0].
  geo.translate(centerX + widthX / 2, 0, 0);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Helper: Creates a beveled rounded rectangle THREE.Shape in XY plane.
 */
function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const hw = w / 2;
  const hh = h / 2;
  const rr = Math.min(r, hw * 0.9, hh * 0.9);
  s.moveTo(-hw + rr, -hh);
  s.lineTo(hw - rr, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + rr);
  s.lineTo(hw, hh - rr);
  s.quadraticCurveTo(hw, hh, hw - rr, hh);
  s.lineTo(-hw + rr, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - rr);
  s.lineTo(-hw, -hh + rr);
  s.quadraticCurveTo(-hw, -hh, -hw + rr, -hh);
  return s;
}

/**
 * Builds a single high-detail 31x10.5R15 all-terrain tire + deep-dish 6-lug steel rim
 * using LatheGeometry revolved around the X axle.
 */
function buildWheelAssembly(
  isFront: boolean,
  isRightSide: boolean,
  mats: {
    tireTread: THREE.MeshStandardMaterial;
    tireSidewall: THREE.MeshStandardMaterial;
    rubberPlain: THREE.MeshStandardMaterial;
    rimSteel: THREE.MeshStandardMaterial;
    chrome: THREE.MeshStandardMaterial;
    darkIron: THREE.MeshStandardMaterial;
    hubRed: THREE.MeshStandardMaterial;
  },
): THREE.Group {
  const group = new THREE.Group();
  const halfW = TIRE_WIDTH / 2;
  const rimR = 0.228;
  const shoulderR = WHEEL_RADIUS - 0.016;

  // 1. Tire outer tread + rounded shoulders (LatheGeometry with tread UV wrapping cleanly)
  const treadPts: THREE.Vector2[] = [
    new THREE.Vector2(shoulderR - 0.025, -halfW),
    new THREE.Vector2(shoulderR, -halfW + 0.018),
    new THREE.Vector2(WHEEL_RADIUS - 0.003, -halfW + 0.044),
    new THREE.Vector2(WHEEL_RADIUS, -halfW * 0.42),
    new THREE.Vector2(WHEEL_RADIUS, 0),
    new THREE.Vector2(WHEEL_RADIUS, halfW * 0.42),
    new THREE.Vector2(WHEEL_RADIUS - 0.003, halfW - 0.044),
    new THREE.Vector2(shoulderR, halfW - 0.018),
    new THREE.Vector2(shoulderR - 0.025, halfW),
  ];
  const treadGeo = new THREE.LatheGeometry(treadPts, 40);
  // Swap U/V so tread pattern wraps circumferentially around the tire
  const uv = treadGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    uv.setXY(i, v, u * 1.0);
  }
  uv.needsUpdate = true;
  treadGeo.rotateZ(Math.PI / 2);
  const treadMesh = new THREE.Mesh(treadGeo, mats.tireTread);
  treadMesh.castShadow = true;
  treadMesh.receiveShadow = true;
  group.add(treadMesh);

  // 2. Sculpted sidewalls (bulging radial profile from bead lip up to shoulder)
  const buildSidewallHalf = (sign: number) => {
    const pts: THREE.Vector2[] =
      sign > 0
        ? [
            new THREE.Vector2(rimR - 0.006, halfW * 0.72),
            new THREE.Vector2(rimR + 0.03, halfW * 0.96),
            new THREE.Vector2(rimR + 0.105, halfW * 1.045),
            new THREE.Vector2(shoulderR - 0.025, halfW),
          ]
        : [
            new THREE.Vector2(shoulderR - 0.025, -halfW),
            new THREE.Vector2(rimR + 0.105, -halfW * 1.045),
            new THREE.Vector2(rimR + 0.03, -halfW * 0.96),
            new THREE.Vector2(rimR - 0.006, -halfW * 0.72),
          ];
    const g = new THREE.LatheGeometry(pts, 40);
    g.rotateZ(Math.PI / 2);
    const m = new THREE.Mesh(g, mats.rubberPlain);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  };
  group.add(buildSidewallHalf(-1));
  group.add(buildSidewallHalf(1));

  // Sidewall radial lettering ring on both sides
  const sideRingGeo = new THREE.RingGeometry(rimR + 0.015, WHEEL_RADIUS - 0.022, 40);
  const sideMat = mats.tireSidewall;
  const outerX = (isRightSide ? 1 : -1) * (halfW * 1.028);
  const innerX = -outerX;
  const outerRing = new THREE.Mesh(sideRingGeo, sideMat);
  outerRing.position.x = outerX;
  outerRing.rotation.y = isRightSide ? Math.PI / 2 : -Math.PI / 2;
  group.add(outerRing);

  const innerRing = new THREE.Mesh(sideRingGeo, sideMat);
  innerRing.position.x = innerX;
  innerRing.rotation.y = isRightSide ? -Math.PI / 2 : Math.PI / 2;
  group.add(innerRing);

  // 3. Classic 1985 Toyota Deep-Dish Steel Rim (LatheGeometry)
  const outSign = isRightSide ? 1 : -1;
  const rimPts: THREE.Vector2[] = [
    new THREE.Vector2(0.055, outSign * 0.02),
    new THREE.Vector2(0.118, outSign * 0.024),
    new THREE.Vector2(0.145, outSign * 0.068),
    new THREE.Vector2(0.195, outSign * 0.036),
    new THREE.Vector2(rimR - 0.012, outSign * 0.088),
    new THREE.Vector2(rimR + 0.008, outSign * 0.104),
    new THREE.Vector2(rimR + 0.006, outSign * 0.086),
    new THREE.Vector2(rimR - 0.018, -outSign * 0.095),
    new THREE.Vector2(rimR + 0.006, -outSign * 0.104),
    new THREE.Vector2(0.055, -outSign * 0.05),
  ];
  // Ensure bottom-to-top axial order for correct outward normals
  const sortedRimPts = outSign > 0 ? rimPts : [...rimPts].reverse();
  const rimGeo = new THREE.LatheGeometry(sortedRimPts, 32);
  rimGeo.rotateZ(Math.PI / 2);
  const rimMesh = new THREE.Mesh(rimGeo, mats.rimSteel);
  rimMesh.castShadow = true;
  rimMesh.receiveShadow = true;
  group.add(rimMesh);

  // 6 classic FJ60 kidney/oval cooling vents around steel rim dish
  const ventGeo = new THREE.CylinderGeometry(0.022, 0.022, 0.026, 10);
  ventGeo.rotateZ(Math.PI / 2);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const vent = new THREE.Mesh(ventGeo, mats.darkIron);
    vent.position.set(outSign * 0.058, Math.sin(a) * 0.168, Math.cos(a) * 0.168);
    vent.scale.set(1, 0.85, 1.35);
    vent.rotation.x = -a;
    group.add(vent);
  }

  // 6 chrome lug nuts on 6x139.7mm bolt circle
  const lugGeo = new THREE.CylinderGeometry(0.012, 0.014, 0.032, 6);
  lugGeo.rotateZ(Math.PI / 2);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const lug = new THREE.Mesh(lugGeo, mats.chrome);
    lug.position.set(outSign * 0.052, Math.sin(a) * 0.095, Math.cos(a) * 0.095);
    group.add(lug);
  }

  // Hub: Aisin-style manual locking 4WD hub on front, semi-float dome on rear
  const hubBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.056, 0.062, 0.088, 16).rotateZ(Math.PI / 2),
    mats.darkIron,
  );
  hubBase.position.x = outSign * 0.062;
  group.add(hubBase);

  if (isFront) {
    const lockDial = new THREE.Mesh(
      new THREE.CylinderGeometry(0.044, 0.048, 0.028, 16).rotateZ(Math.PI / 2),
      mats.hubRed,
    );
    lockDial.position.x = outSign * 0.112;
    group.add(lockDial);
    const dialBar = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.018, 0.072), mats.chrome);
    dialBar.position.x = outSign * 0.128;
    group.add(dialBar);
  } else {
    const rearCap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.048, 0.054, 0.036, 16).rotateZ(Math.PI / 2),
      mats.chrome,
    );
    rearCap.position.x = outSign * 0.096;
    group.add(rearCap);
  }

  // Inner brake rotor / drum behind the rim
  const brakeDisc = new THREE.Mesh(
    new THREE.CylinderGeometry(0.158, 0.158, 0.032, 20).rotateZ(Math.PI / 2),
    mats.darkIron,
  );
  brakeDisc.position.x = -outSign * 0.045;
  group.add(brakeDisc);

  return group;
}

/**
 * Helper: Adds a beveled vintage suitcase with corner guards, brass latches, straps & handle.
 */
function buildVintageSuitcase(
  w: number,
  h: number,
  d: number,
  shellMat: THREE.Material,
  strapMat: THREE.Material,
  brassMat: THREE.Material,
  handleMat: THREE.Material,
  tagMat?: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const bodyGeo = extrudeSideProfile(roundedRectShape(d, h, 0.038), w - 0.028, 0, 0.014, 0.014, 2, 10);
  const body = new THREE.Mesh(bodyGeo, shellMat);
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  // Center lid seam rim
  const seam = new THREE.Mesh(new THREE.BoxGeometry(w + 0.008, 0.012, d + 0.008), handleMat);
  seam.position.y = h * 0.06;
  g.add(seam);

  // 8 brass corner guards
  const cornerGeo = new THREE.BoxGeometry(0.042, 0.042, 0.042);
  [-1, 1].forEach((sx) =>
    [-1, 1].forEach((sy) =>
      [-1, 1].forEach((sz) => {
        const c = new THREE.Mesh(cornerGeo, brassMat);
        c.position.set(sx * (w / 2 - 0.01), sy * (h / 2 - 0.01), sz * (d / 2 - 0.01));
        g.add(c);
      }),
    ),
  );

  // Twin wrap-around leather belts with brass buckles
  [-w * 0.28, w * 0.28].forEach((bx) => {
    const topBelt = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.014, d + 0.016), strapMat);
    topBelt.position.set(bx, h / 2 + 0.006, 0);
    g.add(topBelt);
    const botBelt = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.012, d + 0.016), strapMat);
    botBelt.position.set(bx, -h / 2 - 0.004, 0);
    g.add(botBelt);
    [-1, 1].forEach((sz) => {
      const sideBelt = new THREE.Mesh(new THREE.BoxGeometry(0.038, h + 0.012, 0.014), strapMat);
      sideBelt.position.set(bx, 0, sz * (d / 2 + 0.005));
      g.add(sideBelt);
    });
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.018, 0.042), brassMat);
    buckle.position.set(bx, h / 2 + 0.012, d * 0.22);
    g.add(buckle);
    const latch = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.032, 0.022), brassMat);
    latch.position.set(bx, h * 0.06, d / 2 + 0.012);
    g.add(latch);
  });

  // Curved carry handle on front side
  const handleCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.085, h * 0.08, d / 2 + 0.008),
    new THREE.Vector3(-0.072, h * 0.08, d / 2 + 0.055),
    new THREE.Vector3(0.072, h * 0.08, d / 2 + 0.055),
    new THREE.Vector3(0.085, h * 0.08, d / 2 + 0.008),
  ]);
  const handle = new THREE.Mesh(new THREE.TubeGeometry(handleCurve, 12, 0.012, 8, false), handleMat);
  g.add(handle);

  // Cream vintage luggage tag tied near handle
  if (tagMat) {
    const tag = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.004, 0.082), tagMat);
    tag.position.set(0.11, h / 2 + 0.008, d * 0.36);
    tag.rotation.y = 0.28;
    g.add(tag);
  }

  return g;
}

/**
 * Creates a contoured side body panel shape for the 1985 Toyota Land Cruiser FJ60
 * with realistic rounded-trapezoid wheel arches and crisp beltline shoulder.
 */
function createFj60LowerSideShape(): THREE.Shape {
  const s = new THREE.Shape();
  // In shape (X = vehicle +Z rear, Y = vehicle +Y up)
  // Front nose at z = -2.18, rear corner at z = +2.22
  const fArchZ = FRONT_AXLE_Z;
  const rArchZ = REAR_AXLE_Z;
  const archR = 0.545; // 12.5cm bump clearance above resting 0.42m tire
  const archY = 0.42;

  // Start front-lower corner
  s.moveTo(-2.14, 0.65);
  s.lineTo(-2.06, 0.58);
  // Front lower valance to front arch leading edge
  s.lineTo(fArchZ - archR + 0.04, 0.575);
  // Front wheel arch cutout (rounded trapezoid/semicircle matching real FJ60)
  s.quadraticCurveTo(fArchZ - archR + 0.02, 0.86, fArchZ - 0.27, archY + archR - 0.01);
  s.lineTo(fArchZ + 0.27, archY + archR - 0.01);
  s.quadraticCurveTo(fArchZ + archR - 0.02, 0.86, fArchZ + archR - 0.04, 0.575);
  // Center rocker panel between axles
  s.lineTo(rArchZ - archR + 0.04, 0.575);
  // Rear wheel arch cutout
  s.quadraticCurveTo(rArchZ - archR + 0.02, 0.86, rArchZ - 0.27, archY + archR - 0.01);
  s.lineTo(rArchZ + 0.27, archY + archR - 0.01);
  s.quadraticCurveTo(rArchZ + archR - 0.02, 0.86, rArchZ + archR - 0.04, 0.585);
  // Rear lower quarter panel climbing up slightly toward bumper
  s.lineTo(2.14, 0.625);
  s.lineTo(2.22, 0.68);
  // Rear vertical face up to beltline
  s.lineTo(2.22, 1.245);
  // Continuous iconic FJ60 horizontal beltline all the way to cowl
  s.lineTo(-0.68, 1.245);
  // Slight hood slope toward nose
  s.lineTo(-2.10, 1.175);
  // Rounded nose edge dropping to front valence
  s.quadraticCurveTo(-2.185, 1.16, -2.18, 1.08);
  s.lineTo(-2.16, 0.72);
  s.closePath();
  return s;
}

/**
 * Builds the classic 1985 Toyota Land Cruiser FJ60 with sculpted ExtrudeGeometry body,
 * LatheGeometry all-terrain tires & deep-dish rims, TubeGeometry rack & exhaust,
 * full PBR maps from vehiclePbr.ts, hollow interior, and Yemeni travel roof luggage.
 */
export function buildLandCruiser1985(tex: TextureLibrary, isSoftwareGl: boolean): LandCruiserRig {
  const root = new THREE.Group();
  root.name = 'LandCruiser1985';

  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'FJ60_BodyGroup';
  root.add(bodyGroup);

  const pbr = createVehiclePbrMaps(isSoftwareGl ? 2 : 8);
  const ownedTextures: THREE.Texture[] = [];
  const plateTex = tex.createPlateTexture('1/48215');
  ownedTextures.push(plateTex);

  // --- Physically Based Rendering (PBR) Materials ---
  const paintMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: pbr.paintColor,
    roughnessMap: pbr.paintRoughness,
    normalMap: pbr.paintNormal,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughness: 0.44,
    metalness: 0.12,
    clearcoat: isSoftwareGl ? 0.35 : 0.85,
    clearcoatRoughness: 0.22,
  });

  const roofPaintMat = new THREE.MeshPhysicalMaterial({
    color: 0xf4eee0,
    roughnessMap: pbr.paintRoughness,
    roughness: 0.48,
    metalness: 0.08,
    clearcoat: isSoftwareGl ? 0.25 : 0.65,
    clearcoatRoughness: 0.28,
  });

  const stripeDarkBrownMat = new THREE.MeshStandardMaterial({
    color: 0x6f4326,
    roughness: 0.48,
    metalness: 0.12,
  });
  const stripeTanMat = new THREE.MeshStandardMaterial({
    color: 0xb8763e,
    roughness: 0.46,
    metalness: 0.14,
  });
  const stripeGoldMat = new THREE.MeshStandardMaterial({
    color: 0xdca95a,
    roughness: 0.42,
    metalness: 0.18,
  });

  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xe6e4df,
    metalness: 0.94,
    roughness: 0.12,
  });
  const brushedSteelMat = new THREE.MeshStandardMaterial({
    color: 0x9ea2a6,
    metalness: 0.82,
    roughness: 0.34,
  });
  const rimSteelMat = new THREE.MeshStandardMaterial({
    color: 0xc9c6bd,
    metalness: 0.56,
    roughness: 0.32,
  });
  const chassisIronMat = new THREE.MeshStandardMaterial({
    color: 0x222120,
    metalness: 0.45,
    roughness: 0.78,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: 0x2c2b29,
    metalness: 0.62,
    roughness: 0.52,
  });
  const rubberMat = new THREE.MeshStandardMaterial({
    color: 0x1d1c1a,
    roughness: 0.92,
    metalness: 0.02,
  });
  const rubberFlareMat = new THREE.MeshStandardMaterial({
    color: 0x232220,
    roughness: 0.86,
    metalness: 0.05,
  });
  const exhaustMat = new THREE.MeshStandardMaterial({
    color: 0x6b5a4e,
    metalness: 0.55,
    roughness: 0.72,
  });
  const hubRedMat = new THREE.MeshStandardMaterial({
    color: 0x9c2c24,
    metalness: 0.35,
    roughness: 0.42,
  });

  const tireTreadMat = new THREE.MeshStandardMaterial({
    map: pbr.tireTreadColor,
    normalMap: pbr.tireTreadNormal,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: pbr.tireTreadRoughness,
    roughness: 0.94,
    metalness: 0.02,
  });
  const tireSidewallMat = new THREE.MeshStandardMaterial({
    map: pbr.tireSidewallColor,
    normalMap: pbr.tireSidewallNormal,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughness: 0.9,
    metalness: 0.02,
  });

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x1b2d34,
    transparent: true,
    opacity: isSoftwareGl ? 0.34 : 0.28,
    roughness: 0.06,
    metalness: 0.1,
    reflectivity: 0.95,
    clearcoat: isSoftwareGl ? 0.4 : 1.0,
    clearcoatRoughness: 0.05,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const dashMat = new THREE.MeshStandardMaterial({
    map: pbr.dashColor,
    normalMap: pbr.dashNormal,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughnessMap: pbr.dashRoughness,
    roughness: 0.82,
    metalness: 0.04,
  });
  const interiorPanelMat = new THREE.MeshStandardMaterial({
    color: 0x4b3b2d,
    roughness: 0.86,
    metalness: 0.02,
  });
  const carpetMat = new THREE.MeshStandardMaterial({
    color: 0x3b3129,
    roughness: 0.96,
    metalness: 0.0,
  });
  const seatClothMat = new THREE.MeshStandardMaterial({
    map: pbr.seatColor,
    normalMap: pbr.seatNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.92,
    metalness: 0.0,
  });

  // Luggage & rack materials
  const rackSteelMat = new THREE.MeshStandardMaterial({
    color: 0x202224,
    metalness: 0.72,
    roughness: 0.46,
  });
  const leatherMat = new THREE.MeshStandardMaterial({
    map: pbr.leatherColor,
    normalMap: pbr.leatherNormal,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughnessMap: pbr.leatherRoughness,
    roughness: 0.72,
    metalness: 0.04,
  });
  const burgundyShellMat = new THREE.MeshPhysicalMaterial({
    color: 0x622626,
    roughness: 0.48,
    metalness: 0.12,
    clearcoat: isSoftwareGl ? 0.18 : 0.4,
    clearcoatRoughness: 0.35,
  });
  const strapLeatherMat = new THREE.MeshStandardMaterial({
    color: 0x342014,
    roughness: 0.76,
    metalness: 0.04,
  });
  const canvasMat = new THREE.MeshStandardMaterial({
    map: pbr.canvasColor,
    normalMap: pbr.canvasNormal,
    normalScale: new THREE.Vector2(0.9, 0.9),
    roughness: 0.94,
    metalness: 0.0,
  });
  const navyBagMat = new THREE.MeshStandardMaterial({
    color: 0x2b3e52,
    normalMap: pbr.canvasNormal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughness: 0.9,
    metalness: 0.02,
  });
  const rugMat = new THREE.MeshStandardMaterial({
    map: pbr.rugColor,
    normalMap: pbr.rugNormal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 0.98,
    metalness: 0.0,
  });
  const cardboardMat = new THREE.MeshStandardMaterial({
    color: 0xb18c5d,
    roughness: 0.92,
    metalness: 0.0,
  });
  const jerrycanMat = new THREE.MeshStandardMaterial({
    color: 0x235c8d,
    roughness: 0.44,
    metalness: 0.06,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xc8a24c,
    metalness: 0.86,
    roughness: 0.28,
  });
  const yellowStrapMat = new THREE.MeshStandardMaterial({
    color: 0xdca428,
    roughness: 0.82,
    metalness: 0.02,
  });
  const ropeMat = new THREE.MeshStandardMaterial({
    color: 0xc4aa78,
    roughness: 0.96,
    metalness: 0.0,
  });
  const tagMat = new THREE.MeshStandardMaterial({
    color: 0xf0e4c6,
    roughness: 0.9,
  });

  // Emissive lighting materials
  const headlightLensMat = new THREE.MeshPhysicalMaterial({
    color: 0xfff8e8,
    normalMap: pbr.headlightNormal,
    normalScale: new THREE.Vector2(1.0, 1.0),
    emissive: 0xfff2cc,
    emissiveIntensity: 0.06,
    roughness: 0.12,
    metalness: 0.1,
    transparent: true,
    opacity: 0.92,
  });
  const brakeLensMat = new THREE.MeshStandardMaterial({
    color: 0x9b1818,
    normalMap: pbr.taillightNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    emissive: 0xff2211,
    emissiveIntensity: 0.04,
    roughness: 0.24,
  });
  const reverseLensMat = new THREE.MeshStandardMaterial({
    color: 0xe6e8ea,
    normalMap: pbr.taillightNormal,
    normalScale: new THREE.Vector2(0.65, 0.65),
    emissive: 0xffffff,
    emissiveIntensity: 0.0,
    roughness: 0.22,
  });
  const indLeftMat = new THREE.MeshStandardMaterial({
    color: 0xcc7b16,
    normalMap: pbr.taillightNormal,
    normalScale: new THREE.Vector2(0.6, 0.6),
    emissive: 0xff9900,
    emissiveIntensity: 0.0,
    roughness: 0.26,
  });
  const indRightMat = new THREE.MeshStandardMaterial({
    color: 0xcc7b16,
    normalMap: pbr.taillightNormal,
    normalScale: new THREE.Vector2(0.6, 0.6),
    emissive: 0xff9900,
    emissiveIntensity: 0.0,
    roughness: 0.26,
  });
  const dialGlowMat = new THREE.MeshStandardMaterial({
    map: pbr.speedDial,
    emissiveMap: pbr.speedDial,
    emissive: 0xffb35c,
    emissiveIntensity: 0.16,
    roughness: 0.35,
  });
  const rpmGlowMat = new THREE.MeshStandardMaterial({
    map: pbr.rpmDial,
    emissiveMap: pbr.rpmDial,
    emissive: 0xffb35c,
    emissiveIntensity: 0.16,
    roughness: 0.35,
  });
  const auxGlowMat = new THREE.MeshStandardMaterial({
    map: pbr.auxDial,
    emissiveMap: pbr.auxDial,
    emissive: 0xffb35c,
    emissiveIntensity: 0.14,
    roughness: 0.35,
  });
  const badgeToyotaMat = new THREE.MeshStandardMaterial({
    map: pbr.toyotaBadge,
    roughness: 0.38,
    metalness: 0.3,
  });
  const badgeSideMat = new THREE.MeshStandardMaterial({
    map: pbr.fj60SideBadge,
    roughness: 0.36,
    metalness: 0.45,
  });
  const plateMat = new THREE.MeshStandardMaterial({
    map: plateTex,
    roughness: 0.48,
    metalness: 0.15,
  });

  // =========================================================================
  // 1. UNDERBODY, LADDER FRAME CHASSIS, SOLID AXLES, LEAF SPRINGS & EXHAUST
  // =========================================================================
  const underbody = new THREE.Group();
  underbody.name = 'FJ60_ChassisAndUnderbody';
  bodyGroup.add(underbody);

  // Twin C-channel steel ladder frame rails
  [-0.44, 0.44].forEach((rx) => {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.135, 4.18), chassisIronMat);
    rail.position.set(rx, 0.56, 0.04);
    rail.castShadow = true;
    underbody.add(rail);
  });
  // Crossmembers
  [-1.95, -1.22, -0.25, 0.72, 1.52, 2.08].forEach((cz) => {
    const cm = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.88, 10).rotateZ(Math.PI / 2), chassisIronMat);
    cm.position.set(0, 0.555, cz);
    underbody.add(cm);
  });

  // Floor pan bottom & dark wheel-well liners
  const floorPan = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.055, 2.94), chassisIronMat);
  floorPan.position.set(0, 0.60, 0.74);
  underbody.add(floorPan);

  const engineBayFloor = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.32, 1.24), darkMetalMat);
  engineBayFloor.position.set(0, 0.82, -1.42);
  underbody.add(engineBayFloor);

  // Inner fender wheel-well arches so you never see through the car behind tires
  [FRONT_AXLE_Z, REAR_AXLE_Z].forEach((az) => {
    [-0.70, 0.70].forEach((wx) => {
      const liner = new THREE.Mesh(
        new THREE.CylinderGeometry(0.54, 0.54, 0.34, 18, 1, true, 0, Math.PI).rotateZ(Math.PI / 2),
        chassisIronMat,
      );
      liner.position.set(wx, 0.42, az);
      underbody.add(liner);
    });
  });

  // Solid front & rear axle housings + offset Toyota 9.5" differential pumpkins
  [
    { z: FRONT_AXLE_Z, diffX: 0.22 },
    { z: REAR_AXLE_Z, diffX: 0.16 },
  ].forEach(({ z, diffX }) => {
    const axle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.044, 0.044, 1.56, 12).rotateZ(Math.PI / 2),
      chassisIronMat,
    );
    axle.position.set(0, 0.42, z);
    axle.castShadow = true;
    underbody.add(axle);

    const diff = new THREE.Mesh(new THREE.SphereGeometry(0.145, 14, 12), chassisIronMat);
    diff.position.set(diffX, 0.42, z);
    diff.scale.set(0.92, 1.0, 1.15);
    underbody.add(diff);

    // Multi-leaf spring packs + twin-tube shock absorbers
    [-0.56, 0.56].forEach((sx) => {
      const springCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(sx, 0.57, z - 0.52),
        new THREE.Vector3(sx, 0.46, z - 0.22),
        new THREE.Vector3(sx, 0.43, z),
        new THREE.Vector3(sx, 0.46, z + 0.22),
        new THREE.Vector3(sx, 0.57, z + 0.52),
      ]);
      const leafPack = new THREE.Mesh(new THREE.TubeGeometry(springCurve, 16, 0.032, 6, false), darkMetalMat);
      leafPack.scale.set(1.3, 0.72, 1);
      underbody.add(leafPack);

      // Angled shock absorber body + chrome shaft
      const shockTop = new THREE.Vector3(sx * 0.88, 0.70, z + (z < 0 ? 0.08 : -0.10));
      const shockBot = new THREE.Vector3(sx * 1.06, 0.43, z + (z < 0 ? -0.05 : 0.05));
      const shockCurve = new THREE.LineCurve3(shockBot, shockTop);
      const shock = new THREE.Mesh(new THREE.TubeGeometry(shockCurve, 4, 0.024, 8, false), brushedSteelMat);
      underbody.add(shock);
    });
  });

  // Transfer case, gearbox housing & driveshafts
  const gearbox = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.28, 0.62), brushedSteelMat);
  gearbox.position.set(0, 0.52, -0.58);
  underbody.add(gearbox);

  const fShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.86, 10).rotateX(Math.PI / 2), darkMetalMat);
  fShaft.position.set(0.14, 0.46, -1.04);
  underbody.add(fShaft);

  const rShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 1.48, 10).rotateX(Math.PI / 2), darkMetalMat);
  rShaft.position.set(0.10, 0.46, 0.54);
  underbody.add(rShaft);

  // Rear underfloor fuel tank
  const fuelTank = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.24, 0.68), darkMetalMat);
  fuelTank.position.set(-0.08, 0.52, 1.80);
  underbody.add(fuelTank);

  // Full bent exhaust pipe -> oval muffler -> rear-left tailpipe
  const exhaustTipLocal = new THREE.Vector3(-0.62, 0.42, 2.24);
  const exhaustCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.24, 0.56, -1.12),
    new THREE.Vector3(-0.34, 0.47, -0.45),
    new THREE.Vector3(-0.36, 0.47, 0.55),
    new THREE.Vector3(-0.42, 0.56, 1.38), // kicks over rear axle
    new THREE.Vector3(-0.56, 0.46, 1.92),
    exhaustTipLocal.clone(),
  ]);
  const exhaustPipe = new THREE.Mesh(new THREE.TubeGeometry(exhaustCurve, 28, 0.028, 10, false), exhaustMat);
  underbody.add(exhaustPipe);
  const muffler = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.58, 14).rotateX(Math.PI / 2), exhaustMat);
  muffler.scale.set(1.25, 0.72, 1);
  muffler.position.set(-0.36, 0.47, 0.42);
  underbody.add(muffler);
  const exhaustTipRing = new THREE.Mesh(
    new THREE.CylinderGeometry(0.032, 0.032, 0.08, 12, 1, true).rotateX(Math.PI / 2),
    darkMetalMat,
  );
  exhaustTipRing.position.copy(exhaustTipLocal).add(new THREE.Vector3(0, 0, 0.02));
  underbody.add(exhaustTipRing);

  // =========================================================================
  // 2. SCULPTED 1985 FJ60 LOWER BODY, HOOD, FENDERS & STRIPES
  // =========================================================================
  const lowerShape = createFj60LowerSideShape();
  [-1, 1].forEach((side) => {
    const panelGeo = extrudeSideProfile(lowerShape, 0.085, side * 0.855, 0.022, 0.02, 3, 18);
    const panel = new THREE.Mesh(panelGeo, paintMat);
    panel.castShadow = true;
    panel.receiveShadow = true;
    bodyGroup.add(panel);

    // Classic 1985 FJ60 retro 3-band side decal stripes (brown / terracotta / gold)
    [
      { y: 0.99, h: 0.055, mat: stripeDarkBrownMat },
      { y: 1.055, h: 0.045, mat: stripeTanMat },
      { y: 1.11, h: 0.028, mat: stripeGoldMat },
    ].forEach(({ y, h, mat }) => {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.012, h, 3.84), mat);
      stripe.position.set(side * 0.916, y, 0.04);
      bodyGroup.add(stripe);
    });

    // Subtle door panel seam grooves (4 doors)
    [-0.64, 0.16, 0.98].forEach((sz) => {
      const seam = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.62, 0.012), darkMetalMat);
      seam.position.set(side * 0.915, 0.93, sz);
      bodyGroup.add(seam);
    });

    // Chrome door handles (front & rear doors)
    [-0.02, 0.80].forEach((hz) => {
      const handleBase = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.042, 0.115), chromeMat);
      handleBase.position.set(side * 0.922, 1.135, hz);
      bodyGroup.add(handleBase);
      const lock = new THREE.Mesh(
        new THREE.CylinderGeometry(0.011, 0.011, 0.014, 10).rotateZ(Math.PI / 2),
        chromeMat,
      );
      lock.position.set(side * 0.925, 1.09, hz + 0.04);
      bodyGroup.add(lock);
    });

    // Iconic front fender side vents + LAND CRUISER side badge
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.078, 0.16), darkMetalMat);
    vent.position.set(side * 0.918, 1.08, -0.86);
    bodyGroup.add(vent);

    const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.062), badgeSideMat);
    badge.position.set(side * 0.924, 1.08, -1.36);
    badge.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    bodyGroup.add(badge);

    // Classic rugged rubber fender flares around both arches
    [FRONT_AXLE_Z, REAR_AXLE_Z].forEach((az) => {
      const flareCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.91, 0.59, az - 0.53),
        new THREE.Vector3(side * 0.935, 0.87, az - 0.38),
        new THREE.Vector3(side * 0.942, 0.98, az - 0.16),
        new THREE.Vector3(side * 0.942, 0.98, az + 0.16),
        new THREE.Vector3(side * 0.935, 0.87, az + 0.38),
        new THREE.Vector3(side * 0.91, 0.59, az + 0.53),
      ]);
      const flare = new THREE.Mesh(new THREE.TubeGeometry(flareCurve, 18, 0.036, 8, false), rubberFlareMat);
      flare.castShadow = true;
      bodyGroup.add(flare);

      // Hanging rubber mud flap behind wheel
      const flap = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.28, 0.018), rubberMat);
      flap.position.set(side * 0.84, 0.44, az + 0.51);
      bodyGroup.add(flap);
    });
  });

  // Circular fuel filler door on rear-right quarter panel
  const fuelDoor = new THREE.Mesh(
    new THREE.RingGeometry(0.056, 0.068, 20),
    darkMetalMat,
  );
  fuelDoor.position.set(0.922, 1.04, 1.72);
  fuelDoor.rotation.y = Math.PI / 2;
  bodyGroup.add(fuelDoor);

  // Sculpted hood shell with slight crown & subtle central FJ60 power bulge
  const hoodShape = new THREE.Shape();
  hoodShape.moveTo(-2.14, 1.15);
  hoodShape.quadraticCurveTo(-2.10, 1.19, -2.02, 1.195);
  hoodShape.lineTo(-0.68, 1.265);
  hoodShape.lineTo(-0.68, 1.215);
  hoodShape.lineTo(-2.14, 1.12);
  hoodShape.closePath();
  const hoodMain = new THREE.Mesh(extrudeSideProfile(hoodShape, 1.66, 0, 0.025, 0.02, 3, 12), paintMat);
  hoodMain.castShadow = true;
  hoodMain.receiveShadow = true;
  bodyGroup.add(hoodMain);

  // Subtle central hood bulge & cowl intake vents
  const hoodBulgeShape = new THREE.Shape();
  hoodBulgeShape.moveTo(-1.98, 1.195);
  hoodBulgeShape.lineTo(-0.78, 1.265);
  hoodBulgeShape.lineTo(-0.78, 1.24);
  hoodBulgeShape.lineTo(-1.98, 1.175);
  hoodBulgeShape.closePath();
  const hoodBulge = new THREE.Mesh(extrudeSideProfile(hoodBulgeShape, 0.72, 0, 0.022, 0.018, 2, 6), paintMat);
  bodyGroup.add(hoodBulge);

  // Cowl louver slats beneath windshield
  for (let i = -3; i <= 3; i++) {
    const slot = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.012, 0.026), darkMetalMat);
    slot.position.set(i * 0.19, 1.278, -0.66);
    bodyGroup.add(slot);
  }

  // Lower front valance panel & rear floor bulkhead closing gaps cleanly
  const frontValance = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.24, 0.14), paintMat);
  frontValance.position.set(0, 0.68, -2.09);
  bodyGroup.add(frontValance);

  // Rear lower tailgate (drop-down panel)
  const lowerTailgate = new THREE.Mesh(
    extrudeSideProfile(roundedRectShape(0.08, 0.61, 0.018), 1.66, 0, 0.016, 0.014, 2, 8),
    paintMat,
  );
  lowerTailgate.position.set(0, 0.94, 2.20);
  lowerTailgate.castShadow = true;
  bodyGroup.add(lowerTailgate);

  // Rear chrome license plate recess & plate
  const plateHousing = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.19, 0.03), chromeMat);
  plateHousing.position.set(0, 0.95, 2.25);
  bodyGroup.add(plateHousing);
  const rearPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.15), plateMat);
  rearPlate.position.set(0, 0.95, 2.268);
  bodyGroup.add(rearPlate);

  // =========================================================================
  // 3. AUTHENTIC 1985 FJ60 FRONT FASCIA, GRILLE, ROUND HEADLIGHTS & BUMPERS
  // =========================================================================
  const radiatorPanel = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.42, 0.12), darkMetalMat);
  radiatorPanel.position.set(0, 0.97, -2.12);
  bodyGroup.add(radiatorPanel);

  // Chrome surround trim around FJ60 grille & headlights
  const grilleTop = new THREE.Mesh(new THREE.BoxGeometry(1.70, 0.032, 0.065), chromeMat);
  grilleTop.position.set(0, 1.155, -2.175);
  bodyGroup.add(grilleTop);
  const grilleBot = new THREE.Mesh(new THREE.BoxGeometry(1.70, 0.028, 0.065), chromeMat);
  grilleBot.position.set(0, 0.805, -2.175);
  bodyGroup.add(grilleBot);

  // Slatted black/chrome central radiator grille
  for (let i = 0; i < 6; i++) {
    const slat = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.018, 0.042), i === 0 || i === 5 ? chromeMat : brushedSteelMat);
    slat.position.set(0, 0.84 + i * 0.056, -2.172);
    bodyGroup.add(slat);
  }
  [-0.48, -0.24, 0, 0.24, 0.48].forEach((vx) => {
    const vRib = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.31, 0.032), darkMetalMat);
    vRib.position.set(vx, 0.98, -2.165);
    bodyGroup.add(vRib);
  });

  // Iconic centered "TOYOTA" emblem plaque
  const toyotaBadge = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.092, 0.024), badgeToyotaMat);
  toyotaBadge.position.set(0, 0.985, -2.192);
  bodyGroup.add(toyotaBadge);

  // Twin recessed round sealed-beam 1985 FJ60 headlights (parabolic LatheGeometry reflectors + fluted glass)
  const reflectorPts = [
    new THREE.Vector2(0.015, 0.0),
    new THREE.Vector2(0.045, 0.012),
    new THREE.Vector2(0.088, 0.042),
    new THREE.Vector2(0.112, 0.066),
  ];
  const reflectorGeo = new THREE.LatheGeometry(reflectorPts, 24);
  reflectorGeo.rotateX(-Math.PI / 2);

  const reflectorMat = chromeMat.clone();
  reflectorMat.side = THREE.DoubleSide;

  [-0.645, 0.645].forEach((hx) => {
    // Black/chrome headlight bezel bucket
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.31, 0.31, 0.075), darkMetalMat);
    bezel.position.set(hx, 0.98, -2.155);
    bodyGroup.add(bezel);
    const chromeRing = new THREE.Mesh(new THREE.TorusGeometry(0.116, 0.014, 10, 28), chromeMat);
    chromeRing.position.set(hx, 0.98, -2.198);
    bodyGroup.add(chromeRing);

    const reflector = new THREE.Mesh(reflectorGeo, reflectorMat);
    reflector.position.set(hx, 0.98, -2.135);
    bodyGroup.add(reflector);

    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.112, 24), headlightLensMat);
    lens.position.set(hx, 0.98, -2.202);
    lens.rotation.y = Math.PI;
    bodyGroup.add(lens);

    // Corner wrap-around amber parking/turn lamp next to headlight
    const indMat = hx < 0 ? indLeftMat : indRightMat;
    const cornerLens = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.165, 0.095), indMat);
    cornerLens.position.set(hx + (hx < 0 ? -0.195 : 0.195), 0.98, -2.125);
    bodyGroup.add(cornerLens);
  });

  // Headlight SpotLight beams (kept inside named group so vehicleLoader preserves them)
  const beamsGroup = new THREE.Group();
  beamsGroup.name = 'FJ60_HeadlightBeams';
  bodyGroup.add(beamsGroup);

  const spotLeft = new THREE.SpotLight(0xfff1cf, 0, 56, Math.PI * 0.22, 0.55, 1.35);
  spotLeft.position.set(-0.64, 0.98, -2.22);
  spotLeft.target.position.set(-0.55, 0.45, -24);
  beamsGroup.add(spotLeft);
  beamsGroup.add(spotLeft.target);

  const spotRight = new THREE.SpotLight(0xfff1cf, 0, 56, Math.PI * 0.22, 0.55, 1.35);
  spotRight.position.set(0.64, 0.98, -2.22);
  spotRight.target.position.set(0.55, 0.45, -24);
  beamsGroup.add(spotRight);
  beamsGroup.add(spotRight.target);

  // Heavy steel chrome-faced Front & Rear Bumpers with angled end caps & bumperettes
  const buildSteelBumper = (zPos: number, isFront: boolean) => {
    const bg = new THREE.Group();
    bg.position.set(0, 0.59, zPos);
    const bar = new THREE.Mesh(
      extrudeSideProfile(roundedRectShape(0.145, 0.145, 0.022), 1.88, 0, 0.014, 0.014, 2, 6),
      chromeMat,
    );
    bar.castShadow = true;
    bg.add(bar);
    // End caps wrapped back
    [-1, 1].forEach((side) => {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.155, 0.18), rubberMat);
      cap.position.set(side * 0.945, 0, isFront ? 0.07 : -0.07);
      bg.add(cap);
      // Rubber bumperettes / guards
      const guard = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.21, 0.085), rubberMat);
      guard.position.set(side * 0.44, 0.02, isFront ? -0.08 : 0.08);
      bg.add(guard);
    });
    if (isFront) {
      const fPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.14), plateMat);
      fPlate.position.set(0, 0.0, -0.092);
      fPlate.rotation.y = Math.PI;
      bg.add(fPlate);
      // Front recovery tow hooks
      [-0.44, 0.44].forEach((tx) => {
        const hook = new THREE.Mesh(new THREE.TorusGeometry(0.042, 0.012, 8, 16, Math.PI * 1.4), darkMetalMat);
        hook.position.set(tx, -0.08, -0.04);
        hook.rotation.y = Math.PI / 2;
        bg.add(hook);
      });
    } else {
      // Rear receiver hitch
      const hitch = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 0.18), darkMetalMat);
      hitch.position.set(0, -0.075, 0.07);
      bg.add(hitch);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.032, 12, 10), chromeMat);
      ball.position.set(0, -0.01, 0.14);
      bg.add(ball);
    }
    return bg;
  };
  bodyGroup.add(buildSteelBumper(-2.24, true));
  bodyGroup.add(buildSteelBumper(2.26, false));

  // Classic multi-element FJ60 vertical rear taillights (ribbed lenses)
  [-0.81, 0.81].forEach((tx) => {
    const indMat = tx < 0 ? indLeftMat : indRightMat;
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.34, 0.075), darkMetalMat);
    housing.position.set(tx, 1.03, 2.22);
    bodyGroup.add(housing);
    const amber = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.095, 0.045), indMat);
    amber.position.set(tx, 1.135, 2.248);
    bodyGroup.add(amber);
    const brake = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.11, 0.045), brakeLensMat);
    brake.position.set(tx, 1.028, 2.248);
    bodyGroup.add(brake);
    const rev = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.075, 0.045), reverseLensMat);
    rev.position.set(tx, 0.928, 2.248);
    bodyGroup.add(rev);
  });

  // =========================================================================
  // 4. GREENHOUSE, PILLARS, WINDOWS, CURVED ROOF, MIRRORS & WIPERS
  // =========================================================================
  const buildPillar = (p1: THREE.Vector3, p2: THREE.Vector3, rad: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(p1, p2), 4, rad, 8, false), mat);
    m.castShadow = true;
    return m;
  };

  [-1, 1].forEach((side) => {
    // Raked A-pillar (clear of driver FOV)
    bodyGroup.add(
      buildPillar(
        new THREE.Vector3(side * 0.84, 1.24, -0.68),
        new THREE.Vector3(side * 0.77, 1.84, -0.34),
        0.044,
        paintMat,
      ),
    );
    // B-pillar
    bodyGroup.add(
      buildPillar(
        new THREE.Vector3(side * 0.84, 1.24, 0.16),
        new THREE.Vector3(side * 0.77, 1.84, 0.18),
        0.038,
        paintMat,
      ),
    );
    // C-pillar
    bodyGroup.add(
      buildPillar(
        new THREE.Vector3(side * 0.84, 1.24, 0.98),
        new THREE.Vector3(side * 0.77, 1.84, 0.96),
        0.044,
        paintMat,
      ),
    );
    // Rear D-pillar
    bodyGroup.add(
      buildPillar(
        new THREE.Vector3(side * 0.83, 1.24, 2.18),
        new THREE.Vector3(side * 0.76, 1.84, 2.04),
        0.052,
        paintMat,
      ),
    );

    // Upper window frame rail & rubber drip rail rain gutter
    const topRail = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.058, 2.42), paintMat);
    topRail.position.set(side * 0.77, 1.835, 0.85);
    bodyGroup.add(topRail);

    const gutter = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.022, 2.46), chromeMat);
    gutter.position.set(side * 0.815, 1.848, 0.85);
    bodyGroup.add(gutter);

    // Tinted side windows (front door, rear door, long cargo quarter)
    const sideWinSpecs = [
      { z: -0.22, len: 0.72 },
      { z: 0.58, len: 0.74 },
      { z: 1.50, len: 1.02 },
    ];
    sideWinSpecs.forEach(({ z, len }) => {
      const wPlane = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.56), glassMat);
      wPlane.position.set(side * 0.802, 1.545, z);
      wPlane.rotation.order = 'YXZ';
      wPlane.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      wPlane.rotation.x = -0.115;
      bodyGroup.add(wPlane);
    });

    // Classic West-Coast / tripod chrome side mirrors on tubular stalks
    const mirrorGroup = new THREE.Group();
    const stalk1 = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.88, 1.24, -0.54),
      new THREE.Vector3(side * 1.03, 1.29, -0.56),
      new THREE.Vector3(side * 1.07, 1.44, -0.54),
    ]);
    mirrorGroup.add(new THREE.Mesh(new THREE.TubeGeometry(stalk1, 10, 0.011, 8, false), chromeMat));
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.21, 0.135), chromeMat);
    head.position.set(side * 1.08, 1.46, -0.54);
    head.rotation.y = side > 0 ? -0.14 : 0.14;
    mirrorGroup.add(head);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.118, 0.185), chromeMat);
    glass.position.set(side * 1.08, 1.46, -0.52);
    mirrorGroup.add(glass);
    bodyGroup.add(mirrorGroup);
  });

  // Slightly crowned sculpted roof panel (two-tone ivory cream top — authentic Sana'a desert spec)
  const roofShape = new THREE.Shape();
  roofShape.moveTo(-0.36, 1.84);
  roofShape.quadraticCurveTo(-0.28, 1.91, -0.14, 1.92);
  roofShape.lineTo(1.94, 1.915);
  roofShape.quadraticCurveTo(2.04, 1.90, 2.08, 1.84);
  roofShape.closePath();
  const roofMesh = new THREE.Mesh(extrudeSideProfile(roofShape, 1.54, 0, 0.035, 0.03, 3, 12), roofPaintMat);
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  bodyGroup.add(roofMesh);

  // Subtle longitudinal stiffening ribs across roof
  [-0.50, -0.25, 0, 0.25, 0.50].forEach((rx) => {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.016, 2.10), roofPaintMat);
    rib.position.set(rx, 1.932, 0.88);
    bodyGroup.add(rib);
  });

  // Windshield glass + rubber gasket + dual wipers
  const wsPlane = new THREE.Mesh(new THREE.PlaneGeometry(1.56, 0.68), glassMat);
  wsPlane.position.set(0, 1.545, -0.51);
  wsPlane.rotation.x = 0.52;
  bodyGroup.add(wsPlane);

  const wsBottomTrim = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.042, 0.055), rubberMat);
  wsBottomTrim.position.set(0, 1.255, -0.68);
  bodyGroup.add(wsBottomTrim);

  // Dual front windshield wipers
  [-0.36, 0.24].forEach((wx) => {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.014, 0.018), darkMetalMat);
    arm.position.set(wx, 1.29, -0.65);
    arm.rotation.z = 0.08;
    arm.rotation.x = 0.5;
    bodyGroup.add(arm);
  });

  // Rear liftgate tinted glass + rear wiper
  const rearGlass = new THREE.Mesh(new THREE.PlaneGeometry(1.48, 0.61), glassMat);
  rearGlass.position.set(0, 1.545, 2.11);
  rearGlass.rotation.x = -0.22;
  bodyGroup.add(rearGlass);
  const rearWiper = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.014, 0.016), darkMetalMat);
  rearWiper.position.set(-0.18, 1.31, 2.18);
  rearWiper.rotation.z = 0.14;
  bodyGroup.add(rearWiper);

  // Telescoping chrome radio antenna on front-right fender
  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.007, 0.92, 6), chromeMat);
  antenna.position.set(0.84, 1.66, -0.78);
  bodyGroup.add(antenna);
  const antTip = new THREE.Mesh(new THREE.SphereGeometry(0.011, 8, 8), chromeMat);
  antTip.position.set(0.84, 2.12, -0.78);
  bodyGroup.add(antTip);

  // =========================================================================
  // 5. DETAILED HOLLOW INTERIOR (DASH, GAUGES, 3-SPOKE WHEEL, SEATS, PEDALS)
  // =========================================================================
  const interior = new THREE.Group();
  interior.name = 'FJ60_Interior';
  bodyGroup.add(interior);

  // Cabin carpet floor & interior door trim cards
  const carpet = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.02, 2.66), carpetMat);
  carpet.position.set(0, 0.635, 0.68);
  interior.add(carpet);

  [-0.78, 0.78].forEach((dx) => {
    const card = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.56, 1.72), interiorPanelMat);
    card.position.set(dx, 0.93, 0.22);
    interior.add(card);
    // Armrests on doors
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.055, 0.36), dashMat);
    arm.position.set(dx + (dx < 0 ? 0.05 : -0.05), 0.99, 0.02);
    interior.add(arm);
  });

  // Textured vinyl dashboard body
  const dashBody = new THREE.Mesh(
    extrudeSideProfile(roundedRectShape(0.42, 0.28, 0.042), 1.56, 0, 0.018, 0.018, 2, 8),
    dashMat,
  );
  dashBody.position.set(0, 1.07, -0.45);
  interior.add(dashBody);

  // Upper dash pad shelf
  const dashTopPad = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.052, 0.44), dashMat);
  dashTopPad.position.set(0, 1.22, -0.45);
  interior.add(dashTopPad);

  // Passenger grab handle & glovebox door
  const grabCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.24, 1.09, -0.22),
    new THREE.Vector3(0.26, 1.09, -0.17),
    new THREE.Vector3(0.56, 1.09, -0.17),
    new THREE.Vector3(0.58, 1.09, -0.22),
  ]);
  interior.add(new THREE.Mesh(new THREE.TubeGeometry(grabCurve, 12, 0.014, 8, false), darkMetalMat));
  const glovebox = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.16, 0.025), interiorPanelMat);
  glovebox.position.set(0.42, 0.97, -0.23);
  interior.add(glovebox);

  // Center radio cassette + AC vents + sliders
  const centerStack = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.24, 0.045), darkMetalMat);
  centerStack.position.set(0, 1.02, -0.23);
  interior.add(centerStack);
  const cassetteSlot = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.04, 0.02), brushedSteelMat);
  cassetteSlot.position.set(0, 1.03, -0.205);
  interior.add(cassetteSlot);

  // Angled Instrument Cluster Binnacle (LHD x = -0.41)
  const binnacle = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.18, 0.12), dashMat);
  binnacle.position.set(-0.41, 1.155, -0.26);
  binnacle.rotation.x = -0.14;
  interior.add(binnacle);

  const dialFaceGroup = new THREE.Group();
  dialFaceGroup.position.set(-0.41, 1.148, -0.195);
  dialFaceGroup.rotation.x = -0.14;
  interior.add(dialFaceGroup);

  const speedDialMesh = new THREE.Mesh(new THREE.CircleGeometry(0.068, 28), dialGlowMat);
  speedDialMesh.position.set(-0.088, 0, 0);
  dialFaceGroup.add(speedDialMesh);
  const speedRing = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.005, 8, 28), chromeMat);
  speedRing.position.set(-0.088, 0, 0.002);
  dialFaceGroup.add(speedRing);

  const rpmDialMesh = new THREE.Mesh(new THREE.CircleGeometry(0.068, 28), rpmGlowMat);
  rpmDialMesh.position.set(0.088, 0, 0);
  dialFaceGroup.add(rpmDialMesh);
  const rpmRing = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.005, 8, 28), chromeMat);
  rpmRing.position.set(0.088, 0, 0.002);
  dialFaceGroup.add(rpmRing);

  const auxDialMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.068, 0.092), auxGlowMat);
  auxDialMesh.position.set(0, -0.004, 0.001);
  dialFaceGroup.add(auxDialMesh);

  const needleMat = new THREE.MeshBasicMaterial({ color: 0xff5a2c });
  const makeNeedle = (x: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0, 0.006);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.056, 0.004), needleMat);
    blade.position.y = 0.022;
    pivot.add(blade);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.008, 12).rotateX(Math.PI / 2), darkMetalMat);
    pivot.add(cap);
    dialFaceGroup.add(pivot);
    return pivot;
  };
  const speedNeedle = makeNeedle(-0.088);
  const rpmNeedle = makeNeedle(0.088);

  // Steering column, indicator/wiper stalks & classic 3-spoke Toyota FJ60 wheel
  const col = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.34, 12).rotateX(Math.PI / 2), darkMetalMat);
  col.position.set(-0.41, 1.07, -0.22);
  col.rotation.x = -0.44;
  interior.add(col);
  [-1, 1].forEach((side) => {
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.009, 0.14, 8).rotateZ(Math.PI / 2), darkMetalMat);
    stalk.position.set(-0.41 + side * 0.095, 1.11, -0.17);
    stalk.rotation.z = side * 0.18;
    interior.add(stalk);
  });

  const steeringWheel = new THREE.Group();
  steeringWheel.position.set(-0.41, 1.11, -0.09);
  steeringWheel.rotation.x = -0.44;
  interior.add(steeringWheel);

  const rimWheel = new THREE.Mesh(new THREE.TorusGeometry(0.195, 0.019, 12, 32), rubberMat);
  steeringWheel.add(rimWheel);
  // Classic FJ60 T-spoke layout angled slightly downward so upper view to dials is wide open
  [0, -1.42, 1.42].forEach((ang) => {
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.175, 0.022), darkMetalMat);
    spoke.rotation.z = ang + Math.PI;
    spoke.position.set(Math.sin(ang) * 0.095, -Math.cos(ang) * 0.095, -0.006);
    steeringWheel.add(spoke);
  });
  const hornPad = new THREE.Mesh(new THREE.BoxGeometry(0.105, 0.068, 0.032), rubberMat);
  hornPad.position.set(0, -0.012, 0.01);
  steeringWheel.add(hornPad);

  // Center tunnel, H-pattern gear shifter, 4WD transfer lever & handbrake
  const tunnel = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.92), carpetMat);
  tunnel.position.set(0, 0.69, -0.02);
  interior.add(tunnel);

  const shiftBoot = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.12, 12), rubberMat);
  shiftBoot.position.set(-0.04, 0.78, -0.04);
  interior.add(shiftBoot);

  const gearShifter = new THREE.Group();
  gearShifter.position.set(-0.04, 0.79, -0.04);
  interior.add(gearShifter);
  const shiftRod = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.011, 0.34, 8), chromeMat);
  shiftRod.position.y = 0.16;
  gearShifter.add(shiftRod);
  const shiftKnob = new THREE.Mesh(new THREE.SphereGeometry(0.028, 12, 12), rubberMat);
  shiftKnob.position.y = 0.34;
  gearShifter.add(shiftKnob);

  // 4WD H/L transfer lever + handbrake
  const xferRod = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.009, 0.24, 8), darkMetalMat);
  xferRod.position.set(0.08, 0.87, -0.02);
  interior.add(xferRod);
  const handbrake = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.038, 0.28), rubberMat);
  handbrake.position.set(0.02, 0.79, 0.32);
  handbrake.rotation.x = -0.2;
  interior.add(handbrake);

  // Foot pedals (clutch, brake, accelerator)
  [-0.53, -0.41, -0.30].forEach((px) => {
    const pedal = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.085, 0.018), rubberMat);
    pedal.position.set(px, 0.76, -0.56);
    pedal.rotation.x = -0.35;
    interior.add(pedal);
  });

  // Contoured front bucket seats with side bolsters & classic striped FJ60 cloth
  const buildBucketSeat = (sx: number) => {
    const sg = new THREE.Group();
    sg.position.set(sx, 0.74, 0.24);
    const cushionShape = roundedRectShape(0.48, 0.13, 0.038);
    const cushion = new THREE.Mesh(extrudeSideProfile(cushionShape, 0.48, 0, 0.016, 0.014, 2, 8), seatClothMat);
    sg.add(cushion);

    const backShape = roundedRectShape(0.14, 0.54, 0.042);
    const back = new THREE.Mesh(extrudeSideProfile(backShape, 0.46, 0, 0.018, 0.015, 2, 8), seatClothMat);
    back.position.set(0, 0.30, 0.24);
    back.rotation.x = 0.14;
    sg.add(back);

    // Side bolsters on seatback
    [-0.22, 0.22].forEach((bx) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.44, 0.14), interiorPanelMat);
      b.position.set(bx, 0.28, 0.20);
      b.rotation.x = 0.14;
      sg.add(b);
    });

    // Headrest (positioned back slightly so dashboard camera at z=0.44 is completely clear!)
    const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.085), interiorPanelMat);
    headrest.position.set(0, 0.66, 0.31);
    sg.add(headrest);
    return sg;
  };
  interior.add(buildBucketSeat(-0.42));
  interior.add(buildBucketSeat(0.42));

  // Rear bench seat
  const rearCushion = new THREE.Mesh(
    extrudeSideProfile(roundedRectShape(0.48, 0.14, 0.035), 1.38, 0, 0.015, 0.015, 2, 8),
    seatClothMat,
  );
  rearCushion.position.set(0, 0.78, 1.08);
  interior.add(rearCushion);
  const rearBack = new THREE.Mesh(
    extrudeSideProfile(roundedRectShape(0.14, 0.52, 0.035), 1.38, 0, 0.015, 0.015, 2, 8),
    seatClothMat,
  );
  rearBack.position.set(0, 1.08, 1.30);
  rearBack.rotation.x = 0.12;
  interior.add(rearBack);

  // Rearview mirror & sun visors
  const rvArm = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.12, 8), darkMetalMat);
  rvArm.position.set(0, 1.78, -0.34);
  interior.add(rvArm);
  const rvMirror = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.068, 0.022), darkMetalMat);
  rvMirror.position.set(0, 1.71, -0.32);
  interior.add(rvMirror);
  [-0.36, 0.36].forEach((vx) => {
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.022, 0.14), interiorPanelMat);
    visor.position.set(vx, 1.785, -0.28);
    visor.rotation.x = 0.12;
    interior.add(visor);
  });

  // =========================================================================
  // 6. EXPEDITION ROOF RACK & AUTHENTIC YEMENI TRAVEL LUGGAGE
  //    Named 'FJ60_RoofRackAndLuggage' so vehicleLoader.ts preserves it!
  // =========================================================================
  const rackRoot = new THREE.Group();
  rackRoot.name = 'FJ60_RoofRackAndLuggage';
  rackRoot.position.set(0, 1.925, 0.88);
  bodyGroup.add(rackRoot);

  const rackW = 1.44;
  const rackL = 2.02;
  const rackH = 0.14;

  // 8 steel rain-gutter clamp feet firmly gripping the roof drip rails
  [-0.80, -0.26, 0.28, 0.82].forEach((fz) => {
    [-1, 1].forEach((side) => {
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.145, 0.048), rackSteelMat);
      foot.name = 'FJ60_GutterFoot';
      foot.position.set(side * 0.755, -0.025, fz);
      foot.rotation.z = side * 0.16;
      rackRoot.add(foot);
      const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.032, 0.062), brushedSteelMat);
      clamp.name = 'FJ60_GutterClamp';
      clamp.position.set(side * 0.79, -0.082, fz);
      rackRoot.add(clamp);
    });
  });

  // Tubular perimeter base frame & upper basket rail (TubeGeometry)
  const makeRectLoop = (y: number, radius: number) => {
    const hw = rackW / 2;
    const hl = rackL / 2;
    const pts = [
      new THREE.Vector3(-hw, y, -hl),
      new THREE.Vector3(hw, y, -hl),
      new THREE.Vector3(hw, y, hl),
      new THREE.Vector3(-hw, y, hl),
      new THREE.Vector3(-hw, y, -hl),
    ];
    const loop = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const seg = new THREE.Mesh(new THREE.TubeGeometry(new THREE.LineCurve3(pts[i], pts[i + 1]), 2, radius, 8, false), rackSteelMat);
      seg.castShadow = true;
      loop.add(seg);
    }
    return loop;
  };
  rackRoot.add(makeRectLoop(0.045, 0.017));
  rackRoot.add(makeRectLoop(0.045 + rackH, 0.015));

  // Corner & mid vertical stanchions connecting base to upper rail
  [-rackL / 2, -0.35, 0.35, rackL / 2].forEach((sz) => {
    [-rackW / 2, rackW / 2].forEach((sx) => {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, rackH, 8), rackSteelMat);
      post.position.set(sx, 0.045 + rackH / 2, sz);
      rackRoot.add(post);
    });
  });

  // 7 steel cargo floor slats across the rack
  for (let i = 0; i < 7; i++) {
    const sz = -rackL / 2 + 0.14 + i * ((rackL - 0.28) / 6);
    const slat = new THREE.Mesh(new THREE.BoxGeometry(rackW, 0.018, 0.046), rackSteelMat);
    slat.position.set(0, 0.045, sz);
    slat.castShadow = true;
    rackRoot.add(slat);
  }

  // Luggage group (subtle physics sway on bumps & hard cornering)
  const luggageGroup = new THREE.Group();
  luggageGroup.name = 'FJ60_LuggageCargo';
  luggageGroup.position.set(0, 0.056, 0);
  rackRoot.add(luggageGroup);

  // 1) Large vintage weathered brown leather suitcase (front-left)
  const leatherCase = buildVintageSuitcase(
    0.66,
    0.24,
    0.44,
    leatherMat,
    strapLeatherMat,
    brassMat,
    strapLeatherMat,
    tagMat,
  );
  leatherCase.position.set(-0.32, 0.135, -0.66);
  leatherCase.rotation.y = 0.02;
  luggageGroup.add(leatherCase);

  // 2) Classic burgundy hard-shell suitcase (mid-left, clear gap behind front case)
  const burgundyCase = buildVintageSuitcase(
    0.62,
    0.22,
    0.40,
    burgundyShellMat,
    strapLeatherMat,
    chromeMat,
    darkMetalMat,
    tagMat,
  );
  burgundyCase.position.set(-0.33, 0.125, -0.02);
  burgundyCase.rotation.y = -0.03;
  luggageGroup.add(burgundyCase);

  // 3) Smaller tan leather overnight case stacked cleanly on top of front leather suitcase
  const smallCase = buildVintageSuitcase(
    0.46,
    0.16,
    0.30,
    leatherMat,
    strapLeatherMat,
    brassMat,
    strapLeatherMat,
  );
  smallCase.position.set(-0.32, 0.37, -0.66);
  smallCase.rotation.y = -0.04;
  luggageGroup.add(smallCase);

  // 4) Heavy olive canvas duffel bag (pillowed cylinder, mid-right clear of jerrycan & navy bag)
  const duffelGroup = new THREE.Group();
  duffelGroup.position.set(0.38, 0.15, -0.24);
  duffelGroup.rotation.y = 0.03;
  const duffelPts = [
    new THREE.Vector2(0.01, -0.32),
    new THREE.Vector2(0.132, -0.295),
    new THREE.Vector2(0.158, -0.15),
    new THREE.Vector2(0.165, 0.0),
    new THREE.Vector2(0.158, 0.15),
    new THREE.Vector2(0.132, 0.295),
    new THREE.Vector2(0.01, 0.32),
  ];
  const duffelGeo = new THREE.LatheGeometry(duffelPts, 20);
  duffelGeo.rotateX(Math.PI / 2);
  const duffelMesh = new THREE.Mesh(duffelGeo, canvasMat);
  duffelMesh.scale.set(1.06, 0.88, 1);
  duffelMesh.castShadow = true;
  duffelGroup.add(duffelMesh);
  [-0.14, 0.14].forEach((cz) => {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.148, 0.013, 8, 20), strapLeatherMat);
    ring.scale.set(1.08, 0.9, 1);
    ring.position.z = cz;
    duffelGroup.add(ring);
  });
  const zipper = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.012, 0.52), brassMat);
  zipper.position.y = 0.145;
  duffelGroup.add(zipper);
  luggageGroup.add(duffelGroup);

  // 5) Dark navy woven soft travel bag (rear-right, clear of duffel & rear rolled rug)
  const navyBag = buildVintageSuitcase(0.46, 0.22, 0.38, navyBagMat, darkMetalMat, chromeMat, darkMetalMat);
  navyBag.position.set(0.38, 0.125, 0.40);
  navyBag.rotation.y = 0.04;
  luggageGroup.add(navyBag);

  // 6) Rolled traditional Yemeni wool blanket / Shamla spanning cleanly across rear inside rack rails
  const rugGroup = new THREE.Group();
  rugGroup.position.set(0, 0.14, 0.84);
  const rugRoll = new THREE.Mesh(
    new THREE.CylinderGeometry(0.132, 0.136, 1.12, 22).rotateZ(Math.PI / 2),
    rugMat,
  );
  rugRoll.castShadow = true;
  rugGroup.add(rugRoll);
  // Subtle cream wool fringe tufts at both ends (total width 1.24m, safely inside 1.44m rack)
  [-0.585, 0.585].forEach((ex) => {
    const fringe = new THREE.Mesh(
      new THREE.CylinderGeometry(0.118, 0.095, 0.052, 14).rotateZ(Math.PI / 2),
      ropeMat,
    );
    fringe.position.x = ex;
    rugGroup.add(fringe);
  });
  // Twin dark leather cinch straps binding the rolled blanket
  [-0.34, 0.34].forEach((sx) => {
    const tie = new THREE.Mesh(new THREE.TorusGeometry(0.138, 0.013, 8, 22).rotateY(Math.PI / 2), strapLeatherMat);
    tie.position.x = sx;
    rugGroup.add(tie);
  });
  luggageGroup.add(rugGroup);

  // 7) Twine-bound cardboard travel parcel box stacked cleanly atop navy bag
  const parcel = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.18, 0.30), cardboardMat);
  parcel.position.set(0.38, 0.348, 0.40);
  parcel.rotation.y = -0.04;
  parcel.castShadow = true;
  luggageGroup.add(parcel);
  const twine1 = new THREE.Mesh(new THREE.BoxGeometry(0.39, 0.19, 0.012), ropeMat);
  twine1.position.copy(parcel.position);
  twine1.rotation.copy(parcel.rotation);
  luggageGroup.add(twine1);
  const twine2 = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.19, 0.31), ropeMat);
  twine2.position.copy(parcel.position);
  twine2.rotation.copy(parcel.rotation);
  luggageGroup.add(twine2);

  // 8) Blue 20L utility water jerrycan (upright front-right corner)
  const jCan = new THREE.Group();
  jCan.position.set(0.42, 0.195, -0.78);
  jCan.rotation.y = -0.06;
  const canBody = new THREE.Mesh(
    extrudeSideProfile(roundedRectShape(0.22, 0.36, 0.03), 0.18, 0, 0.016, 0.015, 2, 8),
    jerrycanMat,
  );
  canBody.castShadow = true;
  jCan.add(canBody);
  const canSpout = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.032, 0.075, 10), darkMetalMat);
  canSpout.position.set(-0.04, 0.21, -0.05);
  jCan.add(canSpout);
  const canHandle = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.036, 0.11), jerrycanMat);
  canHandle.position.set(0.04, 0.21, 0.04);
  jCan.add(canHandle);
  luggageGroup.add(jCan);

  // 9) Yellow nylon ratchet tie-down straps wrapped over exact luggage tops (no distortion scale!)
  const strapSpecs: { z: number; leftY: number; rightY: number }[] = [
    { z: -0.66, leftY: 0.485, rightY: 0.415 },
    { z: -0.02, leftY: 0.275, rightY: 0.31 },
    { z: 0.40, leftY: 0.04, rightY: 0.45 },
  ];
  strapSpecs.forEach(({ z, leftY, rightY }) => {
    const midY = Math.max(leftY, rightY) * 0.92;
    const strapCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-rackW / 2, 0.01, z),
      new THREE.Vector3(-0.62, Math.max(0.18, leftY * 0.88), z),
      new THREE.Vector3(-0.32, leftY, z),
      new THREE.Vector3(0.08, Math.min(midY, Math.max(leftY, rightY) * 0.72), z),
      new THREE.Vector3(0.38, rightY, z),
      new THREE.Vector3(0.64, Math.max(0.20, rightY * 0.65), z),
      new THREE.Vector3(rackW / 2, 0.01, z),
    ]);
    const strap = new THREE.Mesh(new THREE.TubeGeometry(strapCurve, 26, 0.013, 6, false), yellowStrapMat);
    luggageGroup.add(strap);

    // Metallic ratchet buckle resting directly on the right strap slope
    const ratchet = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.032, 0.056), brushedSteelMat);
    ratchet.position.set(0.64, Math.max(0.20, rightY * 0.65), z);
    ratchet.rotation.z = -0.68;
    luggageGroup.add(ratchet);
  });

  // Diagonal braided hemp cargo ropes securing all luggage corners forward-to-aft
  const ropeDiagA = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-rackW / 2, 0.08, -rackL / 2 + 0.08),
    new THREE.Vector3(-0.32, 0.495, -0.66),
    new THREE.Vector3(0.38, 0.455, 0.40),
    new THREE.Vector3(rackW / 2, 0.08, rackL / 2 - 0.08),
  ]);
  luggageGroup.add(new THREE.Mesh(new THREE.TubeGeometry(ropeDiagA, 28, 0.009, 6, false), ropeMat));

  const ropeDiagB = new THREE.CatmullRomCurve3([
    new THREE.Vector3(rackW / 2, 0.08, -rackL / 2 + 0.08),
    new THREE.Vector3(0.38, 0.32, -0.24),
    new THREE.Vector3(-0.28, 0.285, 0.84),
    new THREE.Vector3(-rackW / 2, 0.08, rackL / 2 - 0.08),
  ]);
  luggageGroup.add(new THREE.Mesh(new THREE.TubeGeometry(ropeDiagB, 28, 0.009, 6, false), ropeMat));

  // =========================================================================
  // 7. FOUR INDEPENDENTLY ROTATING & STEERING WHEELS (exact physics match)
  // =========================================================================
  const wheelMats = {
    tireTread: tireTreadMat,
    tireSidewall: tireSidewallMat,
    rubberPlain: rubberMat,
    rimSteel: rimSteelMat,
    chrome: chromeMat,
    darkIron: darkMetalMat,
    hubRed: hubRedMat,
  };
  const wheelConfigs: { x: number; z: number; isFront: boolean }[] = [
    { x: -TRACK_HALF, z: FRONT_AXLE_Z, isFront: true },  // FL
    { x: TRACK_HALF, z: FRONT_AXLE_Z, isFront: true },   // FR
    { x: -TRACK_HALF, z: REAR_AXLE_Z, isFront: false },  // RL
    { x: TRACK_HALF, z: REAR_AXLE_Z, isFront: false },   // RR
  ];
  const wheels: WheelRig[] = wheelConfigs.map((cfg) => {
    const pivot = new THREE.Group();
    pivot.position.set(cfg.x, WHEEL_RADIUS, cfg.z);
    const spin = new THREE.Group();
    spin.add(buildWheelAssembly(cfg.isFront, cfg.x > 0, wheelMats));
    pivot.add(spin);
    root.add(pivot);
    return {
      pivot,
      spin,
      restY: WHEEL_RADIUS,
      baseX: cfg.x,
      baseZ: cfg.z,
      isFront: cfg.isFront,
    };
  });

  // Soft ground contact shadow under the Land Cruiser
  const shadowGeo = new THREE.PlaneGeometry(2.45, 5.15);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: tex.contactShadowMap,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
  contactShadow.position.set(0, 0.03, 0.02);
  root.add(contactShadow);

  // =========================================================================
  // 8. LIVE STATS, LIGHTS, GAUGES & CLEAN DISPOSAL
  // =========================================================================
  let meshCount = 0;
  let triangleCount = 0;
  const texSet = new Set<string>();
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();

  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      meshCount++;
      const mesh = obj as THREE.Mesh;
      geometries.add(mesh.geometry);
      if (mesh.geometry.index) triangleCount += mesh.geometry.index.count / 3;
      else if (mesh.geometry.attributes.position) triangleCount += mesh.geometry.attributes.position.count / 3;
      const matList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      matList.forEach((m) => {
        if (!m) return;
        materials.add(m);
        const std = m as THREE.MeshStandardMaterial;
        [std.map, std.normalMap, std.roughnessMap, std.metalnessMap, std.emissiveMap].forEach((t) => {
          if (t) texSet.add(t.uuid);
        });
      });
    }
  });

  const stats: VehicleGeometryStats = {
    meshCount,
    triangleCount: Math.round(triangleCount),
    textureCount: texSet.size,
  };

  const updateLights: LandCruiserRig['updateLights'] = ({
    headlights,
    braking,
    reversing,
    indicator,
    blinkOn,
    nightFactor,
  }) => {
    const low = headlights === 'low';
    const high = headlights === 'high';
    headlightLensMat.emissiveIntensity = high ? 2.4 : low ? 1.5 : 0.05 + nightFactor * 0.1;
    spotLeft.intensity = high ? 34 : low ? 18 : 0;
    spotRight.intensity = high ? 34 : low ? 18 : 0;
    spotLeft.distance = high ? 84 : 52;
    spotRight.distance = high ? 84 : 52;

    const tailBase = headlights !== 'off' ? 0.55 : 0.05;
    brakeLensMat.emissiveIntensity = braking ? 2.4 : tailBase;
    reverseLensMat.emissiveIntensity = reversing ? 2.0 : 0.0;

    const leftActive = (indicator === 'left' || indicator === 'hazard') && blinkOn;
    const rightActive = (indicator === 'right' || indicator === 'hazard') && blinkOn;
    indLeftMat.emissiveIntensity = leftActive ? 2.5 : 0;
    indRightMat.emissiveIntensity = rightActive ? 2.5 : 0;

    const dashGlow = headlights !== 'off' || nightFactor > 0.35 ? 0.92 : 0.18;
    dialGlowMat.emissiveIntensity = dashGlow;
    rpmGlowMat.emissiveIntensity = dashGlow;
    auxGlowMat.emissiveIntensity = dashGlow * 0.85;
  };

  const driverEyeLocal = new THREE.Vector3(-0.42, 1.57, 0.14);
  const dashCamLocal = new THREE.Vector3(-0.41, 1.50, 0.44);
  const lampMaterials = {
    headlight: headlightLensMat,
    brake: brakeLensMat,
    reverse: reverseLensMat,
    indLeft: indLeftMat,
    indRight: indRightMat,
  };

  let rigRef: LandCruiserRig;

  const updateGauges: LandCruiserRig['updateGauges'] = (speedKmh, rpm, steerRad, gear) => {
    rigRef.steeringWheel.rotation.z = -steerRad * 2.4;
    const spT = THREE.MathUtils.clamp(Math.abs(speedKmh) / 160, 0, 1);
    speedNeedle.rotation.z = THREE.MathUtils.lerp(Math.PI * 0.75, -Math.PI * 0.75, spT);
    const rpmT = THREE.MathUtils.clamp(rpm / 6000, 0, 1);
    rpmNeedle.rotation.z = THREE.MathUtils.lerp(Math.PI * 0.75, -Math.PI * 0.75, rpmT);

    // Classic H42 4-speed manual shifter throw positions
    const shifts: Record<number, [number, number]> = {
      [-1]: [0.16, 0.14],
      0: [0, 0],
      1: [-0.14, -0.14],
      2: [-0.14, 0.14],
      3: [0.06, -0.14],
      4: [0.06, 0.14],
    };
    const [rz, rx] = shifts[gear] || [0, 0];
    gearShifter.rotation.z = rz;
    gearShifter.rotation.x = rx;
  };

  const dispose = () => {
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        geometries.add(m.geometry);
        const ms = Array.isArray(m.material) ? m.material : [m.material];
        ms.forEach((mat) => {
          if (mat) materials.add(mat);
        });
      }
    });
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
    ownedTextures.forEach((t) => t.dispose());
    pbr.dispose();
  };

  rigRef = {
    root,
    bodyGroup,
    luggageGroup,
    steeringWheel,
    gearShifter,
    speedNeedle,
    rpmNeedle,
    wheels,
    exhaustTipLocal,
    driverEyeLocal,
    dashCamLocal,
    lampMaterials,
    contactShadow,
    stats,
    updateLights,
    updateGauges,
    dispose,
  };
  return rigRef;
}
