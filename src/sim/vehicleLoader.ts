import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { LandCruiserRig, WheelRig } from './landCruiser';

/**
 * Drop-in GLB/GLTF Vehicle Asset Pipeline for the Toyota Land Cruiser.
 *
 * Bundled model asset:
 *   public/models/fj60_1985.glb (served at /models/fj60_1985.glb)
 *
 * Embedded GLB metadata:
 *   Title:   "Toyota Land Cruiser"
 *   Author:  Renafox (https://sketchfab.com/kryik1023)
 *   License: CC-BY-NC-4.0 (http://creativecommons.org/licenses/by-nc/4.0/)
 *   Source:  https://sketchfab.com/3d-models/toyota-land-cruiser-91b5815c64eb43b0a88f6fdb9df774e4
 *
 * Pipeline handles BOTH:
 *  - Pre-separated named wheel/steering nodes (Wheel_FL/FR/RL/RR, SteeringWheel)
 *  - Merged Sketchfab FBX meshes (automatically strips shadow ground planes like Plane001,
 *    detects front/rear orientation so vehicle faces -Z, and extracts the 4 wheel triangle
 *    islands + driver steering wheel island into real independent physics pivots!).
 */

export const DEFAULT_FJ60_GLB_URL = '/models/fj60_1985.glb';

export interface LoadedGlbStats {
  url: string;
  meshCount: number;
  triangleCount: number;
  textureCount: number;
  widthM: number;
  heightM: number;
  lengthM: number;
  extractedWheels: number;
  extractedSteeringWheel: boolean;
  driverEyeLocal: THREE.Vector3;
  dashCamLocal: THREE.Vector3;
  roofTopY: number;
  roofCenterZ: number;
  roofWidthM: number;
  frontZ: number;
  rearZ: number;
}

export interface GlbLoadResult {
  scene: THREE.Group;
  stats: LoadedGlbStats;
  roofTopY: number;
  roofCenterZ: number;
  roofWidthM: number;
  wheelPositions: {
    fl: THREE.Object3D | null;
    fr: THREE.Object3D | null;
    rl: THREE.Object3D | null;
    rr: THREE.Object3D | null;
  };
  wheelCentersLocal: {
    fl: THREE.Vector3 | null;
    fr: THREE.Vector3 | null;
    rl: THREE.Vector3 | null;
    rr: THREE.Vector3 | null;
  };
  steeringWheel: THREE.Object3D | null;
  steeringCenterLocal: THREE.Vector3 | null;
  driverEyeLocal: THREE.Vector3;
  dashCamLocal: THREE.Vector3;
  frontZ: number;
  rearZ: number;
}

function countStats(root: THREE.Object3D): { meshes: number; tris: number; textures: number } {
  let meshes = 0;
  let tris = 0;
  const texSet = new Set<string>();
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      meshes++;
      const mesh = obj as THREE.Mesh;
      const geo = mesh.geometry;
      if (geo.index) tris += geo.index.count / 3;
      else if (geo.attributes.position) tris += geo.attributes.position.count / 3;

      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((m) => {
        if (!m) return;
        const std = m as THREE.MeshStandardMaterial;
        [std.map, std.normalMap, std.roughnessMap, std.metalnessMap, std.aoMap].forEach((t) => {
          if (t) texSet.add(t.uuid);
        });
      });
    }
  });
  return { meshes, tris: Math.round(tris), textures: texSet.size };
}

function isFlatShadowPlane(mesh: THREE.Mesh, nodeName: string): boolean {
  const n = nodeName.toLowerCase();
  const geo = mesh.geometry;
  const pos = geo.attributes.position;
  if (!pos) return false;
  const triCount = geo.index ? geo.index.count / 3 : pos.count / 3;
  // Flat 2-triangle ground shadow card named Plane*
  return triCount <= 4 && (n.includes('plane') || n.includes('shadow') || n.includes('ground'));
}

interface IslandExtractResult {
  bodyGeometry: THREE.BufferGeometry;
  wheels: {
    fl: { mesh: THREE.Mesh; center: THREE.Vector3 } | null;
    fr: { mesh: THREE.Mesh; center: THREE.Vector3 } | null;
    rl: { mesh: THREE.Mesh; center: THREE.Vector3 } | null;
    rr: { mesh: THREE.Mesh; center: THREE.Vector3 } | null;
  };
  steeringWheel: { mesh: THREE.Mesh; center: THREE.Vector3 } | null;
}

/**
 * Extracts sub-geometry for a given list of triangle indices, preserving all attributes
 * (position, normal, uv, uv1, tangent) and centering vertex positions around `pivotLocal`.
 */
