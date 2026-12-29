import * as THREE from 'three';
import { tileableErosionFbm } from './erosion';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  anisotropy: number,
  isColor = true,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = Math.min(8, Math.max(1, anisotropy));
  tex.needsUpdate = true;
  return tex;
}

export interface TextureLibrary {
  asphaltMap: THREE.CanvasTexture;
  asphaltWornMap: THREE.CanvasTexture;
  asphaltBump: THREE.CanvasTexture;
  asphaltNormal: THREE.CanvasTexture;
  asphaltRoughness: THREE.CanvasTexture;
  terrainMap: THREE.CanvasTexture;
  terrainBump: THREE.CanvasTexture;
  terrainNormal: THREE.CanvasTexture;
  terrainRoughness: THREE.CanvasTexture;
  terrainAo: THREE.CanvasTexture;
  rockCliffMap: THREE.CanvasTexture;
  rockCliffBump: THREE.CanvasTexture;
  rockCliffNormal: THREE.CanvasTexture;
  rockCliffRoughness: THREE.CanvasTexture;
  rockCliffAo: THREE.CanvasTexture;
  concreteWallMap: THREE.CanvasTexture;
  concreteWallNormal: THREE.CanvasTexture;
  concreteWallRoughness: THREE.CanvasTexture;
  sidewalkMap: THREE.CanvasTexture;
  sidewalkNormal: THREE.CanvasTexture;
  sidewalkRoughness: THREE.CanvasTexture;
  curbMap: THREE.CanvasTexture;
  speedBumpMap: THREE.CanvasTexture;
  tireTreadMap: THREE.CanvasTexture;
  rugMap: THREE.CanvasTexture;
  leatherLuggageMap: THREE.CanvasTexture;
  canvasLuggageMap: THREE.CanvasTexture;
  yemenFlagMap: THREE.CanvasTexture;
  habashStoneMap: THREE.CanvasTexture;
  habashStoneNormal: THREE.CanvasTexture;
  habashStoneRoughness: THREE.CanvasTexture;
  sanaaFacades: THREE.CanvasTexture[];
  shopShutters: THREE.CanvasTexture[];
  contactShadowMap: THREE.CanvasTexture;
  dustMap: THREE.CanvasTexture;
  createSignTexture: (text: string, subText: string, bg: string, fg: string, accent?: string, w?: number, h?: number) => THREE.CanvasTexture;
  createRoadSignTexture: (title: string, sub?: string, kind?: 'warning' | 'stop' | 'direction' | 'speed') => THREE.CanvasTexture;
  createPlateTexture: (code: string) => THREE.CanvasTexture;
  dispose: () => void;
}

