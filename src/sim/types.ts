export type CameraMode =
  | 'third_person'
  | 'first_person'
  | 'dashboard'
  | 'cinematic'
  | 'free';

export type TransmissionMode = 'manual' | 'auto';

export type GamePhase = 'title' | 'driving' | 'arrived';

export type TimePreset = 'morning' | 'midday' | 'sunset' | 'night';

export type HeadlightMode = 'off' | 'low' | 'high';

export type IndicatorMode = 'off' | 'left' | 'right' | 'hazard';

export interface RouteLandmark {
  id: string;
  nameAr: string;
  s: number; // distance along road spline in meters
  descriptionAr: string;
}

export const ROUTE_LANDMARKS: RouteLandmark[] = [
  {
    id: 'start_station',
    nameAr: 'محطة الشيخ صادق المشجاب',
    s: 0,
    descriptionAr: 'نقطة الانطلاق — محطة الوقود الرئيسية',
  },
  {
    id: 'souq_corner',
    nameAr: 'سوق المشجاب الشعبي',
    s: 280,
    descriptionAr: 'تقاطع المحلات التجارية والأسواق المحلية',
  },
  {
    id: 'mosque_junction',
    nameAr: 'جولة المسجد القديم',
    s: 560,
    descriptionAr: 'مفترق الطرق والأحياء السكنية الصنعانية',
  },
  {
    id: 'dhahrain_rise',
    nameAr: 'طلعة الظهرين',
    s: 820,
    descriptionAr: 'صعود تدريجي بإطلالة على تلال صنعاء',
  },
  {
    id: 'al_ola_school',
    nameAr: 'مدرسة العُلا الظهرين',
    s: 1095,
    descriptionAr: 'الوجهة النهائية — البوابة الرئيسية للمدرسة',
  },
];

export interface SimulationControls {
  throttle: boolean;
  brake: boolean;
  left: boolean;
  right: boolean;
  handbrake: boolean;
  clutch: boolean;
}

export interface HudSnapshot {
  phase: GamePhase;
  speedKmh: number;
  rpm: number;
  gear: number; // -1 = R, 0 = N, 1..4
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
  timeOfDay: number; // 0..24 hours
  autoCycleTime: boolean;
  headlights: HeadlightMode;
  indicator: IndicatorMode;
  muted: boolean;
  slopeDeg: number;
  surface: 'asphalt' | 'bump' | 'pothole' | 'dust';
  collisionFlash: number;
  steeringDeg: number;
  pitchDeg: number;
  rollDeg: number;
  reachedSpeedMax: number;
}