function buildSubGeometry(
  source: THREE.BufferGeometry,
  triIndices: number[],
  pivotLocal: THREE.Vector3 | null,
): THREE.BufferGeometry {
  const srcIndex = source.index;
  const posAttr = source.attributes.position;
  const outGeo = new THREE.BufferGeometry();

  const remap = new Map<number, number>();
  const oldIndices: number[] = [];
  const newIndices: number[] = [];

  for (let i = 0; i < triIndices.length; i++) {
    const t = triIndices[i];
    for (let k = 0; k < 3; k++) {
      const vi = srcIndex ? srcIndex.getX(t * 3 + k) : t * 3 + k;
      let ni = remap.get(vi);
      if (ni === undefined) {
        ni = oldIndices.length;
        remap.set(vi, ni);
        oldIndices.push(vi);
      }
      newIndices.push(ni);
    }
  }

  Object.keys(source.attributes).forEach((attrName) => {
    const attr = source.attributes[attrName] as THREE.BufferAttribute;
    const itemSize = attr.itemSize;
    const arr = new Float32Array(oldIndices.length * itemSize);
    for (let i = 0; i < oldIndices.length; i++) {
      const oi = oldIndices[i];
      for (let j = 0; j < itemSize; j++) {
        let val = attr.array[oi * itemSize + j] as number;
        if (pivotLocal && attrName === 'position') {
          if (j === 0) val -= pivotLocal.x;
          else if (j === 1) val -= pivotLocal.y;
          else if (j === 2) val -= pivotLocal.z;
        }
        arr[i * itemSize + j] = val;
      }
    }
    outGeo.setAttribute(attrName, new THREE.BufferAttribute(arr, itemSize, attr.normalized));
  });

  if (oldIndices.length > 65535) {
    outGeo.setIndex(new THREE.Uint32BufferAttribute(newIndices, 1));
  } else {
    outGeo.setIndex(new THREE.Uint16BufferAttribute(newIndices, 1));
  }
  outGeo.computeBoundingBox();
  outGeo.computeBoundingSphere();
  if (!outGeo.attributes.normal) outGeo.computeVertexNormals();
  return outGeo;
}

/**
 * Splits disconnected wheel islands & optional steering wheel island out of a merged car mesh
 * using fast union-find position welding.
 */
function extractVehicleIslands(
  mesh: THREE.Mesh,
  modelRoot: THREE.Object3D,
): IslandExtractResult | null {
  const geo = mesh.geometry;
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos) return null;

  const idx = geo.index;
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  if (triCount < 200) return null;

  // Compute transform from mesh local -> modelRoot normalized world space
  mesh.updateWorldMatrix(true, false);
  modelRoot.updateWorldMatrix(true, false);
  const toRoot = new THREE.Matrix4()
    .copy(modelRoot.matrixWorld)
    .invert()
    .multiply(mesh.matrixWorld);
  const rootToLocal = new THREE.Matrix4().copy(toRoot).invert();

  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    while (parent[x] !== r) {
      const next = parent[x];
      parent[x] = r;
      x = next;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  // Quantize in normalized meter space (3mm tolerance) so seam vertices weld reliably
  const vertMap = new Map<string, number>();
  const tmpV = new THREE.Vector3();
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const vi = idx ? idx.getX(t * 3 + k) : t * 3 + k;
      tmpV.set(pos.getX(vi), pos.getY(vi), pos.getZ(vi)).applyMatrix4(toRoot);
      const key = `${Math.round(tmpV.x * 200)},${Math.round(tmpV.y * 200)},${Math.round(tmpV.z * 200)}`;
      const prev = vertMap.get(key);
      if (prev !== undefined) union(t, prev);
      else vertMap.set(key, t);
    }
  }

  interface IslInfo {
    tris: number[];
    box: THREE.Box3;
  }
  const islands = new Map<number, IslInfo>();
  for (let t = 0; t < triCount; t++) {
    const r = find(t);
    let info = islands.get(r);
    if (!info) {
      info = { tris: [], box: new THREE.Box3() };
      islands.set(r, info);
    }
    info.tris.push(t);
    for (let k = 0; k < 3; k++) {
      const vi = idx ? idx.getX(t * 3 + k) : t * 3 + k;
      tmpV.set(pos.getX(vi), pos.getY(vi), pos.getZ(vi)).applyMatrix4(toRoot);
      info.box.expandByPoint(tmpV);
    }
  }

  // Classify wheel islands: low height, roughly circular (sizeY ~= sizeZ), narrower along X, outer track
  const wheelCandidates: { info: IslInfo; center: THREE.Vector3; size: THREE.Vector3 }[] = [];
  let steeringCandidate: { info: IslInfo; center: THREE.Vector3; size: THREE.Vector3 } | null = null;

  islands.forEach((info) => {
    if (info.tris.length < 40) return;
    const size = info.box.getSize(new THREE.Vector3());
    const center = info.box.getCenter(new THREE.Vector3());

    const isWheelShape =
      info.tris.length >= 120 &&
      info.tris.length <= 4000 &&
      size.y > 0.50 &&
      size.y < 1.05 &&
      Math.abs(size.y - size.z) < 0.14 &&
      size.x < size.y * 0.65 &&
      Math.abs(center.x) > 0.52 &&
      center.y < 0.62;

    if (isWheelShape) {
      wheelCandidates.push({ info, center, size });
      return;
    }

    // Optional steering wheel island: inside cabin near driver LHD side, ~0.32..0.48m diameter
    if (
      !steeringCandidate &&
      info.tris.length >= 40 &&
      info.tris.length <= 600 &&
      center.x < -0.15 &&
      center.x > -0.65 &&
      center.y > 0.95 &&
      center.y < 1.45 &&
      center.z > -1.0 &&
      center.z < 0.2 &&
      size.x > 0.28 &&
      size.x < 0.52 &&
      size.y > 0.25 &&
      size.y < 0.52
    ) {
      steeringCandidate = { info, center, size };
    }
  });

  if (wheelCandidates.length !== 4) {
    return null;
  }

  const excluded = new Set<number>();
  const mat = mesh.material;

  const buildWorldAlignedPart = (cand: { info: IslInfo; center: THREE.Vector3 }): { mesh: THREE.Mesh; center: THREE.Vector3 } => {
    cand.info.tris.forEach((t) => excluded.add(t));
    // Compute pivot in mesh's local space so extracted mesh stays centered at its wheel hub
    const pivotLocal = cand.center.clone().applyMatrix4(rootToLocal);
    const subGeo = buildSubGeometry(geo, cand.info.tris, pivotLocal);
    // Bake ONLY the rotation/scale of toRoot so the extracted part sits upright facing -Z at origin
    const rotOnly = new THREE.Matrix4().copy(toRoot);
    rotOnly.setPosition(0, 0, 0);
    subGeo.applyMatrix4(rotOnly);
    subGeo.computeBoundingBox();
    subGeo.computeBoundingSphere();

    const part = new THREE.Mesh(subGeo, mat);
    part.castShadow = true;
    part.receiveShadow = true;
    return { mesh: part, center: cand.center.clone() };
  };

  const wheels: IslandExtractResult['wheels'] = { fl: null, fr: null, rl: null, rr: null };
  wheelCandidates.forEach((cand) => {
    const isLeft = cand.center.x < 0;
    const isFront = cand.center.z < 0;
    const part = buildWorldAlignedPart(cand);
    if (isFront && isLeft) wheels.fl = part;
    else if (isFront && !isLeft) wheels.fr = part;
    else if (!isFront && isLeft) wheels.rl = part;
    else wheels.rr = part;
  });

  let steeringWheel: IslandExtractResult['steeringWheel'] = null;
  if (steeringCandidate) {
    steeringWheel = buildWorldAlignedPart(steeringCandidate);
  }

  const bodyTris: number[] = [];
  for (let t = 0; t < triCount; t++) {
    if (!excluded.has(t)) bodyTris.push(t);
  }
  const bodyGeometry = buildSubGeometry(geo, bodyTris, null);

  return { bodyGeometry, wheels, steeringWheel };
}