/** Converts a seamless tileable height canvas into linear PBR normal, roughness, and AO canvases. */
function derivePbrFromHeight(
  heightCanvas: HTMLCanvasElement,
  normalStrength: number,
  roughMin: number,
  roughMax: number,
  aoContrast = 0.55,
): { normal: HTMLCanvasElement; roughness: HTMLCanvasElement; ao: HTMLCanvasElement } {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const src = heightCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;

  const [nC, nCtx] = makeCanvas(w, h);
  const [rC, rCtx] = makeCanvas(w, h);
  const [aC, aCtx] = makeCanvas(w, h);
  const nImg = nCtx.createImageData(w, h);
  const rImg = rCtx.createImageData(w, h);
  const aImg = aCtx.createImageData(w, h);

  const sample = (x: number, y: number) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const hC = sample(x, y);
      const hL = sample(x - 1, y);
      const hR = sample(x + 1, y);
      const hU = sample(x, y - 1);
      const hD = sample(x, y + 1);

      let nx = (hL - hR) * normalStrength;
      let ny = (hU - hD) * normalStrength;
      const nz = 1.0;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv;
      ny *= inv;

      const idx = (y * w + x) * 4;
      nImg.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      // Recesses / fissures are rougher (dusty) & more occluded; ridges catch subtle mineral sheen
      const rVal = roughMax - hC * (roughMax - roughMin);
      const rb = Math.round(Math.max(0, Math.min(1, rVal)) * 255);
      rImg.data[idx] = rb;
      rImg.data[idx + 1] = rb;
      rImg.data[idx + 2] = rb;
      rImg.data[idx + 3] = 255;

      const avgNeigh = (hL + hR + hU + hD) * 0.25;
      const cavity = Math.max(0, avgNeigh - hC) * 2.8;
      const aoVal = Math.max(0.32, Math.min(1.0, 1.0 - cavity * aoContrast - (1 - hC) * 0.22));
      const ab = Math.round(aoVal * 255);
      aImg.data[idx] = ab;
      aImg.data[idx + 1] = ab;
      aImg.data[idx + 2] = ab;
      aImg.data[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  aCtx.putImageData(aImg, 0, 0);
  return { normal: nC, roughness: rC, ao: aC };
}

function createSanaaFacade(variant: number, anisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  const palettes = [
    { wall: '#b8764b', base: '#3d3935', brick: '#a4643c', trim: '#f2ece1', shutter: '#554132' },
    { wall: '#c78c5d', base: '#4a433c', brick: '#b2774b', trim: '#f4efe6', shutter: '#2f524a' },
    { wall: '#9f6a46', base: '#33302c', brick: '#8d5938', trim: '#ede6d8', shutter: '#3b4a5e' },
    { wall: '#cfb089', base: '#514940', brick: '#ba9a72', trim: '#f8f4ec', shutter: '#614231' },
  ];
  const p = palettes[variant % palettes.length];

  // Warm Sana'a baked brick wall
  ctx.fillStyle = p.wall;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle horizontal brick courses
  for (let y = 0; y < 370; y += 12) {
    ctx.fillStyle = y % 24 === 0 ? 'rgba(0,0,0,0.06)' : 'rgba(255,245,220,0.04)';
    ctx.fillRect(0, y, 512, 2);
    for (let x = (y % 24 === 0 ? 0 : 18); x < 512; x += 36) {
      ctx.fillStyle = Math.random() > 0.5 ? p.brick : 'rgba(70,40,20,0.1)';
      ctx.fillRect(x, y, 33, 9);
    }
  }

  // Dark basalt (Habash) stone ground floor base
  ctx.fillStyle = p.base;
  ctx.fillRect(0, 368, 512, 144);
  for (let y = 368; y < 512; y += 22) {
    for (let x = (y % 44 === 0 ? 0 : 22); x < 512; x += 48) {
      const shade = 48 + Math.floor(Math.random() * 24);
      ctx.fillStyle = `rgb(${shade + 5},${shade + 2},${shade - 2})`;
      ctx.fillRect(x + 1, y + 1, 44, 19);
    }
  }

  // Traditional white gypsum (Guss) decorative horizontal friezes
  const drawFrieze = (fy: number, thick = 14) => {
    ctx.fillStyle = p.trim;
    ctx.fillRect(0, fy, 512, thick);
    ctx.fillStyle = p.wall;
    for (let x = 0; x < 512; x += 24) {
      ctx.beginPath();
      ctx.moveTo(x + 4, fy + thick);
      ctx.lineTo(x + 12, fy + 3);
      ctx.lineTo(x + 20, fy + thick);
      ctx.fill();
    }
  };
  drawFrieze(14, 18);
  drawFrieze(134, 14);
  drawFrieze(254, 14);
  drawFrieze(360, 12);

  // Characteristic Yemeni arched windows with colorful Qamariya fanlights
  const drawWindow = (wx: number, wy: number, w: number, h: number) => {
    // White gypsum outer frame
    ctx.fillStyle = p.trim;
    ctx.fillRect(wx - 7, wy - 4, w + 14, h + 10);
    ctx.beginPath();
    ctx.arc(wx + w / 2, wy, w / 2 + 8, Math.PI, 0);
    ctx.fill();

    // Qamariya stained glass arch
    ctx.fillStyle = '#201815';
    ctx.beginPath();
    ctx.arc(wx + w / 2, wy, w / 2, Math.PI, 0);
    ctx.fill();
    const qColors = ['#d94f30', '#eab308', '#15803d', '#2563eb'];
    for (let i = 0; i < 6; i++) {
      const a0 = Math.PI + (i / 6) * Math.PI;
      const a1 = Math.PI + ((i + 1) / 6) * Math.PI;
      ctx.fillStyle = qColors[(i + variant) % qColors.length];
      ctx.beginPath();
      ctx.moveTo(wx + w / 2, wy);
      ctx.arc(wx + w / 2, wy, w / 2 - 4, a0 + 0.05, a1 - 0.05);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = p.trim;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(wx + w / 2, wy, w / 2 - 3, Math.PI, 0);
    ctx.stroke();

    // Lower dark wooden window with lattice panes
    ctx.fillStyle = '#1b1d22';
    ctx.fillRect(wx, wy + 2, w, h - 2);
    ctx.strokeStyle = p.shutter;
    ctx.lineWidth = 3;
    ctx.strokeRect(wx, wy + 2, w, h - 2);
    ctx.beginPath();
    ctx.moveTo(wx + w / 2, wy + 2);
    ctx.lineTo(wx + w / 2, wy + h);
    ctx.moveTo(wx, wy + h * 0.5);
    ctx.lineTo(wx + w, wy + h * 0.5);
    ctx.stroke();
    // Slight dusty window reflection
    const refl = ctx.createLinearGradient(wx, wy, wx + w, wy + h);
    refl.addColorStop(0, 'rgba(180,210,235,0.22)');
    refl.addColorStop(0.5, 'rgba(255,255,255,0.03)');
    refl.addColorStop(1, 'rgba(255,230,190,0.08)');
    ctx.fillStyle = refl;
    ctx.fillRect(wx + 2, wy + 4, w - 4, h - 6);

    // Traditional white stucco sill
    ctx.fillStyle = p.trim;
    ctx.fillRect(wx - 10, wy + h + 2, w + 20, 7);
  };

  const rows = [74, 194, 306];
  rows.forEach((ry, ri) => {
    const count = ri === 0 ? 4 : 3;
    const spacing = 512 / count;
    for (let i = 0; i < count; i++) {
      const cx = spacing * i + spacing * 0.5;
      drawWindow(cx - 22, ry, 44, ri === 0 ? 44 : 38);
    }
  });

  // Ground subtle dust grime
  const grime = ctx.createLinearGradient(0, 420, 0, 512);
  grime.addColorStop(0, 'rgba(155,120,82,0)');
  grime.addColorStop(1, 'rgba(155,120,82,0.42)');
  ctx.fillStyle = grime;
  ctx.fillRect(0, 420, 512, 92);

  return finalizeTexture(c, anisotropy, true, 1, 1);
}

function createShopShutter(color: string, anisotropy: number): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 12) {
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(0, y, 256, 3);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(0, y + 6, 256, 4);
  }
  // Dust near bottom of rolling shutter
  const dust = ctx.createLinearGradient(0, 140, 0, 256);
  dust.addColorStop(0, 'rgba(170,136,96,0)');
  dust.addColorStop(1, 'rgba(170,136,96,0.45)');
  ctx.fillStyle = dust;
  ctx.fillRect(0, 140, 256, 116);
  // Lock handle plate
  ctx.fillStyle = '#222';
  ctx.fillRect(114, 212, 28, 12);
  return finalizeTexture(c, anisotropy, true, 1, 1);
}

