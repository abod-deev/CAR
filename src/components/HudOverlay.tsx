import {
  Camera,
  ChevronDown,
  ChevronUp,
  Compass,
  Gauge,
  Lightbulb,
  MapPin,
  Moon,
  Power,
  RotateCcw,
  Sun,
  Sunrise,
  Sunset,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useState } from 'react';
import { START_S } from '../sim/road';
import { ROUTE_LANDMARKS } from '../sim/types';
import type {
  CameraMode,
  ColorGradePreset,
  GearSelector,
  HudSnapshot,
  IndicatorMode,
  SimulationControls,
  TimePreset,
} from '../sim/types';
import { DEFAULT_VEHICLE_ID, VEHICLE_REGISTRY } from '../sim/vehicles';
import { RouteMinimap } from './RouteMinimap';
import { RouteStartPickerModal } from './RouteStartPickerModal';
import { SteeringWheelControl } from './SteeringWheelControl';

interface HudOverlayProps {
  hud: HudSnapshot;
  dockOpen: boolean;
  availableVehicles: Record<string, boolean>;
  onSelectVehicle: (vehicleId: string) => void;
  onToggleDock: () => void;
  onStart: () => void;
  onReset: () => void;
  onCamera: (mode: CameraMode) => void;
  onTimePreset: (preset: TimePreset) => void;
  onTimeSlider: (hour: number) => void;
  onGearSelector: (selector: GearSelector) => void;
  onToggleEngine: () => void;
  onCycleLights: () => void;
  onIndicator: (mode: IndicatorMode) => void;
  onHorn: (on: boolean) => void;
  onToggleMute: () => void;
  onTouchControl: (key: keyof SimulationControls, active: boolean) => void;
  onSteerAxis: (axis: number | null) => void;
  onToggleCruise: () => void;
  onAdjustCruise: (deltaKmh: number) => void;
  onToggleMotionBlur: () => void;
  onToggleClouds: () => void;
  onColorGrade: (preset: ColorGradePreset) => void;
  onSelectStartS: (s: number, startNow: boolean) => void;
}

const CAMERA_OPTIONS: { id: CameraMode; label: string; keyHint: string }[] = [
  { id: 'third_person', label: 'خلفية', keyHint: '1' },
  { id: 'first_person', label: 'السائق', keyHint: '2' },
  { id: 'dashboard', label: 'الطبلون', keyHint: '3' },
  { id: 'cinematic', label: 'سينمائية', keyHint: '4' },
  { id: 'inspection', label: 'معاينة السيارة', keyHint: '5' },
  { id: 'free', label: 'حرة', keyHint: '6' },
];

const GEAR_SELECTORS: { id: GearSelector; hintAr: string }[] = [
  { id: 'P', hintAr: 'وقوف' },
  { id: 'R', hintAr: 'رجوع' },
  { id: 'N', hintAr: 'فصل' },
  { id: 'D', hintAr: 'قيادة' },
];

const TIME_PRESETS: { id: TimePreset; label: string; Icon: typeof Sun }[] = [
  { id: 'morning', label: 'صباح', Icon: Sunrise },
  { id: 'midday', label: 'ظهيرة', Icon: Sun },
  { id: 'sunset', label: 'غروب', Icon: Sunset },
  { id: 'night', label: 'ليل', Icon: Moon },
];