/**
 * Checks if a licensed GLB exists at `url`, strips any flat shadow planes, orients the front
 * toward local -Z, scales uniformly to real-world 4.675m FJ60 length grounded at y = 0, and
 * extracts wheel & steering wheel pivots cleanly.
 */
export async function tryLoadExternalFj60Glb(
  url = DEFAULT_FJ60_GLB_URL,
  maxAnisotropy = 4,
  targetLengthM = 4.675,
): Promise<GlbLoadResult | null> {
  try {
    const head = await fetch(url, { method: 'HEAD' });
    const contentType = head.headers.get('content-type') || '';
    if (!head.ok || contentType.includes('text/html')) {
      return null;
    }

    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    const wrapper = new THREE.Group();
    wrapper.name = 'ImportedGLB_Root';
    const rawScene = gltf.scene;
    wrapper.add(rawScene);

    // 1. Remove flat shadow/ground cards (e.g. Plane001) BEFORE measuring bounds
    const toRemove: THREE.Object3D[] = [];
    rawScene.traverse((node) => {
      if ((node as THREE.Mesh).isMesh) {
        const mesh = node as THREE.Mesh;
        if (isFlatShadowPlane(mesh, node.name) || isFlatShadowPlane(mesh, node.parent?.name || '')) {
          toRemove.push(node);
        }
      }
    });
    toRemove.forEach((node) => {
      if ((node as THREE.Mesh).isMesh) {
        (node as THREE.Mesh).geometry.dispose();
      }
      node.parent?.remove(node);
    });

    // 2. Align longest horizontal axis along Z
    rawScene.updateMatrixWorld(true);
    const rawBox = new THREE.Box3().setFromObject(rawScene);
    const rawSize = rawBox.getSize(new THREE.Vector3());
    if (Math.max(rawSize.x, rawSize.z) < 0.01) return null;
    if (rawSize.x > rawSize.z) {
      rawScene.rotation.y = Math.PI / 2;
      rawScene.updateMatrixWorld(true);
    }

    // 3. Detect front vs rear automatically: the HOOD end has lower max Y than the REAR roof end!
    const alignedBox = new THREE.Box3().setFromObject(rawScene);
    const zMid = (alignedBox.min.z + alignedBox.max.z) * 0.5;
    const zSpan = (alignedBox.max.z - alignedBox.min.z) * 0.25;
    let maxYNeg = -Infinity;
    let maxYPos = -Infinity;
    const tv = new THREE.Vector3();
    rawScene.traverse((node) => {
      if ((node as THREE.Mesh).isMesh) {
        const m = node as THREE.Mesh;
        const p = m.geometry.attributes.position as THREE.BufferAttribute;
        if (!p) return;
        for (let i = 0; i < p.count; i++) {
          tv.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(m.matrixWorld);
          if (tv.z < zMid - zSpan) maxYNeg = Math.max(maxYNeg, tv.y);
          if (tv.z > zMid + zSpan) maxYPos = Math.max(maxYPos, tv.y);
        }
      }
    });
    // Vehicle must face local -Z; if +Z is lower (the hood), rotate 180 deg around Y!
    if (maxYPos < maxYNeg) {
      rawScene.rotation.y += Math.PI;
      rawScene.updateMatrixWorld(true);
    }

    // 4. Uniform scale to exact target vehicle real-world length (default 4.675m FJ60), centered & grounded at y=0
    const orientBox = new THREE.Box3().setFromObject(rawScene);
    const orientSize = orientBox.getSize(new THREE.Vector3());
    const scale = targetLengthM / orientSize.z;
    rawScene.scale.setScalar(scale);
    rawScene.updateMatrixWorld(true);

    const scaledBox = new THREE.Box3().setFromObject(rawScene);
    const center = scaledBox.getCenter(new THREE.Vector3());
    rawScene.position.x -= center.x;
    rawScene.position.z -= center.z;
    rawScene.position.y -= scaledBox.min.y;
    wrapper.updateMatrixWorld(true);

    const finalBox = new THREE.Box3().setFromObject(wrapper);
    const finalSize = finalBox.getSize(new THREE.Vector3());

    // 5. Measure glass/roof bounds & tune PBR materials
    const glassBoxRef: { box: THREE.Box3 | null } = { box: null };
    const namedWheels: GlbLoadResult['wheelPositions'] = { fl: null, fr: null, rl: null, rr: null };
    let namedSteering: THREE.Object3D | null = null;
    let mainCarMesh: THREE.Mesh | null = null;
    let mainCarTris = 0;

    wrapper.traverse((node) => {
      const n = node.name.toLowerCase();
      if (!namedWheels.fl && (n.includes('wheel_fl') || n.includes('front_left') || n.includes('fl_wheel'))) namedWheels.fl = node;
      else if (!namedWheels.fr && (n.includes('wheel_fr') || n.includes('front_right') || n.includes('fr_wheel'))) namedWheels.fr = node;
      else if (!namedWheels.rl && (n.includes('wheel_rl') || n.includes('rear_left') || n.includes('rl_wheel'))) namedWheels.rl = node;
      else if (!namedWheels.rr && (n.includes('wheel_rr') || n.includes('rear_right') || n.includes('rr_wheel'))) namedWheels.rr = node;
      if (!namedSteering && n.includes('steering')) namedSteering = node;

      if ((node as THREE.Mesh).isMesh) {
        const mesh = node as THREE.Mesh;
        const g = mesh.geometry;
        const tris = g.index ? g.index.count / 3 : (g.attributes.position?.count || 0) / 3;
        if (tris > mainCarTris) {
          mainCarTris = tris;
          mainCarMesh = mesh;
        }

        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => {
          const std = m as THREE.MeshStandardMaterial;
          if (!std) return;
          if (std.map) std.map.anisotropy = Math.min(8, maxAnisotropy);
          if (std.normalMap) std.normalMap.anisotropy = Math.min(8, maxAnisotropy);
          if (std.roughnessMap) std.roughnessMap.anisotropy = Math.min(8, maxAnisotropy);

          const mName = (std.name || '').toLowerCase();
          const isExplicitGlass =
            n.includes('glass') ||
            n.includes('window') ||
            n.includes('windshield') ||
            mName.includes('glass');
          // Sketchfab FBX exports often tag opaque interior/logo mats as alphaMode: BLEND with alpha=1.
          // Only treat a mesh as glass when explicitly named glass/window OR genuinely translucent (<0.85).
          const isGlass = isExplicitGlass || (std.transparent && std.opacity < 0.85);

          if (isGlass) {
            std.transparent = true;
            std.opacity = Math.min(0.46, Math.max(0.32, std.opacity < 0.9 ? std.opacity : 0.38));
            std.depthWrite = false;
            std.roughness = 0.06;
            std.metalness = 0.22;
            std.envMapIntensity = 0.95;
            if (std.color && std.color.r > 0.55 && std.color.g > 0.55 && std.color.b > 0.55) {
              std.color.setHex(0x141920);
            }
            std.side = THREE.DoubleSide;
            mesh.castShadow = false;
            const gb = new THREE.Box3().setFromObject(mesh);
            glassBoxRef.box = glassBoxRef.box ? glassBoxRef.box.union(gb) : gb;
          } else {
            // Fix opaque materials exported with BLEND alpha=1 so they don't break depth sorting
            if (std.transparent && std.opacity >= 0.98) {
              std.transparent = false;
              std.depthWrite = true;
            }
            std.roughness = Math.max(0.22, std.roughness);
            std.envMapIntensity = 0.78;
          }
          std.needsUpdate = true;
        });
      }
    });

    // 6. If wheels weren't named separately, extract the 4 wheel islands & steering wheel from the main merged mesh!
    const wheelPositions: GlbLoadResult['wheelPositions'] = { ...namedWheels };
    const wheelCentersLocal: GlbLoadResult['wheelCentersLocal'] = { fl: null, fr: null, rl: null, rr: null };
    let steeringWheel: THREE.Object3D | null = namedSteering;
    let steeringCenterLocal: THREE.Vector3 | null = null;
    let extractedWheels = 0;
    let extractedSteeringWheel = false;

    const hasAllNamedWheels = Boolean(namedWheels.fl && namedWheels.fr && namedWheels.rl && namedWheels.rr);

    // 6a. Detect Sketchfab grouped wheel nodes (e.g. LC300 T:W1..T:W4) by bounding-box corner classification
    if (!hasAllNamedWheels) {
      const groupedWheels: { node: THREE.Object3D; center: THREE.Vector3 }[] = [];
      wrapper.traverse((node) => {
        if (/^t:w[1-4]$/i.test(node.name.trim())) {
          const wb = new THREE.Box3().setFromObject(node);
          if (!wb.isEmpty()) {
            groupedWheels.push({ node, center: wb.getCenter(new THREE.Vector3()) });
          }
        }
      });
      if (groupedWheels.length === 4) {
        groupedWheels.forEach(({ node, center }) => {
          const isLeft = center.x < 0;
          const isFront = center.z < 0;
          const key: 'fl' | 'fr' | 'rl' | 'rr' =
            isFront && isLeft ? 'fl' : isFront && !isLeft ? 'fr' : !isFront && isLeft ? 'rl' : 'rr';
          wheelPositions[key] = node;
          wheelCentersLocal[key] = center.clone();
          extractedWheels++;
        });
      }
    }

    // 6b. Otherwise try disconnected island extraction from merged single-mesh cars (e.g. FJ60 1985)
    const hasClassifiedWheels = Boolean(
      wheelPositions.fl && wheelPositions.fr && wheelPositions.rl && wheelPositions.rr,
    );
    if (!hasClassifiedWheels && mainCarMesh) {
      const extracted = extractVehicleIslands(mainCarMesh, wrapper);
      if (extracted) {
        (mainCarMesh as THREE.Mesh).geometry.dispose();
        (mainCarMesh as THREE.Mesh).geometry = extracted.bodyGeometry;
        (['fl', 'fr', 'rl', 'rr'] as const).forEach((k) => {
          const part = extracted.wheels[k];
          if (part) {
            wheelPositions[k] = part.mesh;
            wheelCentersLocal[k] = part.center;
            extractedWheels++;
          }
        });
        if (extracted.steeringWheel) {
          extracted.steeringWheel.mesh.position.copy(extracted.steeringWheel.center);
          wrapper.add(extracted.steeringWheel.mesh);
          steeringWheel = extracted.steeringWheel.mesh;
          steeringCenterLocal = extracted.steeringWheel.center;
          extractedSteeringWheel = true;
        }
      }
    }

    // 7. Compute accurate roof rack anchor & cockpit camera spots based on actual GLB geometry
    const glassBox = glassBoxRef.box;
    const roofTopY = finalSize.y;
    const roofCenterZ = glassBox ? glassBox.getCenter(new THREE.Vector3()).z + 0.24 : 0.72;
    const roofWidthM = glassBox ? Math.max(1.22, Math.min(1.44, glassBox.getSize(new THREE.Vector3()).x * 0.92)) : 1.32;

    const driverX = steeringCenterLocal ? steeringCenterLocal.x : -0.35;
    const cabinTopY = glassBox ? glassBox.max.y : roofTopY - 0.08;
    const driverEyeLocal = new THREE.Vector3(driverX, Math.min(cabinTopY - 0.14, roofTopY - 0.28), -0.02);
    const dashCamLocal = new THREE.Vector3(driverX, Math.min(cabinTopY - 0.18, roofTopY - 0.34), 0.26);

    const statsRaw = countStats(wrapper);
    // Count extracted wheel meshes in total stats
    (['fl', 'fr', 'rl', 'rr'] as const).forEach((k) => {
      if (wheelCentersLocal[k] && wheelPositions[k]) {
        const ws = countStats(wheelPositions[k]!);
        statsRaw.meshes += ws.meshes;
        statsRaw.tris += ws.tris;
      }
    });

    return {
      scene: wrapper,
      stats: {
        url,
        meshCount: statsRaw.meshes,
        triangleCount: statsRaw.tris,
        textureCount: statsRaw.textures,
        widthM: Number(finalSize.x.toFixed(2)),
        heightM: Number(finalSize.y.toFixed(2)),
        lengthM: Number(finalSize.z.toFixed(2)),
        extractedWheels,
        extractedSteeringWheel,
        driverEyeLocal,
        dashCamLocal,
        roofTopY,
        roofCenterZ,
        roofWidthM,
        frontZ: finalBox.min.z,
        rearZ: finalBox.max.z,
      },
      roofTopY,
      roofCenterZ,
      roofWidthM,
      wheelPositions,
      wheelCentersLocal,
      steeringWheel,
      steeringCenterLocal,
      driverEyeLocal,
      dashCamLocal,
      frontZ: finalBox.min.z,
      rearZ: finalBox.max.z,
    };
  } catch (err) {
    console.warn('[vehicleLoader] Failed to load external GLB:', err);
    return null;
  }
}

