/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import { HudOverlay } from './components/HudOverlay';
import { YemenDrivingEngine } from './sim/engine';
import type { HudSnapshot, SimulationControls } from './sim/types';
import { checkVehicleModelAvailability, DEFAULT_VEHICLE_ID } from './sim/vehicles';

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  paused: false,
  speedKmh: 0,
  rpm: 750,
  gear: 0,
  gearSelector: 'P',
  transmissionMode: 'auto',
  engineOn: true,
  stalled: false,
  fuelPct: 86,
  distanceMeters: 0,
  totalMeters: 3120,
  progressPct: 0,
  elapsedSeconds: 0,
  currentLandmarkAr: 'مدرسة العلاء — الظهرين',
  nextLandmarkAr: 'الحرف',
  nextLandmarkDistM: 680,
  cameraMode: 'third_person',
  inspectionActive: false,
  timeOfDay: 8.4,
  autoCycleTime: false,
  headlights: 'off',
  indicator: 'off',
  muted: false,
  slopeDeg: 0,
  roadBankDeg: 0,
  roadCurvatureDeg: 0,
  roadSurfaceType: 'highway',
  surface: 'asphalt',
  collisionFlash: 0,
  steeringDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  reachedSpeedMax: 0,
  gpsLat: 13.37872,
  gpsLon: 44.29162,
  elevM: 1045,
  vehicleId: DEFAULT_VEHICLE_ID,
  vehicleNameAr: 'تويوتا لاندكروزر 300 VXR',
  cruiseEnabled: false,
  cruiseTargetKmh: 40,
  worldX: 0,
  worldZ: 0,
  yawRad: 0,
  motionBlurEnabled: true,
  cloudsEnabled: true,
  colorGrade: 'natural',
  spawnS: 22,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<YemenDrivingEngine | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [dockOpen, setDockOpen] = useState(true);
  const [contextLost, setContextLost] = useState(false);
  const [availableVehicles, setAvailableVehicles] = useState<Record<string, boolean>>({
    [DEFAULT_VEHICLE_ID]: true,
  });

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const engine = new YemenDrivingEngine(el, setHud, setContextLost);
    engineRef.current = engine;

    let cancelled = false;
    void checkVehicleModelAvailability().then((map) => {
      if (!cancelled) setAvailableVehicles(map);
    });

    const onKeyH = (e: KeyboardEvent) => {
      if (e.code === 'KeyH') {
        setDockOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyH);

    return () => {
      cancelled = true;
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
        availableVehicles={availableVehicles}
        onSelectVehicle={(id) => void engineRef.current?.selectVehicle(id)}
        onToggleDock={() => setDockOpen((prev) => !prev)}
        onStart={() => engineRef.current?.startDriving()}
        onPause={() => engineRef.current?.pauseSimulation()}
        onResume={() => engineRef.current?.resumeSimulation()}
        onHome={() => engineRef.current?.returnToHome()}
        onReset={() => engineRef.current?.resetToStart()}
        onCamera={(m) => engineRef.current?.setCameraMode(m)}
        onTimePreset={(p) => engineRef.current?.setTimePreset(p)}
        onTimeSlider={(h) => engineRef.current?.setTimeOfDay(h)}
        onToggleEngine={() => engineRef.current?.toggleEngine()}
        onCycleLights={() => engineRef.current?.cycleHeadlights()}
        onIndicator={(mode) => engineRef.current?.toggleIndicator(mode)}
        onHorn={(on) => engineRef.current?.triggerHorn(on)}
        onToggleMute={() => engineRef.current?.toggleMute()}
        onTouchControl={(key: keyof SimulationControls, active: boolean) =>
          engineRef.current?.setTouchControl(key, active)
        }
        onSteerAxis={(axis) => engineRef.current?.setSteerAxis(axis)}
        onToggleCruise={() => engineRef.current?.toggleCruiseControl()}
        onAdjustCruise={(deltaKmh) => engineRef.current?.adjustCruiseSpeed(deltaKmh)}
        onToggleMotionBlur={() => engineRef.current?.setMotionBlurEnabled(!hud.motionBlurEnabled)}
        onToggleClouds={() => engineRef.current?.setCloudsEnabled(!hud.cloudsEnabled)}
        onColorGrade={(preset) => engineRef.current?.setColorGrade(preset)}
        onSelectStartS={(s, startNow) => engineRef.current?.setStartLocation(s, startNow)}
      />
    </main>
  );
}
