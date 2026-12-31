import { MapPin, ZoomIn, ZoomOut } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ROAD_LENGTH, sampleRoad } from '../sim/road';
import { REAL_OSM_PLACES } from '../sim/routeData';
import { ROUTE_LANDMARKS } from '../sim/types';

interface RouteMinimapProps {
  worldX: number;
  worldZ: number;
  yawRad: number;
  progressPct: number;
  distanceMeters: number;
  totalMeters: number;
  onOpenPicker?: () => void;
}

interface Pt2D {
  x: number;
  z: number;
  s: number;
}

export function RouteMinimap({
  worldX,
  worldZ,
  yawRad,
  progressPct,
  distanceMeters,
  totalMeters,
  onOpenPicker,
}: RouteMinimapProps) {
  const [zoomed, setZoomed] = useState(false);

  // Sample the real 1:1 GPS road spline once for crisp SVG rendering
  const mapData = useMemo(() => {
    const pts: Pt2D[] = [];
    const step = 48;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let s = 0; s <= ROAD_LENGTH; s += step) {
      const smp = sampleRoad(Math.min(ROAD_LENGTH, s));
      pts.push({ x: smp.point.x, z: smp.point.z, s });
      if (smp.point.x < minX) minX = smp.point.x;
      if (smp.point.x > maxX) maxX = smp.point.x;
      if (smp.point.z < minZ) minZ = smp.point.z;
      if (smp.point.z > maxZ) maxZ = smp.point.z;
    }
    const last = sampleRoad(ROAD_LENGTH);
    pts.push({ x: last.point.x, z: last.point.z, s: ROAD_LENGTH });

    const landmarks = ROUTE_LANDMARKS.map((lm) => {
      const smp = sampleRoad(Math.min(ROAD_LENGTH, Math.max(0, lm.s)));
      return { id: lm.id, x: smp.point.x, z: smp.point.z, nameAr: lm.nameAr };
    });

    const spanX = Math.max(100, maxX - minX);
    const spanZ = Math.max(100, maxZ - minZ);
    const pad = Math.max(spanX, spanZ) * 0.1;
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const half = Math.max(spanX, spanZ) * 0.5 + pad;

    const nearbyPlaces = REAL_OSM_PLACES.filter((p) => p.nameAr.trim() === 'الغبيرة').map((p) => ({
      nameAr: p.nameAr.trim(),
      x: p.x,
      z: p.z,
    }));

    return {
      pts,
      landmarks,
      nearbyPlaces,
      fullBox: `${cx - half} ${cz - half} ${half * 2} ${half * 2}`,
      fullHalf: half,
    };
  }, []);

  const viewBox = zoomed
    ? `${worldX - 380} ${worldZ - 380} 760 760`
    : mapData.fullBox;

  const strokeW = zoomed ? 16 : mapData.fullHalf * 0.042;
  const doneStrokeW = zoomed ? 22 : mapData.fullHalf * 0.056;
  const dotR = zoomed ? 24 : mapData.fullHalf * 0.068;
  const arrowScale = zoomed ? 18 : mapData.fullHalf * 0.058;

  const fullPathD = useMemo(
    () =>
      mapData.pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.z.toFixed(1)}`)
        .join(' '),
    [mapData.pts],
  );

  // Split completed progress segment cleanly
  const donePathD = useMemo(() => {
    const out: string[] = [];
    for (let i = 0; i < mapData.pts.length; i++) {
      const p = mapData.pts[i];
      if (p.s <= distanceMeters + 48) {
        out.push(`${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.z.toFixed(1)}`);
      } else {
        break;
      }
    }
    if (out.length > 0) {
      out.push(`L${worldX.toFixed(1)},${worldZ.toFixed(1)}`);
    }
    return out.join(' ');
  }, [mapData.pts, distanceMeters, worldX, worldZ]);

  // Exact Three.js yaw -> North-up SVG rotation: forward=(-sin(yaw), -cos(yaw))
  const arrowDeg = (-yawRad * 180) / Math.PI;
  const remainKm = Math.max(0, (totalMeters - distanceMeters) / 1000).toFixed(1);

  return (
    <aside
      dir="ltr"
      aria-label="خريطة مسار الطريق"
      className="pointer-events-auto fixed top-4 left-4 z-20 w-[138px] sm:w-[164px] rounded-xl border border-[rgba(235,213,180,0.22)] bg-[rgba(18,15,12,0.86)] p-2 shadow-lg"
    >
      <div className="mb-1.5 flex items-center justify-between gap-1 text-[10px] text-[#e7c99b]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            aria-label={zoomed ? 'عرض المسار الكامل' : 'تكبير حول السيارة'}
            className="flex h-5 w-5 items-center justify-center rounded border border-[rgba(235,213,180,0.2)] bg-[rgba(255,255,255,0.05)] text-[#e7c99b] hover:bg-[rgba(255,255,255,0.12)] cursor-pointer"
          >
            {zoomed ? <ZoomOut className="h-3 w-3" /> : <ZoomIn className="h-3 w-3" />}
          </button>
          {onOpenPicker && (
            <button
              type="button"
              onClick={onOpenPicker}
              title="اختيار موقع الانطلاق على الخريطة"
              aria-label="اختيار موقع الانطلاق على الخريطة"
              className="flex h-5 w-5 items-center justify-center rounded border border-[rgba(217,130,43,0.45)] bg-[rgba(217,130,43,0.18)] text-[#ffd8a8] hover:bg-[rgba(217,130,43,0.34)] cursor-pointer"
            >
              <MapPin className="h-3 w-3" />
            </button>
          )}
        </div>
        <span dir="rtl" className="font-display font-bold text-[#f7f2ea]">
          {zoomed ? 'تتبع قريب' : 'المسار'}
        </span>
      </div>

      <div className="relative overflow-hidden rounded-lg border border-[rgba(235,213,180,0.12)] bg-[#191511]">
        <svg viewBox={viewBox} className="block h-[112px] w-full sm:h-[132px]">
          {/* Subtle north compass mark */}
          {/* Full real road centerline */}
          <path
            d={fullPathD}
            fill="none"
            stroke="rgba(218,204,182,0.38)"
            strokeWidth={strokeW * 1.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d={fullPathD}
            fill="none"
            stroke="#36322d"
            strokeWidth={strokeW * 0.7}
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Driven route highlight */}
          {donePathD && (
            <path
              d={donePathD}
              fill="none"
              stroke="#d9822b"
              strokeWidth={doneStrokeW * 0.78}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Nearby off-road settlement marker (الغبيرة at exact OSM coordinates) */}
          {mapData.nearbyPlaces.map((np) => (
            <polygon
              key={np.nameAr}
              transform={`translate(${np.x}, ${np.z})`}
              points={`0,${-dotR * 0.9} ${dotR * 0.9},0 0,${dotR * 0.9} ${-dotR * 0.9},0`}
              fill="#38bdf8"
              stroke="#14110e"
              strokeWidth={strokeW * 0.32}
            />
          ))}

          {/* Key route landmarks (start, junction, destination) */}
          {mapData.landmarks.map((lm, i) => {
            const isStart = i === 0;
            const isEnd = i === mapData.landmarks.length - 1;
            const fill = isStart ? '#22c55e' : isEnd ? '#ef4444' : '#facc15';
            return (
              <circle
                key={lm.id}
                cx={lm.x}
                cy={lm.z}
                r={isStart || isEnd ? dotR * 1.15 : dotR * 0.78}
                fill={fill}
                stroke="#14110e"
                strokeWidth={strokeW * 0.35}
              />
            );
          })}

          {/* Rotating player directional arrow */}
          <g transform={`translate(${worldX}, ${worldZ}) rotate(${arrowDeg}) scale(${arrowScale})`}>
            <polygon
              points="0,-2.6 1.8,2.0 0,1.0 -1.8,2.0"
              fill="#fef3c7"
              stroke="#d9822b"
              strokeWidth="0.55"
              strokeLinejoin="round"
            />
          </g>
        </svg>

        <span className="pointer-events-none absolute top-1 left-1.5 rounded bg-[rgba(18,15,12,0.75)] px-1 text-[9px] font-mono-num text-[#d5c8b6]">
          N↑
        </span>
      </div>

      <div dir="rtl" className="mt-1.5 flex items-center justify-between text-[10px] font-mono-num text-[#d6c8b4]">
        <span>{progressPct}%</span>
        <span>متبقي {remainKm} كم</span>
      </div>
    </aside>
  );
}
