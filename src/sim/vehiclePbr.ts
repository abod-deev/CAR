import * as THREE from 'three';

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

// Convert a grayscale height canvas into a tangent-space normal map
function heightCanvasToNormal(heightCanvas: HTMLCanvasElement, strength = 2.0): HTMLCanvasElement {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const srcCtx = heightCanvas.getContext('2d')!;
  const src = srcCtx.getImageData(0, 0, w, h).data;
  const [out, outCtx] = createCanvas(w, h);
  const dst = outCtx.createImageData(w, h);
  const d = dst.data;

  const sample = (x: number, y: number): number => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    return src[(wy * w + wx) * 4] / 255;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (sample(x + 1, y) - sample(x - 1, y)) * strength;
      const dy = (sample(x, y + 1) - sample(x, y - 1)) * strength;
      const nx = -dx;
      const ny = dy;
      const nz = 1.0;
      const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      const idx = (y * w + x) * 4;
      d[idx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      d[idx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      d[idx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      d[idx + 3] = 255;
    }
  }
  outCtx.putImageData(dst, 0, 0);
  return out;
}

export interface VehiclePbrMaps {
  paintColor: THREE.CanvasTexture;
  paintRoughness: THREE.CanvasTexture;
  paintNormal: THREE.CanvasTexture;
  tireTreadColor: THREE.CanvasTexture;
  tireTreadNormal: THREE.CanvasTexture;
  tireTreadRoughness: THREE.CanvasTexture;
  tireSidewallColor: THREE.CanvasTexture;
  tireSidewallNormal: THREE.CanvasTexture;
  dashColor: THREE.CanvasTexture;
  dashNormal: THREE.CanvasTexture;
  dashRoughness: THREE.CanvasTexture;
  seatColor: THREE.CanvasTexture;
  seatNormal: THREE.CanvasTexture;
  leatherColor: THREE.CanvasTexture;
  leatherNormal: THREE.CanvasTexture;
  leatherRoughness: THREE.CanvasTexture;
  canvasColor: THREE.CanvasTexture;
  canvasNormal: THREE.CanvasTexture;
  rugColor: THREE.CanvasTexture;
  rugNormal: THREE.CanvasTexture;
  headlightNormal: THREE.CanvasTexture;
  taillightNormal: THREE.CanvasTexture;
  speedDial: THREE.CanvasTexture;
  rpmDial: THREE.CanvasTexture;
  auxDial: THREE.CanvasTexture;
  toyotaBadge: THREE.CanvasTexture;
  fj60SideBadge: THREE.CanvasTexture;
  dispose: () => void;
}

export function createVehiclePbrMaps(maxAnisotropy: number): VehiclePbrMaps {
  const all: THREE.Texture[] = [];
  const aniso = Math.min(8, Math.max(1, maxAnisotropy));

  const reg = (
    c: HTMLCanvasElement,
    isColor: boolean,
    repeatX = 1,
    repeatY = 1,
    clamp = false,
  ): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    t.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    t.repeat.set(repeatX, repeatY);
    t.anisotropy = aniso;
    t.needsUpdate = true;
    all.push(t);
    return t;
  };

  // --- 1. Automotive Paint (1985 Toyota Beige #4E9 Sand Beige + faint Sana'a road dust + orange peel normal) ---
  const [pColC, pColCtx] = createCanvas(512, 512);
  const [pRoughC, pRoughCtx] = createCanvas(512, 512);
  const [pNormH, pNormHCtx] = createCanvas(256, 256);
  pColCtx.fillStyle = '#d8c69d';
  pColCtx.fillRect(0, 0, 512, 512);
  pRoughCtx.fillStyle = '#484848'; // glossy vintage clearcoat baseline (~0.28)
  pRoughCtx.fillRect(0, 0, 512, 512);
  pNormHCtx.fillStyle = '#808080';
  pNormHCtx.fillRect(0, 0, 256, 256);

  // Subtle metallic micro-flake + light dust speckle
  for (let i = 0; i < 16000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    pColCtx.fillStyle = Math.random() > 0.5 ? 'rgba(232,218,186,0.12)' : 'rgba(155,126,86,0.08)';
    pColCtx.fillRect(x, y, 2, 2);
    const rv = 58 + Math.floor(Math.random() * 44);
    pRoughCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    pRoughCtx.fillRect(x, y, 3, 3);
  }
  // Faint panel micro-texture (subtle automotive orange-peel)
  for (let i = 0; i < 9000; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const hv = 118 + Math.floor(Math.random() * 20);
    pNormHCtx.fillStyle = `rgb(${hv},${hv},${hv})`;
    pNormHCtx.fillRect(x, y, 2, 2);
  }
  const paintColor = reg(pColC, true, 2, 2);
  const paintRoughness = reg(pRoughC, false, 2, 2);
  const paintNormal = reg(heightCanvasToNormal(pNormH, 0.45), false, 4, 4);

  // --- 2. Aggressive All-Terrain Tire Tread (1024x512 Base + Normal + Roughness) ---
  const [ttCol, ttColCtx] = createCanvas(512, 512);
  const [ttH, ttHCtx] = createCanvas(512, 512);
  const [ttR, ttRCtx] = createCanvas(512, 512);
  ttColCtx.fillStyle = '#1b1a18';
  ttColCtx.fillRect(0, 0, 512, 512);
  ttHCtx.fillStyle = '#202020';
  ttHCtx.fillRect(0, 0, 512, 512);
  ttRCtx.fillStyle = '#e0e0e0';
  ttRCtx.fillRect(0, 0, 512, 512);

  // Dust lodged in tread grooves
  for (let i = 0; i < 6500; i++) {
    ttColCtx.fillStyle = 'rgba(166,132,94,0.16)';
    ttColCtx.fillRect(Math.random() * 512, Math.random() * 512, 3, 2);
  }

  const rows = 12;
  const stepY = 512 / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * stepY;
    const off = (r % 2) * 14;
    // Outer lug blocks + interlocking center chevron lugs
    const drawLug = (lx: number, ly: number, lw: number, lh: number, skew = 0) => {
      ttColCtx.fillStyle = '#262523';
      ttHCtx.fillStyle = '#f0f0f0';
      ttRCtx.fillStyle = '#c8c8c8';
      [ttColCtx, ttHCtx, ttRCtx].forEach((ctx) => {
        ctx.beginPath();
        ctx.moveTo(lx + skew, ly);
        ctx.lineTo(lx + lw + skew, ly);
        ctx.lineTo(lx + lw - skew, ly + lh);
        ctx.lineTo(lx - skew, ly + lh);
        ctx.closePath();
        ctx.fill();
      });
    };
    drawLug(16, y + 4, 88, stepY - 12, 4);
    drawLug(124, (y + off) % 512, 114, stepY - 13, -7);
    drawLug(264, (y + stepY * 0.5 - off * 0.5 + 512) % 512, 118, stepY - 13, 7);
    drawLug(408, y + 4, 88, stepY - 12, -4);
  }
  const tireTreadColor = reg(ttCol, true, 1, 3);
  const tireTreadNormal = reg(heightCanvasToNormal(ttH, 3.8), false, 1, 3);
  const tireTreadRoughness = reg(ttR, false, 1, 3);

  // --- 3. Tire Sidewall with raised radial markings ---
  const [swCol, swColCtx] = createCanvas(512, 512);
  const [swH, swHCtx] = createCanvas(512, 512);
  swColCtx.fillStyle = '#1f1e1c';
  swColCtx.fillRect(0, 0, 512, 512);
  swHCtx.fillStyle = '#808080';
  swHCtx.fillRect(0, 0, 512, 512);
  // Concentric sidewall ribs
  [175, 195, 224].forEach((rad) => {
    swColCtx.strokeStyle = '#2d2b27';
    swColCtx.lineWidth = 4;
    swColCtx.beginPath();
    swColCtx.arc(256, 256, rad, 0, Math.PI * 2);
    swColCtx.stroke();
    swHCtx.strokeStyle = '#bcbcbc';
    swHCtx.lineWidth = 5;
    swHCtx.beginPath();
    swHCtx.arc(256, 256, rad, 0, Math.PI * 2);
    swHCtx.stroke();
  });
  // Raised lettering around sidewall ring
  const textRing = 'ALL-TERRAIN  31x10.5R15  LT  ';
  swColCtx.save();
  swHCtx.save();
  swColCtx.translate(256, 256);
  swHCtx.translate(256, 256);
  swColCtx.fillStyle = '#4c4943';
  swHCtx.fillStyle = '#e4e4e4';
  swColCtx.font = 'bold 18px IBM Plex Mono, sans-serif';
  swHCtx.font = 'bold 18px IBM Plex Mono, sans-serif';
  swColCtx.textAlign = 'center';
  swHCtx.textAlign = 'center';
  for (let i = 0; i < textRing.length * 2; i++) {
    const ch = textRing[i % textRing.length];
    swColCtx.save();
    swHCtx.save();
    const ang = (i / (textRing.length * 2)) * Math.PI * 2;
    swColCtx.rotate(ang);
    swHCtx.rotate(ang);
    swColCtx.fillText(ch, 0, -206);
    swHCtx.fillText(ch, 0, -206);
    swColCtx.restore();
    swHCtx.restore();
  }
  swColCtx.restore();
  swHCtx.restore();
  const tireSidewallColor = reg(swCol, true, 1, 1, true);
  const tireSidewallNormal = reg(heightCanvasToNormal(swH, 2.2), false, 1, 1, true);

  // --- 4. Dashboard Textured Vinyl Grain ---
  const [dCol, dColCtx] = createCanvas(256, 256);
  const [dH, dHCtx] = createCanvas(256, 256);
  const [dR, dRCtx] = createCanvas(256, 256);
  dColCtx.fillStyle = '#332922';
  dColCtx.fillRect(0, 0, 256, 256);
  dHCtx.fillStyle = '#808080';
  dHCtx.fillRect(0, 0, 256, 256);
  dRCtx.fillStyle = '#a8a8a8';
  dRCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 11000; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const g = 100 + Math.floor(Math.random() * 60);
    dHCtx.fillStyle = `rgb(${g},${g},${g})`;
    dHCtx.fillRect(x, y, 2, 2);
    dColCtx.fillStyle = Math.random() > 0.5 ? 'rgba(85,68,54,0.2)' : 'rgba(22,18,14,0.22)';
    dColCtx.fillRect(x, y, 2, 2);
  }
  const dashColor = reg(dCol, true, 3, 2);
  const dashNormal = reg(heightCanvasToNormal(dH, 1.4), false, 3, 2);
  const dashRoughness = reg(dR, false, 3, 2);

  // --- 5. Classic FJ60 Striped Cloth Upholstery ---
  const [sCol, sColCtx] = createCanvas(256, 256);
  const [sH, sHCtx] = createCanvas(256, 256);
  sColCtx.fillStyle = '#6f5540';
  sColCtx.fillRect(0, 0, 256, 256);
  sHCtx.fillStyle = '#808080';
  sHCtx.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 32) {
    sColCtx.fillStyle = '#533d2d';
    sColCtx.fillRect(x, 0, 8, 256);
    sColCtx.fillStyle = '#8e7157';
    sColCtx.fillRect(x + 12, 0, 4, 256);
    sHCtx.fillStyle = '#484848';
    sHCtx.fillRect(x, 0, 2, 256);
  }
  for (let y = 0; y < 256; y += 4) {
    sColCtx.fillStyle = 'rgba(0,0,0,0.08)';
    sColCtx.fillRect(0, y, 256, 1);
    sHCtx.fillStyle = y % 8 === 0 ? '#a8a8a8' : '#646464';
    sHCtx.fillRect(0, y, 256, 2);
  }
  const seatColor = reg(sCol, true, 2, 2);
  const seatNormal = reg(heightCanvasToNormal(sH, 1.6), false, 2, 2);

  // --- 6. Weathered Travel Leather (Suitcase + straps + stitched seam) ---
  const [lCol, lColCtx] = createCanvas(512, 512);
  const [lH, lHCtx] = createCanvas(512, 512);
  const [lR, lRCtx] = createCanvas(512, 512);
  lColCtx.fillStyle = '#5e3922';
  lColCtx.fillRect(0, 0, 512, 512);
  lHCtx.fillStyle = '#808080';
  lHCtx.fillRect(0, 0, 512, 512);
  lRCtx.fillStyle = '#888888';
  lRCtx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 15000; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    lColCtx.fillStyle = Math.random() > 0.5 ? 'rgba(132,88,54,0.16)' : 'rgba(34,20,10,0.2)';
    lColCtx.fillRect(x, y, 4, 3);
    const gv = 96 + Math.floor(Math.random() * 64);
    lHCtx.fillStyle = `rgb(${gv},${gv},${gv})`;
    lHCtx.fillRect(x, y, 3, 3);
    const rv = 110 + Math.floor(Math.random() * 70);
    lRCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    lRCtx.fillRect(x, y, 4, 4);
  }
  // Edge piping & tan stitching
  lColCtx.strokeStyle = '#331e10';
  lColCtx.lineWidth = 14;
  lColCtx.strokeRect(12, 12, 488, 488);
  lColCtx.setLineDash([10, 8]);
  lColCtx.strokeStyle = '#cfb288';
  lColCtx.lineWidth = 3;
  lColCtx.strokeRect(28, 28, 456, 456);
  lColCtx.setLineDash([]);
  lHCtx.strokeStyle = '#d8d8d8';
  lHCtx.lineWidth = 6;
  lHCtx.strokeRect(12, 12, 488, 488);
  const leatherColor = reg(lCol, true, 1, 1);
  const leatherNormal = reg(heightCanvasToNormal(lH, 1.8), false, 1, 1);
  const leatherRoughness = reg(lR, false, 1, 1);

  // --- 7. Heavy Olive Canvas Weave (Duffel Bag) ---
  const [cCol, cColCtx] = createCanvas(512, 512);
  const [cH, cHCtx] = createCanvas(512, 512);
  cColCtx.fillStyle = '#536044';
  cColCtx.fillRect(0, 0, 512, 512);
  cHCtx.fillStyle = '#808080';
  cHCtx.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 6) {
    cColCtx.fillStyle = y % 12 === 0 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.08)';
    cColCtx.fillRect(0, y, 512, 3);
    cHCtx.fillStyle = y % 12 === 0 ? '#a8a8a8' : '#585858';
    cHCtx.fillRect(0, y, 512, 3);
  }
  for (let x = 0; x < 512; x += 6) {
    cColCtx.fillStyle = x % 12 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.06)';
    cColCtx.fillRect(x, 0, 3, 512);
    cHCtx.fillStyle = x % 12 === 0 ? 'rgba(200,200,200,0.45)' : 'rgba(60,60,60,0.45)';
    cHCtx.fillRect(x, 0, 3, 512);
  }
  const canvasColor = reg(cCol, true, 2, 2);
  const canvasNormal = reg(heightCanvasToNormal(cH, 2.0), false, 2, 2);

  // --- 8. Traditional Yemeni Woven Wool Blanket (Shamla) ---
  const [rCol, rColCtx] = createCanvas(512, 512);
  const [rH, rHCtx] = createCanvas(512, 512);
  rColCtx.fillStyle = '#7e2620';
  rColCtx.fillRect(0, 0, 512, 512);
  rHCtx.fillStyle = '#808080';
  rHCtx.fillRect(0, 0, 512, 512);
  const stripes: [number, number, string][] = [
    [0, 34, '#241a16'],
    [34, 18, '#dbb46c'],
    [52, 14, '#f2e8d4'],
    [82, 46, '#214d43'],
    [128, 16, '#c77f28'],
    [194, 34, '#241a16'],
    [228, 16, '#f2e8d4'],
    [244, 24, '#dbb46c'],
    [318, 46, '#214d43'],
    [364, 16, '#c77f28'],
    [438, 34, '#241a16'],
    [472, 18, '#dbb46c'],
  ];
  stripes.forEach(([sy, sh, col]) => {
    rColCtx.fillStyle = col;
    rColCtx.fillRect(0, sy, 512, sh);
  });
  for (let x = 0; x < 512; x += 36) {
    rColCtx.fillStyle = 'rgba(245,235,215,0.68)';
    [164, 294].forEach((cy) => {
      rColCtx.beginPath();
      rColCtx.moveTo(x + 18, cy - 16);
      rColCtx.lineTo(x + 30, cy);
      rColCtx.lineTo(x + 18, cy + 16);
      rColCtx.lineTo(x + 6, cy);
      rColCtx.closePath();
      rColCtx.fill();
    });
  }
  for (let y = 0; y < 512; y += 4) {
    rHCtx.fillStyle = y % 8 === 0 ? '#a6a6a6' : '#666666';
    rHCtx.fillRect(0, y, 512, 2);
  }
  const rugColor = reg(rCol, true, 1, 1);
  const rugNormal = reg(heightCanvasToNormal(rH, 2.2), false, 1, 1);

  // --- 9. Fluted Headlight Lens & Ribbed Taillight Normal ---
  const [hlH, hlHCtx] = createCanvas(256, 256);
  hlHCtx.fillStyle = '#808080';
  hlHCtx.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 10) {
    hlHCtx.fillStyle = '#dcdcdc';
    hlHCtx.fillRect(x, 0, 4, 256);
    hlHCtx.fillStyle = '#4a4a4a';
    hlHCtx.fillRect(x + 5, 0, 4, 256);
  }
  hlHCtx.strokeStyle = '#ececec';
  hlHCtx.lineWidth = 4;
  hlHCtx.beginPath();
  hlHCtx.arc(128, 128, 48, 0, Math.PI * 2);
  hlHCtx.stroke();
  const headlightNormal = reg(heightCanvasToNormal(hlH, 2.8), false, 1, 1, true);

  const [tlH, tlHCtx] = createCanvas(128, 256);
  tlHCtx.fillStyle = '#808080';
  tlHCtx.fillRect(0, 0, 128, 256);
  for (let y = 0; y < 256; y += 8) {
    tlHCtx.fillStyle = '#d4d4d4';
    tlHCtx.fillRect(0, y, 128, 4);
  }
  const taillightNormal = reg(heightCanvasToNormal(tlH, 2.4), false, 1, 1, true);

  // --- 10. Crisp Classic 1985 Toyota Instrument Cluster Dials ---
  const makeDial = (title: string, maxVal: number, majorSteps: number, redFrom = 1.1): THREE.CanvasTexture => {
    const [c, ctx] = createCanvas(512, 512);
    ctx.fillStyle = '#141312';
    ctx.beginPath();
    ctx.arc(256, 256, 250, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#5c554d';
    ctx.lineWidth = 10;
    ctx.stroke();

    const startA = Math.PI * 0.75;
    const endA = Math.PI * 2.25;
    const total = majorSteps * 2;
    for (let i = 0; i <= total; i++) {
      const t = i / total;
      const a = startA + t * (endA - startA);
      const isMajor = i % 2 === 0;
      const rOut = 216;
      const rIn = isMajor ? 174 : 194;
      ctx.strokeStyle = t >= redFrom ? '#ef4444' : '#ece4d4';
      ctx.lineWidth = isMajor ? 8 : 4;
      ctx.beginPath();
      ctx.moveTo(256 + Math.cos(a) * rIn, 256 + Math.sin(a) * rIn);
      ctx.lineTo(256 + Math.cos(a) * rOut, 256 + Math.sin(a) * rOut);
      ctx.stroke();
      if (isMajor) {
        const val = Math.round(t * maxVal);
        ctx.fillStyle = t >= redFrom ? '#f87171' : '#f4ede0';
        ctx.font = 'bold 38px IBM Plex Mono, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(val), 256 + Math.cos(a) * 134, 256 + Math.sin(a) * 134);
      }
    }
    ctx.fillStyle = '#d4b27f';
    ctx.font = 'bold 28px IBM Plex Mono, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(title, 256, 360);
    return reg(c, true, 1, 1, true);
  };

  const speedDial = makeDial('KM/H', 160, 8);
  const rpmDial = makeDial('x1000 RPM', 6, 6, 0.75);

  const [auxC, auxCtx] = createCanvas(256, 256);
  auxCtx.fillStyle = '#141312';
  auxCtx.fillRect(0, 0, 256, 256);
  auxCtx.strokeStyle = '#5c554d';
  auxCtx.lineWidth = 6;
  auxCtx.strokeRect(8, 8, 240, 240);
  auxCtx.fillStyle = '#d4b27f';
  auxCtx.font = 'bold 24px IBM Plex Mono, monospace';
  auxCtx.fillText('FUEL', 28, 52);
  auxCtx.fillText('TEMP', 28, 128);
  auxCtx.fillText('VOLT', 28, 204);
  [64, 140, 216].forEach((gy, i) => {
    auxCtx.fillStyle = '#33302c';
    auxCtx.fillRect(28, gy, 196, 16);
    auxCtx.fillStyle = i === 0 ? '#d9822b' : i === 1 ? '#57a65b' : '#4a89c7';
    auxCtx.fillRect(28, gy, i === 0 ? 156 : i === 1 ? 104 : 138, 16);
  });
  const auxDial = reg(auxC, true, 1, 1, true);

  // --- 11. Front Chrome Grille Emblem & Side FJ60 Badge ---
  const [tbC, tbCtx] = createCanvas(512, 96);
  tbCtx.fillStyle = '#1d1b18';
  tbCtx.fillRect(0, 0, 512, 96);
  tbCtx.strokeStyle = '#a39d92';
  tbCtx.lineWidth = 6;
  tbCtx.strokeRect(6, 6, 500, 84);
  tbCtx.fillStyle = '#f2ede4';
  tbCtx.font = 'bold 62px IBM Plex Mono, sans-serif';
  tbCtx.textAlign = 'center';
  tbCtx.textBaseline = 'middle';
  tbCtx.fillText('TOYOTA', 256, 52);
  const toyotaBadge = reg(tbC, true, 1, 1, true);

  const [fbC, fbCtx] = createCanvas(512, 96);
  fbCtx.fillStyle = '#24211e';
  fbCtx.fillRect(0, 0, 512, 96);
  fbCtx.strokeStyle = '#d4d0c8';
  fbCtx.lineWidth = 5;
  fbCtx.strokeRect(4, 4, 504, 88);
  fbCtx.fillStyle = '#f0ece3';
  fbCtx.font = 'bold 46px IBM Plex Mono, sans-serif';
  fbCtx.textAlign = 'center';
  fbCtx.textBaseline = 'middle';
  fbCtx.fillText('LAND CRUISER', 256, 52);
  const fj60SideBadge = reg(fbC, true, 1, 1, true);

  return {
    paintColor,
    paintRoughness,
    paintNormal,
    tireTreadColor,
    tireTreadNormal,
    tireTreadRoughness,
    tireSidewallColor,
    tireSidewallNormal,
    dashColor,
    dashNormal,
    dashRoughness,
    seatColor,
    seatNormal,
    leatherColor,
    leatherNormal,
    leatherRoughness,
    canvasColor,
    canvasNormal,
    rugColor,
    rugNormal,
    headlightNormal,
    taillightNormal,
    speedDial,
    rpmDial,
    auxDial,
    toyotaBadge,
    fj60SideBadge,
    dispose: () => {
      all.forEach((t) => t.dispose());
    },
  };
}