const COLOR_GRADE_OPTIONS: { id: ColorGradePreset; label: string }[] = [
  { id: 'cinematic', label: 'سينمائي' },
  { id: 'warm', label: 'دافئ' },
  { id: 'natural', label: 'طبيعي' },
  { id: 'cool', label: 'بارد' },
];

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatHour(hour: number): string {
  const h = Math.floor(hour) % 24;
  const m = Math.floor((hour - Math.floor(hour)) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function gearDisplay(selector: GearSelector, gear: number): string {
  if (selector === 'P') return 'P';
  if (selector === 'N') return 'N';
  if (selector === 'R') return 'R';
  return gear >= 1 ? `D${gear}` : 'D';
}

export function HudOverlay({
  hud,
  dockOpen,
  availableVehicles,
  onSelectVehicle,
  onToggleDock,
  onStart,
  onReset,
  onCamera,
  onTimePreset,
  onTimeSlider,
  onGearSelector,
  onToggleEngine,
  onCycleLights,
  onIndicator,
  onHorn,
  onToggleMute,
  onTouchControl,
  onSteerAxis,
  onToggleCruise,
  onAdjustCruise,
  onToggleMotionBlur,
  onToggleClouds,
  onColorGrade,
  onSelectStartS,
}: HudOverlayProps) {
  const [dockTab, setDockTab] = useState<'drive' | 'camera' | 'world'>('drive');
  const [steerMode, setSteerMode] = useState<'buttons' | 'wheel'>('buttons');
  const [pickerOpen, setPickerOpen] = useState(false);

  const activeSpawnS = hud.spawnS ?? START_S;
  const activeSpawnLabel = (() => {
    let best = ROUTE_LANDMARKS[0];
    let bestDiff = Infinity;
    for (const lm of ROUTE_LANDMARKS) {
      const d = Math.abs(lm.s - activeSpawnS);
      if (d < bestDiff) {
        bestDiff = d;
        best = lm;
      }
    }
    if (bestDiff < 260) return best.nameAr.split('—')[0].trim();
    return `${(activeSpawnS / 1000).toFixed(1)} كم`;
  })();

  // --- Title Overlay over Live 3D Showcase ---
  if (hud.phase === 'title') {
    return (
      <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-6 md:p-10">
        {/* Top editorial title mark */}
        <header className="pointer-events-auto flex items-start justify-between gap-6">
          <div className="bg-[rgba(18,15,12,0.78)] border border-[rgba(235,213,180,0.18)] rounded-xl px-6 py-4 max-w-xl">
            <p className="text-xs font-medium text-[#e7c99b] tracking-wide mb-1">
              الجمهورية اليمنية · تعز · {hud.vehicleNameAr || 'تويوتا لاندكروزر 300 VXR'}
            </p>
            <h1 className="font-display text-2xl md:text-4xl font-extrabold text-[#f7f2ea] leading-tight">
              مدرسة العلاء – مدرسة الجيل الجديد
            </h1>
            <p className="text-sm md:text-base text-[#d5c8b6] mt-2 leading-relaxed">
              مقطع جغرافي موثّق بمقياس 1:1 (3.12 كم) في عزلة الظهرين – الصلو وفق OSM ومباني Microsoft وتضاريس Copernicus GLO-30.
            </p>
          </div>

          <button
            onClick={onToggleMute}
            aria-label={hud.muted ? 'تشغيل الصوت' : 'كتم الصوت'}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-[rgba(235,213,180,0.2)] bg-[rgba(18,15,12,0.78)] text-[#f5efe6] hover:bg-[rgba(40,33,26,0.92)] transition-colors cursor-pointer"
          >
            {hud.muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
          </button>
        </header>

        {/* Bottom centered start dock */}
        <div className="pointer-events-auto mx-auto w-full max-w-3xl bg-[rgba(18,15,12,0.88)] border border-[rgba(235,213,180,0.18)] rounded-2xl p-5 flex flex-col gap-4">
          {/* Vehicle Selector Strip */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 text-xs text-[#cbbda8]">
              <span className="font-medium text-[#e7c99b]">اختر السيارة</span>
              {hud.vehicleNoticeAr && (
                <span className="text-[11px] text-[#f2b63d] truncate">{hud.vehicleNoticeAr}</span>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5">
              {VEHICLE_REGISTRY.map((veh) => {
                const isSelected = (hud.vehicleId || DEFAULT_VEHICLE_ID) === veh.id;
                const isAvailable = Boolean(availableVehicles[veh.id]);
                const isRestricted = veh.availability === 'restricted';
                return (
                  <button
                    key={veh.id}
                    type="button"
                    onClick={() => onSelectVehicle(veh.id)}
                    title={veh.notesAr}
                    className={`flex flex-col items-start rounded-lg border px-2.5 py-2 text-right transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-[#d9822b] bg-[rgba(217,130,43,0.22)] text-[#f7f2ea]'
                        : isRestricted
                        ? 'border-[rgba(235,213,180,0.1)] bg-[rgba(255,255,255,0.02)] text-[#8c7f70] hover:border-[rgba(235,213,180,0.2)]'
                        : 'border-[rgba(235,213,180,0.14)] bg-[rgba(255,255,255,0.04)] text-[#dfd3c2] hover:bg-[rgba(255,255,255,0.08)]'
                    }`}
                  >
                    <span className="font-display text-xs font-bold leading-tight truncate w-full">
                      {veh.shortNameAr}
                    </span>
                    <span
                      className={`mt-0.5 text-[10px] leading-tight truncate w-full ${
                        isAvailable
                          ? 'text-[#7fd196]'
                          : isRestricted
                          ? 'text-[#d97777]'
                          : 'text-[#d9b27c]'
                      }`}
                    >
                      {isAvailable ? 'متاحة' : isRestricted ? 'غير متاحة' : 'بانتظار GLB'}
                    </span>
                    <span className="mt-0.5 text-[9px] font-mono-num text-[#9e907e] truncate w-full">
                      {veh.license}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[rgba(235,213,180,0.12)] pt-3">
            <div className="flex items-center gap-2 text-xs text-[#cbbda8]">
              <span>الوقت</span>
              <span aria-hidden="true">·</span>
              <div className="flex items-center gap-1 bg-[rgba(255,255,255,0.05)] p-1 rounded-lg">
                {TIME_PRESETS.map(({ id, label, Icon }) => {
                  const active =
                    (id === 'morning' && hud.timeOfDay >= 5 && hud.timeOfDay < 10.5) ||
                    (id === 'midday' && hud.timeOfDay >= 10.5 && hud.timeOfDay < 16) ||
                    (id === 'sunset' && hud.timeOfDay >= 16 && hud.timeOfDay < 19.5) ||
                    (id === 'night' && (hud.timeOfDay >= 19.5 || hud.timeOfDay < 5));
                  return (
                    <button
                      key={id}
                      onClick={() => onTimePreset(id)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#d9822b] text-[#14110e]'
                          : 'text-[#dfd3c2] hover:bg-[rgba(255,255,255,0.08)]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="flex items-center gap-1.5 rounded-lg border border-[rgba(235,213,180,0.24)] bg-[rgba(255,255,255,0.06)] hover:bg-[rgba(255,255,255,0.12)] px-4 py-2.5 text-xs md:text-sm font-medium text-[#f5efe6] whitespace-nowrap shrink-0 transition-colors cursor-pointer"
              >
                <MapPin className="h-4 w-4 text-[#d9822b]" />
                <span>الانطلاق: {activeSpawnLabel}</span>
              </button>

              <button
                onClick={onStart}
                className="font-display bg-[#d9822b] hover:bg-[#e5923d] text-[#14110e] font-bold text-sm md:text-base px-8 py-2.5 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                ابدأ القيادة
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#b8aa96] border-t border-[rgba(235,213,180,0.12)] pt-3">
            <span>القيادة: WASD أو الأسهم</span>
            <span aria-hidden="true">·</span>
            <span>سرعة تلقائية: C</span>
            <span aria-hidden="true">·</span>
            <span>معاينة السيارة: V أو 5</span>
            <span aria-hidden="true">·</span>
            <span>المصابيح: L</span>
            <span aria-hidden="true">·</span>
            <span>البوق: F</span>
          </div>
        </div>

        {pickerOpen && (
          <RouteStartPickerModal
            currentS={activeSpawnS}
            isDriving={false}
            onConfirm={(s) => {
              onSelectStartS(s, false);
              setPickerOpen(false);
            }}
            onClose={() => setPickerOpen(false)}
          />
        )}
      </div>
    );
  }

  // --- Arrival Summary Overlay ---
  if (hud.phase === 'arrived') {
    return (
      <div className="fixed inset-0 z-30 flex items-center justify-center p-6 bg-[rgba(12,10,8,0.52)]">
        <div className="w-full max-w-md bg-[rgba(20,17,14,0.95)] border border-[rgba(235,213,180,0.25)] rounded-2xl p-7 text-center">
          <p className="text-xs font-medium text-[#e7c99b] mb-2">اكتملت الرحلة بنجاح</p>
          <h2 className="font-display text-2xl font-extrabold text-[#f7f2ea]">
            وصلت إلى مدرسة الجيل الجديد — الظهرين
          </h2>
          <p className="text-sm text-[#cbbda8] mt-2">
            أتممت المقطع الموثّق من مدرسة العلاء حتى مدرسة الجيل الجديد بسيارة {hud.vehicleNameAr || 'تويوتا لاندكروزر 300 VXR'} بأمان.
          </p>

          <div className="grid grid-cols-3 gap-3 my-6 py-4 border-y border-[rgba(235,213,180,0.14)]">
            <div>
              <p className="text-[11px] text-[#a99b88]">المسافة</p>
              <p className="font-mono-num text-lg font-semibold text-[#f7f2ea] mt-0.5">
                {hud.totalMeters} م
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#a99b88]">الزمن</p>
              <p className="font-mono-num text-lg font-semibold text-[#f7f2ea] mt-0.5">
                {formatDuration(hud.elapsedSeconds)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#a99b88]">أقصى سرعة</p>
              <p className="font-mono-num text-lg font-semibold text-[#f7f2ea] mt-0.5">
                {hud.reachedSpeedMax} كم/س
              </p>
            </div>
          </div>

          <div className="flex items-center justify-center gap-3">
            <button
              onClick={onReset}
              className="font-display bg-[#d9822b] hover:bg-[#e5923d] text-[#14110e] font-bold text-sm px-6 py-2.5 rounded-lg transition-colors cursor-pointer"
            >
              إعادة الرحلة
            </button>
            <button
              onClick={() => onCamera('inspection')}
              className="border border-[rgba(235,213,180,0.28)] hover:bg-[rgba(255,255,255,0.08)] text-[#f5efe6] font-medium text-sm px-5 py-2.5 rounded-lg transition-colors cursor-pointer"
            >
              معاينة السيارة
            </button>
          </div>
        </div>
      </div>
    );
  }

  // --- Active Driving HUD (Unobstructed center viewport + Collapsible Bottom Dock) ---
  const rpmPct = Math.min(100, Math.round((hud.rpm / 4600) * 100));

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4">
      {/* Subtle collision border cue */}
      {hud.collisionFlash > 0.05 && (
        <div
          className="pointer-events-none fixed inset-0 border-4 border-[#dc2626]"
          style={{ opacity: Math.min(0.65, hud.collisionFlash) }}
        />
      )}

      {/* Top-Left Live Road Minimap (always anchored visually top-left) */}
      <RouteMinimap
        worldX={hud.worldX}
        worldZ={hud.worldZ}
        yawRad={hud.yawRad}
        progressPct={hud.progressPct}
        distanceMeters={hud.distanceMeters}
        totalMeters={hud.totalMeters}
        onOpenPicker={() => setPickerOpen(true)}
      />

      {pickerOpen && (
        <RouteStartPickerModal
          currentS={activeSpawnS}
          isDriving={true}
          onConfirm={(s) => {
            onSelectStartS(s, true);
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {/* Minimal Top Bar: Route Progress + Unboxed Current / Next Landmark */}
      <header className="pointer-events-auto ml-[148px] sm:ml-[176px] xl:mx-auto w-[calc(100%-148px)] sm:w-[calc(100%-176px)] xl:w-full max-w-2xl bg-[rgba(18,15,12,0.82)] border border-[rgba(235,213,180,0.16)] rounded-xl px-3 sm:px-4 py-2.5">
        <div className="flex items-center justify-between gap-2 sm:gap-4 text-xs">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <Compass className="h-4 w-4 text-[#d9822b] shrink-0" />
            <span className="font-display font-bold text-[#f7f2ea] truncate">
              {hud.currentLandmarkAr}
            </span>
            <span className="text-[#8e806e] hidden sm:inline" aria-hidden="true">→</span>
            <span className="text-[#d6c8b4] truncate hidden sm:inline">
              {hud.nextLandmarkAr}
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0 font-mono-num text-[#e7c99b]">
            <span>{hud.nextLandmarkDistM} م</span>
            <span className="text-[#6d6254] hidden sm:inline" aria-hidden="true">·</span>
            <span className="hidden sm:inline">{formatDuration(hud.elapsedSeconds)}</span>
            <span className="text-[#6d6254] hidden md:inline" aria-hidden="true">·</span>
            <span className="hidden md:inline">{formatHour(hud.timeOfDay)}</span>
            <button
              onClick={onToggleMute}
              aria-label={hud.muted ? 'تشغيل الصوت' : 'كتم الصوت'}
              className="ml-0.5 sm:ml-1 text-[#dfd3c2] hover:text-white cursor-pointer"
            >
              {hud.muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Clean thin amber route progress track */}
        <div className="mt-2 h-1.5 w-full rounded-full bg-[rgba(255,255,255,0.08)] overflow-hidden">
          <div
            className="h-full bg-[#d9822b] transition-[width] duration-150"
            style={{ width: `${hud.progressPct}%` }}
          />
        </div>
      </header>

      {/* Subtle floating inspection mode banner */}
      {hud.inspectionActive && (
        <div className="pointer-events-none mx-auto mt-2 rounded-lg border border-[rgba(217,130,43,0.45)] bg-[rgba(18,15,12,0.86)] px-4 py-1.5 text-center text-xs text-[#f5efe6]">
          وضع معاينة السيارة 360° — اسحب للدوران والعجلة للتقريب · اضغط بنزين (W / ↑) للعودة للقيادة تلقائياً
        </div>
      )}

      {/* Bottom area: Touch Controls (mobile/touch friendly) + Collapsible Unified Dock */}
      <div className="flex flex-col items-center gap-2">
        {/* Swapped controls row (explicit LTR so Steering is LEFT and Gas/Brake are RIGHT!) */}
        <div
          dir="ltr"
          className={`pointer-events-auto flex w-full items-end justify-between px-1 ${
            steerMode === 'wheel' ? '' : 'lg:hidden'
          }`}
        >
          {/* LEFT: Steering buttons OR interactive rotating Steering Wheel (دركسون) */}
          <div className="flex flex-col items-start gap-1.5">
            <button
              type="button"
              onClick={() => {
                setSteerMode((m) => (m === 'wheel' ? 'buttons' : 'wheel'));
                onSteerAxis(null);
              }}
              className="rounded-md border border-[rgba(235,213,180,0.22)] bg-[rgba(18,15,12,0.82)] px-2.5 py-1 text-[11px] font-medium text-[#e7c99b] hover:bg-[rgba(40,33,26,0.94)] cursor-pointer"
            >
              {steerMode === 'wheel' ? 'أزرار الالتفاف' : 'عرض الدركسون'}
            </button>

            {steerMode === 'wheel' ? (
              <SteeringWheelControl onSteer={onSteerAxis} />
            ) : (
              <div className="flex gap-2">
                <button
                  type="button"
                  aria-label="انعطاف يسار"
                  onPointerDown={() => onTouchControl('left', true)}
                  onPointerUp={() => onTouchControl('left', false)}
                  onPointerLeave={() => onTouchControl('left', false)}
                  onPointerCancel={() => onTouchControl('left', false)}
                  className="h-14 w-14 rounded-xl bg-[rgba(18,15,12,0.86)] border border-[rgba(235,213,180,0.22)] text-lg font-bold text-[#f5efe6] active:bg-[rgba(217,130,43,0.35)]"
                >
                  ←
                </button>
                <button
                  type="button"
                  aria-label="انعطاف يمين"
                  onPointerDown={() => onTouchControl('right', true)}
                  onPointerUp={() => onTouchControl('right', false)}
                  onPointerLeave={() => onTouchControl('right', false)}
                  onPointerCancel={() => onTouchControl('right', false)}
                  className="h-14 w-14 rounded-xl bg-[rgba(18,15,12,0.86)] border border-[rgba(235,213,180,0.22)] text-lg font-bold text-[#f5efe6] active:bg-[rgba(217,130,43,0.35)]"
                >
                  →
                </button>
              </div>
            )}
          </div>

          {/* RIGHT: Cruise Control quick pill + Brake & Throttle pedals */}
          <div className="flex flex-col items-end gap-1.5">
            <button
              type="button"
              onClick={onToggleCruise}
              className={`flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                hud.cruiseEnabled
                  ? 'border-[#22c55e] bg-[rgba(34,197,94,0.28)] text-[#bbf7d0]'
                  : 'border-[rgba(235,213,180,0.22)] bg-[rgba(18,15,12,0.82)] text-[#e7c99b]'
              }`}
            >
              <Gauge className="h-3.5 w-3.5" />
              {hud.cruiseEnabled ? `تلقائي ${hud.cruiseTargetKmh}` : 'سرعة تلقائية'}
            </button>

            <div className="flex gap-2">
              <button
                type="button"
                onPointerDown={() => onTouchControl('brake', true)}
                onPointerUp={() => onTouchControl('brake', false)}
                onPointerLeave={() => onTouchControl('brake', false)}
                onPointerCancel={() => onTouchControl('brake', false)}
                className="h-14 px-4 rounded-xl bg-[rgba(130,34,26,0.92)] border border-[rgba(255,180,170,0.22)] text-xs font-bold text-white active:bg-[#b91c1c]"
              >
                فرامل
              </button>
              <button
                type="button"
                onPointerDown={() => onTouchControl('throttle', true)}
                onPointerUp={() => onTouchControl('throttle', false)}
                onPointerLeave={() => onTouchControl('throttle', false)}
                onPointerCancel={() => onTouchControl('throttle', false)}
                className="h-14 px-5 rounded-xl bg-[#d9822b] text-xs font-bold text-[#14110e] active:bg-[#e5923d]"
              >
                بنزين
              </button>
            </div>
          </div>
        </div>

        {/* Collapse / Expand Handle */}
        <button
          onClick={onToggleDock}
          className="pointer-events-auto flex items-center gap-1.5 rounded-t-lg border border-b-0 border-[rgba(235,213,180,0.18)] bg-[rgba(18,15,12,0.88)] px-4 py-1 text-[11px] font-medium text-[#dfd3c2] hover:text-white transition-colors cursor-pointer"
        >
          {dockOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          <span>{dockOpen ? 'إخفاء لوحة التحكم' : 'إظهار لوحة التحكم'}</span>
        </button>

        {/* Unified Bottom Dock */}
        {dockOpen && (
          <div className="pointer-events-auto w-full max-w-[940px] bg-[rgba(18,15,12,0.90)] border border-[rgba(235,213,180,0.18)] rounded-xl p-3 flex flex-col gap-3">
            {/* Compact top row: Live gauges + Tab switcher */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Classic 1985 Speed / Gear / RPM readout */}
              <div className="flex items-center gap-4">
                <div className="flex items-baseline gap-1.5">
                  <span className="font-mono-num text-2xl md:text-3xl font-semibold text-[#f7f2ea] leading-none">
                    {hud.speedKmh}
                  </span>
                  <span className="text-[11px] text-[#b4a48f]">كم/س</span>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="font-mono-num text-xl font-bold text-[#d9822b] w-9 text-center">
                    {gearDisplay(hud.gearSelector, hud.gear)}
                  </span>
                  <div className="flex flex-col gap-1">
                    <div className="h-1.5 w-20 rounded-full bg-[rgba(255,255,255,0.1)] overflow-hidden">
                      <div
                        className={`h-full ${rpmPct > 84 ? 'bg-[#dc2626]' : 'bg-[#d9822b]'}`}
                        style={{ width: `${rpmPct}%` }}
                      />
                    </div>
                    <span className="text-[10px] font-mono-num text-[#a99b88] leading-none">
                      {hud.rpm} RPM
                    </span>
                  </div>
                </div>

                <div className="hidden sm:flex items-center gap-2 text-xs text-[#cbbda8] border-r border-[rgba(235,213,180,0.14)] pr-3">
                  <span>وقود {hud.fuelPct}%</span>
                  <span aria-hidden="true">·</span>
                  <span>ميل {hud.slopeDeg}°</span>
                  {hud.elevM !== undefined && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">{hud.elevM} م</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>
                    {hud.surface === 'bump'
                      ? 'مطب'
                      : hud.surface === 'pothole'
                      ? 'حفرة'
                      : hud.surface === 'dust'
                      ? 'ترابي'
                      : hud.roadSurfaceType === 'hairpin_patched'
                      ? 'إسفلت جبلي'
                      : hud.roadSurfaceType === 'mountain_worn'
                      ? 'طريق جبلي'
                      : 'إسفلت رئيسي'}
                  </span>
                </div>
              </div>

              {/* Tab Switcher */}
              <div className="flex items-center gap-1 bg-[rgba(255,255,255,0.05)] p-1 rounded-lg">
                {(
                  [
                    ['drive', 'القيادة'],
                    ['camera', 'الكاميرا'],
                    ['world', 'الأجواء والوقت'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => setDockTab(id)}
                    className={`px-3 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      dockTab === id
                        ? 'bg-[#d9822b] text-[#14110e]'
                        : 'text-[#dfd3c2] hover:bg-[rgba(255,255,255,0.08)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Active Tab Row */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(235,213,180,0.12)] pt-2.5">
              {dockTab === 'drive' && (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {/* Automatic Transmission P / R / N / D Selector */}
                    <div
                      className="flex items-center gap-0.5 rounded-md border border-[rgba(235,213,180,0.2)] bg-[rgba(255,255,255,0.04)] p-0.5"
                      role="group"
                      aria-label="ناقل الحركة الآلي"
                    >
                      {GEAR_SELECTORS.map((sel) => {
                        const active = hud.gearSelector === sel.id;
                        return (
                          <button
                            key={sel.id}
                            type="button"
                            onClick={() => onGearSelector(sel.id)}
                            title={sel.hintAr}
                            className={`px-2.5 py-1 rounded text-xs font-mono-num font-bold transition-colors cursor-pointer ${
                              active
                                ? sel.id === 'R'
                                  ? 'bg-[#dc2626] text-white'
                                  : sel.id === 'P'
                                  ? 'bg-[#e7c99b] text-[#14110e]'
                                  : 'bg-[#d9822b] text-[#14110e]'
                                : 'text-[#cbbda8] hover:bg-[rgba(255,255,255,0.08)]'
                            }`}
                          >
                            {sel.id}
                          </button>
                        );
                      })}
                    </div>
                    <button
                      onClick={onToggleEngine}
                      className={`flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium border cursor-pointer whitespace-nowrap ${
                        hud.engineOn
                          ? 'border-[#d9822b] bg-[rgba(217,130,43,0.18)] text-[#f7f2ea]'
                          : 'border-[rgba(235,213,180,0.2)] text-[#b8aa96]'
                      }`}
                    >
                      <Power className="h-3.5 w-3.5" />
                      {hud.engineOn ? 'المحرك يعمل' : 'تشغيل المحرك'}
                    </button>

                    {/* Cruise Control (السرعة التلقائية) */}
                    <div className="flex items-center gap-0.5 rounded-md border border-[rgba(235,213,180,0.2)] bg-[rgba(255,255,255,0.04)] p-0.5">
                      <button
                        type="button"
                        onClick={onToggleCruise}
                        title="تثبيت السرعة التلقائية (C)"
                        className={`flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium cursor-pointer whitespace-nowrap ${
                          hud.cruiseEnabled
                            ? 'bg-[#16a34a] text-white'
                            : 'text-[#dfd3c2] hover:bg-[rgba(255,255,255,0.08)]'
                        }`}
                      >
                        <Gauge className="h-3.5 w-3.5" />
                        {hud.cruiseEnabled ? `تلقائي ${hud.cruiseTargetKmh}` : 'سرعة تلقائية'}
                      </button>
                      {hud.cruiseEnabled && (
                        <>
                          <button
                            type="button"
                            onClick={() => onAdjustCruise(-5)}
                            aria-label="تقليل السرعة التلقائية"
                            className="px-1.5 py-1 rounded text-xs font-mono-num text-[#dfd3c2] hover:bg-[rgba(255,255,255,0.1)] cursor-pointer"
                          >
                            −
                          </button>
                          <button
                            type="button"
                            onClick={() => onAdjustCruise(5)}
                            aria-label="زيادة السرعة التلقائية"
                            className="px-1.5 py-1 rounded text-xs font-mono-num text-[#dfd3c2] hover:bg-[rgba(255,255,255,0.1)] cursor-pointer"
                          >
                            +
                          </button>
                        </>
                      )}
                    </div>

                    {/* Steering wheel vs buttons toggle */}
                    <button
                      type="button"
                      onClick={() => {
                        setSteerMode((m) => (m === 'wheel' ? 'buttons' : 'wheel'));
                        onSteerAxis(null);
                      }}
                      className={`px-2.5 py-1.5 rounded-md text-xs font-medium border cursor-pointer whitespace-nowrap ${
                        steerMode === 'wheel'
                          ? 'border-[#d9822b] bg-[rgba(217,130,43,0.22)] text-[#f7f2ea]'
                          : 'border-[rgba(235,213,180,0.2)] text-[#cbbda8] hover:bg-[rgba(255,255,255,0.08)]'
                      }`}
                    >
                      {steerMode === 'wheel' ? 'دركسون: ظاهر' : 'عرض الدركسون'}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={onCycleLights}
                      className={`flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium border cursor-pointer whitespace-nowrap ${
                        hud.headlights !== 'off'
                          ? 'border-[#f2b63d] bg-[rgba(242,182,61,0.18)] text-[#f7f2ea]'
                          : 'border-[rgba(235,213,180,0.2)] text-[#cbbda8]'
                      }`}
                    >
                      <Lightbulb className="h-3.5 w-3.5" />
                      {hud.headlights === 'off' ? 'مصابيح مغلقة' : hud.headlights === 'low' ? 'نور واطي' : 'نور عالي'}
                    </button>
                    <button
                      onClick={() => onIndicator('right')}
                      className={`px-2.5 py-1.5 rounded-md text-xs border cursor-pointer ${
                        hud.indicator === 'right'
                          ? 'border-[#f2b63d] bg-[rgba(242,182,61,0.22)] text-white'
                          : 'border-[rgba(235,213,180,0.2)] text-[#cbbda8]'
                      }`}
                    >
                      إشارة يمين
                    </button>
                    <button
                      onClick={() => onIndicator('left')}
                      className={`px-2.5 py-1.5 rounded-md text-xs border cursor-pointer ${
                        hud.indicator === 'left'
                          ? 'border-[#f2b63d] bg-[rgba(242,182,61,0.22)] text-white'
                          : 'border-[rgba(235,213,180,0.2)] text-[#cbbda8]'
                      }`}
                    >
                      إشارة يسار
                    </button>
                    <button
                      onClick={() => onIndicator('hazard')}
                      className={`px-2.5 py-1.5 rounded-md text-xs border cursor-pointer ${
                        hud.indicator === 'hazard'
                          ? 'border-[#dc2626] bg-[rgba(220,38,38,0.25)] text-white'
                          : 'border-[rgba(235,213,180,0.2)] text-[#cbbda8]'
                      }`}
                    >
                      فلشر
                    </button>
                    <button
                      onPointerDown={() => onHorn(true)}
                      onPointerUp={() => onHorn(false)}
                      onPointerLeave={() => onHorn(false)}
                      className="px-3 py-1.5 rounded-md text-xs border border-[rgba(235,213,180,0.2)] text-[#f5efe6] hover:bg-[rgba(255,255,255,0.08)] cursor-pointer"
                    >
                      بوق
                    </button>
                    <button
                      onClick={onReset}
                      aria-label="إعادة السيارة لنقطة الانطلاق"
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs border border-[rgba(235,213,180,0.2)] text-[#cbbda8] hover:text-white cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      إعادة
                    </button>
                  </div>
                </>
              )}

              {dockTab === 'camera' && (
                <div className="flex flex-wrap items-center gap-2 w-full justify-between">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Camera className="h-4 w-4 text-[#d9822b] ml-1" />
                    {CAMERA_OPTIONS.map((cam) => (
                      <button
                        key={cam.id}
                        onClick={() => onCamera(cam.id)}
                        className={`px-3 py-1.5 rounded-md text-xs font-medium border cursor-pointer whitespace-nowrap transition-colors ${
                          hud.cameraMode === cam.id
                            ? 'border-[#d9822b] bg-[#d9822b] text-[#14110e]'
                            : 'border-[rgba(235,213,180,0.2)] text-[#dfd3c2] hover:bg-[rgba(255,255,255,0.08)]'
                        }`}
                      >
                        {cam.label} ({cam.keyHint})
                      </button>
                    ))}
                  </div>
                  <span className="text-[11px] text-[#a99b88]">
                    {hud.cameraMode === 'inspection' || hud.cameraMode === 'free'
                      ? 'اسحب للدوران 360° · العجلة للتقريب · البنزين يعيد الكاميرا تلقائياً للقيادة'
                      : 'اضغط V للتنقل السريع بين زوايا التصوير'}
                  </span>
                </div>
              )}

              {dockTab === 'world' && (
                <div className="flex flex-col gap-2.5 w-full">
                  <div className="flex flex-wrap items-center justify-between gap-4 w-full">
                    <div className="flex items-center gap-1.5">
                      {TIME_PRESETS.map(({ id, label, Icon }) => (
                        <button
                          key={id}
                          onClick={() => onTimePreset(id)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border border-[rgba(235,213,180,0.2)] text-[#dfd3c2] hover:bg-[rgba(255,255,255,0.08)] cursor-pointer whitespace-nowrap"
                        >
                          <Icon className="h-3.5 w-3.5 text-[#d9822b]" />
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-3 flex-1 min-w-[200px] max-w-sm">
                      <span className="text-xs font-mono-num text-[#e7c99b] whitespace-nowrap">
                        {formatHour(hud.timeOfDay)}
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={23.95}
                        step={0.05}
                        value={hud.timeOfDay}
                        onChange={(e) => onTimeSlider(parseFloat(e.target.value))}
                        className="sim-slider w-full"
                        aria-label="الوقت خلال اليوم"
                      />
                    </div>
                  </div>

                  {/* Graphics controls: Volumetric Clouds, Motion Blur & Color Grading */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(235,213,180,0.1)] pt-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={onToggleClouds}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium border cursor-pointer whitespace-nowrap ${
                          hud.cloudsEnabled
                            ? 'border-[#d9822b] bg-[rgba(217,130,43,0.18)] text-[#f7f2ea]'
                            : 'border-[rgba(235,213,180,0.18)] text-[#b8aa96]'
                        }`}
                      >
                        غيوم حجمية: {hud.cloudsEnabled ? 'تفعيل' : 'إيقاف'}
                      </button>
                      <button
                        type="button"
                        onClick={onToggleMotionBlur}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium border cursor-pointer whitespace-nowrap ${
                          hud.motionBlurEnabled
                            ? 'border-[#d9822b] bg-[rgba(217,130,43,0.18)] text-[#f7f2ea]'
                            : 'border-[rgba(235,213,180,0.18)] text-[#b8aa96]'
                        }`}
                      >
                        ضبابية الحركة: {hud.motionBlurEnabled ? 'تفعيل' : 'إيقاف'}
                      </button>
                    </div>

                    <div className="flex items-center gap-1 bg-[rgba(255,255,255,0.04)] p-0.5 rounded-md border border-[rgba(235,213,180,0.15)]">
                      {COLOR_GRADE_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onColorGrade(opt.id)}
                          className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer whitespace-nowrap ${
                            hud.colorGrade === opt.id
                              ? 'bg-[#d9822b] text-[#14110e]'
                              : 'text-[#cbbda8] hover:bg-[rgba(255,255,255,0.08)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
