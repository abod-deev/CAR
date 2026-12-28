import * as THREE from 'three';
import {
  DESTINATION_S,
  HALF_ROAD,
  INTERSECTIONS,
  POTHOLES,
  ROAD_LENGTH,
  ROAD_WIDTH,
  SIDEWALK_WIDTH,
  SPEED_BUMPS,
  groundHeightAt,
  isAtIntersection,
  sampleRoad,
} from './road';
import type { TextureLibrary } from './textures';

export interface EnvironmentBuild {
  group: THREE.Group;
  flagMesh: THREE.Mesh;
  destinationBeacon: THREE.Group;
  setNightFactor: (night: number) => void;
}

function seededRand(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function buildRibbonMesh(
  startS: number,
  endS: number,
  stepS: number,
  latLeft: number,
  latRight: number,
  yOffsetFn: (s: number, lat: number) => number,
  uvScaleV: number,
  material: THREE.Material,
  skipFn?: (s: number) => boolean,
): THREE.Mesh {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const count = Math.floor((endS - startS) / stepS);
  const cols = 3; // left, center crown, right

  for (let i = 0; i <= count; i++) {
    const s = startS + i * stepS;
    const sample = sampleRoad(s);
    const v = s * uvScaleV;

    for (let c = 0; c < cols; c++) {
      const t = c / (cols - 1);
      const lat = latLeft + (latRight - latLeft) * t;
      const x = sample.point.x + sample.right.x * lat;
      const z = sample.point.z + sample.right.z * lat;
      const y = sample.point.y + yOffsetFn(s, lat);
      positions.push(x, y, z);
      uvs.push(t, v);
    }

    if (i < count && (!skipFn || !skipFn(s + stepS * 0.5))) {
      const row0 = i * cols;
      const row1 = (i + 1) * cols;
      for (let c = 0; c < cols - 1; c++) {
        indices.push(row0 + c, row1 + c, row0 + c + 1);
        indices.push(row0 + c + 1, row1 + c, row1 + c + 1);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  return mesh;
}

export function buildSanaaEnvironment(tex: TextureLibrary, isSoftwareGl: boolean): EnvironmentBuild {
  const group = new THREE.Group();
  const rand = seededRand(198501);
  const streetLampMaterials: THREE.MeshStandardMaterial[] = [];
  const stationLights: THREE.PointLight[] = [];
  const streetPointLights: THREE.PointLight[] = [];

  // Shared PBR materials
  const habashMat = new THREE.MeshStandardMaterial({ map: tex.habashStoneMap, roughness: 0.9, metalness: 0.04 });
  const trimWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf0e9dc, roughness: 0.85, metalness: 0.02 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x8f7458, roughness: 0.95 });
  const metalPoleMat = new THREE.MeshStandardMaterial({ color: 0x575450, roughness: 0.55, metalness: 0.65 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x5d442f, roughness: 0.92 });
  const awningColors = [0x1f5c4d, 0x9b3a2e, 0x2a4e73, 0xb57b2a, 0x4f4a45];
  const awningMats = awningColors.map(
    (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.86, side: THREE.DoubleSide }),
  );
  const facadeMats = tex.sanaaFacades.map(
    (m) => new THREE.MeshStandardMaterial({ map: m, roughness: 0.86, metalness: 0.03 }),
  );
  const shutterMats = tex.shopShutters.map(
    (m) => new THREE.MeshStandardMaterial({ map: m, roughness: 0.64, metalness: 0.45 }),
  );

  // --- 1. Continuous Surrounding Yemeni Highland Terrain & Mountains ---
  const terWidth = 480;
  const terLen = 1480;
  const segX = 64;
  const segZ = 104;
  const terrainGeo = new THREE.PlaneGeometry(terWidth, terLen, segX, segZ);
  terrainGeo.rotateX(-Math.PI / 2);
  terrainGeo.translate(0, 0, -590);

  const posAttr = terrainGeo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    const g = groundHeightAt(x, z);
    // Slightly drop terrain right underneath asphalt ribbon so road never z-fights
    const sink = g.roadDist < HALF_ROAD + SIDEWALK_WIDTH + 1.5 ? -0.22 : -0.04;
    const h = g.y + sink;
    posAttr.setY(i, h);

    // Rich Sana'a basalt & terracotta mountain color variation by altitude
    if (h > 30) {
      tmpColor.setHex(0x6e4e3a); // dark reddish basalt peaks (Jabal Nuqum)
    } else if (h > 14) {
      tmpColor.setHex(0x98704d);
    } else {
      tmpColor.setHex(0xb8966e);
    }
    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    map: tex.terrainMap,
    bumpMap: tex.terrainBump,
    bumpScale: 0.35,
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.02,
  });
  const terrain = new THREE.Mesh(terrainGeo, terrainMat);
  terrain.receiveShadow = true;
  group.add(terrain);

  // --- 2. Main Road Asphalt Ribbon ---
  const roadMat = new THREE.MeshStandardMaterial({
    map: tex.asphaltMap,
    bumpMap: tex.asphaltBump,
    bumpScale: 0.08,
    roughness: 0.88,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const roadMesh = buildRibbonMesh(
    0,
    ROAD_LENGTH,
    2.5,
    -HALF_ROAD,
    HALF_ROAD,
    (_s, lat) => 0.045 * (1 - (lat / HALF_ROAD) ** 2),
    0.048,
    roadMat,
  );
  group.add(roadMesh);

  // --- 3. Sidewalks & Black/White Yemeni Curbs ---
  const sidewalkMat = new THREE.MeshStandardMaterial({
    map: tex.sidewalkMap,
    roughness: 0.9,
    metalness: 0.03,
  });
  const curbMat = new THREE.MeshStandardMaterial({
    map: tex.curbMap,
    roughness: 0.82,
  });

  // Skip sidewalk strips at station pull-off, school plaza, and cross-street intersections
  const skipRightSW = (s: number) => s < 56 || (s > 1054 && s < 1138) || isAtIntersection(s, 6);
  const skipLeftSW = (s: number) => (s > 1054 && s < 1138) || isAtIntersection(s, -6);

  group.add(
    buildRibbonMesh(0, ROAD_LENGTH, 4, HALF_ROAD, HALF_ROAD + SIDEWALK_WIDTH, () => 0.14, 0.25, sidewalkMat, skipRightSW),
  );
  group.add(
    buildRibbonMesh(0, ROAD_LENGTH, 4, -(HALF_ROAD + SIDEWALK_WIDTH), -HALF_ROAD, () => 0.14, 0.25, sidewalkMat, skipLeftSW),
  );
  // Curb drop faces
  group.add(
    buildRibbonMesh(0, ROAD_LENGTH, 4, HALF_ROAD - 0.08, HALF_ROAD + 0.04, (_s, lat) => (lat > HALF_ROAD ? 0.145 : 0.01), 0.22, curbMat, skipRightSW),
  );
  group.add(
    buildRibbonMesh(0, ROAD_LENGTH, 4, -(HALF_ROAD + 0.04), -(HALF_ROAD - 0.08), (_s, lat) => (lat < -HALF_ROAD ? 0.145 : 0.01), 0.22, curbMat, skipLeftSW),
  );

  // --- 4. Asphalt Speed Bumps (مطبات إسفلتية) & Potholes ---
  const bumpMat = new THREE.MeshStandardMaterial({ map: tex.speedBumpMap, roughness: 0.82 });
  SPEED_BUMPS.forEach((b) => {
    const sample = sampleRoad(b.s);
    const geo = new THREE.CylinderGeometry(b.length * 0.5, b.length * 0.5, ROAD_WIDTH - 0.8, 12, 1, false, 0, Math.PI);
    geo.rotateZ(Math.PI / 2);
    geo.scale(1, b.height / (b.length * 0.5), 1);
    const mesh = new THREE.Mesh(geo, bumpMat);
    mesh.position.set(sample.point.x, sample.point.y + 0.02, sample.point.z);
    mesh.rotation.y = Math.atan2(-sample.tangent.x, -sample.tangent.z);
    mesh.receiveShadow = true;
    group.add(mesh);
  });

  const potholeMat = new THREE.MeshStandardMaterial({
    color: 0x26211d,
    roughness: 0.98,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  POTHOLES.forEach((p) => {
    const sample = sampleRoad(p.s);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(p.radius, 12), potholeMat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(
      sample.point.x + sample.right.x * p.offset,
      sample.point.y + 0.048,
      sample.point.z + sample.right.z * p.offset,
    );
    group.add(disc);
  });

  // --- 5. Branching Side Streets at Intersections ---
  const sideRoadMat = new THREE.MeshStandardMaterial({
    map: tex.asphaltMap,
    roughness: 0.9,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  INTERSECTIONS.forEach((inter) => {
    const sample = sampleRoad(inter.s);
    const yaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
    const dirs: number[] = inter.side === 'both' ? [-1, 1] : [inter.side === 'right' ? 1 : -1];
    dirs.forEach((d) => {
      const stripGroup = new THREE.Group();
      stripGroup.position.set(
        sample.point.x + sample.right.x * d * (HALF_ROAD + 19),
        sample.point.y + 0.02,
        sample.point.z + sample.right.z * d * (HALF_ROAD + 19),
      );
      stripGroup.rotation.y = yaw;
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(38, inter.width), sideRoadMat);
      strip.rotation.x = -Math.PI / 2;
      strip.receiveShadow = true;
      stripGroup.add(strip);
      group.add(stripGroup);
    });
  });

  // --- 6. Start Landmark: محطة الشيخ صادق المشجاب (Fuel Station) ---
  const stationS = 24;
  const stSample = sampleRoad(stationS);
  const stYaw = Math.atan2(-stSample.tangent.x, -stSample.tangent.z);
  const stationGroup = new THREE.Group();
  stationGroup.position.set(
    stSample.point.x + stSample.right.x * 13.5,
    stSample.point.y,
    stSample.point.z + stSample.right.z * 13.5,
  );
  stationGroup.rotation.y = stYaw;
  group.add(stationGroup);

  // Concrete station apron pad
  const apron = new THREE.Mesh(
    new THREE.BoxGeometry(19, 0.10, 44),
    new THREE.MeshStandardMaterial({ color: 0x7b756c, roughness: 0.92 }),
  );
  apron.position.set(-2.5, -0.02, 0);
  apron.receiveShadow = true;
  stationGroup.add(apron);

  // Large iconic station canopy
  const canopyRoof = new THREE.Mesh(
    new THREE.BoxGeometry(12.4, 0.95, 22),
    new THREE.MeshStandardMaterial({ color: 0xf0ece3, roughness: 0.55, metalness: 0.18 }),
  );
  canopyRoof.position.set(-1.5, 5.4, 0);
  canopyRoof.castShadow = true;
  stationGroup.add(canopyRoof);

  // Green & Amber Yemeni station fascia band
  const fasciaGreen = new THREE.Mesh(
    new THREE.BoxGeometry(12.6, 0.42, 22.2),
    new THREE.MeshStandardMaterial({ color: 0x165e3b, roughness: 0.5 }),
  );
  fasciaGreen.position.set(-1.5, 5.88, 0);
  stationGroup.add(fasciaGreen);
  const fasciaAmber = new THREE.Mesh(
    new THREE.BoxGeometry(12.56, 0.24, 22.16),
    new THREE.MeshStandardMaterial({ color: 0xd98a26, roughness: 0.5 }),
  );
  fasciaAmber.position.set(-1.5, 5.0, 0);
  stationGroup.add(fasciaAmber);

  // Main Arabic Signboard on Canopy (facing the road & approaching drivers)
  const stSignTex = tex.createSignTexture(
    'محطة الشيخ صادق المشجاب',
    'للوقود والمحروقات والخدمات — صنعاء',
    '#14532d',
    '#f8f5ee',
    '#f2b63d',
    1024,
    220,
  );
  const stSignMat = new THREE.MeshStandardMaterial({
    map: stSignTex,
    roughness: 0.42,
    emissive: 0x1f3a29,
    emissiveIntensity: 0.25,
  });
  const stSignRoad = new THREE.Mesh(new THREE.PlaneGeometry(18.5, 2.2), stSignMat);
  stSignRoad.position.set(-7.82, 5.55, 0);
  stSignRoad.rotation.y = -Math.PI / 2;
  stationGroup.add(stSignRoad);

  const stSignFront = new THREE.Mesh(new THREE.PlaneGeometry(11.6, 1.85), stSignMat);
  stSignFront.position.set(-1.5, 5.55, 11.12);
  stationGroup.add(stSignFront);

  const stSignBack = new THREE.Mesh(new THREE.PlaneGeometry(11.6, 1.85), stSignMat);
  stSignBack.position.set(-1.5, 5.55, -11.12);
  stSignBack.rotation.y = Math.PI;
  stationGroup.add(stSignBack);

  // 4 Steel support pillars & 2 fuel pump islands
  [-4.6, 1.6].forEach((px) => {
    [-6.2, 6.2].forEach((pz) => {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 5.2, 12), trimWhiteMat);
      col.position.set(px, 2.6, pz);
      col.castShadow = true;
      stationGroup.add(col);
      const colBase = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.9, 12), new THREE.MeshStandardMaterial({ color: 0xd98a26, roughness: 0.6 }));
      colBase.position.set(px, 0.45, pz);
      stationGroup.add(colBase);
    });

    // Concrete pump island
    const island = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.22, 10.5), new THREE.MeshStandardMaterial({ color: 0xd98a26, roughness: 0.8 }));
    island.position.set(px, 0.14, 0);
    stationGroup.add(island);

    // Fuel pumps
    [-2.8, 2.8].forEach((pz) => {
      const pump = new THREE.Mesh(new THREE.BoxGeometry(0.75, 1.75, 0.92), new THREE.MeshStandardMaterial({ color: 0xe6e0d4, roughness: 0.48 }));
      pump.position.set(px, 1.1, pz);
      pump.castShadow = true;
      stationGroup.add(pump);
      const pumpTop = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.28, 0.96), new THREE.MeshStandardMaterial({ color: 0x14532d, roughness: 0.5 }));
      pumpTop.position.set(px, 1.98, pz);
      stationGroup.add(pumpTop);
      const screen = new THREE.Mesh(new THREE.BoxGeometry(0.79, 0.36, 0.56), new THREE.MeshStandardMaterial({ color: 0x121814, emissive: 0x55a86b, emissiveIntensity: 0.35 }));
      screen.position.set(px, 1.48, pz);
      stationGroup.add(screen);
    });
  });

  // Canopy underside glowing lamp fixtures
  const canopyGlowMat = new THREE.MeshStandardMaterial({ color: 0xfff8e6, emissive: 0xffe4ad, emissiveIntensity: 0.4 });
  streetLampMaterials.push(canopyGlowMat);
  [-3, 0].forEach((lx) => {
    [-6, 0, 6].forEach((lz) => {
      const fix = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.08, 0.6), canopyGlowMat);
      fix.position.set(lx, 4.91, lz);
      stationGroup.add(fix);
    });
  });
  const stLight = new THREE.PointLight(0xffe1a8, 1.2, 34, 1.4);
  stLight.position.set(-1.5, 4.5, 0);
  stationGroup.add(stLight);
  stationLights.push(stLight);

  // Fuel station office building behind canopy
  const office = new THREE.Mesh(new THREE.BoxGeometry(5.6, 4.2, 16), facadeMats[0]);
  office.position.set(6.8, 2.1, -2);
  office.castShadow = true;
  office.receiveShadow = true;
  stationGroup.add(office);
  const officeParapet = new THREE.Mesh(new THREE.BoxGeometry(5.9, 0.4, 16.3), trimWhiteMat);
  officeParapet.position.set(6.8, 4.3, -2);
  stationGroup.add(officeParapet);

  // Fuel station shop shutter + oil drums
  const offShutter = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2.6), shutterMats[1]);
  offShutter.position.set(3.98, 1.35, -2);
  offShutter.rotation.y = -Math.PI / 2;
  stationGroup.add(offShutter);

  const drumMat = new THREE.MeshStandardMaterial({ color: 0x264e73, roughness: 0.52, metalness: 0.55 });
  for (let i = 0; i < 4; i++) {
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.92, 12), drumMat);
    drum.position.set(3.2, 0.52, 8.2 + i * 0.78);
    drum.castShadow = true;
    stationGroup.add(drum);
  }

  // Tall station pylon sign right beside road entrance
  const pylonPole = new THREE.Mesh(new THREE.BoxGeometry(0.35, 7.6, 0.35), metalPoleMat);
  pylonPole.position.set(-7.6, 3.8, -14.5);
  stationGroup.add(pylonPole);
  const pylonBox = new THREE.Mesh(
    new THREE.BoxGeometry(0.45, 2.8, 2.0),
    new THREE.MeshStandardMaterial({
      map: tex.createSignTexture('وقود', 'ديزل · بترول', '#14532d', '#ffffff', '#f2b63d', 256, 320),
      roughness: 0.45,
    }),
  );
  pylonBox.position.set(-7.6, 6.2, -14.5);
  stationGroup.add(pylonBox);

  // --- 7. Destination Landmark: مدرسة العُلا الظهرين (School Compound) ---
  const schSample = sampleRoad(DESTINATION_S);
  const schYaw = Math.atan2(-schSample.tangent.x, -schSample.tangent.z);
  const schoolGroup = new THREE.Group();
  schoolGroup.position.set(schSample.point.x, schSample.point.y, schSample.point.z);
  schoolGroup.rotation.y = schYaw;
  group.add(schoolGroup);

  // Wide paved arrival square / courtyard
  const plaza = new THREE.Mesh(
    new THREE.BoxGeometry(36, 0.12, 48),
    new THREE.MeshStandardMaterial({ color: 0xa69b8a, roughness: 0.9 }),
  );
  plaza.position.set(0, -0.01, -18);
  plaza.receiveShadow = true;
  schoolGroup.add(plaza);

  // Zebra pedestrian crossing right in front of the school
  const zebraMat = new THREE.MeshBasicMaterial({ color: 0xf0ebe1, polygonOffset: true, polygonOffsetFactor: -2 });
  for (let x = -4.2; x <= 4.2; x += 1.2) {
    const stripe = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 3.4), zebraMat);
    stripe.rotation.x = -Math.PI / 2;
    stripe.position.set(x, 0.06, 12);
    schoolGroup.add(stripe);
  }

  // Compound stone wall with wide central open gate (flanking road end)
  const wallMat = new THREE.MeshStandardMaterial({ map: tex.habashStoneMap, roughness: 0.9 });
  [-11.5, 11.5].forEach((wx) => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(11, 2.7, 0.65), wallMat);
    wall.position.set(wx, 1.35, -8);
    wall.castShadow = true;
    wall.receiveShadow = true;
    schoolGroup.add(wall);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(11.2, 0.25, 0.78), trimWhiteMat);
    cap.position.set(wx, 2.75, -8);
    schoolGroup.add(cap);
  });

  // Grand School Gate Pillars & overhead arch sign «مدرسة العُلا الظهرين»
  [-6.0, 6.0].forEach((px) => {
    const pil = new THREE.Mesh(new THREE.BoxGeometry(1.1, 5.2, 1.1), trimWhiteMat);
    pil.position.set(px, 2.6, -8);
    pil.castShadow = true;
    schoolGroup.add(pil);
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.22, 1.3, 1.22), habashMat);
    base.position.set(px, 0.65, -8);
    schoolGroup.add(base);
  });

  const archBeam = new THREE.Mesh(new THREE.BoxGeometry(13.2, 2.0, 0.85), new THREE.MeshStandardMaterial({ color: 0x0f5c43, roughness: 0.5 }));
  archBeam.position.set(0, 5.4, -8);
  archBeam.castShadow = true;
  schoolGroup.add(archBeam);

  const schSignTex = tex.createSignTexture(
    'مدرسة العُلا — الظهرين',
    'الجمهورية اليمنية · أمانة العاصمة صنعاء',
    '#0f5c43',
    '#ffffff',
    '#f2b63d',
    1024,
    220,
  );
  const schSignMat = new THREE.MeshStandardMaterial({
    map: schSignTex,
    roughness: 0.4,
    emissive: 0x1e4c36,
    emissiveIntensity: 0.35,
  });
  const schSignFront = new THREE.Mesh(new THREE.PlaneGeometry(12.2, 1.8), schSignMat);
  schSignFront.position.set(0, 5.4, -7.54);
  schoolGroup.add(schSignFront);

  // Main 3-story Sana'a School Building behind the open gate
  const schoolMain = new THREE.Mesh(new THREE.BoxGeometry(28, 12.2, 12), facadeMats[3]);
  schoolMain.position.set(0, 6.1, -24);
  schoolMain.castShadow = true;
  schoolMain.receiveShadow = true;
  schoolGroup.add(schoolMain);

  // Classic white gypsum cornice & wing blocks
  const schoolTopTrim = new THREE.Mesh(new THREE.BoxGeometry(28.6, 0.7, 12.6), trimWhiteMat);
  schoolTopTrim.position.set(0, 12.3, -24);
  schoolGroup.add(schoolTopTrim);

  [-15, 15].forEach((wx) => {
    const wing = new THREE.Mesh(new THREE.BoxGeometry(8, 9.2, 14), facadeMats[1]);
    wing.position.set(wx, 4.6, -21);
    wing.castShadow = true;
    schoolGroup.add(wing);
  });

  // Yemen National Flag waving in the school courtyard
  const flagpole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 11.5, 10), metalPoleMat);
  flagpole.position.set(0, 5.75, -14.5);
  schoolGroup.add(flagpole);
  const flagGeo = new THREE.PlaneGeometry(3.2, 2.0, 14, 6);
  flagGeo.translate(1.6, 0, 0);
  const flagMesh = new THREE.Mesh(
    flagGeo,
    new THREE.MeshStandardMaterial({ map: tex.yemenFlagMap, side: THREE.DoubleSide, roughness: 0.7 }),
  );
  flagMesh.position.set(0, 10.4, -14.5);
  schoolGroup.add(flagMesh);

  // Subtle glowing arrival ring right in front of the school gate (guides player cleanly)
  const destinationBeacon = new THREE.Group();
  destinationBeacon.position.set(0, 0.10, -2.5);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xe6a135,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(3.4, 4.1, 36), ringMat);
  ring.rotation.x = -Math.PI / 2;
  destinationBeacon.add(ring);
  schoolGroup.add(destinationBeacon);

  const schLight = new THREE.PointLight(0xffe0a3, 1.5, 42, 1.4);
  schLight.position.set(0, 6.2, -5.5);
  schoolGroup.add(schLight);
  stationLights.push(schLight);

  // --- 8. Historic Mosque Landmark at جولة المسجد القديم (s = 560m) ---
  const mSample = sampleRoad(552);
  const mYaw = Math.atan2(-mSample.tangent.x, -mSample.tangent.z);
  const mosque = new THREE.Group();
  mosque.position.set(
    mSample.point.x - mSample.right.x * 20,
    mSample.point.y,
    mSample.point.z - mSample.right.z * 20,
  );
  mosque.rotation.y = mYaw;
  group.add(mosque);

  const mHall = new THREE.Mesh(new THREE.BoxGeometry(16, 7.6, 16), facadeMats[0]);
  mHall.position.y = 3.8;
  mHall.castShadow = true;
  mosque.add(mHall);
  const mDome = new THREE.Mesh(new THREE.SphereGeometry(5.2, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.55), trimWhiteMat);
  mDome.position.y = 7.4;
  mosque.add(mDome);
  const minaretBase = new THREE.Mesh(new THREE.BoxGeometry(3.4, 15, 3.4), facadeMats[2]);
  minaretBase.position.set(7.2, 7.5, 7.2);
  minaretBase.castShadow = true;
  mosque.add(minaretBase);
  const minaretShaft = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.55, 8.5, 12), trimWhiteMat);
  minaretShaft.position.set(7.2, 19.2, 7.2);
  mosque.add(minaretShaft);
  const minaretCap = new THREE.Mesh(new THREE.ConeGeometry(1.42, 4.2, 12), trimWhiteMat);
  minaretCap.position.set(7.2, 25.5, 7.2);
  mosque.add(minaretCap);

  // --- 9. Authentic Sana'a Tower Houses & Ground-Floor Commercial Shops ---
  const shopNames = [
    ['بقالة الخير', 'مواد غذائية · مياه باردة'],
    ['مخبز الأمانة', 'خبز بلدي طازج يومياً'],
    ['بنشر المشجاب', 'تغيير زيوت · لحام إطارات'],
    ['صيدلية الشفاء', 'أدوية ومستلزمات طبية'],
    ['مطعم صنعاء', 'سلتة · فحسة · شواء بلدي'],
    ['بوفية الوفاء', 'شاي عدني · عصائر طازجة'],
    ['سوق الظهرين', 'فواكه وخضروات طازجة'],
    ['خياط الأصالة', 'ثوب يمني · معوز · شميز'],
    ['مكتبة النور', 'قرطاسية · مستلزمات مدارس'],
    ['محل الأمل', 'أدوات كهربائية ومنزلية'],
    ['ورشة البركة', 'سمكرة وميكانيك سيارات'],
    ['بقالة السلام', 'جميع المواد التموينية'],
  ];

  const signCache = shopNames.map(([title, sub], idx) => {
    const bgs = ['#1f3a52', '#174e3b', '#6b2722', '#2f2c29', '#1e4a47', '#4a3525'];
    return new THREE.MeshStandardMaterial({
      map: tex.createSignTexture(title, sub, bgs[idx % bgs.length], '#f8f3e9', '#f2b63d', 512, 128),
      roughness: 0.5,
    });
  });

  const waterTankMat = new THREE.MeshStandardMaterial({ color: 0x3b4d5e, roughness: 0.65, metalness: 0.35 });
  const dishMat = new THREE.MeshStandardMaterial({ color: 0xe2ddd4, roughness: 0.45, metalness: 0.25 });

  let buildingCount = 0;
  for (let s = 54; s <= 1048; s += 16) {
    for (const side of [-1, 1] as const) {
      // Keep intersections, station pull-in, and mosque plaza open
      if (isAtIntersection(s, side * 12)) continue;
      if (side === -1 && Math.abs(s - 552) < 22) continue;
      if (side === 1 && s < 64) continue;
      if (rand() < 0.14) continue;

      const sample = sampleRoad(s);
      const yaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
      const width = 9.5 + rand() * 5.2;
      const depth = 9.0 + rand() * 4.5;
      const floors = 2 + Math.floor(rand() * 3); // 2 to 4 stories Sana'a tower houses!
      const height = floors * 3.8 + 1.4;
      const offset = HALF_ROAD + SIDEWALK_WIDTH + depth * 0.5 + 1.4 + rand() * 2.0;

      const bx = sample.point.x + sample.right.x * side * offset;
      const bz = sample.point.z + sample.right.z * side * offset;
      const bGroup = new THREE.Group();
      bGroup.position.set(bx, sample.point.y, bz);
      // Shop shutters, Arabic signs & awnings are built on local +X, so right-side buildings (+1) rotate PI to face -X (the road)
      bGroup.rotation.y = yaw + (side > 0 ? Math.PI : 0);

      const fMat = facadeMats[buildingCount % facadeMats.length];
      const mainBox = new THREE.Mesh(new THREE.BoxGeometry(depth, height, width), fMat);
      mainBox.position.y = height * 0.5;
      mainBox.castShadow = !isSoftwareGl && buildingCount % 2 === 0;
      mainBox.receiveShadow = true;
      bGroup.add(mainBox);

      // Rooftop white parapet & mafraj penthouse or water tank
      const para = new THREE.Mesh(new THREE.BoxGeometry(depth + 0.35, 0.55, width + 0.35), trimWhiteMat);
      para.position.y = height + 0.22;
      bGroup.add(para);

      // Authentic rooftop black/blue water tank + satellite dish
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.65, 1.35, 10), waterTankMat);
      tank.position.set((rand() - 0.5) * 3, height + 0.95, (rand() - 0.5) * 3);
      bGroup.add(tank);

      if (rand() > 0.4) {
        const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.08, 0.16, 10), dishMat);
        dish.rotation.x = 0.8;
        dish.position.set((rand() - 0.5) * 3, height + 0.78, (rand() - 0.5) * 3);
        bGroup.add(dish);
      }

      // Ground-floor Yemeni commercial shop shutter + awning + Arabic signboard facing road
      if (rand() > 0.22) {
        const shMat = shutterMats[buildingCount % shutterMats.length];
        const shutter = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 2.7), shMat);
        shutter.position.set(depth * 0.5 + 0.04, 1.45, 0);
        shutter.rotation.y = Math.PI / 2;
        bGroup.add(shutter);

        // Second shop door on wider buildings
        if (width > 11.5) {
          const shutter2 = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.7), shutterMats[(buildingCount + 2) % shutterMats.length]);
          shutter2.position.set(depth * 0.5 + 0.04, 1.45, width * 0.28);
          shutter2.rotation.y = Math.PI / 2;
          bGroup.add(shutter2);
        }

        // Arabic shop signboard above shutter
        const sign = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 1.32), signCache[buildingCount % signCache.length]);
        sign.position.set(depth * 0.5 + 0.12, 3.65, 0);
        sign.rotation.y = Math.PI / 2;
        bGroup.add(sign);

        // Fabric sun awning sloping over sidewalk
        const awning = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.08, 5.8), awningMats[buildingCount % awningMats.length]);
        awning.position.set(depth * 0.5 + 1.0, 3.02, 0);
        awning.rotation.z = -0.26;
        bGroup.add(awning);
      }

      group.add(bGroup);
      buildingCount++;
    }
  }

  // Secondary distant houses flanking the side streets so intersections look genuinely deep
  INTERSECTIONS.forEach((inter) => {
    const sample = sampleRoad(inter.s);
    const yaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
    const dirs = inter.side === 'both' ? [-1, 1] : [inter.side === 'right' ? 1 : -1];
    dirs.forEach((d) => {
      for (let dist = 22; dist <= 36; dist += 13) {
        const hBox = new THREE.Mesh(
          new THREE.BoxGeometry(9, 10 + rand() * 5, 9),
          facadeMats[Math.floor(rand() * facadeMats.length)],
        );
        hBox.position.set(
          sample.point.x + sample.right.x * d * (HALF_ROAD + dist) + sample.tangent.x * 10,
          sample.point.y + 5.5,
          sample.point.z + sample.right.z * d * (HALF_ROAD + dist) + sample.tangent.z * 10,
        );
        hBox.rotation.y = yaw;
        group.add(hBox);
      }
    });
  });

  // --- 10. Roadside Market Produce Stalls (أسواق شعبية) ---
  const marketSpots = [264, 298, 535, 804];
  const crateMats = [
    new THREE.MeshStandardMaterial({ color: 0xb83828, roughness: 0.8 }), // tomatoes
    new THREE.MeshStandardMaterial({ color: 0xd98a26, roughness: 0.8 }), // oranges
    new THREE.MeshStandardMaterial({ color: 0x3b7a3c, roughness: 0.8 }), // greens
  ];
  marketSpots.forEach((ms, i) => {
    const sample = sampleRoad(ms);
    const stall = new THREE.Group();
    const side = i % 2 === 0 ? 1 : -1;
    stall.position.set(
      sample.point.x + sample.right.x * side * (HALF_ROAD + 1.8),
      sample.point.y + 0.14,
      sample.point.z + sample.right.z * side * (HALF_ROAD + 1.8),
    );
    stall.rotation.y = Math.atan2(-sample.tangent.x, -sample.tangent.z);
    const table = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.78, 3.2), woodMat);
    table.position.y = 0.39;
    stall.add(table);
    [-1.4, 1.4].forEach((z) => {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.2, 6), woodMat);
      p.position.set(0.4, 1.1, z);
      stall.add(p);
    });
    const tarp = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.05, 3.5), awningMats[i % awningMats.length]);
    tarp.position.set(0.1, 2.18, 0);
    tarp.rotation.z = side * 0.15;
    stall.add(tarp);
    crateMats.forEach((cm, ci) => {
      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.32, 0.82), cm);
      crate.position.set(0, 0.94, -0.95 + ci * 0.95);
      stall.add(crate);
    });
    group.add(stall);
  });

  // --- 11. Utility Poles, Overhead Cables & Streetlights ---
  const wireMat = new THREE.LineBasicMaterial({ color: 0x1e1d1c, transparent: true, opacity: 0.72 });
  let prevPoleTopL: THREE.Vector3 | null = null;
  let prevPoleTopR: THREE.Vector3 | null = null;
  const lampBulbGeo = new THREE.SphereGeometry(0.22, 8, 8);

  for (let s = 32; s <= 1075; s += 38) {
    const sample = sampleRoad(s);
    const yaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);

    for (const side of [-1, 1] as const) {
      if (isAtIntersection(s, side * 6)) continue;
      const px = sample.point.x + sample.right.x * side * (HALF_ROAD + 0.9);
      const pz = sample.point.z + sample.right.z * side * (HALF_ROAD + 0.9);
      const py = sample.point.y + 0.14;

      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.15, 7.6, 8), metalPoleMat);
      pole.position.set(px, py + 3.8, pz);
      group.add(pole);

      const arm = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.1, 0.1), metalPoleMat);
      arm.position.set(px - sample.right.x * side * 0.95, py + 7.45, pz - sample.right.z * side * 0.95);
      arm.rotation.y = yaw;
      group.add(arm);

      const lampMat = new THREE.MeshStandardMaterial({
        color: 0xf4e4c4,
        emissive: 0xffb347,
        emissiveIntensity: 0.0,
        roughness: 0.2,
      });
      streetLampMaterials.push(lampMat);

      const bulb = new THREE.Mesh(lampBulbGeo, lampMat);
      bulb.position.set(px - sample.right.x * side * 1.8, py + 7.25, pz - sample.right.z * side * 1.8);
      group.add(bulb);

      // Selectively place real PointLights along the route for nighttime glow without hurting framerate
      if (side === 1 && s % 152 === 32 && streetPointLights.length < 7) {
        const pl = new THREE.PointLight(0xffb85c, 0, 32, 1.5);
        pl.position.set(bulb.position.x, bulb.position.y - 0.5, bulb.position.z);
        group.add(pl);
        streetPointLights.push(pl);
      }

      // Sagging overhead electric wires between consecutive poles
      const topPos = new THREE.Vector3(px, py + 6.9, pz);
      const prev = side === -1 ? prevPoleTopL : prevPoleTopR;
      if (prev && prev.distanceTo(topPos) < 60) {
        const mid = prev.clone().lerp(topPos, 0.5);
        mid.y -= 1.05; // natural gravity sag
        const curve = new THREE.QuadraticBezierCurve3(prev, mid, topPos);
        const pts = curve.getPoints(8);
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), wireMat);
        group.add(line);
      }
      if (side === -1) prevPoleTopL = topPos;
      else prevPoleTopR = topPos;
    }
  }

  // --- 12. Authentic Arabic Road Signs ---
  const addRoadSign = (
    s: number,
    side: 1 | -1,
    title: string,
    sub: string,
    kind: 'warning' | 'stop' | 'direction' | 'speed',
  ) => {
    const sample = sampleRoad(s);
    const signGroup = new THREE.Group();
    signGroup.position.set(
      sample.point.x + sample.right.x * side * (HALF_ROAD + 1.15),
      sample.point.y + 0.14,
      sample.point.z + sample.right.z * side * (HALF_ROAD + 1.15),
    );
    signGroup.rotation.y = Math.atan2(-sample.tangent.x, -sample.tangent.z);

    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 2.75, 8), metalPoleMat);
    post.position.y = 1.38;
    signGroup.add(post);

    const sTex = tex.createRoadSignTexture(title, sub, kind);
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(kind === 'direction' ? 1.8 : 1.05, kind === 'direction' ? 1.15 : 1.05),
      new THREE.MeshStandardMaterial({ map: sTex, side: THREE.DoubleSide, roughness: 0.45, transparent: true }),
    );
    plate.position.y = 2.72;
    signGroup.add(plate);
    group.add(signGroup);
  };

  addRoadSign(56, 1, 'مدرسة العُلا', 'الظهرين ↑ 1 كم', 'direction');
  addRoadSign(82, 1, 'مطب', '', 'warning');
  addRoadSign(140, 1, '40', '', 'speed');
  addRoadSign(242, 1, 'مطب', '', 'warning');
  addRoadSign(395, 1, 'مطب', '', 'warning');
  addRoadSign(525, 1, 'قف', '', 'stop');
  addRoadSign(585, 1, 'الظهرين ↑', 'مدرسة العُلا 500م', 'direction');
  addRoadSign(842, 1, 'مطب', '', 'warning');
  addRoadSign(998, 1, 'مدرسة', '', 'warning');
  addRoadSign(1045, 1, 'مدرسة العُلا', 'الظهرين 50م ↑', 'direction');

  // --- 13. Instanced Yemeni Acacia & Courtyard Trees ---
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c432d, roughness: 0.94 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x4d6338, roughness: 0.88 });
  const treePositions: { x: number; y: number; z: number; scale: number }[] = [];

  for (let s = 48; s <= 1125; s += 44) {
    for (const side of [-1, 1] as const) {
      if (isAtIntersection(s, side * 8)) continue;
      if (side === 1 && s < 64) continue;
      if (rand() < 0.35) continue;
      const sample = sampleRoad(s);
      const lat = side * (HALF_ROAD + 1.55 + (rand() > 0.7 ? 12 + rand() * 8 : 0));
      const tx = sample.point.x + sample.right.x * lat;
      const tz = sample.point.z + sample.right.z * lat;
      const g = groundHeightAt(tx, tz, s);
      treePositions.push({ x: tx, y: g.y, z: tz, scale: 0.82 + rand() * 0.45 });
    }
  }
  // School courtyard shade trees
  [-11, 11].forEach((tx) => {
    treePositions.push({
      x: schSample.point.x + schSample.right.x * tx - schSample.tangent.x * 13,
      y: schSample.point.y,
      z: schSample.point.z + schSample.right.z * tx - schSample.tangent.z * 13,
      scale: 1.25,
    });
  });

  if (treePositions.length > 0) {
    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.28, 3.2, 7);
    const canopyGeo = new THREE.DodecahedronGeometry(2.1, 1);
    canopyGeo.scale(1.2, 0.72, 1.15);

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
    const canopies = new THREE.InstancedMesh(canopyGeo, leafMat, treePositions.length);
    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();

    treePositions.forEach((tp, idx) => {
      dummy.position.set(tp.x, tp.y + 1.5 * tp.scale, tp.z);
      dummy.scale.setScalar(tp.scale);
      dummy.rotation.y = idx * 1.1;
      dummy.updateMatrix();
      trunks.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(tp.x, tp.y + 3.4 * tp.scale, tp.z);
      dummy.scale.set(tp.scale * 1.15, tp.scale * 0.85, tp.scale);
      dummy.updateMatrix();
      canopies.setMatrixAt(idx, dummy.matrix);

      tint.setHSL(0.24 + (idx % 5) * 0.012, 0.28, 0.28 + (idx % 3) * 0.04);
      canopies.setColorAt(idx, tint);
    });
    trunks.computeBoundingSphere();
    canopies.computeBoundingSphere();
    group.add(trunks);
    group.add(canopies);
  }

  // --- 14. Parked Classic Pickups & Roadside Concrete Barriers ---
  const barrierMat = new THREE.MeshStandardMaterial({ color: 0xb7afa2, roughness: 0.92 });
  [120, 360, 640, 920].forEach((bs, bi) => {
    const sample = sampleRoad(bs);
    const side = bi % 2 === 0 ? -1 : 1;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.95, 2.2), barrierMat);
    bar.position.set(
      sample.point.x + sample.right.x * side * (HALF_ROAD + 0.35),
      sample.point.y + 0.48,
      sample.point.z + sample.right.z * side * (HALF_ROAD + 0.35),
    );
    bar.rotation.y = Math.atan2(-sample.tangent.x, -sample.tangent.z);
    bar.castShadow = true;
    group.add(bar);
  });

  const setNightFactor = (night: number) => {
    const glow = Math.max(0, (night - 0.25) / 0.75);
    streetLampMaterials.forEach((m) => {
      m.emissiveIntensity = glow * 2.4;
    });
    stationLights.forEach((pl) => {
      pl.intensity = 0.8 + glow * 5.2;
    });
    streetPointLights.forEach((pl) => {
      pl.intensity = glow * 5.0;
    });
  };

  return { group, flagMesh, destinationBeacon, setNightFactor };
}
