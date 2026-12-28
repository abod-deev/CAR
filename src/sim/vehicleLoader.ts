import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { LandCruiserRig, WheelRig } from './landCruiser';

/**
 * Drop-in GLB/GLTF Vehicle Asset Pipeline for the 1985 Toyota Land Cruiser FJ60.
 *
 * Expected optional asset path (user-supplied licensed GLB):
 *   public/models/fj60_1985.glb  (served at /models/fj60_1985.glb)
 *
 * Expected optional named sub-nodes inside the GLB:
 *   - Wheels: Wheel_FL, Wheel_FR, Wheel_RL, Wheel_RR (case-insensitive substring match)
 *   - Steering wheel: SteeringWheel / Steering_Wheel
 *   - Gear shifter: GearShifter / Shifter
 *   - Headlights / Brake / Reverse / Indicator emissive lenses (matched by name)
 *
 * Recommended legitimate licensed sources:
 *   - Sketchfab (Filter: Downloadable + CC BY 4.0 / Standard License):
 *     Search "Toyota Land Cruiser FJ60 1985"
 *   - CGTrader / TurboSquid: Royalty-Free or Editorial FJ60 GLB/FBX (convert via Blender to GLB)
 *   - Draco-compressed GLB <= 15 MB, <= 120k triangles, 1K-2K PBR textures.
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
}

export interface GlbLoadResult {
  scene: THREE.Group;
  stats: LoadedGlbStats;
  roofTopY: number;
  wheelPositions: {
    fl: THREE.Object3D | null;
    fr: THREE.Object3D | null;
    rl: THREE.Object3D | null;
    rr: THREE.Object3D | null;
  };
  steeringWheel: THREE.Object3D | null;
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

/**
 * Checks if a user-supplied licensed FJ60 GLB exists at `url` and returns it normalized
 * to real-world 1985 Toyota Land Cruiser FJ60 dimensions (4.675m length, facing -Z).
 * Returns null cleanly without throwing or spamming console 404s when no GLB is bundled.
 */