/**
 * Loads and normalizes a GLB specifically for AI traffic actors:
 *  - Removes flat shadow planes
 *  - Orients front to local -Z, scales uniformly to targetLengthM, grounds cleanly at y = 0
 *  - Keeps all wheels intact inside the hierarchy (zero missing wheels, zero luggage!)
 *  - Fixes opaque BLEND materials exported by Sketchfab FBX converters
 */
export async function loadTrafficVehicleGlbTemplate(
  url: string,
  maxAnisotropy = 4,
  targetLengthM = 4.85,
): Promise<{ scene: THREE.Group; widthM: number; lengthM: number; heightM: number } | null> {
  try {
    const head = await fetch(url, { method: 'HEAD' });
    const ct = head.headers.get('content-type') || '';
    if (!head.ok || ct.includes('text/html')) return null;

    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    const wrapper = new THREE.Group();
    wrapper.name = 'TrafficGLB_Template';
    const rawScene = gltf.scene;
    wrapper.add(rawScene);

    const toRemove: THREE.Object3D[] = [];
    rawScene.traverse((node) => {
      if ((node as THREE.Mesh).isMesh) {
        const mesh = node as THREE.Mesh;
        if (isFlatShadowPlane(mesh, node.name) || isFlatShadowPlane(mesh, node.parent?.name || '')) {
          toRemove.push(node);
        }
      }
    });
    toRemove.forEach((node) => {
      if ((node as THREE.Mesh).isMesh) (node as THREE.Mesh).geometry.dispose();
      node.parent?.remove(node);
    });

    rawScene.updateMatrixWorld(true);
    const rawBox = new THREE.Box3().setFromObject(rawScene);
    const rawSize = rawBox.getSize(new THREE.Vector3());
    if (Math.max(rawSize.x, rawSize.z) < 0.01) return null;
    if (rawSize.x > rawSize.z) {
      rawScene.rotation.y = Math.PI / 2;
      rawScene.updateMatrixWorld(true);
    }

    // Orient hood (-Z) forward
    const alignedBox = new THREE.Box3().setFromObject(rawScene);
    const zMid = (alignedBox.min.z + alignedBox.max.z) * 0.5;
    const zSpan = (alignedBox.max.z - alignedBox.min.z) * 0.25;
    let maxYNeg = -Infinity;
    let maxYPos = -Infinity;
    const tv = new THREE.Vector3();
    rawScene.traverse((node) => {
      if ((node as THREE.Mesh).isMesh) {
        const m = node as THREE.Mesh;
        const p = m.geometry.attributes.position as THREE.BufferAttribute;
        if (!p) return;
        for (let i = 0; i < p.count; i++) {
          tv.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(m.matrixWorld);
          if (tv.z < zMid - zSpan) maxYNeg = Math.max(maxYNeg, tv.y);
          if (tv.z > zMid + zSpan) maxYPos = Math.max(maxYPos, tv.y);
        }
      }
    });
    if (maxYPos < maxYNeg) {
      rawScene.rotation.y += Math.PI;
      rawScene.updateMatrixWorld(true);
    }

    const orientBox = new THREE.Box3().setFromObject(rawScene);
    const orientSize = orientBox.getSize(new THREE.Vector3());
    const scale = targetLengthM / orientSize.z;
    rawScene.scale.setScalar(scale);
    rawScene.updateMatrixWorld(true);

    const scaledBox = new THREE.Box3().setFromObject(rawScene);
    const center = scaledBox.getCenter(new THREE.Vector3());
    rawScene.position.x -= center.x;
    rawScene.position.z -= center.z;
    rawScene.position.y -= scaledBox.min.y;
    wrapper.updateMatrixWorld(true);

    const finalSize = new THREE.Box3().setFromObject(wrapper).getSize(new THREE.Vector3());

    wrapper.traverse((node) => {
      if (!(node as THREE.Mesh).isMesh) return;
      const mesh = node as THREE.Mesh;
      mesh.castShadow = false; // Lightweight real-time traffic shadows via soft ground contact shadow
      mesh.receiveShadow = true;
      const n = node.name.toLowerCase();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((m) => {
        const std = m as THREE.MeshStandardMaterial;
        if (!std) return;
        if (std.map) std.map.anisotropy = Math.min(4, maxAnisotropy);
        const mName = (std.name || '').toLowerCase();
        const isGlass =
          n.includes('glass') ||
          n.includes('window') ||
          n.includes('windshield') ||
          mName.includes('glass') ||
          (std.transparent && std.opacity < 0.85);
        if (isGlass) {
          std.transparent = true;
          std.opacity = Math.min(0.42, Math.max(0.24, std.opacity < 0.9 ? std.opacity : 0.34));
          std.depthWrite = false;
          std.roughness = 0.08;
          std.side = THREE.DoubleSide;
        } else if (std.transparent && std.opacity >= 0.98) {
          std.transparent = false;
          std.depthWrite = true;
        }
        std.needsUpdate = true;
      });
    });

    return {
      scene: wrapper,
      widthM: finalSize.x,
      lengthM: finalSize.z,
      heightM: finalSize.y,
    };
  } catch (err) {
    console.warn('[vehicleLoader] Failed to load traffic GLB:', url, err);
    return null;
  }
}

