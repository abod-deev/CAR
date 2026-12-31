export type CameraMode =
  | 'third_person'
  | 'first_person'
  | 'dashboard'
  | 'cinematic'
  | 'inspection'
  | 'free';

export type TransmissionMode = 'manual' | 'auto';

export type GearSelector = 'P' | 'R' | 'N' | 'D';

export type GamePhase = 'title' | 'driving' | 'arrived';

export type TimePreset = 'morning' | 'midday' | 'sunset' | 'night';

export type HeadlightMode = 'off' | 'low' | 'high';

export type IndicatorMode = 'off' | 'left' | 'right' | 'hazard';

export type ColorGradePreset = 'cinematic' | 'warm' | 'natural' | 'cool';

export interface RouteLandmark {
  id: string;
  nameAr: string;
  s: number; // distance along real 1:1 road spline in meters
  descriptionAr: string;
}

export const ROUTE_LANDMARKS: RouteLandmark[] = [
  {
    id: 'al_ala_school',
    nameAr: 'مدرسة العلاء — الظهرين',
    s: 0,
    descriptionAr: 'نقطة البداية — 13.3460°N, 44.2394°E (1,689 م)',
  },
  {
    id: 'al_harf',
    nameAr: 'الحرف',
    s: 680,
    descriptionAr: 'قرية الحرف بمحاذاة الطريق — 13.3475°N, 44.2360°E',
  },
  {
    id: 'al_zibyayn',
    nameAr: 'الظبيين — الأديبة',
    s: 1380,
    descriptionAr: 'الطريق الريفي الصاعد غرب عزلة الظهرين',
  },
  {
    id: 'al_isnad',
    nameAr: 'الإسناد — نجد علي',
    s: 2350,
    descriptionAr: 'الانعطاف الشرقي نحو مرتفع مدرسة الجيل الجديد',
  },
  {
    id: 'al_jeel_school',
    nameAr: 'مدرسة الجيل الجديد',
    s: 3094,
    descriptionAr: 'نقطة النهاية — 13.3550°N, 44.2445°E (1,676 م)',
  },
];

export interface SimulationControls {
  throttle: boolean;
  brake: boolean;
  left: boolean;
  right: boolean;
  handbrake: boolean;
  clutch: boolean;
  steerAxis?: number | null; // Optional analog steering [-1 right .. +1 left] from touch steering wheel
  cruiseEnabled?: boolean;
  cruiseTargetMs?: number;
}

export interface HudSnapshot {
  phase: GamePhase;
  paused: boolean;
  speedKmh: number;
  rpm: number;
  gear: number; // -1 = R, 0 = N, 1..5 internal auto gear
  gearSelector: GearSelector;
  transmissionMode: TransmissionMode;
  engineOn: boolean;
  stalled: boolean;
  fuelPct: number;
  distanceMeters: number;
  totalMeters: number;
  progressPct: number;
  elapsedSeconds: number;
  currentLandmarkAr: string;
  nextLandmarkAr: string;
  nextLandmarkDistM: number;
  cameraMode: CameraMode;
  inspectionActive: boolean;
  timeOfDay: number; // 0..24 hours
  autoCycleTime: boolean;
  headlights: HeadlightMode;
  indicator: IndicatorMode;
  muted: boolean;
  slopeDeg: number;
  roadBankDeg: number;
  roadCurvatureDeg: number;
  roadSurfaceType: 'highway' | 'mountain_worn' | 'hairpin_patched';
  surface: 'asphalt' | 'bump' | 'pothole' | 'dust';
  collisionFlash: number;
  steeringDeg: number;
  pitchDeg: number;
  rollDeg: number;
  reachedSpeedMax: number;
  gpsLat?: number;
  gpsLon?: number;
  elevM?: number;
  vehicleId?: string;
  vehicleNameAr?: string;
  vehicleNoticeAr?: string;
  cruiseEnabled: boolean;
  cruiseTargetKmh: number;
  worldX: number;
  worldZ: number;
  yawRad: number;
  motionBlurEnabled: boolean;
  cloudsEnabled: boolean;
  colorGrade: ColorGradePreset;
  spawnS: number;
}