export async function tryLoadExternalFj60Glb(
  url = DEFAULT_FJ60_GLB_URL,
  maxAnisotropy = 4,
): Promise<GlbLoadResult | null> {
  try {
    const head = await fetch(url, { method: 'HEAD' });
    const contentType = head.headers.get('content-type') || '';
    if (!head.ok || contentType.includes('text/html')) {
      return null;
    }

    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    const model = gltf.scene;

    // Normalize bounding box to exact 1985 FJ60 real-world length (4.675 m) and ground bottom at y = 0
    const rawBox = new THREE.Box3().setFromObject(model);
    const rawSize = rawBox.getSize(new THREE.Vector3());
    const maxHoriz = Math.max(rawSize.x, rawSize.z);
    if (maxHoriz < 0.01) return null;

    // Ensure vehicle faces local -Z (align longest horizontal axis along Z)
    if (rawSize.x > rawSize.z) {
      model.rotation.y = Math.PI / 2;
      model.updateMatrixWorld(true);
    }

    const scale = 4.675 / Math.max(rawSize.x, rawSize.z);
    model.scale.setScalar(scale);
    model.updateMatrixWorld(true);

    const normBox = new THREE.Box3().setFromObject(model);
    const center = normBox.getCenter(new THREE.Vector3());
    model.position.x -= center.x;
    model.position.z -= center.z;
    model.position.y -= normBox.min.y;
    model.updateMatrixWorld(true);

    const finalBox = new THREE.Box3().setFromObject(model);
    const finalSize = finalBox.getSize(new THREE.Vector3());

    // Optimize textures, enable shadows & tune PBR clearcoat
    const wheelPositions: GlbLoadResult['wheelPositions'] = { fl: null, fr: null, rl: null, rr: null };
    let steeringWheel: THREE.Object3D | null = null;

    model.traverse((node) => {
      const n = node.name.toLowerCase();
      if (!wheelPositions.fl && (n.includes('wheel_fl') || n.includes('front_left') || n.includes('fl_wheel'))) {
        wheelPositions.fl = node;
      } else if (!wheelPositions.fr && (n.includes('wheel_fr') || n.includes('front_right') || n.includes('fr_wheel'))) {
        wheelPositions.fr = node;
      } else if (!wheelPositions.rl && (n.includes('wheel_rl') || n.includes('rear_left') || n.includes('rl_wheel'))) {
        wheelPositions.rl = node;
      } else if (!wheelPositions.rr && (n.includes('wheel_rr') || n.includes('rear_right') || n.includes('rr_wheel'))) {
        wheelPositions.rr = node;
      }
      if (!steeringWheel && n.includes('steering')) {
        steeringWheel = node;
      }

      if ((node as THREE.Mesh).isMesh) {
        const mesh = node as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => {
          const std = m as THREE.MeshStandardMaterial;
          if (!std) return;
          if (std.map) std.map.anisotropy = Math.min(8, maxAnisotropy);
          if (std.normalMap) std.normalMap.anisotropy = Math.min(8, maxAnisotropy);
          if (std.roughnessMap) std.roughnessMap.anisotropy = Math.min(8, maxAnisotropy);
          if (n.includes('glass') || n.includes('window') || n.includes('windshield')) {
            std.transparent = true;
            std.opacity = Math.min(std.opacity || 0.3, 0.32);
            std.depthWrite = false;
          }
          std.needsUpdate = true;
        });
      }
    });

    const statsRaw = countStats(model);
    return {
      scene: model,
      stats: {
        url,
        meshCount: statsRaw.meshes,
        triangleCount: statsRaw.tris,
        textureCount: statsRaw.textures,
        widthM: Number(finalSize.x.toFixed(2)),
        heightM: Number(finalSize.y.toFixed(2)),
        lengthM: Number(finalSize.z.toFixed(2)),
      },
      roofTopY: finalSize.y,
      wheelPositions,
      steeringWheel,
    };
  } catch {
    return null;
  }
}

/**
 * Helper to mount an externally loaded GLB onto an existing LandCruiserRig while preserving
 * physics-driven wheel pivots, steering, suspension, roof rack luggage, and lights.
 */
export function attachExternalGlbToRig(rig: LandCruiserRig, loaded: GlbLoadResult): void {
  // Replace sculpted body shell children except the roof rack/luggage group and spotlights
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

  // Mount the normalized GLB into bodyGroup
  rig.bodyGroup.add(loaded.scene);

  // Align roof rack cleanly on top of the imported GLB roofline
  const rack = rig.bodyGroup.getObjectByName('FJ60_RoofRackAndLuggage');
  if (rack) {
    rack.position.y = Math.max(1.72, loaded.roofTopY + 0.02);
  }

  // If the GLB provides separated wheel nodes, re-parent them under the physics wheel rigs
  const map: [THREE.Object3D | null, WheelRig][] = [
    [loaded.wheelPositions.fl, rig.wheels[0]],
    [loaded.wheelPositions.fr, rig.wheels[1]],
    [loaded.wheelPositions.rl, rig.wheels[2]],
    [loaded.wheelPositions.rr, rig.wheels[3]],
  ];
  map.forEach(([glbWheel, rigWheel]) => {
    if (!glbWheel) return;
    while (rigWheel.spin.children.length > 0) {
      rigWheel.spin.remove(rigWheel.spin.children[0]);
    }
    const worldPos = new THREE.Vector3();
    glbWheel.getWorldPosition(worldPos);
    rigWheel.pivot.position.set(worldPos.x, worldPos.y, worldPos.z);
    rigWheel.restY = worldPos.y;
    glbWheel.parent?.remove(glbWheel);
    glbWheel.position.set(0, 0, 0);
    rigWheel.spin.add(glbWheel);
  });
}