export function createTextureLibrary(renderer: THREE.WebGLRenderer): TextureLibrary {
  const anisotropy = renderer.capabilities.getMaxAnisotropy();
  const created: THREE.Texture[] = [];

  const track = <T extends THREE.Texture>(t: T): T => {
    created.push(t);
    return t;
  };

  // 1. Realistic Deep Black Yemeni Highway & Mountain Basalt Asphalt + Bump
  const [asphC, asphCtx] = makeCanvas(512, 512);
  const [asphBumpC, asphBumpCtx] = makeCanvas(512, 512);
  asphCtx.fillStyle = '#090a0c';
  asphCtx.fillRect(0, 0, 512, 512);
  asphBumpCtx.fillStyle = '#808080';
  asphBumpCtx.fillRect(0, 0, 512, 512);

  // Dense crushed black basalt micro-aggregate (real simulator tarmac grain)
  for (let i = 0; i < 36000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const spark = Math.random() > 0.94 ? 10 : 0;
    const v = 5 + Math.floor(Math.random() * 14) + spark;
    asphCtx.fillStyle = `rgb(${v},${v},${v + 1})`;
    asphCtx.fillRect(x, y, 2, 2);
    const bv = 72 + Math.floor(Math.random() * 112);
    asphBumpCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    asphBumpCtx.fillRect(x, y, 2, 2);
  }

  // Subtle longitudinal bitumen compaction streaks
  for (let i = 0; i < 42; i++) {
    const sx = Math.random() * 512;
    const sw = 2 + Math.random() * 8;
    asphCtx.fillStyle = i % 2 === 0 ? 'rgba(3,4,5,0.22)' : 'rgba(20,21,24,0.12)';
    asphCtx.fillRect(sx, 0, sw, 512);
  }

  // Authentic dark bitumen seal patches
  const patches = [
    [90, 120, 68, 52],
    [340, 290, 82, 46],
    [160, 410, 54, 42],
  ];
  patches.forEach(([x, y, w, h]) => {
    asphCtx.fillStyle = 'rgba(4,5,6,0.72)';
    asphCtx.fillRect(x, y, w, h);
    asphCtx.strokeStyle = 'rgba(2,2,3,0.9)';
    asphCtx.lineWidth = 2;
    asphCtx.strokeRect(x, y, w, h);
  });

  // Fine tar-sealed longitudinal/diagonal cracks
  asphCtx.strokeStyle = 'rgba(2,3,4,0.88)';
  asphBumpCtx.strokeStyle = '#242424';
  for (let i = 0; i < 6; i++) {
    let cx = 56 + Math.random() * 400;
    let cy = Math.random() * 512;
    asphCtx.lineWidth = 1.6;
    asphCtx.beginPath();
    asphBumpCtx.beginPath();
    asphCtx.moveTo(cx, cy);
    asphBumpCtx.moveTo(cx, cy);
    for (let s = 0; s < 10; s++) {
      cx += (Math.random() - 0.5) * 28;
      cy += 12 + Math.random() * 18;
      asphCtx.lineTo(cx, cy);
      asphBumpCtx.lineTo(cx, cy);
    }
    asphCtx.stroke();
    asphBumpCtx.stroke();
  }

  // Subtle dual wheel-track wear lanes (slightly darker polished rubber)
  const drawTrackBand = (cx: number, width: number) => {
    const grad = asphCtx.createLinearGradient(cx - width / 2, 0, cx + width / 2, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.5, 'rgba(2,3,4,0.48)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    asphCtx.fillStyle = grad;
    asphCtx.fillRect(cx - width / 2, 0, width, 512);
  };
  drawTrackBand(138, 62);
  drawTrackBand(206, 50);
  drawTrackBand(306, 50);
  drawTrackBand(374, 62);

  // Tight dark curb-edge grit strictly in outer 16px so tarmac remains unmistakably jet-black
  const leftDust = asphCtx.createLinearGradient(0, 0, 18, 0);
  leftDust.addColorStop(0, 'rgba(28,25,22,0.72)');
  leftDust.addColorStop(1, 'rgba(12,11,10,0)');
  asphCtx.fillStyle = leftDust;
  asphCtx.fillRect(0, 0, 18, 512);

  const rightDust = asphCtx.createLinearGradient(512, 0, 494, 0);
  rightDust.addColorStop(0, 'rgba(28,25,22,0.72)');
  rightDust.addColorStop(1, 'rgba(12,11,10,0)');
  asphCtx.fillStyle = rightDust;
  asphCtx.fillRect(494, 0, 18, 512);

  // Crisp realistic weathered ochre-yellow dashed centerline
  asphCtx.fillStyle = 'rgba(226,178,52,0.92)';
  for (let y = 24; y < 512; y += 128) {
    asphCtx.fillRect(250, y, 12, 74);
  }
  // Subtle wear speckle over painted dashes
  for (let i = 0; i < 480; i++) {
    asphCtx.fillStyle = 'rgba(10,11,13,0.42)';
    asphCtx.fillRect(250 + Math.random() * 12, Math.random() * 512, 2, 2);
  }
  // Crisp slightly-weathered white edge lines
  asphCtx.fillStyle = 'rgba(220,218,212,0.84)';
  asphCtx.fillRect(30, 0, 7, 512);
  asphCtx.fillRect(475, 0, 7, 512);

  const asphaltMap = track(finalizeTexture(asphC, anisotropy, true, 1, 1));
  const asphaltBump = track(finalizeTexture(asphBumpC, anisotropy, false, 1, 1));

  // 1b. Deep Black Al-Silw Mountain Asphalt (rich jet-black tarmac with subtle tar patches)
  const [wornC, wornCtx] = makeCanvas(512, 512);
  wornCtx.drawImage(asphC, 0, 0);
  const mountainPatches = [
    [66, 48, 124, 78],
    [282, 170, 134, 92],
    [118, 332, 146, 80],
    [338, 405, 94, 72],
  ];
  mountainPatches.forEach(([x, y, w, h], i) => {
    wornCtx.fillStyle = i % 2 === 0 ? 'rgba(4,5,7,0.78)' : 'rgba(16,18,21,0.45)';
    wornCtx.fillRect(x, y, w, h);
    wornCtx.strokeStyle = 'rgba(2,2,3,0.92)';
    wornCtx.lineWidth = 2;
    wornCtx.strokeRect(x, y, w, h);
  });
  for (let i = 0; i < 8000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const s = 6 + Math.floor(Math.random() * 18);
    wornCtx.fillStyle = `rgba(${s},${s},${s + 1},0.36)`;
    wornCtx.fillRect(x, y, 2, 2);
  }
  const asphaltWornMap = track(finalizeTexture(wornC, anisotropy, true, 1, 1));

  // 1c. Real Tangent-Space Normal Map & Matte Roughness Map (NO milky glare!)
  const bumpData = asphBumpCtx.getImageData(0, 0, 512, 512).data;
  const [normC, normCtx] = makeCanvas(512, 512);
  const normImg = normCtx.createImageData(512, 512);
  const [roughC, roughCtx] = makeCanvas(512, 512);
  const roughImg = roughCtx.createImageData(512, 512);
  const strength = 2.6;
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const idx = (y * 512 + x) * 4;
      const xL = (x + 511) & 511;
      const xR = (x + 1) & 511;
      const yU = (y + 511) & 511;
      const yD = (y + 1) & 511;
      const hL = bumpData[(y * 512 + xL) * 4] / 255;
      const hR = bumpData[(y * 512 + xR) * 4] / 255;
      const hU = bumpData[(yU * 512 + x) * 4] / 255;
      const hD = bumpData[(yD * 512 + x) * 4] / 255;
      let nx = (hL - hR) * strength;
      let ny = (hU - hD) * strength;
      const nz = 1.0;
      const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      normImg.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normImg.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normImg.data[idx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      normImg.data[idx + 3] = 255;

      // Grounded matte basalt asphalt: subtle tire-track sheen (0.74), rough matte aggregate (0.88..0.96)
      const edgeDist = Math.abs(x - 256) / 256;
      const inTrack =
        Math.abs(x - 138) < 26 || Math.abs(x - 206) < 22 || Math.abs(x - 306) < 22 || Math.abs(x - 374) < 26;
      const trackSmooth = inTrack ? -0.10 : 0;
      const rVal = Math.max(0.72, Math.min(0.97, 0.86 + edgeDist * 0.08 + trackSmooth + (bumpData[idx] - 128) / 1100));
      const rb = Math.round(rVal * 255);
      roughImg.data[idx] = rb;
      roughImg.data[idx + 1] = rb;
      roughImg.data[idx + 2] = rb;
      roughImg.data[idx + 3] = 255;
    }
  }
  normCtx.putImageData(normImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  const asphaltNormal = track(finalizeTexture(normC, anisotropy, false, 1, 1));
  const asphaltRoughness = track(finalizeTexture(roughC, anisotropy, false, 1, 1));

  // 2. Erosion-Driven Basalt Rock & Scree Terrain PBR Set (Albedo + Normal + Roughness + AO)
  const [terC, terCtx] = makeCanvas(256, 256);
  const [terBumpC, terBumpCtx] = makeCanvas(256, 256);
  const terImg = terCtx.createImageData(256, 256);
  const terBumpImg = terBumpCtx.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    const v = y / 256;
    for (let x = 0; x < 256; x++) {
      const u = x / 256;
      const e = tileableErosionFbm(u, v, 6, 4, 3);
      const strata = 0.5 + 0.5 * Math.sin(v * Math.PI * 14 + e * 3.8);
      const hVal = Math.max(0, Math.min(1, e * 0.72 + strata * 0.28));
      const idx = (y * 256 + x) * 4;
      const shade = Math.round(98 + hVal * 74);
      terImg.data[idx] = shade;
      terImg.data[idx + 1] = Math.round(shade * 0.98);
      terImg.data[idx + 2] = Math.round(shade * 0.94);
      terImg.data[idx + 3] = 255;
      const bv = Math.round(hVal * 255);
      terBumpImg.data[idx] = bv;
      terBumpImg.data[idx + 1] = bv;
      terBumpImg.data[idx + 2] = bv;
      terBumpImg.data[idx + 3] = 255;
    }
  }
  terCtx.putImageData(terImg, 0, 0);
  terBumpCtx.putImageData(terBumpImg, 0, 0);
  // Crisp angular scree pebbles overlay
  for (let i = 0; i < 4200; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const w = 1.5 + Math.random() * 4.5;
    const h = 1.5 + Math.random() * 3.2;
    const tone = Math.random();
    terCtx.fillStyle = tone < 0.36 ? 'rgba(66,60,55,0.40)' : tone < 0.72 ? 'rgba(176,168,154,0.26)' : 'rgba(112,104,92,0.32)';
    terCtx.fillRect(x, y, w, h);
    const bv = tone < 0.36 ? 48 : tone < 0.72 ? 210 : 126;
    terBumpCtx.fillStyle = `rgba(${bv},${bv},${bv},0.48)`;
    terBumpCtx.fillRect(x, y, w, h);
  }
  const terPbr = derivePbrFromHeight(terBumpC, 3.4, 0.78, 0.98, 0.65);
  // repeat (1,1) because terrain meshes already bake world-meter UVs!
  const terrainMap = track(finalizeTexture(terC, anisotropy, true, 1, 1));
  const terrainBump = track(finalizeTexture(terBumpC, anisotropy, false, 1, 1));
  const terrainNormal = track(finalizeTexture(terPbr.normal, anisotropy, false, 1, 1));
  const terrainRoughness = track(finalizeTexture(terPbr.roughness, anisotropy, false, 1, 1));
  const terrainAo = track(finalizeTexture(terPbr.ao, anisotropy, false, 1, 1));

  // 2b. Stratified Dark Volcanic Basalt Cliff Rock PBR Set (Erosion Fractures + Normal + Roughness + AO)
  const [cliffC, cliffCtx] = makeCanvas(256, 256);
  const [cliffBC, cliffBCtx] = makeCanvas(256, 256);
  const cliffImg = cliffCtx.createImageData(256, 256);
  const cliffBImg = cliffBCtx.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    const v = y / 256;
    for (let x = 0; x < 256; x++) {
      const u = x / 256;
      const e = tileableErosionFbm(u, v, 5, 4, 9);
      const band = 0.5 + 0.5 * Math.sin(v * Math.PI * 18 + e * 4.6);
      const crack = Math.pow(Math.max(0, 1 - Math.abs(e * 2 - 1)), 4.0);
      const hVal = Math.max(0, Math.min(1, (e * 0.55 + band * 0.45) * (1 - crack * 0.65)));
      const idx = (y * 256 + x) * 4;
      const base = 42 + hVal * 72;
      cliffImg.data[idx] = Math.round(base * 1.12);
      cliffImg.data[idx + 1] = Math.round(base * 0.98);
      cliffImg.data[idx + 2] = Math.round(base * 0.86);
      cliffImg.data[idx + 3] = 255;
      const bv = Math.round(hVal * 255);
      cliffBImg.data[idx] = bv;
      cliffBImg.data[idx + 1] = bv;
      cliffBImg.data[idx + 2] = bv;
      cliffBImg.data[idx + 3] = 255;
    }
  }
  cliffCtx.putImageData(cliffImg, 0, 0);
  cliffBCtx.putImageData(cliffBImg, 0, 0);
  const cliffPbr = derivePbrFromHeight(cliffBC, 4.2, 0.64, 0.97, 0.78);
  const rockCliffMap = track(finalizeTexture(cliffC, anisotropy, true, 1, 1));
  const rockCliffBump = track(finalizeTexture(cliffBC, anisotropy, false, 1, 1));
  const rockCliffNormal = track(finalizeTexture(cliffPbr.normal, anisotropy, false, 1, 1));
  const rockCliffRoughness = track(finalizeTexture(cliffPbr.roughness, anisotropy, false, 1, 1));
  const rockCliffAo = track(finalizeTexture(cliffPbr.ao, anisotropy, false, 1, 1));

  // 2c. Concrete Retaining Wall PBR Set with Expansion Joints & Weathering Streaks
  const [wallC, wallCtx] = makeCanvas(256, 256);
  const [wallH, wallHCtx] = makeCanvas(256, 256);
  wallCtx.fillStyle = '#8b8478';
  wallCtx.fillRect(0, 0, 256, 256);
  wallHCtx.fillStyle = '#9a9a9a';
  wallHCtx.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 32) {
    wallCtx.fillStyle = 'rgba(42,38,34,0.48)';
    wallCtx.fillRect(x, 0, 2, 256);
    wallHCtx.fillStyle = '#2c2c2c';
    wallHCtx.fillRect(x, 0, 2, 256);
    const drip = wallCtx.createLinearGradient(0, 0, 0, 120 + Math.random() * 100);
    drip.addColorStop(0, 'rgba(54,46,38,0.48)');
    drip.addColorStop(1, 'rgba(54,46,38,0)');
    wallCtx.fillStyle = drip;
    wallCtx.fillRect(x + 6 + Math.random() * 14, 0, 5 + Math.random() * 8, 256);
  }
  for (let i = 0; i < 4200; i++) {
    const wx = Math.random() * 256;
    const wy = Math.random() * 256;
    const v = 105 + Math.floor(Math.random() * 50);
    wallCtx.fillStyle = `rgba(${v},${v - 4},${v - 10},0.28)`;
    wallCtx.fillRect(wx, wy, 2, 2);
    const hv = 108 + Math.floor(Math.random() * 82);
    wallHCtx.fillStyle = `rgba(${hv},${hv},${hv},0.35)`;
    wallHCtx.fillRect(wx, wy, 2, 2);
  }
  const wallPbr = derivePbrFromHeight(wallH, 2.4, 0.72, 0.96, 0.5);
  const concreteWallMap = track(finalizeTexture(wallC, anisotropy, true, 2, 1));
  const concreteWallNormal = track(finalizeTexture(wallPbr.normal, anisotropy, false, 2, 1));
  const concreteWallRoughness = track(finalizeTexture(wallPbr.roughness, anisotropy, false, 2, 1));

  // 3. Stone Sidewalk Paving PBR Set
  const [swC, swCtx] = makeCanvas(256, 256);
  const [swH, swHCtx] = makeCanvas(256, 256);
  swCtx.fillStyle = '#9b8d7a';
  swCtx.fillRect(0, 0, 256, 256);
  swHCtx.fillStyle = '#383838';
  swHCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 32) {
    for (let x = 0; x < 256; x += 32) {
      const shade = 152 + Math.floor(Math.random() * 26);
      swCtx.fillStyle = `rgb(${shade + 8},${shade},${shade - 12})`;
      swCtx.fillRect(x + 2, y + 2, 28, 28);
      const hv = 175 + Math.floor(Math.random() * 48);
      swHCtx.fillStyle = `rgb(${hv},${hv},${hv})`;
      swHCtx.fillRect(x + 2, y + 2, 28, 28);
    }
  }
  const swPbr = derivePbrFromHeight(swH, 2.8, 0.66, 0.95, 0.6);
  const sidewalkMap = track(finalizeTexture(swC, anisotropy, true, 1, 2));
  const sidewalkNormal = track(finalizeTexture(swPbr.normal, anisotropy, false, 1, 2));
  const sidewalkRoughness = track(finalizeTexture(swPbr.roughness, anisotropy, false, 1, 2));

  // 4. Painted Black & White Yemeni Curb
  const [curbC, curbCtx] = makeCanvas(256, 64);
  for (let x = 0; x < 256; x += 64) {
    curbCtx.fillStyle = (x / 64) % 2 === 0 ? '#e5dfd3' : '#2a2724';
    curbCtx.fillRect(x, 0, 64, 64);
    curbCtx.fillStyle = 'rgba(162,128,92,0.28)';
    curbCtx.fillRect(x, 42, 64, 22);
  }
  const curbMap = track(finalizeTexture(curbC, anisotropy, true, 1, 1));

  // 5. Speed Bump Yellow/Black Chevron Stripes
  const [bumpC, bumpCtx] = makeCanvas(256, 128);
  bumpCtx.fillStyle = '#2d2b29';
  bumpCtx.fillRect(0, 0, 256, 128);
  bumpCtx.fillStyle = '#d9a429';
  for (let x = -32; x < 288; x += 48) {
    bumpCtx.beginPath();
    bumpCtx.moveTo(x, 0);
    bumpCtx.lineTo(x + 24, 0);
    bumpCtx.lineTo(x + 56, 128);
    bumpCtx.lineTo(x + 32, 128);
    bumpCtx.closePath();
    bumpCtx.fill();
  }
  const speedBumpMap = track(finalizeTexture(bumpC, anisotropy, true, 2, 1));

  // 6. All-Terrain Tire Tread
  const [trC, trCtx] = makeCanvas(256, 256);
  trCtx.fillStyle = '#222120';
  trCtx.fillRect(0, 0, 256, 256);
  trCtx.fillStyle = '#121211';
  for (let y = 0; y < 256; y += 24) {
    trCtx.fillRect(10, y, 56, 12);
    trCtx.fillRect(82, y + 8, 92, 11);
    trCtx.fillRect(190, y, 56, 12);
  }
  // Dust caught in tire grooves
  trCtx.fillStyle = 'rgba(168,132,94,0.22)';
  for (let y = 12; y < 256; y += 24) {
    trCtx.fillRect(0, y, 256, 5);
  }
  const tireTreadMap = track(finalizeTexture(trC, anisotropy, true, 1, 3));

  // 7. Traditional Yemeni Woven Wool Rug for Roof Rack
  const [rugC, rugCtx] = makeCanvas(256, 256);
  rugCtx.fillStyle = '#7a2520';
  rugCtx.fillRect(0, 0, 256, 256);
  const stripes = [
    [0, 18, '#261b18'],
    [18, 12, '#d8b473'],
    [40, 22, '#224a42'],
    [62, 10, '#f0e2c6'],
    [100, 18, '#c98831'],
    [118, 22, '#261b18'],
    [140, 12, '#f0e2c6'],
    [184, 24, '#224a42'],
    [208, 12, '#d8b473'],
    [238, 18, '#261b18'],
  ] as const;
  stripes.forEach(([y, h, col]) => {
    rugCtx.fillStyle = col;
    rugCtx.fillRect(0, y, 256, h);
  });
  rugCtx.fillStyle = 'rgba(245,235,215,0.22)';
  for (let x = 0; x < 256; x += 24) {
    rugCtx.beginPath();
    rugCtx.moveTo(x + 12, 82);
    rugCtx.lineTo(x + 22, 92);
    rugCtx.lineTo(x + 12, 100);
    rugCtx.lineTo(x + 2, 92);
    rugCtx.fill();
  }
  const rugMap = track(finalizeTexture(rugC, anisotropy, true, 1, 1));

  // 8. Weathered Leather Suitcase
  const [leC, leCtx] = makeCanvas(256, 256);
  leCtx.fillStyle = '#5c3822';
  leCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4000; i++) {
    leCtx.fillStyle = Math.random() > 0.5 ? 'rgba(130,86,52,0.16)' : 'rgba(30,18,10,0.18)';
    leCtx.fillRect(Math.random() * 256, Math.random() * 256, 3, 2);
  }
  leCtx.strokeStyle = '#331f12';
  leCtx.lineWidth = 6;
  leCtx.strokeRect(10, 10, 236, 236);
  leCtx.fillStyle = '#2e1b10';
  leCtx.fillRect(42, 0, 14, 256);
  leCtx.fillRect(200, 0, 14, 256);
  const leatherLuggageMap = track(finalizeTexture(leC, anisotropy, true, 1, 1));

  // 9. Olive Canvas Duffel Bag
  const [cvC, cvCtx] = makeCanvas(256, 256);
  cvCtx.fillStyle = '#556044';
  cvCtx.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 4) {
    cvCtx.fillStyle = 'rgba(0,0,0,0.06)';
    cvCtx.fillRect(x, 0, 1, 256);
  }
  for (let y = 0; y < 256; y += 4) {
    cvCtx.fillStyle = 'rgba(255,255,255,0.04)';
    cvCtx.fillRect(0, y, 256, 1);
  }
  const canvasLuggageMap = track(finalizeTexture(cvC, anisotropy, true, 1, 1));

  // 10. Yemen National Flag (Red, White, Black)
  const [flC, flCtx] = makeCanvas(256, 160);
  flCtx.fillStyle = '#ce1126';
  flCtx.fillRect(0, 0, 256, 54);
  flCtx.fillStyle = '#f8f8f5';
  flCtx.fillRect(0, 54, 256, 52);
  flCtx.fillStyle = '#111111';
  flCtx.fillRect(0, 106, 256, 54);
  const yemenFlagMap = track(finalizeTexture(flC, anisotropy, true, 1, 1));
  yemenFlagMap.wrapS = THREE.ClampToEdgeWrapping;
  yemenFlagMap.wrapT = THREE.ClampToEdgeWrapping;

  // 11. Habash Basalt Stone Wall PBR Set
  const [hbC, hbCtx] = makeCanvas(256, 256);
  const [hbH, hbHCtx] = makeCanvas(256, 256);
  hbCtx.fillStyle = '#48423b';
  hbCtx.fillRect(0, 0, 256, 256);
  hbHCtx.fillStyle = '#2d2d2d';
  hbHCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 32) {
    for (let x = (y % 64 === 0 ? 0 : -24); x < 256; x += 54) {
      const v = 56 + Math.floor(Math.random() * 28);
      hbCtx.fillStyle = `rgb(${v + 4},${v + 1},${v - 2})`;
      hbCtx.fillRect(x + 2, y + 2, 50, 28);
      const hv = 165 + Math.floor(Math.random() * 64);
      hbHCtx.fillStyle = `rgb(${hv},${hv},${hv})`;
      hbHCtx.fillRect(x + 2, y + 2, 50, 28);
    }
  }
  const hbPbr = derivePbrFromHeight(hbH, 3.6, 0.72, 0.96, 0.7);
  const habashStoneMap = track(finalizeTexture(hbC, anisotropy, true, 3, 1));
  const habashStoneNormal = track(finalizeTexture(hbPbr.normal, anisotropy, false, 3, 1));
  const habashStoneRoughness = track(finalizeTexture(hbPbr.roughness, anisotropy, false, 3, 1));

  // 12. Soft Radial Contact Shadow
  const [shC, shCtx] = makeCanvas(256, 256);
  const shGrad = shCtx.createRadialGradient(128, 128, 22, 128, 128, 122);
  shGrad.addColorStop(0, 'rgba(0,0,0,0.62)');
  shGrad.addColorStop(0.55, 'rgba(0,0,0,0.28)');
  shGrad.addColorStop(1, 'rgba(0,0,0,0)');
  shCtx.fillStyle = shGrad;
  shCtx.fillRect(0, 0, 256, 256);
  const contactShadowMap = track(finalizeTexture(shC, anisotropy, true, 1, 1));
  contactShadowMap.wrapS = THREE.ClampToEdgeWrapping;
  contactShadowMap.wrapT = THREE.ClampToEdgeWrapping;

  // 13. Soft Dust Puff Sprite
  const [duC, duCtx] = makeCanvas(128, 128);
  const duGrad = duCtx.createRadialGradient(64, 64, 4, 64, 64, 60);
  duGrad.addColorStop(0, 'rgba(218,188,148,0.68)');
  duGrad.addColorStop(0.5, 'rgba(196,162,120,0.32)');
  duGrad.addColorStop(1, 'rgba(196,162,120,0)');
  duCtx.fillStyle = duGrad;
  duCtx.fillRect(0, 0, 128, 128);
  const dustMap = track(finalizeTexture(duC, anisotropy, true, 1, 1));
  dustMap.wrapS = THREE.ClampToEdgeWrapping;
  dustMap.wrapT = THREE.ClampToEdgeWrapping;

  const sanaaFacades = [0, 1, 2, 3].map((v) => track(createSanaaFacade(v, anisotropy)));
  const shopShutters = ['#4e6573', '#496353', '#6b4d3e', '#5a5a58'].map((col) =>
    track(createShopShutter(col, anisotropy)),
  );

  const createSignTexture = (
    text: string,
    subText: string,
    bg: string,
    fg: string,
    accent = '#e0a23b',
    w = 512,
    h = 160,
  ): THREE.CanvasTexture => {
    const [c, ctx] = makeCanvas(w, h);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, w - 16, h - 16);
    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = fg;
    ctx.font = `bold ${subText ? 46 : 54}px Cairo, Tajawal, sans-serif`;
    ctx.fillText(text, w / 2, subText ? h * 0.42 : h * 0.52);
    if (subText) {
      ctx.fillStyle = accent;
      ctx.font = '600 24px Tajawal, Cairo, sans-serif';
      ctx.fillText(subText, w / 2, h * 0.74);
    }
    const tex = track(finalizeTexture(c, anisotropy, true, 1, 1));
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  };

  const createRoadSignTexture = (
    title: string,
    sub = '',
    kind: 'warning' | 'stop' | 'direction' | 'speed' = 'direction',
  ): THREE.CanvasTexture => {
    const [c, ctx] = makeCanvas(256, 256);
    ctx.clearRect(0, 0, 256, 256);
    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (kind === 'stop') {
      ctx.fillStyle = '#b91c1c';
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4 + Math.PI / 8;
        const px = 128 + Math.cos(a) * 116;
        const py = 128 + Math.sin(a) * 116;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#f8f5ef';
      ctx.lineWidth = 10;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 74px Cairo, sans-serif';
      ctx.fillText(title, 128, 134);
    } else if (kind === 'warning') {
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.moveTo(128, 16);
      ctx.lineTo(240, 224);
      ctx.lineTo(16, 224);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#b91c1c';
      ctx.lineWidth = 16;
      ctx.stroke();
      ctx.fillStyle = '#141210';
      ctx.font = 'bold 42px Cairo, sans-serif';
      ctx.fillText(title, 128, 162);
    } else if (kind === 'speed') {
      ctx.fillStyle = '#f7f4ee';
      ctx.beginPath();
      ctx.arc(128, 128, 112, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#b91c1c';
      ctx.lineWidth = 22;
      ctx.stroke();
      ctx.fillStyle = '#141210';
      ctx.font = 'bold 96px IBM Plex Mono, sans-serif';
      ctx.fillText(title, 128, 136);
    } else {
      ctx.fillStyle = '#0f5c3e';
      ctx.fillRect(8, 48, 240, 160);
      ctx.strokeStyle = '#f5f0e6';
      ctx.lineWidth = 8;
      ctx.strokeRect(16, 56, 224, 144);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 34px Cairo, sans-serif';
      ctx.fillText(title, 128, 112);
      if (sub) {
        ctx.fillStyle = '#facc15';
        ctx.font = '600 26px Tajawal, sans-serif';
        ctx.fillText(sub, 128, 162);
      }
    }

    const tex = track(finalizeTexture(c, anisotropy, true, 1, 1));
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  };

  const createPlateTexture = (code: string): THREE.CanvasTexture => {
    const [c, ctx] = makeCanvas(256, 80);
    ctx.fillStyle = '#f5f2eb';
    ctx.fillRect(0, 0, 256, 80);
    // Yemen classic red left strip
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(0, 0, 56, 80);
    ctx.fillStyle = '#f5f2eb';
    ctx.font = 'bold 20px Cairo, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('اليمن', 28, 30);
    ctx.font = 'bold 16px Tajawal, sans-serif';
    ctx.fillText('تعز', 28, 56);
    ctx.strokeStyle = '#1d1b19';
    ctx.lineWidth = 5;
    ctx.strokeRect(2, 2, 252, 76);
    ctx.fillStyle = '#181614';
    ctx.font = 'bold 42px IBM Plex Mono, monospace';
    ctx.fillText(code, 156, 44);
    const tex = track(finalizeTexture(c, anisotropy, true, 1, 1));
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  };

  return {
    asphaltMap,
    asphaltWornMap,
    asphaltBump,
    asphaltNormal,
    asphaltRoughness,
    terrainMap,
    terrainBump,
    terrainNormal,
    terrainRoughness,
    terrainAo,
    rockCliffMap,
    rockCliffBump,
    rockCliffNormal,
    rockCliffRoughness,
    rockCliffAo,
    concreteWallMap,
    concreteWallNormal,
    concreteWallRoughness,
    sidewalkMap,
    sidewalkNormal,
    sidewalkRoughness,
    curbMap,
    speedBumpMap,
    tireTreadMap,
    rugMap,
    leatherLuggageMap,
    canvasLuggageMap,
    yemenFlagMap,
    habashStoneMap,
    habashStoneNormal,
    habashStoneRoughness,
    sanaaFacades,
    shopShutters,
    contactShadowMap,
    dustMap,
    createSignTexture,
    createRoadSignTexture,
    createPlateTexture,
    dispose: () => {
      created.forEach((t) => t.dispose());
    },
  };
}
