import * as THREE from 'three';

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
  asphaltBump: THREE.CanvasTexture;
  terrainMap: THREE.CanvasTexture;
  terrainBump: THREE.CanvasTexture;
  sidewalkMap: THREE.CanvasTexture;
  curbMap: THREE.CanvasTexture;
  speedBumpMap: THREE.CanvasTexture;
  tireTreadMap: THREE.CanvasTexture;
  rugMap: THREE.CanvasTexture;
  leatherLuggageMap: THREE.CanvasTexture;
  canvasLuggageMap: THREE.CanvasTexture;
  yemenFlagMap: THREE.CanvasTexture;
  habashStoneMap: THREE.CanvasTexture;
  sanaaFacades: THREE.CanvasTexture[];
  shopShutters: THREE.CanvasTexture[];
  contactShadowMap: THREE.CanvasTexture;
  dustMap: THREE.CanvasTexture;
  createSignTexture: (text: string, subText: string, bg: string, fg: string, accent?: string, w?: number, h?: number) => THREE.CanvasTexture;
  createRoadSignTexture: (title: string, sub?: string, kind?: 'warning' | 'stop' | 'direction' | 'speed') => THREE.CanvasTexture;
  createPlateTexture: (code: string) => THREE.CanvasTexture;
  dispose: () => void;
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

  // 1. Damaged Sana'a Asphalt + Bump
  const [asphC, asphCtx] = makeCanvas(512, 512);
  const [asphBumpC, asphBumpCtx] = makeCanvas(512, 512);
  asphCtx.fillStyle = '#3b3936';
  asphCtx.fillRect(0, 0, 512, 512);
  asphBumpCtx.fillStyle = '#808080';
  asphBumpCtx.fillRect(0, 0, 512, 512);

  // Aggregate mineral noise
  for (let i = 0; i < 24000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const v = 42 + Math.floor(Math.random() * 44);
    asphCtx.fillStyle = `rgb(${v + 4},${v + 1},${v - 2})`;
    asphCtx.fillRect(x, y, 2, 2);
    const bv = 95 + Math.floor(Math.random() * 65);
    asphBumpCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    asphBumpCtx.fillRect(x, y, 2, 2);
  }

  // Realistic tar patches
  const patches = [
    [90, 120, 68, 52],
    [340, 290, 82, 46],
    [160, 410, 54, 42],
  ];
  patches.forEach(([x, y, w, h]) => {
    asphCtx.fillStyle = 'rgba(34,32,30,0.68)';
    asphCtx.fillRect(x, y, w, h);
    asphCtx.strokeStyle = 'rgba(20,18,17,0.85)';
    asphCtx.lineWidth = 2;
    asphCtx.strokeRect(x, y, w, h);
  });

  // Cracks
  asphCtx.strokeStyle = 'rgba(18,16,15,0.65)';
  asphBumpCtx.strokeStyle = '#303030';
  for (let i = 0; i < 6; i++) {
    let cx = 60 + Math.random() * 390;
    let cy = Math.random() * 512;
    asphCtx.lineWidth = 1.5;
    asphCtx.beginPath();
    asphBumpCtx.beginPath();
    asphCtx.moveTo(cx, cy);
    asphBumpCtx.moveTo(cx, cy);
    for (let s = 0; s < 10; s++) {
      cx += (Math.random() - 0.5) * 32;
      cy += 12 + Math.random() * 18;
      asphCtx.lineTo(cx, cy);
      asphBumpCtx.lineTo(cx, cy);
    }
    asphCtx.stroke();
    asphBumpCtx.stroke();
  }

  // Dusty Yemeni sand blowing onto both road shoulders
  const leftDust = asphCtx.createLinearGradient(0, 0, 110, 0);
  leftDust.addColorStop(0, 'rgba(176,141,101,0.85)');
  leftDust.addColorStop(0.45, 'rgba(154,123,88,0.28)');
  leftDust.addColorStop(1, 'rgba(154,123,88,0)');
  asphCtx.fillStyle = leftDust;
  asphCtx.fillRect(0, 0, 115, 512);

  const rightDust = asphCtx.createLinearGradient(512, 0, 402, 0);
  rightDust.addColorStop(0, 'rgba(176,141,101,0.85)');
  rightDust.addColorStop(0.45, 'rgba(154,123,88,0.28)');
  rightDust.addColorStop(1, 'rgba(154,123,88,0)');
  asphCtx.fillStyle = rightDust;
  asphCtx.fillRect(397, 0, 115, 512);

  // Subtle tire wear wheel tracks
  asphCtx.fillStyle = 'rgba(25,24,22,0.16)';
  asphCtx.fillRect(140, 0, 56, 512);
  asphCtx.fillRect(316, 0, 56, 512);

  // Faded Yemeni dashed centerline
  asphCtx.fillStyle = 'rgba(232,196,98,0.72)';
  for (let y = 24; y < 512; y += 128) {
    asphCtx.fillRect(250, y, 12, 72);
  }
  // Weathered side edge lines
  asphCtx.fillStyle = 'rgba(232,226,214,0.42)';
  asphCtx.fillRect(34, 0, 6, 512);
  asphCtx.fillRect(472, 0, 6, 512);

  const asphaltMap = track(finalizeTexture(asphC, anisotropy, true, 1, 1));
  const asphaltBump = track(finalizeTexture(asphBumpC, anisotropy, false, 1, 1));

  // 2. Yemeni Highland Soil & Basalt Terrain
  const [terC, terCtx] = makeCanvas(512, 512);
  const [terBumpC, terBumpCtx] = makeCanvas(512, 512);
  terCtx.fillStyle = '#a47d57';
  terCtx.fillRect(0, 0, 512, 512);
  terBumpCtx.fillStyle = '#808080';
  terBumpCtx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 18000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const tone = Math.random();
    if (tone < 0.35) terCtx.fillStyle = 'rgba(130,94,62,0.48)';
    else if (tone < 0.72) terCtx.fillStyle = 'rgba(186,151,110,0.44)';
    else terCtx.fillStyle = 'rgba(84,70,58,0.4)';
    terCtx.fillRect(x, y, 3 + Math.random() * 4, 2 + Math.random() * 3);
    const bv = 70 + Math.floor(Math.random() * 110);
    terBumpCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    terBumpCtx.fillRect(x, y, 3, 3);
  }
  const terrainMap = track(finalizeTexture(terC, anisotropy, true, 28, 28));
  const terrainBump = track(finalizeTexture(terBumpC, anisotropy, false, 28, 28));

  // 3. Stone Sidewalk Paving
  const [swC, swCtx] = makeCanvas(256, 256);
  swCtx.fillStyle = '#b4a591';
  swCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 32) {
    for (let x = 0; x < 256; x += 32) {
      const shade = 152 + Math.floor(Math.random() * 26);
      swCtx.fillStyle = `rgb(${shade + 8},${shade},${shade - 12})`;
      swCtx.fillRect(x + 2, y + 2, 28, 28);
    }
  }
  const sidewalkMap = track(finalizeTexture(swC, anisotropy, true, 1, 2));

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

  // 11. Habash Basalt Stone Wall
  const [hbC, hbCtx] = makeCanvas(256, 256);
  hbCtx.fillStyle = '#5a534c';
  hbCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 32) {
    for (let x = (y % 64 === 0 ? 0 : -24); x < 256; x += 54) {
      const v = 56 + Math.floor(Math.random() * 28);
      hbCtx.fillStyle = `rgb(${v + 4},${v + 1},${v - 2})`;
      hbCtx.fillRect(x + 2, y + 2, 50, 28);
    }
  }
  const habashStoneMap = track(finalizeTexture(hbC, anisotropy, true, 3, 1));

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
    ctx.fillText('صنعاء', 28, 56);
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
    asphaltBump,
    terrainMap,
    terrainBump,
    sidewalkMap,
    curbMap,
    speedBumpMap,
    tireTreadMap,
    rugMap,
    leatherLuggageMap,
    canvasLuggageMap,
    yemenFlagMap,
    habashStoneMap,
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
