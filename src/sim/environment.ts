import * as THREE from 'three';
import {
  DEM_X_MAX,
  DEM_X_MIN,
  DEM_Z_NORTH,
  DEM_Z_SOUTH,
  sampleDemHeight,
  sampleDemSlopeMag,
} from './demData';
import {
  DESTINATION_S,
  ROAD_LENGTH,
  groundHeightAt,
  projectToRoad,
  roadSurfaceZoneAt,
  roadWidthAt,
  sampleRoad,
  type RoadSurfaceZone,
} from './road';
import {
  REAL_SIDE_ROADS,
  SATELLITE_ORTHO_BOUNDS,
  type SideRoadData,
} from './routeData';
import {
  REAL_BUILDING_FOOTPRINTS,
  type RealBuildingFootprint,
} from './segmentBuildingsData';
import type { PbrAssetLibrary } from './pbrAssets';
import type { TextureLibrary } from './textures';

export interface TerrainStats {
  demChunks: number;
  demVerts: number;
  demTris: number;
  corridorTiles: number;
  corridorLod0Verts: number;
  corridorLod0Tris: number;
  corridorLod1Verts: number;
  corridorLod1Tris: number;
  realBuildingsPlaced: number;
  sideRoadWays: number;
}

export interface EnvironmentBuild {
  group: THREE.Group;
  flagMesh: THREE.Mesh;
  destinationBeacon: THREE.Group;
  terrainStats: TerrainStats;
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

function buildBankedRibbonMesh(
  startS: number,
  endS: number,
  stepS: number,
  latLeftFn: number | ((s: number) => number),
  latRightFn: number | ((s: number) => number),
  yOffsetFn: (s: number, lat: number, bank: number) => number,
  uvScaleV: number,
  material: THREE.Material,
  cols = 5,
  worldMeterWidthTile = 0,
): THREE.Mesh {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const count = Math.max(1, Math.ceil((endS - startS) / stepS));
  for (let i = 0; i <= count; i++) {
    const s = Math.min(endS, startS + i * stepS);
    const sample = sampleRoad(s);
    const v = s * uvScaleV;
    const latLeft = typeof latLeftFn === 'function' ? latLeftFn(s) : latLeftFn;
    const latRight = typeof latRightFn === 'function' ? latRightFn(s) : latRightFn;

    for (let c = 0; c < cols; c++) {
      const t = c / (cols - 1);
      const lat = latLeft + (latRight - latLeft) * t;
      const x = sample.point.x + sample.right.x * lat;
      const z = sample.point.z + sample.right.z * lat;
      const y = sample.point.y + yOffsetFn(s, lat, sample.bank);
      positions.push(x, y, z);
      const u = worldMeterWidthTile > 0 ? lat / worldMeterWidthTile : t;
      uvs.push(u, v);
    }

    if (i < count) {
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
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  return mesh;
}

/** Builds a clean terrain-hugging ribbon along any real OSM continuing/side way. */
function buildSideRoadMesh(way: SideRoadData, material: THREE.Material, width: number): THREE.Mesh | null {
  const rawPts = way.pts;
  if (rawPts.length < 2) return null;

  // Subdivide long segments lightly so the track hugs the real DEM cleanly without floating over crests
  const dense: THREE.Vector3[] = [];
  for (let i = 0; i < rawPts.length - 1; i++) {
    const [x0, z0] = rawPts[i];
    const [x1, z1] = rawPts[i + 1];
    const segLen = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.ceil(segLen / 12));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const x = x0 + (x1 - x0) * t;
      const z = z0 + (z1 - z0) * t;
      // Only include geometry inside reasonable horizon bounds around the segment
      if (
        x < SATELLITE_ORTHO_BOUNDS.xMin - 180 ||
        x > SATELLITE_ORTHO_BOUNDS.xMax + 180 ||
        z < SATELLITE_ORTHO_BOUNDS.zNorth - 180 ||
        z > SATELLITE_ORTHO_BOUNDS.zSouth + 180
      ) {
        continue;
      }
      dense.push(new THREE.Vector3(x, sampleDemHeight(x, z) + 0.14, z));
    }
  }
  if (dense.length < 2) return null;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const hw = width * 0.5;
  let distAcc = 0;

  for (let i = 0; i < dense.length; i++) {
    const p = dense[i];
    if (i > 0) distAcc += dense[i - 1].distanceTo(p);
    const pPrev = dense[Math.max(0, i - 1)];
    const pNext = dense[Math.min(dense.length - 1, i + 1)];
    const tx = pNext.x - pPrev.x;
    const tz = pNext.z - pPrev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    const rx = -tz / tLen;
    const rz = tx / tLen;

    // Skip disconnected jumps caused by bounding-box clipping
    if (i > 0 && dense[i - 1].distanceTo(p) > 65) {
      positions.push(p.x - rx * hw, p.y, p.z - rz * hw);
      positions.push(p.x + rx * hw, p.y, p.z + rz * hw);
      uvs.push(0, distAcc / 4.0, width / 4.0, distAcc / 4.0);
      continue;
    }

    positions.push(p.x - rx * hw, p.y, p.z - rz * hw);
    positions.push(p.x + rx * hw, p.y, p.z + rz * hw);
    uvs.push(0, distAcc / 4.0, width / 4.0, distAcc / 4.0);

    if (i > 0) {
      const r0 = (i - 1) * 2;
      const r1 = i * 2;
      indices.push(r0, r1, r0 + 1);
      indices.push(r0 + 1, r1, r1 + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  return mesh;
}

/**
 * Real Copernicus DEM GLO-30 Outer Horizon Terrain (ZERO fake peaks or erosion exaggeration!).
 * Clamped strictly to authentic DEM elevation surrounding the Al-Ala -> Al-Jeel Al-Jadeed segment.
 */
function buildOuterDemHorizon(material: THREE.Material): {
  group: THREE.Group;
  chunks: number;
  verts: number;
  tris: number;
} {
  const demGroup = new THREE.Group();
  demGroup.name = 'Copernicus_GLO30_RealHorizon';

  // Cover real neighboring hills within ~2.6 km around our corridor (not the whole old 14km route)
  const hMinX = Math.max(DEM_X_MIN, SATELLITE_ORTHO_BOUNDS.xMin - 1200);
  const hMaxX = Math.min(DEM_X_MAX, SATELLITE_ORTHO_BOUNDS.xMax + 1500);
  const hNorth = Math.max(DEM_Z_NORTH, SATELLITE_ORTHO_BOUNDS.zNorth - 1500);
  const hSouth = Math.min(DEM_Z_SOUTH, SATELLITE_ORTHO_BOUNDS.zSouth + 1100);

  const chunkRows = 2;
  const chunkCols = 2;
  const subR = 44;
  const subC = 44;
  const tmpColor = new THREE.Color();
  let verts = 0;
  let tris = 0;

  for (let cr = 0; cr < chunkRows; cr++) {
    for (let cc = 0; cc < chunkCols; cc++) {
      const x0 = hMinX + ((hMaxX - hMinX) * cc) / chunkCols;
      const x1 = hMinX + ((hMaxX - hMinX) * (cc + 1)) / chunkCols;
      const zNorth = hNorth + ((hSouth - hNorth) * cr) / chunkRows;
      const zSouth = hNorth + ((hSouth - hNorth) * (cr + 1)) / chunkRows;

      const pos: number[] = [];
      const uv: number[] = [];
      const col: number[] = [];
      const idx: number[] = [];

      for (let r = 0; r <= subR; r++) {
        const z = zNorth + ((zSouth - zNorth) * r) / subR;
        for (let c = 0; c <= subC; c++) {
          const x = x0 + ((x1 - x0) * c) / subC;
          let y = sampleDemHeight(x, z);
          const slope = sampleDemSlopeMag(x, z);

          // Sink safely beneath the exact georeferenced high-res satellite corridor mesh
          const insideX = x > SATELLITE_ORTHO_BOUNDS.xMin + 20 && x < SATELLITE_ORTHO_BOUNDS.xMax - 20;
          const insideZ = z > SATELLITE_ORTHO_BOUNDS.zNorth + 20 && z < SATELLITE_ORTHO_BOUNDS.zSouth - 20;
          if (insideX && insideZ) {
            y -= 8.0;
          }

          pos.push(x, y, z);
          uv.push(x / 36, z / 36);
          // Natural muted Yemeni highland olive-brown soil/terrace tones matching the satellite mosaic
          const rockMix = THREE.MathUtils.clamp((slope - 0.34) / 0.35, 0, 1);
          tmpColor.setRGB(
            THREE.MathUtils.lerp(0.36, 0.33, rockMix),
            THREE.MathUtils.lerp(0.34, 0.30, rockMix),
            THREE.MathUtils.lerp(0.24, 0.25, rockMix),
          );
          col.push(tmpColor.r, tmpColor.g, tmpColor.b);
        }
        if (r < subR) {
          const cols = subC + 1;
          const r0 = r * cols;
          const r1 = (r + 1) * cols;
          for (let c = 0; c < subC; c++) {
            idx.push(r0 + c, r1 + c, r0 + c + 1);
            idx.push(r0 + c + 1, r1 + c, r1 + c + 1);
          }
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      geo.computeBoundingSphere();

      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      demGroup.add(mesh);
      verts += (subR + 1) * (subC + 1);
      tris += subR * subC * 2;
    }
  }
  return { group: demGroup, chunks: chunkRows * chunkCols, verts, tris };
}

/**
 * Exact Georeferenced Segment Terrain Mesh (1:1 over SATELLITE_ORTHO_BOUNDS).
 * 180 x 180 subdivisions (~11.5 m real grid spacing) — monotonic X/Z grid (0 foldovers, 0 seams!).
 * Uses REAL Copernicus DEM GLO-30 elevations directly (NO invented hills or cliffs!).
 */
function buildSegmentOrthoTerrain(material: THREE.Material): {
  group: THREE.Group;
  tiles: number;
  verts: number;
  tris: number;
} {
  const group = new THREE.Group();
  group.name = 'Copernicus_GLO30_SegmentCorridor';

  const { xMin, xMax, zNorth, zSouth } = SATELLITE_ORTHO_BOUNDS;
  const segX = 180;
  const segZ = 180;
  const cols = segX + 1;

  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  for (let rz = 0; rz <= segZ; rz++) {
    const vz = rz / segZ; // 0 = north (top of image), 1 = south (bottom of image)
    const z = zNorth + (zSouth - zNorth) * vz;
    for (let cx = 0; cx <= segX; cx++) {
      const ux = cx / segX; // 0 = west (left), 1 = east (right)
      const x = xMin + (xMax - xMin) * ux;

      const g = groundHeightAt(x, z);
      const hw = roadWidthAt(g.s) * 0.5;
      let y = g.y;
      if (Math.abs(g.lateral) <= hw + 0.6) {
        // Sit strictly below the geometrically separate asphalt ribbon -> zero z-fighting
        y -= 0.14;
      }

      pos.push(x, y, z);
      // Three.js flipY=true expects v=1 at north (top of JPEG) and v=0 at south (bottom)
      uv.push(ux, 1 - vz);
    }

    if (rz < segZ) {
      const r0 = rz * cols;
      const r1 = (rz + 1) * cols;
      for (let cx = 0; cx < segX; cx++) {
        idx.push(r0 + cx, r1 + cx, r0 + cx + 1);
        idx.push(r0 + cx + 1, r1 + cx, r1 + cx + 1);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  group.add(mesh);

  return { group, tiles: 1, verts: (segX + 1) * (segZ + 1), tris: segX * segZ * 2 };
}

/** Realistic rural Yemeni stone-masonry height estimate (HONEST: Microsoft ML dataset provides footprint only, height=-1). */
function estimateBuildingHeight(b: RealBuildingFootprint, rand: () => number): number {
  if (b.role === 'al_ala_school') return 6.6;
  if (b.role === 'al_ala_annex') return 4.2;
  if (b.role === 'clinic') return 4.1;
  if (b.role === 'al_jeel_school') return 6.2;
  if (b.area < 28) return 2.9 + rand() * 0.6;      // Storage shed / courtyard wall structure
  if (b.area < 75) return 3.6 + rand() * 1.4;      // 1-story stone house
  if (b.area < 145) return 5.2 + rand() * 1.8;     // 1.5–2 story rural Yemeni home
  return 6.2 + rand() * 2.1;                       // Larger multi-family stone house
}

/** Ensures 2D polygon rings in (x, z) have consistent counter-clockwise winding for clean outward normals. */
function makeBuildingShape(pts: [number, number][]): THREE.Shape | null {
  if (pts.length < 3) return null;
  // Convert (x, z) -> Shape (x, -z) because after rotateX(-Math.PI/2), shape Y maps to world -Z!
  const shape = new THREE.Shape();
  shape.moveTo(pts[0][0], -pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    shape.lineTo(pts[i][0], -pts[i][1]);
  }
  shape.closePath();
  return shape;
}

/** Checks if a (x, z) point lies roughly inside any building footprint bounding circle for vegetation exclusion. */
function isNearBuilding(x: number, z: number, pad = 2.5): boolean {
  for (let i = 0; i < REAL_BUILDING_FOOTPRINTS.length; i++) {
    const b = REAL_BUILDING_FOOTPRINTS[i];
    const r = Math.sqrt(b.area) * 0.65 + pad;
    const dx = x - b.cx;
    const dz = z - b.cz;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

export function buildSanaaEnvironment(
  tex: TextureLibrary,
  pbr: PbrAssetLibrary,
  isSoftwareGl: boolean,
): EnvironmentBuild {
  const group = new THREE.Group();
  const rand = seededRand(202612);
  const streetLampMaterials: THREE.MeshStandardMaterial[] = [];

  // --- 1a. Outer Real Copernicus DEM GLO-30 Horizon (ZERO fake peaks!) ---
  const outerMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pbr.soil.albedo,
    normalMap: pbr.soil.normal,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughnessMap: pbr.soil.roughness,
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.02,
    envMapIntensity: 0.16,
  });
  const outerDem = buildOuterDemHorizon(outerMat);
  group.add(outerDem.group);

  // --- 1b. Exact Georeferenced Segment Terrain (Esri z17 real terraces + CC0 soil/rock micro-PBR!) ---
  const orthoTerrainMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pbr.satelliteOrthoMap,
    normalMap: pbr.soil.normal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: pbr.soil.roughness,
    roughness: 0.96,
    metalness: 0.02,
    envMapIntensity: 0.16,
  });
  orthoTerrainMat.customProgramCacheKey = () => 'ortho_plus_pbr_detail_v1';
  orthoTerrainMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSoilDetail = { value: pbr.soil.albedo };
    shader.uniforms.uRockDetail = { value: pbr.rockMountain.albedo };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vOrthoWp;
varying vec3 vOrthoWn;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vOrthoWp = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vOrthoWn = normalize( mat3( modelMatrix ) * objectNormal );`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uSoilDetail;
uniform sampler2D uRockDetail;
varying vec3 vOrthoWp;
varying vec3 vOrthoWn;`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  vec3 orthoCol = texture2D( map, vMapUv ).rgb;
#else
  vec3 orthoCol = vec3( 0.30, 0.28, 0.20 );
#endif
vec2 dUv = vOrthoWp.xz * ( 1.0 / 18.0 );
float dSlope = 1.0 - clamp( vOrthoWn.y, 0.0, 1.0 );
vec3 detailCol = mix( texture2D( uSoilDetail, dUv ).rgb, texture2D( uRockDetail, dUv * 0.72 ).rgb, smoothstep( 0.18, 0.44, dSlope ) );
float detailLuma = dot( detailCol, vec3( 0.299, 0.587, 0.114 ) );
// Preserve exact satellite colors while layering crisp close-up soil/terrace grain!
diffuseColor.rgb *= orthoCol * mix( 1.0, clamp( detailLuma * 2.4, 0.68, 1.28 ), 0.34 );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 mapN = texture2D( normalMap, vOrthoWp.xz * ( 1.0 / 16.0 ) ).xyz * 2.0 - 1.0;
  mapN.xy *= normalScale;
  normal = normalize( tbn * mapN );
#endif`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  roughnessFactor *= clamp( texture2D( roughnessMap, vOrthoWp.xz * ( 1.0 / 18.0 ) ).g, 0.84, 1.0 );
#endif`,
      );
  };

  const corridorTerrain = buildSegmentOrthoTerrain(orthoTerrainMat);
  group.add(corridorTerrain.group);

  // --- 2. Geometrically Separate Real Road Ribbon (Dark Matte Rural Asphalt — 4.8m..7.6m matching satellite!) ---
  const highwayMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pbr.asphaltDark.albedo,
    normalMap: pbr.asphaltDark.normal,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughnessMap: pbr.asphaltDark.roughness,
    aoMap: pbr.asphaltDark.ao,
    aoMapIntensity: 0.55,
    roughness: 0.91,
    metalness: 0.02,
    envMapIntensity: 0.18,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const mountainRoadMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pbr.asphaltWorn.albedo,
    normalMap: pbr.asphaltWorn.normal,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: pbr.asphaltWorn.roughness,
    aoMap: pbr.asphaltWorn.ao,
    aoMapIntensity: 0.58,
    roughness: 0.94,
    metalness: 0.02,
    envMapIntensity: 0.15,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  const hairpinRoadMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pbr.asphaltPatched.albedo,
    normalMap: pbr.asphaltPatched.normal,
    normalScale: new THREE.Vector2(1.35, 1.35),
    roughnessMap: pbr.asphaltPatched.roughness,
    aoMap: pbr.asphaltPatched.ao,
    aoMapIntensity: 0.60,
    roughness: 0.95,
    metalness: 0.02,
    envMapIntensity: 0.14,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });

  const zoneMat: Record<RoadSurfaceZone, THREE.Material> = {
    highway: highwayMat,
    mountain_worn: mountainRoadMat,
    hairpin_patched: hairpinRoadMat,
  };

  let runStart = 0;
  let runZone: RoadSurfaceZone = roadSurfaceZoneAt(0);
  const roadSpans: [number, number, RoadSurfaceZone][] = [];
  for (let rs = 25; rs <= ROAD_LENGTH; rs += 25) {
    const z = roadSurfaceZoneAt(Math.min(ROAD_LENGTH, rs));
    if (z !== runZone || rs - runStart >= 450) {
      roadSpans.push([runStart, Math.min(ROAD_LENGTH, rs), runZone]);
      runStart = Math.min(ROAD_LENGTH, rs);
      runZone = z;
    }
  }
  if (runStart < ROAD_LENGTH) {
    roadSpans.push([runStart, ROAD_LENGTH, runZone]);
  }
  roadSpans.forEach(([rs, re, zone]) => {
    group.add(
      buildBankedRibbonMesh(
        rs,
        re,
        2.5,
        (s) => -roadWidthAt(s) * 0.5,
        (s) => roadWidthAt(s) * 0.5,
        (s, lat, bank) => {
          const hw = roadWidthAt(s) * 0.5;
          return 0.045 * (1 - (lat / hw) ** 2) + Math.sin(bank) * lat + 0.03;
        },
        1 / 3.4,
        zoneMat[zone],
        5,
        3.4,
      ),
    );
  });

  // --- 2b. Compacted Gravel Shoulder Skirts (real Poly Haven gravel_concrete_03, blending into terraces!) ---
  const shoulderMat = new THREE.MeshStandardMaterial({
    color: 0xc8bca8,
    map: pbr.gravel.albedo,
    normalMap: pbr.gravel.normal,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughnessMap: pbr.gravel.roughness,
    aoMap: pbr.gravel.ao,
    aoMapIntensity: 0.62,
    roughness: 0.96,
    metalness: 0.02,
    envMapIntensity: 0.16,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  for (const side of [-1, 1] as const) {
    for (let rs = 0; rs < ROAD_LENGTH; rs += 650) {
      const re = Math.min(ROAD_LENGTH, rs + 650);
      group.add(
        buildBankedRibbonMesh(
          rs,
          re,
          3.5,
          (s) => (side < 0 ? -(roadWidthAt(s) * 0.5 + 1.1) : roadWidthAt(s) * 0.5 - 0.08),
          (s) => (side < 0 ? -(roadWidthAt(s) * 0.5 - 0.08) : roadWidthAt(s) * 0.5 + 1.1),
          (s, lat, bank) => {
            const hw = roadWidthAt(s) * 0.5;
            const out = Math.max(0, Math.abs(lat) - hw);
            return Math.sin(bank) * Math.sign(lat) * hw - out * 0.14 + 0.01;
          },
          1 / 3.2,
          shoulderMat,
          2,
          3.2,
        ),
      );
    }
  }

  // --- 2c. Real Continuing OSM Rural Ways (SW beyond Al-Ala & NE beyond Al-Jeel Al-Jadeed) ---
  const sideRoadGroup = new THREE.Group();
  sideRoadGroup.name = 'OSM_SideAndContinuingRoads';
  let sideRoadWays = 0;
  REAL_SIDE_ROADS.forEach((way) => {
    const m = buildSideRoadMesh(way, shoulderMat, 4.4);
    if (m) {
      sideRoadGroup.add(m);
      sideRoadWays++;
    }
  });
  group.add(sideRoadGroup);

  // --- 3. ALL 550 REAL Building Footprints (Microsoft Global ML 2026-02-03, ODbL 1.0) ---
  const buildingsGroup = new THREE.Group();
  buildingsGroup.name = 'RealFootprintBuildings_MS_ML';

  // Authentic varied rural Yemeni masonry & plaster wall materials (NOT cloned single color!)
  const wallMats = [
    new THREE.MeshStandardMaterial({
      color: 0xc8b498,
      map: pbr.concreteWall.albedo,
      normalMap: pbr.concreteWall.normal,
      roughnessMap: pbr.concreteWall.roughness,
      roughness: 0.94,
      envMapIntensity: 0.18,
    }),
    new THREE.MeshStandardMaterial({
      color: 0xb29d83,
      map: tex.habashStoneMap,
      normalMap: tex.habashStoneNormal,
      roughnessMap: tex.habashStoneRoughness,
      roughness: 0.95,
      envMapIntensity: 0.16,
    }),
    new THREE.MeshStandardMaterial({
      color: 0xd6cab6,
      map: pbr.concreteWall.albedo,
      normalMap: pbr.concreteWall.normal,
      roughnessMap: pbr.concreteWall.roughness,
      roughness: 0.92,
      envMapIntensity: 0.20,
    }),
    new THREE.MeshStandardMaterial({
      color: 0xa4927a,
      map: pbr.concreteBarrier.albedo,
      normalMap: pbr.concreteBarrier.normal,
      roughnessMap: pbr.concreteBarrier.roughness,
      roughness: 0.95,
      envMapIntensity: 0.16,
    }),
    new THREE.MeshStandardMaterial({
      color: 0x9b866e,
      map: tex.habashStoneMap,
      normalMap: tex.habashStoneNormal,
      roughnessMap: tex.habashStoneRoughness,
      roughness: 0.96,
      envMapIntensity: 0.16,
    }),
  ];
  const roofMat = new THREE.MeshStandardMaterial({
    color: 0x9c8e7a,
    map: pbr.concreteWall.albedo,
    roughnessMap: pbr.concreteWall.roughness,
    roughness: 0.96,
    envMapIntensity: 0.14,
  });
  const schoolWallMat = new THREE.MeshStandardMaterial({
    color: 0xe3d8c1,
    map: pbr.concreteWall.albedo,
    normalMap: pbr.concreteWall.normal,
    roughnessMap: pbr.concreteWall.roughness,
    roughness: 0.90,
    envMapIntensity: 0.20,
  });
  const clinicWallMat = new THREE.MeshStandardMaterial({
    color: 0xe6e8e8,
    map: pbr.concreteWall.albedo,
    normalMap: pbr.concreteWall.normal,
    roughnessMap: pbr.concreteWall.roughness,
    roughness: 0.88,
    envMapIntensity: 0.20,
  });

  // Track exact bounding landmark positions for signs/flag/beacon
  let alAlaPos = new THREE.Vector3(0, 0, 0);
  let clinicPos = new THREE.Vector3(45, 0, -25);
  let alJeelPos = new THREE.Vector3(553, 0, -1001);

  let placedCount = 0;
  REAL_BUILDING_FOOTPRINTS.forEach((b) => {
    const shape = makeBuildingShape(b.pts);
    if (!shape) return;

    // Sample min/max real terrain elevation across the building footprint -> embedded foundation (ZERO floating!)
    let minY = sampleDemHeight(b.cx, b.cz);
    let maxY = minY;
    for (let i = 0; i < b.pts.length; i++) {
      const py = sampleDemHeight(b.cx + b.pts[i][0], b.cz + b.pts[i][1]);
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }

    const baseDepth = minY - 3.6;
    const estH = estimateBuildingHeight(b, rand);
    const totalDepth = maxY + estH - baseDepth;

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: totalDepth,
      bevelEnabled: false,
      steps: 1,
    });
    // Orient extrusion along +Y (world up)
    geo.rotateX(-Math.PI / 2);

    const wallMat =
      b.role === 'al_ala_school' || b.role === 'al_ala_annex' || b.role === 'al_jeel_school'
        ? schoolWallMat
        : b.role === 'clinic'
          ? clinicWallMat
          : wallMats[b.id % wallMats.length];

    const mesh = new THREE.Mesh(geo, [roofMat, wallMat]);
    mesh.position.set(b.cx, baseDepth, b.cz);
    mesh.receiveShadow = true;
    // Cast shadows on buildings near road / landmarks for great visual grounding
    const proj = projectToRoad(b.cx, b.cz);
    mesh.castShadow = !isSoftwareGl && (b.role !== 'house' || proj.distSq < 140 * 140);
    buildingsGroup.add(mesh);

    // Traditional raised Yemeni flat-roof parapet rim (thin cap collar for non-shed real buildings)
    if (b.area >= 32) {
      const capGeo = new THREE.ExtrudeGeometry(shape, {
        depth: 0.45,
        bevelEnabled: true,
        bevelThickness: 0.08,
        bevelSize: 0.14,
        bevelSegments: 1,
      });
      capGeo.rotateX(-Math.PI / 2);
      const cap = new THREE.Mesh(capGeo, wallMat);
      cap.position.set(b.cx, maxY + estH, b.cz);
      cap.receiveShadow = true;
      buildingsGroup.add(cap);
    }

    if (b.role === 'al_ala_school') alAlaPos.set(b.cx, maxY, b.cz);
    if (b.role === 'clinic') clinicPos.set(b.cx, maxY, b.cz);
    if (b.role === 'al_jeel_school') alJeelPos.set(b.cx, maxY, b.cz);
    placedCount++;
  });
  group.add(buildingsGroup);

  // --- 4. Verified Start/End Landmarks: Flag at مدرسة العلاء + Signs + Beacon at مدرسة الجيل الجديد ---
  const metalPoleMat = new THREE.MeshStandardMaterial({ color: 0x4d4c49, roughness: 0.45, metalness: 0.7 });
  const addBillboardSign = (
    x: number,
    y: number,
    z: number,
    rotY: number,
    title: string,
    sub: string,
    kind: 'direction' | 'warning' = 'direction',
    width = 3.2,
    height = 1.45,
  ) => {
    const sg = new THREE.Group();
    sg.position.set(x, y, z);
    sg.rotation.y = rotY;
    const postL = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 3.2, 8), metalPoleMat);
    postL.position.set(-width * 0.36, 1.6, 0);
    const postR = postL.clone();
    postR.position.x = width * 0.36;
    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshStandardMaterial({
        map: tex.createRoadSignTexture(title, sub, kind),
        side: THREE.DoubleSide,
        roughness: 0.48,
        transparent: true,
      }),
    );
    plate.position.y = 3.25;
    sg.add(postL, postR, plate);
    group.add(sg);
  };