/**
 * Mounts the normalized GLB onto an existing LandCruiserRig while preserving:
 *  - Physics-driven wheel pivots, steering, rolling & suspension compression
 *  - Functional roof rack & traditional Yemeni luggage (auto-fitted flush onto the GLB roof!)
 *  - Headlight spotlights, brake/reverse/indicator emissive lamps & exhaust position
 */
export function attachExternalGlbToRig(
  rig: LandCruiserRig,
  loaded: GlbLoadResult,
  options?: { showRoofRack?: boolean; isFj60?: boolean },
): void {
  const showRack = options?.showRoofRack ?? false;
  const isFj60 = options?.isFj60 ?? showRack;
  const keepNames = new Set(['FJ60_RoofRackAndLuggage', 'FJ60_HeadlightBeams']);
  const toRemove: THREE.Object3D[] = [];
  rig.bodyGroup.children.forEach((child) => {
    if (!keepNames.has(child.name)) toRemove.push(child);
  });
  toRemove.forEach((child) => {
    child.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        (o as THREE.Mesh).geometry.dispose();
      }
    });
    rig.bodyGroup.remove(child);
  });

  // Mount the normalized real GLB body into bodyGroup
  rig.bodyGroup.add(loaded.scene);

  // Align roof rack flush onto the real GLB's measured curved roof profile (visible only on rack-equipped vehicles)
  // Measured public/models/fj60_1985.glb roof profile:
  //   center crown |x|<0.1 = 1.762m, mid |x|=0.35 = 1.755m, shoulder |x|=0.60 = 1.735m,
  //   outer roof drip rail |x|=0.68 = 1.715m (side glass top = 1.633m), Z flat span = [0.02 .. 2.00]
  const rack = rig.bodyGroup.getObjectByName('FJ60_RoofRackAndLuggage');
  if (rack) {
    rack.visible = showRack;
  }
  if (rack && showRack) {
    const rackWidth = loaded.roofWidthM; // ~1.34m on imported FJ60 GLB
    const scaleX = THREE.MathUtils.clamp(rackWidth / 1.44, 0.88, 1.0);
    const scaleZ = 0.90; // 2.02 * 0.90 = 1.82m length fitting flat roof Z[0.08 .. 1.90]
    const rackFloorOffset = 0.045;
    // Place slat bottom just 2.2cm above the curved center crown (1.762 + 0.022 = 1.784)
    const basketBaseY = loaded.roofTopY + 0.022 - rackFloorOffset;
    rack.scale.set(scaleX, 1.0, scaleZ);
    rack.position.set(0, basketBaseY, loaded.roofCenterZ + 0.14);

    // Replace/refit the 8 gutter feet so every single foot hugs the real outer curved rail cleanly
    // Remove old gutter feet boxes from rackRoot (keep perimeter frame loops, slats, posts, and FJ60_LuggageCargo)
    const oldFeet: THREE.Object3D[] = [];
    rack.children.forEach((child) => {
      if (child.name === 'FJ60_GutterFoot' || child.name === 'FJ60_GutterClamp') {
        oldFeet.push(child);
      }
    });
    oldFeet.forEach((f) => rack.remove(f));

    const footMat = new THREE.MeshStandardMaterial({ color: 0x1e2022, metalness: 0.72, roughness: 0.45 });
    const clampMat = new THREE.MeshStandardMaterial({ color: 0x8f949a, metalness: 0.82, roughness: 0.34 });
    // Rail bottom in rack local Y: roof edge Y=1.715 -> local = 1.715 - basketBaseY (~ -0.024)
    const localEdgeY = Math.max(-0.10, loaded.roofTopY - 0.052 - basketBaseY);
    const localBasketRailY = 0.045;
    const footH = Math.max(0.06, localBasketRailY - localEdgeY + 0.025);
    const footCenterY = localEdgeY + footH * 0.5 - 0.01;
    const edgeLocalX = 0.695 / scaleX; // snaps dead onto real drip-rail |x| = 0.695m

    [-0.80, -0.26, 0.28, 0.82].forEach((fz) => {
      [-1, 1].forEach((side) => {
        const foot = new THREE.Mesh(new THREE.BoxGeometry(0.042, footH, 0.052), footMat);
        foot.name = 'FJ60_GutterFoot';
        foot.position.set(side * edgeLocalX, footCenterY, fz);
        foot.rotation.z = side * 0.08;
        foot.castShadow = true;
        rack.add(foot);

        const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.024, 0.068), clampMat);
        clamp.name = 'FJ60_GutterClamp';
        clamp.position.set(side * (edgeLocalX + 0.008), localEdgeY - 0.005, fz);
        rack.add(clamp);
      });
    });
  }

  // Reposition headlight SpotLight beams right onto the GLB nose
  const beams = rig.bodyGroup.getObjectByName('FJ60_HeadlightBeams');
  if (beams) {
    beams.children.forEach((child) => {
      if ((child as THREE.SpotLight).isSpotLight) {
        const s = child as THREE.SpotLight;
        s.position.set(s.position.x < 0 ? -0.58 : 0.58, loaded.roofTopY * 0.49, loaded.frontZ + 0.06);
      }
    });
  }

  // Update exhaust tip position at rear-left underside of the GLB
  rig.exhaustTipLocal.set(-0.56, 0.32, loaded.rearZ - 0.04);

  // Update cockpit camera eye points to match the real GLB cabin ceiling height
  rig.driverEyeLocal.copy(loaded.driverEyeLocal);
  rig.dashCamLocal.copy(loaded.dashCamLocal);

  // Mount crisp emissive lamp overlays strictly for the 1985 FJ60 round headlights/taillights
  const oldLamps = rig.bodyGroup.getObjectByName('FJ60_ExternalLampOverlays');
  if (oldLamps) {
    oldLamps.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose();
    });
    rig.bodyGroup.remove(oldLamps);
  }
  if (isFj60) {
    const lamps = new THREE.Group();
    lamps.name = 'FJ60_ExternalLampOverlays';
    const lampYFront = loaded.roofTopY * 0.465; // ~0.82m exact GLB headlight height
    [-1, 1].forEach((side) => {
      // Round front sealed-beam headlight glow overlay snapped right to GLB lens (±0.52, 0.82, -2.25)
      const hl = new THREE.Mesh(new THREE.CircleGeometry(0.105, 18), rig.lampMaterials.headlight);
      hl.position.set(side * 0.52, lampYFront, loaded.frontZ + 0.09);
      hl.rotation.y = Math.PI;
      lamps.add(hl);
      // Front corner amber turn indicator
      const fIndMat = side < 0 ? rig.lampMaterials.indLeft : rig.lampMaterials.indRight;
      const fInd = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.095, 0.035), fIndMat);
      fInd.position.set(side * 0.815, loaded.roofTopY * 0.30, loaded.frontZ + 0.14);
      lamps.add(fInd);
      // Rear vertical taillight cluster (amber indicator / red brake / white reverse)
      const rX = side * (loaded.stats.widthM * 0.38);
      const rZ = loaded.rearZ - 0.04;
      const rInd = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.07, 0.035), fIndMat);
      rInd.position.set(rX, lampYFront + 0.12, rZ);
      lamps.add(rInd);
      const rBrk = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.09, 0.035), rig.lampMaterials.brake);
      rBrk.position.set(rX, lampYFront + 0.03, rZ);
      lamps.add(rBrk);
      const rRev = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.065, 0.035), rig.lampMaterials.reverse);
      rRev.position.set(rX, lampYFront - 0.055, rZ);
      lamps.add(rRev);
    });
    rig.bodyGroup.add(lamps);
  }

  // Update subtle contact shadow size to match imported GLB footprint
  rig.contactShadow.scale.set(loaded.stats.widthM / 2.45, 1, loaded.stats.lengthM / 5.15);

  // Always clear previous wheels on rig.wheels so old FJ60 wheels never overlap a new GLB model!
  const map: [THREE.Object3D | null, THREE.Vector3 | null, WheelRig][] = [
    [loaded.wheelPositions.fl, loaded.wheelCentersLocal.fl, rig.wheels[0]],
    [loaded.wheelPositions.fr, loaded.wheelCentersLocal.fr, rig.wheels[1]],
    [loaded.wheelPositions.rl, loaded.wheelCentersLocal.rl, rig.wheels[2]],
    [loaded.wheelPositions.rr, loaded.wheelCentersLocal.rr, rig.wheels[3]],
  ];
  map.forEach(([glbWheel, extractedCenter, rigWheel]) => {
    while (rigWheel.spin.children.length > 0) {
      const old = rigWheel.spin.children[0];
      old.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose();
      });
      rigWheel.spin.remove(old);
    }

    if (!glbWheel) {
      // Model keeps its own integrated wheel meshes inside loaded.scene
      rigWheel.pivot.position.set(rigWheel.baseX, rigWheel.restY, rigWheel.baseZ);
      return;
    }

    if (extractedCenter && !(glbWheel.parent && glbWheel.parent !== loaded.scene && glbWheel.parent !== null)) {
      // Exact world-aligned extracted wheel island centered at (0,0,0)
      rigWheel.pivot.position.set(extractedCenter.x, extractedCenter.y, extractedCenter.z);
      rigWheel.restY = extractedCenter.y;
      rigWheel.baseX = extractedCenter.x;
      rigWheel.baseZ = extractedCenter.z;
      glbWheel.position.set(0, 0, 0);
      rigWheel.spin.add(glbWheel);
    } else if (extractedCenter) {
      // Grouped child node (e.g. LC300 T:W1..T:W4): re-parent into a centered pivot so spinning happens cleanly around hub!
      const holder = new THREE.Group();
      rigWheel.pivot.position.set(extractedCenter.x, extractedCenter.y, extractedCenter.z);
      rigWheel.restY = extractedCenter.y;
      rigWheel.baseX = extractedCenter.x;
      rigWheel.baseZ = extractedCenter.z;
      loaded.scene.updateMatrixWorld(true);
      glbWheel.updateWorldMatrix(true, true);
      const worldMat = glbWheel.matrixWorld.clone();
      const parentWorldInv = new THREE.Matrix4().copy(loaded.scene.matrixWorld).invert();
      const inWrapper = parentWorldInv.multiply(worldMat);
      glbWheel.parent?.remove(glbWheel);
      holder.matrixAutoUpdate = false;
      holder.matrix.copy(inWrapper);
      holder.matrix.elements[12] -= extractedCenter.x;
      holder.matrix.elements[13] -= extractedCenter.y;
      holder.matrix.elements[14] -= extractedCenter.z;
      // Compute clean local offset: subtract wheel world center inside wrapper space
      const localShift = new THREE.Group();
      localShift.add(holder);
      rigWheel.spin.add(localShift);
      holder.add(glbWheel);
      glbWheel.position.set(0, 0, 0);
      glbWheel.rotation.set(0, 0, 0);
      glbWheel.scale.set(1, 1, 1);
      glbWheel.updateMatrix();
      holder.matrixAutoUpdate = false;
    } else {
      const worldPos = new THREE.Vector3();
      glbWheel.getWorldPosition(worldPos);
      rigWheel.pivot.position.set(worldPos.x, worldPos.y, worldPos.z);
      rigWheel.restY = worldPos.y;
      glbWheel.parent?.remove(glbWheel);
      glbWheel.position.set(0, 0, 0);
      rigWheel.spin.add(glbWheel);
    }
  });

  // Wire extracted GLB steering wheel rotation if present
  if (loaded.steeringWheel) {
    rig.steeringWheel = loaded.steeringWheel as THREE.Group;
  }

  // Update rig telemetry stats with active GLB stats
  rig.stats.meshCount = loaded.stats.meshCount;
  rig.stats.triangleCount = loaded.stats.triangleCount;
  rig.stats.textureCount = loaded.stats.textureCount;
}
