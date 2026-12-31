import { MapPin, Navigation, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { DESTINATION_S, getRealGpsAtS, ROAD_LENGTH, sampleRoad, START_S } from '../sim/road';
import { REAL_OSM_PLACES } from '../sim/routeData';
import { ROUTE_LANDMARKS } from '../sim/types';

interface RouteStartPickerModalProps {
  currentS: number;
  isDriving: boolean;
  onConfirm: (s: number) => void;
  onClose: () => void;
}

interface SamplePt {
  s: number;
  x: number;
  z: number;
}

const PRESETS = [
  { id: 'start', label: 'البداية (مدرسة العلاء)', s: START_S },
  { id: 'al_harf', label: 'الحرف', s: 680 },
  { id: 'zibyayn', label: 'الظبيين — الأديبة', s: 1380 },
  { id: 'isnad', label: 'الإسناد', s: 2350 },
  { id: 'end', label: 'النهاية (الجيل الجديد)', s: DESTINATION_S },
];

export function RouteStartPickerModal({
  currentS,
  isDriving,
  onConfirm,
  onClose,
}: RouteStartPickerModalProps) {
  const [selectedS, setSelectedS] = useState<number>(() =>
    Math.min(DESTINATION_S, Math.max(START_S, Math.round(currentS))),
  );
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef(false);

  const mapData = useMemo(() => {
    const pts: SamplePt[] = [];
    const step = 36;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let s = 0; s <= ROAD_LENGTH; s += step) {
      const smp = sampleRoad(Math.min(ROAD_LENGTH, s));
      pts.push({ s, x: smp.point.x, z: smp.point.z });
      if (smp.point.x < minX) minX = smp.point.x;
      if (smp.point.x > maxX) maxX = smp.point.x;
      if (smp.point.z < minZ) minZ = smp.point.z;
      if (smp.point.z > maxZ) maxZ = smp.point.z;
    }
    const last = sampleRoad(ROAD_LENGTH);
    pts.push({ s: ROAD_LENGTH, x: last.point.x, z: last.point.z });

    const landmarks = ROUTE_LANDMARKS.map((lm, i) => {
      const clampedS = Math.min(DESTINATION_S, Math.max(START_S, lm.s));
      const smp = sampleRoad(clampedS);
      return {
        id: lm.id,
        nameAr: lm.nameAr,
        s: clampedS,
        x: smp.point.x,
        z: smp.point.z,
        isStart: i === 0,
        isEnd: i === ROUTE_LANDMARKS.length - 1,
      };
    });

    const spanX = Math.max(100, maxX - minX);
    const spanZ = Math.max(100, maxZ - minZ);
    const pad = Math.max(spanX, spanZ) * 0.1;
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const width = spanX + pad * 2;
    const height = spanZ + pad * 2;
    const half = Math.max(spanX, spanZ) * 0.5 + pad;

    const pathD = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.z.toFixed(1)}`)
      .join(' ');

    const nearbyPlaces = REAL_OSM_PLACES.filter((p) => p.nameAr.trim() === 'الغبيرة').map((p) => ({
      nameAr: p.nameAr.trim(),
      x: p.x,
      z: p.z,
    }));

    return {
      pts,
      landmarks,
      nearbyPlaces,
      pathD,
      viewMinX: cx - width * 0.5,
      viewMinZ: cz - height * 0.5,
      viewW: width,
      viewH: height,
      unitScale: half * 0.015,
    };
  }, []);

  const pickClosestSFromPointer = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const svgPt = pt.matrixTransform(ctm.inverse());

    let bestS = selectedS;
    let bestDistSq = Infinity;
    for (let i = 0; i < mapData.pts.length; i++) {
      const p = mapData.pts[i];
      const dx = p.x - svgPt.x;
      const dz = p.z - svgPt.y;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestS = p.s;
      }
    }
    setSelectedS(Math.min(DESTINATION_S, Math.max(START_S, Math.round(bestS))));
  };

  const selectedSample = sampleRoad(selectedS);
  const selectedGps = getRealGpsAtS(selectedS);

  const selectedLandmarkAr = useMemo(() => {
    let best = ROUTE_LANDMARKS[0];
    let bestDiff = Infinity;
    for (const lm of ROUTE_LANDMARKS) {
      const d = Math.abs(lm.s - selectedS);
      if (d < bestDiff) {
        bestDiff = d;
        best = lm;
      }
    }
    return bestDiff < 260 ? best.nameAr : `نقطة مخصصة (${(selectedS / 1000).toFixed(2)} كم)`;
  }, [selectedS]);

  const u = mapData.unitScale;

  return (
    <div
      className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center bg-[rgba(8,7,6,0.72)] p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl border border-[rgba(235,213,180,0.22)] bg-[rgba(18,16,14,0.96)] p-5 shadow-2xl"
      >
        {/* Header */}
        <div className="mb-3 flex items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 font-display text-lg font-extrabold text-[#f7f2ea]">
              <MapPin className="h-5 w-5 text-[#d9822b]" />
              اختر مكان الانطلاق على الخريطة
            </h2>
            <p className="mt-0.5 text-xs text-[#cbbda8]">
              انقر أو اسحب على مسار مدرسة العلاء – مدرسة الجيل الجديد لتحديد نقطة الانطلاق.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق الخريطة"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[rgba(235,213,180,0.18)] text-[#d5c8b6] hover:bg-[rgba(255,255,255,0.08)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Quick Preset Chips */}
        <div className="mb-3 flex flex-wrap gap-1.5">
          {PRESETS.map((preset) => {
            const active = Math.abs(selectedS - preset.s) < 90;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => setSelectedS(preset.s)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'border-[#d9822b] bg-[rgba(217,130,43,0.24)] text-[#fff3e0]'
                    : 'border-[rgba(235,213,180,0.16)] bg-[rgba(255,255,255,0.04)] text-[#d6c8b4] hover:bg-[rgba(255,255,255,0.09)]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {/* Interactive 1:1 GPS SVG Route Map */}
        <div
          dir="ltr"
          className="relative overflow-hidden rounded-xl border border-[rgba(235,213,180,0.18)] bg-[#141312]"
        >
          <svg
            ref={svgRef}
            viewBox={`${mapData.viewMinX} ${mapData.viewMinZ} ${mapData.viewW} ${mapData.viewH}`}
            className="block h-[290px] w-full touch-none select-none cursor-crosshair sm:h-[340px]"
            onPointerDown={(e) => {
              draggingRef.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              pickClosestSFromPointer(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!draggingRef.current) return;
              pickClosestSFromPointer(e.clientX, e.clientY);
            }}
            onPointerUp={(e) => {
              draggingRef.current = false;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
            }}
          >
            {/* Subtle topographic guide backdrop */}
            <path
              d={mapData.pathD}
              fill="none"
              stroke="rgba(215,204,186,0.22)"
              strokeWidth={u * 2.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={mapData.pathD}
              fill="none"
              stroke="#0a0b0d"
              strokeWidth={u * 1.45}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={mapData.pathD}
              fill="none"
              stroke="#d9822b"
              strokeWidth={u * 0.42}
              strokeDasharray={`${u * 1.4} ${u * 1.2}`}
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Nearby off-road settlement marker (الغبيرة at exact OSM coordinates, ~196 m east of road) */}
            {mapData.nearbyPlaces.map((np) => (
              <g key={np.nameAr} transform={`translate(${np.x}, ${np.z})`}>
                <polygon
                  points={`0,${-u * 1.45} ${u * 1.45},0 0,${u * 1.45} ${-u * 1.45},0`}
                  fill="#38bdf8"
                  stroke="#0c1116"
                  strokeWidth={u * 0.35}
                />
                <text
                  x={u * 2.1}
                  y={u * 0.45}
                  fill="#bae6fd"
                  fontSize={u * 2.8}
                  fontWeight="700"
                >
                  {np.nameAr}
                </text>
              </g>
            ))}

            {/* Landmark markers */}
            {mapData.landmarks.map((lm) => (
              <g key={lm.id}>
                <circle
                  cx={lm.x}
                  cy={lm.z}
                  r={lm.isStart || lm.isEnd ? u * 1.55 : u * 1.05}
                  fill={lm.isStart ? '#22c55e' : lm.isEnd ? '#ef4444' : '#eab308'}
                  stroke="#12100e"
                  strokeWidth={u * 0.4}
                />
                {lm.id === 'al_harf' && (
                  <text
                    x={lm.x - u * 2.0}
                    y={lm.z - u * 1.8}
                    textAnchor="end"
                    fill="#fde68a"
                    fontSize={u * 2.7}
                    fontWeight="700"
                  >
                    {lm.nameAr}
                  </text>
                )}
              </g>
            ))}

            {/* Selected Spawn Marker */}
            <g transform={`translate(${selectedSample.point.x}, ${selectedSample.point.z})`}>
              <circle r={u * 3.1} fill="rgba(217,130,43,0.24)" />
              <circle r={u * 1.75} fill="#d9822b" stroke="#fff7ed" strokeWidth={u * 0.55} />
              <circle r={u * 0.55} fill="#12100e" />
            </g>
          </svg>

          <span className="pointer-events-none absolute top-2 left-2 rounded bg-[rgba(18,16,14,0.82)] px-2 py-0.5 text-[10px] font-mono-num text-[#d5c8b6]">
            N ↑ · 3.12 km GPS
          </span>
          <div
            dir="rtl"
            className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-3 rounded bg-[rgba(18,16,14,0.84)] px-2.5 py-1 text-[10px] text-[#cbbda8]"
          >
            <span className="flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-full bg-[#22c55e]" /> البداية
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-full bg-[#eab308]" /> معلم
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2 w-2 rotate-45 bg-[#38bdf8]" /> قرية مجاورة
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-full bg-[#ef4444]" /> النهاية
            </span>
          </div>
        </div>

        {/* Fine position slider along the real road spline */}
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between text-[11px] text-[#cbbda8]">
            <span>تحريك دقيق على طول الطريق</span>
            <span className="font-mono-num text-[#e7c99b]">
              {(selectedS / 1000).toFixed(2)} / {(DESTINATION_S / 1000).toFixed(2)} كم
            </span>
          </div>
          <input
            type="range"
            min={START_S}
            max={DESTINATION_S}
            step={15}
            value={selectedS}
            onChange={(e) => setSelectedS(Number(e.target.value))}
            className="sim-slider w-full"
            aria-label="تحديد نقطة الانطلاق على طول الطريق"
          />
        </div>

        {/* Readout & Confirm Footer */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[rgba(235,213,180,0.14)] pt-3">
          <div className="text-xs text-[#dfd3c2]">
            <div className="font-display font-bold text-[#f7f2ea]">{selectedLandmarkAr}</div>
            <div className="mt-0.5 font-mono-num text-[11px] text-[#b4a48f]">
              {selectedGps.lat.toFixed(5)}°N, {selectedGps.lon.toFixed(5)}°E · الارتفاع {selectedGps.elevM} م
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[rgba(235,213,180,0.2)] px-4 py-2 text-xs font-medium text-[#d5c8b6] hover:bg-[rgba(255,255,255,0.08)] cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={() => onConfirm(selectedS)}
              className="flex items-center gap-1.5 rounded-lg bg-[#d9822b] px-5 py-2 font-display text-xs font-bold text-[#14110e] hover:bg-[#e5923d] cursor-pointer"
            >
              <Navigation className="h-3.5 w-3.5" />
              {isDriving ? 'الانتقال والانطلاق من هنا' : 'تحديد نقطة الانطلاق'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
