import {
  Camera,
  ChevronDown,
  ChevronUp,
  Compass,
  Lightbulb,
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
import type {
  CameraMode,
  HudSnapshot,
  IndicatorMode,
  SimulationControls,
  TimePreset,
} from '../sim/types';

interface HudOverlayProps {
  hud: HudSnapshot;
  dockOpen: boolean;
  onToggleDock: () => void;
  onStart: () => void;
  onReset: () => void;
  onCamera: (mode: CameraMode) => void;
  onTimePreset: (preset: TimePreset) => void;
  onTimeSlider: (hour: number) => void;
  onToggleTransmission: () => void;
  onShift: (delta: 1 | -1) => void;
  onToggleEngine: () => void;
  onCycleLights: () => void;
  onIndicator: (mode: IndicatorMode) => void;
  onHorn: (on: boolean) => void;
  onToggleMute: () => void;
  onTouchControl: (key: keyof SimulationControls, active: boolean) => void;
}

const CAMERA_OPTIONS: { id: CameraMode; label: string; keyHint: string }[] = [
  { id: 'third_person', label: 'خلفية', keyHint: '1' },
  { id: 'first_person', label: 'السائق', keyHint: '2' },
  { id: 'dashboard', label: 'الطبلون', keyHint: '3' },
  { id: 'cinematic', label: 'سينمائية', keyHint: '4' },
  { id: 'free', label: 'حرة', keyHint: '5' },
];

const TIME_PRESETS: { id: TimePreset; label: string; Icon: typeof Sun }[] = [
  { id: 'morning', label: 'صباح', Icon: Sunrise },
  { id: 'midday', label: 'ظهيرة', Icon: Sun },
  { id: 'sunset', label: 'غروب', Icon: Sunset },
  { id: 'night', label: 'ليل', Icon: Moon },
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

function gearLabel(gear: number): string {
  if (gear === -1) return 'R';
  if (gear === 0) return 'N';
  return String(gear);
}

export function HudOverlay({
  hud,
  dockOpen,
  onToggleDock,
  onStart,
  onReset,
  onCamera,
  onTimePreset,
  onTimeSlider,
  onToggleTransmission,
  onShift,
  onToggleEngine,
  onCycleLights,
  onIndicator,
  onHorn,
  onToggleMute,
  onTouchControl,
}: HudOverlayProps) {
  const [dockTab, setDockTab] = useState<'drive' | 'camera' | 'world'>('drive');

  // --- Title Overlay over Live 3D Showcase ---
  if (hud.phase === 'title') {
    return (
      <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-6 md:p-10">
        {/* Top editorial title mark */}
        <header className="pointer-events-auto flex items-start justify-between gap-6">
          <div className="bg-[rgba(18,15,12,0.78)] border border-[rgba(235,213,180,0.18)] rounded-xl px-6 py-4 max-w-xl">
            <p className="text-xs font-medium text-[#e7c99b] tracking-wide mb-1">
              الجمهورية اليمنية · صنعاء · تويوتا لاندكروزر 1985
            </p>
            <h1 className="font-display text-2xl md:text-4xl font-extrabold text-[#f7f2ea] leading-tight">
              محاكي القيادة في صنعاء
            </h1>
            <p className="text-sm md:text-base text-[#d5c8b6] mt-2 leading-relaxed">
              انطلق من محطة الشيخ صادق المشجاب وصولاً إلى مدرسة العُلا الظهرين عبر أحياء صنعاء التقليدية.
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
        <div className="pointer-events-auto mx-auto w-full max-w-2xl bg-[rgba(18,15,12,0.88)] border border-[rgba(235,213,180,0.18)] rounded-2xl p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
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

            <button
              onClick={onStart}
              className="font-display bg-[#d9822b] hover:bg-[#e5923d] text-[#14110e] font-bold text-sm md:text-base px-8 py-2.5 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              ابدأ القيادة
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#b8aa96] border-t border-[rgba(235,213,180,0.12)] pt-3">
            <span>القيادة: WASD أو الأسهم</span>
            <span aria-hidden="true">·</span>
            <span>الكاميرا: V أو 1–5</span>
            <span aria-hidden="true">·</span>
            <span>المصابيح: L</span>
            <span aria-hidden="true">·</span>
            <span>البوق: F</span>
            <span aria-hidden="true">·</span>
            <span>ناقل الحركة: Shift / Ctrl</span>
          </div>
        </div>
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
            وصلت إلى مدرسة العُلا الظهرين
          </h2>
          <p className="text-sm text-[#cbbda8] mt-2">
            أتممت المسار من محطة الشيخ صادق المشجاب بسيارة لاندكروزر 1985 بأمان.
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
              onClick={() => onCamera('free')}
              className="border border-[rgba(235,213,180,0.28)] hover:bg-[rgba(255,255,255,0.08)] text-[#f5efe6] font-medium text-sm px-5 py-2.5 rounded-lg transition-colors cursor-pointer"
            >
              معاينة حرة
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

      {/* Minimal Top Bar: Route Progress + Unboxed Current / Next Landmark */}
      <header className="pointer-events-auto mx-auto w-full max-w-3xl bg-[rgba(18,15,12,0.82)] border border-[rgba(235,213,180,0.16)] rounded-xl px-4 py-2.5">
        <div className="flex items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Compass className="h-4 w-4 text-[#d9822b] shrink-0" />
            <span className="font-display font-bold text-[#f7f2ea] truncate">
              {hud.currentLandmarkAr}
            </span>
            <span className="text-[#8e806e]" aria-hidden="true">→</span>
            <span className="text-[#d6c8b4] truncate hidden sm:inline">
              {hud.nextLandmarkAr}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0 font-mono-num text-[#e7c99b]">
            <span>{hud.nextLandmarkDistM} م</span>
            <span className="text-[#6d6254]" aria-hidden="true">·</span>
            <span>{formatDuration(hud.elapsedSeconds)}</span>
            <span className="text-[#6d6254]" aria-hidden="true">·</span>
            <span>{formatHour(hud.timeOfDay)}</span>
            <button
              onClick={onToggleMute}
              aria-label={hud.muted ? 'تشغيل الصوت' : 'كتم الصوت'}
              className="ml-1 text-[#dfd3c2] hover:text-white cursor-pointer"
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

      {/* Bottom area: Touch Controls (mobile/touch friendly) + Collapsible Unified Dock */}
      <div className="flex flex-col items-center gap-2">
        {/* Compact touch controls strictly on small screens */}
        <div className="pointer-events-auto flex w-full items-end justify-between px-1 md:hidden">
          <div className="flex gap-2">
            <button
              onPointerDown={() => onTouchControl('right', true)}
              onPointerUp={() => onTouchControl('right', false)}
              onPointerLeave={() => onTouchControl('right', false)}
              className="h-14 w-14 rounded-xl bg-[rgba(18,15,12,0.85)] border border-[rgba(235,213,180,0.2)] text-lg font-bold text-[#f5efe6]"
            >
              →
            </button>
            <button
              onPointerDown={() => onTouchControl('left', true)}
              onPointerUp={() => onTouchControl('left', false)}
              onPointerLeave={() => onTouchControl('left', false)}
              className="h-14 w-14 rounded-xl bg-[rgba(18,15,12,0.85)] border border-[rgba(235,213,180,0.2)] text-lg font-bold text-[#f5efe6]"
            >
              ←
            </button>
          </div>
          <div className="flex gap-2">
            <button
              onPointerDown={() => onTouchControl('brake', true)}
              onPointerUp={() => onTouchControl('brake', false)}
              onPointerLeave={() => onTouchControl('brake', false)}
              className="h-14 px-4 rounded-xl bg-[rgba(130,34,26,0.9)] border border-[rgba(255,180,170,0.2)] text-xs font-bold text-white"
            >
              فرامل
            </button>
            <button
              onPointerDown={() => onTouchControl('throttle', true)}
              onPointerUp={() => onTouchControl('throttle', false)}
              onPointerLeave={() => onTouchControl('throttle', false)}
              className="h-14 px-5 rounded-xl bg-[#d9822b] text-xs font-bold text-[#14110e]"
            >
              بنزين
            </button>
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
                  <span className="font-mono-num text-xl font-bold text-[#d9822b] w-6 text-center">
                    {gearLabel(hud.gear)}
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
                  <span aria-hidden="true">·</span>
                  <span>
                    {hud.surface === 'bump'
                      ? 'مطب'
                      : hud.surface === 'pothole'
                      ? 'حفرة'
                      : hud.surface === 'dust'
                      ? 'ترابي'
                      : 'إسفلت'}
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
                    <button
                      onClick={onToggleTransmission}
                      className="px-3 py-1.5 rounded-md text-xs font-medium border border-[rgba(235,213,180,0.2)] text-[#f5efe6] hover:bg-[rgba(255,255,255,0.08)] cursor-pointer whitespace-nowrap"
                    >
                      ناقل: {hud.transmissionMode === 'auto' ? 'آلي' : 'يدوي'}
                    </button>
                    <button
                      onClick={() => onShift(-1)}
                      className="px-2.5 py-1.5 rounded-md text-xs font-mono-num border border-[rgba(235,213,180,0.2)] text-[#f5efe6] hover:bg-[rgba(255,255,255,0.08)] cursor-pointer"
                    >
                      − غيار
                    </button>
                    <button
                      onClick={() => onShift(1)}
                      className="px-2.5 py-1.5 rounded-md text-xs font-mono-num border border-[rgba(235,213,180,0.2)] text-[#f5efe6] hover:bg-[rgba(255,255,255,0.08)] cursor-pointer"
                    >
                      + غيار
                    </button>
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
                    {hud.cameraMode === 'free'
                      ? 'اسحب بالماوس للدوران حول السيارة · العجلة للتقريب'
                      : 'اضغط V للتنقل السريع بين زوايا التصوير'}
                  </span>
                </div>
              )}

              {dockTab === 'world' && (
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
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