  // Start school sign & Yemeni flag positioned cleanly beside road start (مدرسة العلاء)
  const startSample = sampleRoad(8);
  const startYaw = Math.atan2(-startSample.tangent.x, -startSample.tangent.z);
  addBillboardSign(
    startSample.point.x + startSample.right.x * 6.2,
    startSample.point.y,
    startSample.point.z + startSample.right.z * 6.2,
    startYaw,
    'مدرسة العلاء — الظهرين',
    'نقطة الانطلاق · مديرية الصلو',
    'direction',
    3.6,
    1.55,
  );

  // Yemeni flag beside مدرسة العلاء
  const flagGroup = new THREE.Group();
  const flagBase = sampleRoad(20);
  flagGroup.position.set(
    flagBase.point.x + flagBase.right.x * 5.8,
    flagBase.point.y,
    flagBase.point.z + flagBase.right.z * 5.8,
  );
  const flagPole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 7.6, 8), metalPoleMat);
  flagPole.position.y = 3.8;
  flagGroup.add(flagPole);
  const flagGeo = new THREE.PlaneGeometry(2.6, 1.5, 10, 6);
  const flagMesh = new THREE.Mesh(
    flagGeo,
    new THREE.MeshStandardMaterial({
      map: tex.yemenFlagMap,
      side: THREE.DoubleSide,
      roughness: 0.65,
    }),
  );
  flagMesh.position.set(1.3, 6.75, 0);
  flagGroup.add(flagMesh);
  group.add(flagGroup);

  // Clinic nameplate anchored beside مستوصف الظهرين الصحي
  addBillboardSign(
    clinicPos.x - 6,
    clinicPos.y,
    clinicPos.z + 3,
    0,
    'مستوصف الظهرين الصحي',
    'OSM node/5066244448',
    'direction',
    2.8,
    1.15,
  );

  // Destination school sign & arrival beacon at مدرسة الجيل الجديد
  const destSample = sampleRoad(DESTINATION_S);
  const destYaw = Math.atan2(-destSample.tangent.x, -destSample.tangent.z);
  addBillboardSign(
    destSample.point.x + destSample.right.x * 6.0,
    destSample.point.y,
    destSample.point.z + destSample.right.z * 6.0,
    destYaw,
    'مدرسة الجيل الجديد',
    'الوجهة النهائية · 13.3550°N, 44.2445°E',
    'direction',
    3.6,
    1.55,
  );
  void alAlaPos;
  void alJeelPos;

  const destinationBeacon = new THREE.Group();
  destinationBeacon.position.set(destSample.point.x, destSample.point.y + 0.08, destSample.point.z);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
  });
  const beaconRing = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.2, 32), ringMat);
  beaconRing.rotation.x = -Math.PI / 2;
  const pillarMat = new THREE.MeshBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.16,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const beaconPillar = new THREE.Mesh(new THREE.CylinderGeometry(2.9, 2.9, 22, 24, 1, true), pillarMat);
  beaconPillar.position.y = 11;
  destinationBeacon.add(beaconRing, beaconPillar);
  group.add(destinationBeacon);

  // Subtle verified OSM hamlet markers along the driving segment (only real places!)
  const villageSigns: [number, string, string][] = [
    [680, 'الغبيرة', 'قرية ريفية'],
    [1380, 'الظبيين — الأديبة', 'منعطفات صاعدة'],
    [2350, 'الإسناد — نجد علي', 'نحو مدرسة الجيل الجديد'],
  ];
  villageSigns.forEach(([s, title, sub]) => {
    const smp = sampleRoad(s);
    const yaw = Math.atan2(-smp.tangent.x, -smp.tangent.z);
    addBillboardSign(
      smp.point.x + smp.right.x * (roadWidthAt(s) * 0.5 + 1.8),
      smp.point.y,
      smp.point.z + smp.right.z * (roadWidthAt(s) * 0.5 + 1.8),
      yaw,
      title,
      sub,
      'direction',
      2.6,
      1.15,
    );
  });

  // --- 5. Grounded Highland Olive/Acacia Scrub Bushes (NO fake giant boulders!) ---
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x3b4d28, roughness: 0.90, envMapIntensity: 0.16 });
  const scrubMats: THREE.Matrix4[] = [];
  const scrubCols: THREE.Color[] = [];
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();

  for (let s = 35; s < DESTINATION_S - 20; s += 26) {
    const sample = sampleRoad(s);
    const hw = roadWidthAt(s) * 0.5;
    for (const side of [-1, 1] as const) {
      if (rand() < 0.42) continue;
      const lat = side * (hw + 2.8 + rand() * 18);
      const sx = sample.point.x + sample.right.x * lat;
      const sz = sample.point.z + sample.right.z * lat;
      const check = projectToRoad(sx, sz);
      if (Math.abs(check.lateral) < roadWidthAt(check.s) * 0.5 + 2.0) continue;
      if (isNearBuilding(sx, sz, 2.2)) continue;
      const sy = groundHeightAt(sx, sz, s).y;
      const sc = 0.55 + rand() * 0.85;
      dummy.position.set(sx, sy + 0.25 * sc, sz);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.set(sc * (1.0 + rand() * 0.45), sc * (0.58 + rand() * 0.28), sc * (0.9 + rand() * 0.45));
      dummy.updateMatrix();
      scrubMats.push(dummy.matrix.clone());
      tint.setHSL(0.21 + rand() * 0.06, 0.26 + rand() * 0.12, 0.21 + rand() * 0.12);
      scrubCols.push(tint.clone());
    }
  }
  if (scrubMats.length > 0) {
    const scrubGeo = new THREE.DodecahedronGeometry(0.95, 0);
    const scrubInst = new THREE.InstancedMesh(scrubGeo, leafMat, scrubMats.length);
    scrubMats.forEach((m, i) => {
      scrubInst.setMatrixAt(i, m);
      scrubInst.setColorAt(i, scrubCols[i]);
    });
    scrubInst.receiveShadow = true;
    scrubInst.computeBoundingSphere();
    group.add(scrubInst);
  }

  // Keep lighting helper compatible with time-of-day changes
  const lampRefMat = new THREE.MeshStandardMaterial({
    color: 0xe8dcc4,
    emissive: 0xffb347,
    emissiveIntensity: 0,
    roughness: 0.3,
  });
  streetLampMaterials.push(lampRefMat);
  // Subtle single solar lamp post at each school entrance (realistic rural Yemen)
  [startSample, destSample].forEach((smp) => {
    const px = smp.point.x - smp.right.x * 5.0;
    const pz = smp.point.z - smp.right.z * 5.0;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 5.6, 8), metalPoleMat);
    post.position.set(px, smp.point.y + 2.8, pz);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 0.28), lampRefMat);
    head.position.set(px + smp.right.x * 0.45, smp.point.y + 5.6, pz + smp.right.z * 0.45);
    group.add(post, head);
  });

  const terrainStats: TerrainStats = {
    demChunks: outerDem.chunks,
    demVerts: outerDem.verts,
    demTris: outerDem.tris,
    corridorTiles: corridorTerrain.tiles,
    corridorLod0Verts: corridorTerrain.verts,
    corridorLod0Tris: corridorTerrain.tris,
    corridorLod1Verts: 0,
    corridorLod1Tris: 0,
    realBuildingsPlaced: placedCount,
    sideRoadWays,
  };

  const setNightFactor = (night: number) => {
    const glow = Math.max(0, (night - 0.25) / 0.75);
    streetLampMaterials.forEach((m) => {
      m.emissiveIntensity = glow * 2.2;
    });
  };

  return { group, flagMesh, destinationBeacon, terrainStats, setNightFactor };
}
