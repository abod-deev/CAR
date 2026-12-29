import * as THREE from 'three';

export interface PbrTextureSet {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  roughness: THREE.Texture;
  ao: THREE.Texture;
}

export interface PbrAssetLibrary {
  asphaltDark: PbrTextureSet;
  asphaltWorn: PbrTextureSet;
  asphaltPatched: PbrTextureSet;
  rockMountain: PbrTextureSet;
  rockCliff: PbrTextureSet;
  gravel: PbrTextureSet;
  soil: PbrTextureSet;
  concreteWall: PbrTextureSet;
  concreteBarrier: PbrTextureSet;
  satelliteOrthoMap: THREE.Texture;
  roadMarkingsMap: THREE.CanvasTexture;
  roadMarkingsEdgeOnlyMap: THREE.CanvasTexture;
  dispose: () => void;
}

/** Creates a tiny valid placeholder texture so frame 0 renders immediately with zero WebGL warnings or white flash. */
function makeSolidCanvas(hex: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = 2;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, 2, 2);
  }
  return c;
}

function createRoadMarkingsTexture(includeCenterDash: boolean): THREE.CanvasTexture {
  const W = 512;
  const H = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);

  // Subtle deterministic wear specks so markings feel sun-baked & driven on rather than neon vector paint
  let seed = includeCenterDash ? 44123 : 77819;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // White edge lines (left & right shoulders)
  const edgeW = 14;
  const edgeInset = 24;
  ctx.fillStyle = 'rgba(218, 214, 204, 0.86)';
  ctx.fillRect(edgeInset, 0, edgeW, H);
  ctx.fillRect(W - edgeInset - edgeW, 0, edgeW, H);

  // Ochre-yellow weathered dashed centerline
  if (includeCenterDash) {
    const dashW = 16;
    const dashX = (W - dashW) * 0.5;
    ctx.fillStyle = 'rgba(216, 174, 72, 0.88)';
    // Two dashed cycles per tile (tile represents ~12m of road)
    ctx.fillRect(dashX, 88, dashW, 310);
    ctx.fillRect(dashX, 600, dashW, 310);
  }

  // Subtle dust/tire wear erasing tiny flecks of paint
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 650; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const rx = 1 + rand() * 3.5;
    const ry = 2 + rand() * 9;
    ctx.fillStyle = `rgba(0,0,0,${0.08 + rand() * 0.28})`;
    ctx.fillRect(x, y, rx, ry);
  }
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Loads all 9 local CC0 Poly Haven PBR texture sets from `/assets/materials/*`.
 * Uses zero external URLs at runtime; swaps smoothly from realistic fallback pixels once local JPGs decode.
 */
export function loadLocalPbrAssets(renderer: THREE.WebGLRenderer): PbrAssetLibrary {
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const imageLoader = new THREE.ImageLoader();
  const allTextures: THREE.Texture[] = [];
  let disposed = false;

  const loadTex = (
    url: string,
    isColor: boolean,
    fallbackHex: string,
    repeatX = 1,
    repeatY = 1,
  ): THREE.Texture => {
    const tex: THREE.Texture<HTMLCanvasElement | HTMLImageElement> = new THREE.Texture<
      HTMLCanvasElement | HTMLImageElement
    >(makeSolidCanvas(fallbackHex));
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = maxAniso;
    tex.channel = 0;
    tex.needsUpdate = true;
    allTextures.push(tex);

    imageLoader.load(
      url,
      (img) => {
        if (disposed) return;
        tex.image = img;
        tex.needsUpdate = true;
      },
      undefined,
      () => {
        // Keep realistic neutral fallback canvas if running in an unusual subpath
      },
    );
    return tex;
  };

  const loadSet = (
    baseDir: string,
    fallbackAlbedoHex: string,
    fallbackRoughHex = '#e6e6e6',
  ): PbrTextureSet => ({
    albedo: loadTex(`${baseDir}/albedo.jpg`, true, fallbackAlbedoHex),
    normal: loadTex(`${baseDir}/normal.jpg`, false, '#8080ff'),
    roughness: loadTex(`${baseDir}/roughness.jpg`, false, fallbackRoughHex),
    ao: loadTex(`${baseDir}/ao.jpg`, false, '#ffffff'),
  });

  const asphaltDark = loadSet('/assets/materials/asphalt/dark', '#141414', '#eaeaea');
  const asphaltWorn = loadSet('/assets/materials/asphalt/worn', '#191919', '#f0f0f0');
  const asphaltPatched = loadSet('/assets/materials/asphalt/patched', '#171717', '#efefef');
  const rockMountain = loadSet('/assets/materials/rocks/mountain', '#5f564a', '#f2f2f2');
  const rockCliff = loadSet('/assets/materials/rocks/cliff', '#5a5045', '#f5f5f5');
  const gravel = loadSet('/assets/materials/ground/gravel', '#4f463b', '#f5f5f5');
  const soil = loadSet('/assets/materials/ground/soil', '#665845', '#f4f4f4');
  const concreteWall = loadSet('/assets/materials/concrete/wall', '#6e6a62', '#ededed');
  const concreteBarrier = loadSet('/assets/materials/concrete/barrier', '#68645c', '#ececec');

  const satelliteOrthoMap = loadTex(
    '/assets/reference/satellite_dhahrain_segment.jpg',
    true,
    '#4f4d3b',
    1,
    1,
  );
  satelliteOrthoMap.wrapS = THREE.ClampToEdgeWrapping;
  satelliteOrthoMap.wrapT = THREE.ClampToEdgeWrapping;

  const roadMarkingsMap = createRoadMarkingsTexture(true);
  roadMarkingsMap.anisotropy = maxAniso;
  const roadMarkingsEdgeOnlyMap = createRoadMarkingsTexture(false);
  roadMarkingsEdgeOnlyMap.anisotropy = maxAniso;
  allTextures.push(roadMarkingsMap, roadMarkingsEdgeOnlyMap);

  return {
    asphaltDark,
    asphaltWorn,
    asphaltPatched,
    rockMountain,
    rockCliff,
    gravel,
    soil,
    concreteWall,
    concreteBarrier,
    satelliteOrthoMap,
    roadMarkingsMap,
    roadMarkingsEdgeOnlyMap,
    dispose: () => {
      disposed = true;
      allTextures.forEach((t) => t.dispose());
    },
  };
}
