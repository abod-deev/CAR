/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import { HudOverlay } from './components/HudOverlay';
import { YemenDrivingEngine } from './sim/engine';
import type { HudSnapshot, SimulationControls } from './sim/types';

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  speedKmh: 0,
  rpm: 750,
  gear: 1,
  transmissionMode: 'auto',
  engineOn: true,
  stalled: false,
  fuelPct: 86,
  distanceMeters: 0,
  totalMeters: 1081,
  progressPct: 0,
  elapsedSeconds: 0,
  currentLandmarkAr: 'محطة الشيخ صادق المشجاب',
  nextLandmarkAr: 'سوق المشجاب الشعبي',
  nextLandmarkDistM: 266,
  cameraMode: 'third_person',
  timeOfDay: 8.4,
  autoCycleTime: false,
  headlights: 'off',
  indicator: 'off',
  muted: false,
  slopeDeg: 0,
  surface: 'asphalt',
  collisionFlash: 0,
  steeringDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  reachedSpeedMax: 0,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<YemenDrivingEngine | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [dockOpen, setDockOpen] = useState(true);
  const [contextLost, setContextLost] = useState(false);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const engine = new YemenDrivingEngine(el, setHud, setContextLost);
    engineRef.current = engine;

    const onKeyH = (e: KeyboardEvent) => {
      if (e.code === 'KeyH') {
        setDockOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyH);

    return () => {
      window.removeEventListener('keydown', onKeyH);
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#12100e]">
      {/* Isolated WebGL canvas mount outside React HUD updates */}
      <div ref={mountRef} className="absolute inset-0 h-full w-full" />

      {contextLost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12100e] p-6 text-center">
          <div className="max-w-md rounded-xl border border-[rgba(235,213,180,0.2)] bg-[#1c1814] p-6">
            <h2 className="font-display text-lg font-bold text-[#f7f2ea]">
              انقطع سياق الرسوميات ثلاثية الأبعاد
            </h2>
            <p className="mt-2 text-sm text-[#cbbda8]">
              يرجى إعادة تحميل الصفحة لاستعادة عرض محاكي القيادة.
            </p>
          </div>
        </div>
      )}

      <HudOverlay
        hud={hud}
        dockOpen={dockOpen}
        onToggleDock={() => setDockOpen((prev) => !prev)}
        onStart={() => engineRef.current?.startDriving()}
        onReset={() => engineRef.current?.resetToStart()}
        onCamera={(m) => engineRef.current?.setCameraMode(m)}
        onTimePreset={(p) => engineRef.current?.setTimePreset(p)}
        onTimeSlider={(h) => engineRef.current?.setTimeOfDay(h)}
        onToggleTransmission={() => {
          const next = hud.transmissionMode === 'auto' ? 'manual' : 'auto';
          engineRef.current?.setTransmissionMode(next);
        }}
        onShift={(d) => engineRef.current?.shiftGear(d)}
        onToggleEngine={() => engineRef.current?.toggleEngine()}
        onCycleLights={() => engineRef.current?.cycleHeadlights()}
        onIndicator={(mode) => engineRef.current?.toggleIndicator(mode)}
        onHorn={(on) => engineRef.current?.triggerHorn(on)}
        onToggleMute={() => engineRef.current?.toggleMute()}
        onTouchControl={(key: keyof SimulationControls, active: boolean) =>
          engineRef.current?.setTouchControl(key, active)
        }
      />
    </main>
  );
}
