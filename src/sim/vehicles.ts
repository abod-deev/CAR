import { DEFAULT_FJ60_PHYSICS, type VehiclePhysicsConfig } from './physics';

export type VehicleAvailability =
  | 'bundled'          // Real GLB is bundled inside public/models/ and verified ready
  | 'awaiting_glb'     // Downloadable CC license on Sketchfab (auth required) — drop GLB into public/models/
  | 'restricted';      // Non-downloadable / Editorial license on Sketchfab

export interface VehicleRegistryEntry {
  id: string;
  nameAr: string;
  shortNameAr: string;
  modelName: string;
  year: number;
  availability: VehicleAvailability;
  statusLabelAr: string;
  glbUrl: string;
  sourceUrl: string;
  author: string;
  license: string;
  faces: number;
  vertices: number | null;
  hasRoofRack: boolean;
  targetLengthM: number;
  physics: VehiclePhysicsConfig;
  notesAr: string;
}

/**
 * Central Vehicle Registry for Toyota Land Cruiser models.
 * Every entry keeps exact source metadata, verified Sketchfab API license status,
 * face/vertex counts, independent physics specs, and drop-in public/models/*.glb paths.
 */
export const VEHICLE_REGISTRY: VehicleRegistryEntry[] = [
  {
    id: 'lc300_2022',
    nameAr: 'تويوتا لاندكروزر 300 VXR',
    shortNameAr: 'LC300 2022',
    modelName: '2022 Toyota Land Cruiser 300 VX.R',
    year: 2022,
    availability: 'bundled',
    statusLabelAr: 'جاهزة (GLB)',
    glbUrl: '/models/lc300_2022.glb',
    sourceUrl: 'https://sketchfab.com/3d-models/2022-toyota-land-cruiser-300-vxr-3dfcd7904cdb4e52afa3ce59fa59e1a5',
    author: 'Ddiaz Design',
    license: 'CC-BY-NC-SA-4.0',
    faces: 408529,
    vertices: 297071,
    hasRoofRack: false,
    targetLengthM: 4.985,
    physics: {
      massKg: 2560,
      wheelRadius: 0.415,
      wheelbase: 2.85,
      trackHalf: 0.90,
      maxSteerRad: 0.50,
      torqueScale: 1.65,
      suspensionStiffness: 0.92,
    },
    notesAr: 'النموذج الحقيقي المدمج لسيارة تويوتا لاندكروزر 300 VX.R موديل 2022 بدون شنطات سفر.',
  },
  {
    id: 'fj60_1985',
    nameAr: 'تويوتا لاندكروزر FJ60',
    shortNameAr: 'FJ60 1985',
    modelName: 'Toyota Land Cruiser FJ60',
    year: 1985,
    availability: 'bundled',
    statusLabelAr: 'جاهزة (GLB)',
    glbUrl: '/models/fj60_1985.glb',
    sourceUrl: 'https://sketchfab.com/3d-models/toyota-land-cruiser-91b5815c64eb43b0a88f6fdb9df774e4',
    author: 'Renafox',
    license: 'CC-BY-NC-4.0',
    faces: 4398,
    vertices: null,
    hasRoofRack: true,
    targetLengthM: 4.675,
    physics: DEFAULT_FJ60_PHYSICS,
    notesAr: 'النموذج الأساسي المدمج مع حامل السقف والأمتعة اليمنية المضبوطة على انحناء السقف الفعلي.',
  },
  {
    id: 'lc76_2016',
    nameAr: 'تويوتا لاندكروزر شاص 76',
    shortNameAr: 'LC76 2016',
    modelName: 'Toyota Land Cruiser 2016 76',
    year: 2016,
    availability: 'awaiting_glb',
    statusLabelAr: 'بانتظار ملف GLB',
    glbUrl: '/models/lc76_2016.glb',
    sourceUrl: 'https://sketchfab.com/3d-models/toyota-land-cruiser-2016-76-194b33a136f947b8aec574936aa8681e',
    author: 'DR1KING100K',
    license: 'CC BY 4.0',
    faces: 300250,
    vertices: 162009,
    hasRoofRack: false,
    targetLengthM: 4.86,
    physics: {
      massKg: 2150,
      wheelRadius: 0.41,
      wheelbase: 2.73,
      trackHalf: 0.85,
      maxSteerRad: 0.54,
      torqueScale: 1.24,
      suspensionStiffness: 1.15,
    },
    notesAr: 'متاح للتنزيل برخصة CC BY 4.0 عبر حساب Sketchfab. ضع الملف في public/models/lc76_2016.glb لتفعيله.',
  },
  {
    id: 'fj40_1976',
    nameAr: 'تويوتا لاندكروزر FJ40',
    shortNameAr: 'FJ40 1976',
    modelName: '1976 Toyota Land Cruiser FJ40',
    year: 1976,
    availability: 'awaiting_glb',
    statusLabelAr: 'بانتظار ملف GLB',
    glbUrl: '/models/fj40_1976.glb',
    sourceUrl: 'https://sketchfab.com/3d-models/1976-toyota-land-cruiser-fj40-a4e58b09ce48444ca6164834c310880d',
    author: 'tonielpro520',
    license: 'CC BY 4.0',
    faces: 177769,
    vertices: 96681,
    hasRoofRack: false,
    targetLengthM: 3.92,
    physics: {
      massKg: 1720,
      wheelRadius: 0.39,
      wheelbase: 2.28,
      trackHalf: 0.78,
      maxSteerRad: 0.60,
      torqueScale: 0.92,
      suspensionStiffness: 1.22,
    },
    notesAr: 'متاح للتنزيل برخصة CC BY 4.0 عبر حساب Sketchfab. ضع الملف في public/models/fj40_1976.glb لتفعيله.',
  },
  {
    id: 'lc2018_vxr',
    nameAr: 'تويوتا لاندكروزر 2018 VXR',
    shortNameAr: 'LC200 2018',
    modelName: '2018 Toyota Land Cruiser VX.R',
    year: 2018,
    availability: 'bundled',
    statusLabelAr: 'جاهزة (GLB)',
    glbUrl: '/models/lc2018_vxr.glb',
    sourceUrl: 'https://sketchfab.com/3d-models/2018-toyota-land-cruiser-vxr-8f87374a7b3640b6970d8c784e10ce5d',
    author: 'OUTPISTON',
    license: 'CC-BY-NC-SA-4.0',
    faces: 204501,
    vertices: 190326,
    hasRoofRack: false,
    targetLengthM: 4.95,
    physics: {
      massKg: 2620,
      wheelRadius: 0.41,
      wheelbase: 2.85,
      trackHalf: 0.89,
      maxSteerRad: 0.50,
      torqueScale: 1.54,
      suspensionStiffness: 0.96,
    },
    notesAr: 'النموذج الحقيقي المدمج لسيارة تويوتا لاندكروزر 2018 VX.R بدون شنطات سفر.',
  },
  {
    id: 'lc2021',
    nameAr: 'تويوتا لاندكروزر 2021',
    shortNameAr: 'LC200 2021',
    modelName: 'Toyota Land Cruiser 2021',
    year: 2021,
    availability: 'restricted',
    statusLabelAr: 'غير متاح للتنزيل',
    glbUrl: '/models/lc2021.glb',
    sourceUrl: 'https://sketchfab.com/3d-models/toyota-land-cruiser-2021-58934d346fd345e8a08cd1fdf01015ce',
    author: 'SQUIR3D',
    license: 'Editorial',
    faces: 1462061,
    vertices: 761189,
    hasRoofRack: false,
    targetLengthM: 4.95,
    physics: {
      massKg: 2640,
      wheelRadius: 0.41,
      wheelbase: 2.85,
      trackHalf: 0.89,
      maxSteerRad: 0.50,
      torqueScale: 1.52,
      suspensionStiffness: 0.95,
    },
    notesAr: 'مقيد على Sketchfab (isDownloadable: false، ترخيص Editorial، 1.46 مليون مضلع). غير مدمج حفاظاً على الحقوق.',
  },
];

export const DEFAULT_VEHICLE_ID = 'lc300_2022';

export function getVehicleEntry(id: string): VehicleRegistryEntry {
  return VEHICLE_REGISTRY.find((v) => v.id === id) ?? VEHICLE_REGISTRY[0];
}

/**
 * Runtime HEAD probe to discover which drop-in GLB files actually exist in public/models/.
 */
export async function checkVehicleModelAvailability(): Promise<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  await Promise.all(
    VEHICLE_REGISTRY.map(async (entry) => {
      if (entry.availability === 'restricted') {
        result[entry.id] = false;
        return;
      }
      try {
        const res = await fetch(entry.glbUrl, { method: 'HEAD' });
        const ct = res.headers.get('content-type') || '';
        result[entry.id] = res.ok && !ct.includes('text/html');
      } catch {
        result[entry.id] = false;
      }
    }),
  );
  return result;
}
