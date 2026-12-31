import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createStreetActors } from './actors';
import { VehicleAudio } from './audio';
import { DustSystem } from './dust';
import { buildSanaaEnvironment } from './environment';
import { loadLocalPbrAssets, type PbrAssetLibrary } from './pbrAssets';
import { buildLandCruiser1985 } from './landCruiser';
import { attachExternalGlbToRig, tryLoadExternalFj60Glb } from './vehicleLoader';
import {
  canShiftSelectorTo,
  createInitialVehicleState,
  stepVehiclePhysics,
  type VehiclePhysicsState,
} from './physics';
import {
  DESTINATION_S,
  getRealGpsAtS,
  groundHeightAt,
  roadBankAt,
  roadCurvatureAt,
  roadSurfaceZoneAt,
  START_S,
} from './road';
import { createTextureLibrary } from './textures';
import { DEFAULT_VEHICLE_ID, getVehicleEntry } from './vehicles';
import { createAtmosphereSystem, type AtmosphereSystem } from './atmosphere';
import { createPostProcessingPipeline, type PostProcessingPipeline } from './postProcessing';
import {
  ROUTE_LANDMARKS,
  type CameraMode,
  type ColorGradePreset,
  type GamePhase,
  type GearSelector,
  type HeadlightMode,
  type HudSnapshot,
  type IndicatorMode,
  type SimulationControls,
  type TimePreset,
} from './types';

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

// Pre-allocated math helpers for zero GC in the animation loop
const _camDesiredPos = new THREE.Vector3();
const _camDesiredLook = new THREE.Vector3();
const _camLookCurrent = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _localPos = new THREE.Vector3();
const _prevCamFwd = new THREE.Vector3(0, 0, -1);
const _currCamFwd = new THREE.Vector3(0, 0, -1);
const _camWorldPos = new THREE.Vector3();
const _vehPos = new THREE.Vector3();
const _camEuler = new THREE.Euler(0, 0, 0, 'ZXY');
const _camLookLocal = new THREE.Vector3();

export class YemenDrivingEngine {
  private container: HTMLElement;
  private onHudUpdate: (snapshot: HudSnapshot) => void;
  private onContextLost?: (lost: boolean) => void;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private isSoftwareGl: boolean;

  private textures: ReturnType<typeof createTextureLibrary>;
  private pbrAssets: PbrAssetLibrary;
  private env: ReturnType<typeof buildSanaaEnvironment>;
  private car: ReturnType<typeof buildLandCruiser1985>;
  private actors: ReturnType<typeof createStreetActors>;
  private dust: DustSystem;
  private audio = new VehicleAudio();

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private atmosphere: AtmosphereSystem;
  private postFx: PostProcessingPipeline;
  private fog: THREE.FogExp2;
  private lastSunsetFactor = 0.2;
  private lastNightFactor = 0;

  private vehicle: VehiclePhysicsState;
  private input: SimulationControls = {
    throttle: false,
    brake: false,
    left: false,
    right: false,
    handbrake: false,
    clutch: false,
    steerAxis: null,
    cruiseEnabled: false,
    cruiseTargetMs: 40 / 3.6,
  };
  private honking = false;

  private phase: GamePhase = 'title';
  private paused = false;
  private cameraMode: CameraMode = 'third_person';
  private timeOfDay = 8.4; // Crisp Sana'a golden morning by default!
  private autoCycleTime = false;
  private headlights: HeadlightMode = 'off';
  private indicator: IndicatorMode = 'off';
  private elapsedSeconds = 0;
  private blinkTimer = 0;
  private dustTimer = 0;
  private exhaustTimer = 0;
  private hudTimer = 0;
  private cinAngle = 0.65;
  private flagBaseVerts: Float32Array;
  private arrivalPlayed = false;

  private activeVehicleId = DEFAULT_VEHICLE_ID;
  private vehicleNoticeAr = '';
  private vehicleSwitchSeq = 0;
  private spawnS = START_S;

  // Smooth transition state when auto-returning from inspection/free camera on throttle
  private camReturnActive = false;
  private camReturnT = 0;
  private camReturnStartPos = new THREE.Vector3();
  private camReturnStartLook = new THREE.Vector3();

  private frameId = 0;
  private lastTime = 0;
  private disposed = false;

  constructor(
    container: HTMLElement,
    onHudUpdate: (snapshot: HudSnapshot) => void,
    onContextLost?: (lost: boolean) => void,
  ) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.onContextLost = onContextLost;
    this.isSoftwareGl = detectSoftwareGl();

    const w = Math.max(320, container.clientWidth);
    const h = Math.max(240, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.90;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored, false);

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0xc4b7a2, 0.00050);
    this.scene.fog = this.fog;

    // Mandatory studio environment reflection (RoomEnvironment)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(58, w / h, 0.14, 3600);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.07;
    this.controls.enablePan = false;
    this.controls.minDistance = 3.2;
    this.controls.maxDistance = 16;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.enabled = false;

    // Physically inspired Rayleigh + Mie Atmospheric Scattering & Raymarched Volumetric Clouds
    this.atmosphere = createAtmosphereSystem(this.isSoftwareGl);
    this.scene.add(this.atmosphere.group);

    // Grounded natural outdoor rig (restrained key sun + calm sky/earth hemisphere fill)
    this.hemiLight = new THREE.HemisphereLight(0x8fb4d8, 0x5e4c3a, 0.46);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xf4e6ce, 1.62);
    this.sunLight.castShadow = !this.isSoftwareGl;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 160;
    const d = 42;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Build textures, local CC0 PBR assets, world, hero Land Cruiser, traffic & dust
    this.textures = createTextureLibrary(this.renderer);
    this.pbrAssets = loadLocalPbrAssets(this.renderer);
    this.env = buildSanaaEnvironment(this.textures, this.pbrAssets, this.isSoftwareGl);
    this.scene.add(this.env.group);

    this.flagBaseVerts = new Float32Array((this.env.flagMesh.geometry.attributes.position as THREE.BufferAttribute).array);

    this.car = buildLandCruiser1985(this.textures, this.isSoftwareGl);
    // Keep roof rack & luggage hidden by default unless the default vehicle supports it
    const initRack = this.car.bodyGroup.getObjectByName('FJ60_RoofRackAndLuggage');
    if (initRack && !getVehicleEntry(DEFAULT_VEHICLE_ID).hasRoofRack) {
      initRack.visible = false;
    }
    this.scene.add(this.car.root);

    // Load default bundled Land Cruiser 300 2022 GLB on startup
    void this.selectVehicle(DEFAULT_VEHICLE_ID);

    this.actors = createStreetActors(this.textures, this.renderer.capabilities.getMaxAnisotropy());
    this.scene.add(this.actors.group);

    this.dust = new DustSystem(this.textures.dustMap, 96);
    this.scene.add(this.dust.group);

    this.vehicle = createInitialVehicleState(this.spawnS, undefined, getVehicleEntry(this.activeVehicleId).physics);
    this.syncVehicleTransform();
    this.applyTimeOfDay(0);

    // Initial heroic front-3/4 showcase camera framing the parked Land Cruiser 2022
    const initAngle = this.vehicle.yaw + Math.PI + 0.68;
    this.camera.position.set(
      this.vehicle.x + Math.sin(initAngle) * 6.8,
      this.vehicle.y + 2.35,
      this.vehicle.z + Math.cos(initAngle) * 6.8,
    );
    _camLookCurrent.set(this.vehicle.x, this.vehicle.y + 1.15, this.vehicle.z);
    this.camera.lookAt(_camLookCurrent);
    this.camera.getWorldDirection(_prevCamFwd);

    // HDR Post-Processing (Bloom + Speed/Turn Motion Blur + ACES Filmic Color Grading)
    this.postFx = createPostProcessingPipeline(
      this.renderer,
      this.scene,
      this.camera,
      w,
      h,
      this.isSoftwareGl,
    );

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.clearAllInputs);
    window.addEventListener('pagehide', this.clearAllInputs);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.pushHudSnapshot();
    this.lastTime = performance.now();
    this.tick();
  }

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    this.onContextLost?.(true);
  };

  private handleContextRestored = () => {
    this.onContextLost?.(false);
  };

  private handleResize = () => {
    if (this.disposed) return;
    const w = Math.max(320, this.container.clientWidth);
    const h = Math.max(240, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.postFx.resize(w, h, this.renderer.getPixelRatio());
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    if (
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      code === 'Space'
    ) {
      e.preventDefault();
    }

    if (code === 'Escape' || code === 'KeyP') {
      if (this.phase === 'driving') {
        e.preventDefault();
        this.togglePause();
      }
      return;
    }

    if (this.paused) {
      return;
    }

    if (this.phase === 'title' && (code === 'Enter' || code === 'KeyW' || code === 'ArrowUp')) {
      this.startDriving();
    }

    switch (code) {
      case 'KeyW':
      case 'ArrowUp':
        this.input.throttle = true;
        this.autoReturnFromInspection();
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.input.brake = true;
        if (this.input.cruiseEnabled) {
          this.input.cruiseEnabled = false;
          this.pushHudSnapshot();
        }
        break;
      case 'KeyA':
      case 'ArrowLeft':
        this.input.left = true;
        break;
      case 'KeyD':
      case 'ArrowRight':
        this.input.right = true;
        break;
      case 'Space':
        this.input.handbrake = true;
        if (this.input.cruiseEnabled) {
          this.input.cruiseEnabled = false;
          this.pushHudSnapshot();
        }
        break;
      case 'KeyC':
        this.toggleCruiseControl();
        break;
      case 'KeyQ':
        this.toggleIndicator('left');
        break;
      case 'KeyE':
        this.toggleIndicator('right');
        break;
      case 'KeyG':
        this.toggleIndicator('hazard');
        break;
      case 'KeyL':
        this.cycleHeadlights();
        break;
      case 'KeyI':
        this.toggleEngine();
        break;
      case 'KeyF':
        this.triggerHorn(true);
        break;
      case 'KeyV':
        this.cycleCamera();
        break;
      case 'Digit1':
        this.setCameraMode('third_person');
        break;
      case 'Digit2':
        this.setCameraMode('first_person');
        break;
      case 'Digit3':
        this.setCameraMode('dashboard');
        break;
      case 'Digit4':
        this.setCameraMode('cinematic');
        break;
      case 'Digit5':
        this.setCameraMode('inspection');
        break;
      case 'Digit6':
        this.setCameraMode('free');
        break;
      case 'KeyR':
        this.resetToStart();
        break;
      case 'KeyM':
        this.toggleMute();
        break;
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        this.input.throttle = false;
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.input.brake = false;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        this.input.left = false;
        break;
      case 'KeyD':
      case 'ArrowRight':
        this.input.right = false;
        break;
      case 'Space':
        this.input.handbrake = false;
        break;
      case 'KeyK':
        this.input.clutch = false;
        break;
      case 'KeyF':
        this.honking = false;
        break;
    }
  };

  private clearAllInputs = (): void => {
    this.input.throttle = false;
    this.input.brake = false;
    this.input.left = false;
    this.input.right = false;
    this.input.handbrake = false;
    this.input.clutch = false;
    this.input.steerAxis = null;
    this.honking = false;
  };

  private handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.clearAllInputs();
    }
  };

  // --- Public UI API ---
  public startDriving(): void {
    this.audio.unlock();
    this.paused = false;
    this.audio.setPaused(false);
    this.clearAllInputs();
    if (!this.vehicle.engineOn) {
      this.vehicle.engineOn = true;
      this.vehicle.stalled = false;
    }
    if (this.vehicle.gearSelector === 'P') {
      // Ready in Neutral until Gas (D) or Brake-hold (R) is pressed — zero unintended creep
      this.vehicle.gearSelector = 'N';
      this.vehicle.gear = 0;
    }
    this.audio.playStarter();
    this.phase = 'driving';
    this.lastTime = performance.now();
    this.pushHudSnapshot();
  }

  public pauseSimulation(): void {
    if (this.phase !== 'driving' || this.paused) return;
    this.paused = true;
    this.clearAllInputs();
    this.controls.enabled = false;
    this.audio.setPaused(true);
    this.pushHudSnapshot();
  }

  public resumeSimulation(): void {
    if (!this.paused) return;
    this.paused = false;
    this.clearAllInputs();
    this.lastTime = performance.now();
    this.controls.enabled = this.cameraMode === 'inspection' || this.cameraMode === 'free';
    this.audio.setPaused(false);
    this.pushHudSnapshot();
  }

  public togglePause(): void {
    if (this.paused) {
      this.resumeSimulation();
    } else {
      this.pauseSimulation();
    }
  }

  public returnToHome(): void {
    this.paused = false;
    this.clearAllInputs();
    this.input.cruiseEnabled = false;
    this.phase = 'title';
    this.cameraMode = 'third_person';
    this.controls.enabled = false;
    this.camReturnActive = false;
    this.elapsedSeconds = 0;
    this.arrivalPlayed = false;
    this.dust.clear();
    this.vehicle = createInitialVehicleState(this.spawnS, undefined, getVehicleEntry(this.activeVehicleId).physics);
    this.vehicle.gearSelector = 'P';
    this.vehicle.gear = 0;

    this.cinAngle = 0.65;
    const showcaseAngle = this.vehicle.yaw + Math.PI + this.cinAngle;
    const cx = this.vehicle.x + Math.sin(showcaseAngle) * 6.8;
    const cz = this.vehicle.z + Math.cos(showcaseAngle) * 6.8;
    const minG = groundHeightAt(cx, cz, this.vehicle.s).y + 0.7;
    this.camera.position.set(cx, Math.max(minG, this.vehicle.y + 2.35), cz);
    _camLookCurrent.set(this.vehicle.x, this.vehicle.y + 1.15, this.vehicle.z);
    this.camera.lookAt(_camLookCurrent);
    this.camera.fov = 58;
    this.camera.updateProjectionMatrix();

    this.syncVehicleTransform();
    this.audio.setPaused(false);
    this.audio.update(0, 0, 0, false, 'asphalt');
    this.lastTime = performance.now();
    this.pushHudSnapshot();
  }

  public setStartLocation(s: number, startDrivingNow = false): void {
    const clamped = THREE.MathUtils.clamp(s, START_S, DESTINATION_S);
    this.spawnS = clamped;
    this.paused = false;
    this.audio.setPaused(false);
    this.vehicle = createInitialVehicleState(clamped, undefined, getVehicleEntry(this.activeVehicleId).physics);
    this.clearAllInputs();
    this.input.cruiseEnabled = false;
    this.elapsedSeconds = 0;
    this.arrivalPlayed = false;
    this.camReturnActive = false;
    this.dust.clear();
    this.camera.fov = 58;
    this.camera.updateProjectionMatrix();

    const shouldDrive = startDrivingNow || this.phase === 'driving' || this.phase === 'arrived';
    if (shouldDrive) {
      this.audio.unlock();
      // Start calmly stopped in Neutral ready for two-pedal input (Gas -> D, Brake-hold -> R)
      this.vehicle.gearSelector = 'N';
      this.vehicle.gear = 0;
      this.phase = 'driving';
      this.setCameraMode('third_person');
      const fX = -Math.sin(this.vehicle.yaw);
      const fZ = -Math.cos(this.vehicle.yaw);
      const camX = this.vehicle.x - fX * 7.4;
      const camZ = this.vehicle.z - fZ * 7.4;
      const minG = groundHeightAt(camX, camZ, this.vehicle.s).y + 0.65;
      this.camera.position.set(camX, Math.max(minG, this.vehicle.y + 3.15), camZ);
      _camLookCurrent.set(this.vehicle.x + fX * 7.0, this.vehicle.y + 1.55, this.vehicle.z + fZ * 7.0);
      this.camera.lookAt(_camLookCurrent);
      this.audio.playStarter();
    } else {
      const showcaseAngle = this.vehicle.yaw + Math.PI + 0.68;
      const cx = this.vehicle.x + Math.sin(showcaseAngle) * 6.8;
      const cz = this.vehicle.z + Math.cos(showcaseAngle) * 6.8;
      const minG = groundHeightAt(cx, cz, this.vehicle.s).y + 0.7;
      this.camera.position.set(cx, Math.max(minG, this.vehicle.y + 2.35), cz);
      _camLookCurrent.set(this.vehicle.x, this.vehicle.y + 1.15, this.vehicle.z);
      this.camera.lookAt(_camLookCurrent);
    }

    this.syncVehicleTransform();
    this.lastTime = performance.now();
    this.pushHudSnapshot();
  }

  public resetToStart(): void {
    this.setStartLocation(this.spawnS, true);
  }

  public async selectVehicle(vehicleId: string): Promise<void> {
    const seq = ++this.vehicleSwitchSeq;
    const entry = getVehicleEntry(vehicleId);
    if (entry.availability === 'restricted') {
      this.vehicleNoticeAr = `${entry.shortNameAr}: غير متاح للتنزيل (ترخيص ${entry.license})`;
      this.pushHudSnapshot();
      return;
    }

    const loaded = await tryLoadExternalFj60Glb(
      entry.glbUrl,
      this.renderer.capabilities.getMaxAnisotropy(),
      entry.targetLengthM,
    );
    if (this.disposed || seq !== this.vehicleSwitchSeq) {
      if (loaded) {
        loaded.scene.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            (o as THREE.Mesh).geometry.dispose();
          }
        });
      }
      return;
    }

    if (loaded) {
      this.activeVehicleId = entry.id;
      this.vehicleNoticeAr = '';
      const isFj60 = entry.id === 'fj60_1985';
      attachExternalGlbToRig(this.car, loaded, {
        showRoofRack: isFj60 && entry.hasRoofRack,
        isFj60,
      });
      this.pushHudSnapshot();
    } else if (entry.id !== DEFAULT_VEHICLE_ID) {
      this.vehicleNoticeAr = `ملف ${entry.glbUrl} غير مضاف بعد — تم الإبقاء على FJ60 1985.`;
      this.pushHudSnapshot();
    }
  }

  public setTouchControl(key: keyof SimulationControls, active: boolean): void {
    if (key === 'steerAxis' || key === 'cruiseTargetMs' || key === 'cruiseEnabled') return;
    if (this.paused) {
      this.input[key] = false;
      return;
    }
    if (active) {
      this.audio.unlock();
    }
    this.input[key] = active;
    if (key === 'throttle' && active) {
      this.autoReturnFromInspection();
    }
    if ((key === 'brake' || key === 'handbrake') && active && this.input.cruiseEnabled) {
      this.input.cruiseEnabled = false;
      this.pushHudSnapshot();
    }
  }

  public setSteerAxis(axis: number | null): void {
    if (this.paused) {
      this.input.steerAxis = null;
      return;
    }
    this.input.steerAxis = axis === null ? null : THREE.MathUtils.clamp(axis, -1, 1);
  }

  public toggleCruiseControl(): void {
    if (this.paused) return;
    this.audio.unlock();
    if (this.phase !== 'driving') return;
    if (this.input.cruiseEnabled) {
      this.input.cruiseEnabled = false;
      this.pushHudSnapshot();
      return;
    }
    if (!this.vehicle.engineOn) {
      this.vehicle.engineOn = true;
      this.vehicle.stalled = false;
      this.audio.playStarter();
    }
    if (this.vehicle.gearSelector !== 'D') {
      if (canShiftSelectorTo(this.vehicle.speed, 'D')) {
        this.vehicle.gearSelector = 'D';
        this.vehicle.gear = Math.max(1, this.vehicle.gear);
        this.audio.playGearShift();
      } else {
        return;
      }
    }
    const currentMs = Math.abs(this.vehicle.speed);
    this.input.cruiseTargetMs =
      currentMs >= 4.2 ? THREE.MathUtils.clamp(currentMs, 20 / 3.6, 110 / 3.6) : 40 / 3.6;
    this.input.cruiseEnabled = true;
    this.autoReturnFromInspection();
    this.pushHudSnapshot();
  }

  public adjustCruiseSpeed(deltaKmh: number): void {
    const curKmh = Math.round((this.input.cruiseTargetMs ?? 40 / 3.6) * 3.6);
    const nextKmh = THREE.MathUtils.clamp(curKmh + deltaKmh, 20, 110);
    this.input.cruiseTargetMs = nextKmh / 3.6;
    this.pushHudSnapshot();
  }

  private autoReturnFromInspection(): void {
    if (this.phase !== 'driving') return;
    if (this.cameraMode !== 'inspection' && this.cameraMode !== 'free') return;
    this.camReturnStartPos.copy(this.camera.position);
    this.camReturnStartLook.copy(this.controls.target);
    this.camReturnT = 0;
    this.camReturnActive = true;
    this.cameraMode = 'third_person';
    this.controls.enabled = false;
    this.pushHudSnapshot();
  }

  public setCameraMode(mode: CameraMode): void {
    const prevMode = this.cameraMode;
    this.cameraMode = mode;
    const isOrbit = mode === 'inspection' || mode === 'free';
    this.controls.enabled = isOrbit;

    if (mode === 'inspection') {
      this.camReturnActive = false;
      this.controls.minDistance = 3.2;
      this.controls.maxDistance = 16;
      this.controls.maxPolarAngle = Math.PI * 0.495;
      this.controls.target.set(this.vehicle.x, this.vehicle.y + 1.25, this.vehicle.z);
      // Place camera cleanly at a heroic front-quarter view outside the vehicle body if not already orbiting
      if (prevMode !== 'inspection' && prevMode !== 'free') {
        const angle = this.vehicle.yaw + Math.PI + 0.68;
        const dist = 6.2;
        const cx = this.vehicle.x + Math.sin(angle) * dist;
        const cz = this.vehicle.z + Math.cos(angle) * dist;
        const minGnd = groundHeightAt(cx, cz, this.vehicle.s).y + 0.65;
        this.camera.position.set(cx, Math.max(minGnd, this.vehicle.y + 2.35), cz);
      }
      this.controls.update();
    } else if (mode === 'free') {
      this.camReturnActive = false;
      this.controls.minDistance = 3.0;
      this.controls.maxDistance = 32;
      this.controls.maxPolarAngle = Math.PI * 0.495;
      this.controls.target.set(this.vehicle.x, this.vehicle.y + 1.35, this.vehicle.z);
      this.controls.update();
    } else if (prevMode === 'inspection' || prevMode === 'free') {
      // Smooth transition back to driving camera whenever leaving orbit modes
      this.camReturnStartPos.copy(this.camera.position);
      this.camReturnStartLook.copy(this.controls.target);
      this.camReturnT = 0;
      this.camReturnActive = true;
    } else {
      this.camReturnActive = false;
    }
    this.pushHudSnapshot();
  }

  public cycleCamera(): void {
    const order: CameraMode[] = ['third_person', 'first_person', 'dashboard', 'cinematic', 'inspection', 'free'];
    const next = order[(order.indexOf(this.cameraMode) + 1) % order.length];
    this.setCameraMode(next);
  }

  public setGearSelector(selector: GearSelector): void {
    this.audio.unlock();
    if (this.vehicle.gearSelector === selector) return;
    // Enforce safety interlock preventing hazardous P/R lockups at driving speeds
    if (!canShiftSelectorTo(this.vehicle.speed, selector)) {
      return;
    }
    this.vehicle.gearSelector = selector;
    this.vehicle.transmissionMode = 'auto';
    if (selector !== 'D' && this.input.cruiseEnabled) {
      this.input.cruiseEnabled = false;
    }
    if (selector === 'P' || selector === 'N') {
      this.vehicle.gear = 0;
    } else if (selector === 'R') {
      this.vehicle.gear = -1;
    } else {
      this.vehicle.gear = Math.max(1, this.vehicle.gear);
    }
    this.audio.playGearShift();
    this.pushHudSnapshot();
  }

  public toggleEngine(): void {
    this.audio.unlock();
    this.vehicle.engineOn = !this.vehicle.engineOn;
    if (this.vehicle.engineOn) {
      this.vehicle.stalled = false;
      this.audio.playStarter();
    } else {
      this.input.cruiseEnabled = false;
    }
    this.pushHudSnapshot();
  }

  public cycleHeadlights(): void {
    const order: HeadlightMode[] = ['off', 'low', 'high'];
    this.headlights = order[(order.indexOf(this.headlights) + 1) % order.length];
    this.pushHudSnapshot();
  }

  public toggleIndicator(mode: IndicatorMode): void {
    this.indicator = this.indicator === mode ? 'off' : mode;
    this.pushHudSnapshot();
  }

  public triggerHorn(on: boolean): void {
    if (this.paused) {
      this.honking = false;
      return;
    }
    this.honking = on;
    if (on) this.audio.playHorn(true);
  }

  public setTimePreset(preset: TimePreset): void {
    const map: Record<TimePreset, number> = {
      morning: 7.9,
      midday: 12.6,
      sunset: 17.85,
      night: 22.2,
    };
    this.timeOfDay = map[preset];
    this.autoCycleTime = false;
    if (preset === 'night' && this.headlights === 'off') {
      this.headlights = 'low';
    }
    this.pushHudSnapshot();
  }

  public setTimeOfDay(hour: number): void {
    this.timeOfDay = Math.max(0, Math.min(24, hour));
    this.pushHudSnapshot();
  }

  public setAutoCycleTime(enabled: boolean): void {
    this.autoCycleTime = enabled;
    this.pushHudSnapshot();
  }

  public toggleMute(): void {
    this.audio.setMuted(!this.audio.muted);
    this.pushHudSnapshot();
  }

  public setMotionBlurEnabled(enabled: boolean): void {
    this.postFx.setMotionBlurEnabled(enabled);
    this.pushHudSnapshot();
  }

  public setCloudsEnabled(enabled: boolean): void {
    this.atmosphere.setCloudsEnabled(enabled);
    this.pushHudSnapshot();
  }

  public setColorGrade(preset: ColorGradePreset): void {
    this.postFx.setGradePreset(preset);
    this.pushHudSnapshot();
  }

  // --- Dynamic Sana'a 24h Atmospheric Scattering, Volumetric Clouds & Lighting ---
  private applyTimeOfDay(dt: number, elapsedSec = performance.now() / 1000): number {
    if (this.autoCycleTime && this.phase === 'driving') {
      this.timeOfDay = (this.timeOfDay + dt * 0.25) % 24;
    }

    _camWorldPos.copy(this.camera.position);
    _vehPos.set(this.vehicle.x, this.vehicle.y, this.vehicle.z);
    const atmo = this.atmosphere.update(this.timeOfDay, elapsedSec, _camWorldPos, _vehPos);
    this.lastNightFactor = atmo.nightFactor;
    this.lastSunsetFactor = atmo.sunsetFactor;

    this.fog.color.copy(atmo.fogColor);
    this.fog.density = atmo.fogDensity;

    // Sun/Moon directional light follows player smoothly so shadows remain razor-sharp everywhere
    const sunRadius = 96;
    this.sunLight.position.set(
      this.vehicle.x + atmo.sunDirection.x * sunRadius,
      this.vehicle.y + Math.max(20, Math.abs(atmo.sunDirection.y) * sunRadius + 14),
      this.vehicle.z + atmo.sunDirection.z * sunRadius,
    );
    this.sunLight.target.position.set(this.vehicle.x, this.vehicle.y, this.vehicle.z);
    this.sunLight.color.copy(atmo.sunColor);
    this.sunLight.intensity = atmo.sunIntensity;

    this.hemiLight.color.copy(atmo.hemiSky);
    this.hemiLight.groundColor.copy(atmo.hemiGround);
    this.hemiLight.intensity = atmo.hemiIntensity;

    // Keep PBR studio environment reflection subdued so tarmac & mountains stay rich and never wash out
    this.scene.environmentIntensity = THREE.MathUtils.lerp(0.34, 0.14, atmo.nightFactor);

    this.env.setNightFactor(atmo.nightFactor);
    return atmo.nightFactor;
  }

  private syncVehicleTransform(): void {
    const v = this.vehicle;
    this.car.root.position.set(v.x, v.y, v.z);
    this.car.root.rotation.order = 'YXZ';
    this.car.root.rotation.y = v.yaw;

    // Sprung body pitch & roll (weight transfer + bumps)
    this.car.bodyGroup.rotation.order = 'ZXY';
    this.car.bodyGroup.rotation.x = v.pitch;
    this.car.bodyGroup.rotation.z = v.roll;
    this.car.bodyGroup.position.y = v.heave;

    // Ground contact shadow hugs the road plane slope/bank beneath the vehicle
    this.car.contactShadow.rotation.order = 'ZXY';
    this.car.contactShadow.rotation.x = v.roadPitch;
    this.car.contactShadow.rotation.z = v.roadRoll;
    this.car.contactShadow.position.y = 0.032;

    // Secondary luggage sway over bumps & corners (clamped for tightly strapped cargo)
    this.car.luggageGroup.rotation.x = THREE.MathUtils.clamp(v.luggagePitch * 0.22, -0.022, 0.022);
    this.car.luggageGroup.rotation.z = THREE.MathUtils.clamp(v.luggageRoll * 0.22, -0.024, 0.024);

    // Four wheels compress vertically & rotate accurately
    for (let i = 0; i < 4; i++) {
      const w = this.car.wheels[i];
      w.pivot.position.y = w.restY + v.wheelY[i];
      if (w.isFront) {
        w.pivot.rotation.y = v.steerAngle;
      }
      w.spin.rotation.x = v.wheelSpin;
    }

    // Dashboard steering wheel, needles, gear lever
    this.car.updateGauges(v.speed * 3.6, v.rpm, v.steerAngle, v.gear);
  }

  private updateCamera(dt: number, elapsedSec: number): void {
    const v = this.vehicle;
    _fwd.set(-Math.sin(v.yaw), 0, -Math.cos(v.yaw));
    _right.set(Math.cos(v.yaw), 0, -Math.sin(v.yaw));

    if (this.phase === 'title') {
      // Heroic front-quarter showcase orbit centered cleanly on the selected Land Cruiser
      this.cinAngle += dt * 0.20;
      const orbitAngle = v.yaw + Math.PI + this.cinAngle;
      const cx = v.x + Math.sin(orbitAngle) * 6.8;
      const cz = v.z + Math.cos(orbitAngle) * 6.8;
      const minG = groundHeightAt(cx, cz, v.s).y + 0.72;
      _camDesiredPos.set(cx, Math.max(minG, v.y + 2.35), cz);
      _camDesiredLook.set(v.x, v.y + 1.15, v.z);
      this.camera.position.lerp(_camDesiredPos, 1 - Math.exp(-3.5 * dt));
      _camLookCurrent.lerp(_camDesiredLook, 1 - Math.exp(-4.0 * dt));
      this.camera.lookAt(_camLookCurrent);
      return;
    }

    if (this.cameraMode === 'inspection' || this.cameraMode === 'free') {
      const targetY = this.cameraMode === 'inspection' ? v.y + 1.25 : v.y + 1.35;
      this.controls.target.lerp(
        _camDesiredLook.set(v.x, targetY, v.z),
        1 - Math.exp(-8 * dt),
      );
      this.controls.update();

      // Strictly keep orbit camera outside the vehicle body AND above the real terrain/road surface
      const dx = this.camera.position.x - v.x;
      const dy = this.camera.position.y - targetY;
      const dz = this.camera.position.z - v.z;
      const dist = Math.hypot(dx, dy, dz);
      const minHullDist = this.cameraMode === 'inspection' ? 3.2 : 3.0;
      if (dist < minHullDist && dist > 0.001) {
        const s = minHullDist / dist;
        this.camera.position.set(v.x + dx * s, targetY + dy * s, v.z + dz * s);
      }

      const camGroundY = groundHeightAt(this.camera.position.x, this.camera.position.z, v.s).y;
      const minCamY = camGroundY + 0.55;
      if (this.camera.position.y < minCamY) {
        this.camera.position.y = minCamY;
      }
      return;
    }

    if (this.cameraMode === 'first_person') {
      // Driver seat left side (LHD) moved rigidly with pitched/rolled sprung cabin frame (prevents headrest occlusion on -22° downhills)
      _camEuler.set(v.pitch, 0, v.roll, 'ZXY');
      _localPos.copy(this.car.driverEyeLocal).applyEuler(_camEuler);
      _localPos.y += v.heave;
      _localPos.applyAxisAngle(THREE.Object3D.DEFAULT_UP, v.yaw);
      _camDesiredPos.set(v.x + _localPos.x, v.y + _localPos.y, v.z + _localPos.z);

      _camLookLocal
        .set(
          this.car.driverEyeLocal.x - v.steerAngle * 3.8,
          this.car.driverEyeLocal.y - 0.5,
          this.car.driverEyeLocal.z - 24,
        )
        .applyEuler(_camEuler);
      _camLookLocal.y += v.heave;
      _camLookLocal.applyAxisAngle(THREE.Object3D.DEFAULT_UP, v.yaw);
      _camDesiredLook.set(v.x + _camLookLocal.x, v.y + _camLookLocal.y, v.z + _camLookLocal.z);
      this.camera.position.copy(_camDesiredPos);
      this.camera.lookAt(_camDesiredLook);
      return;
    }

    if (this.cameraMode === 'dashboard') {
      // Classic cockpit view moved rigidly with pitched/rolled sprung cabin frame
      _camEuler.set(v.pitch, 0, v.roll, 'ZXY');
      _localPos.copy(this.car.dashCamLocal).applyEuler(_camEuler);
      _localPos.y += v.heave;
      _localPos.applyAxisAngle(THREE.Object3D.DEFAULT_UP, v.yaw);
      _camDesiredPos.set(v.x + _localPos.x, v.y + _localPos.y, v.z + _localPos.z);

      _camLookLocal
        .set(this.car.dashCamLocal.x, this.car.dashCamLocal.y - 1.15, this.car.dashCamLocal.z - 16)
        .applyEuler(_camEuler);
      _camLookLocal.y += v.heave;
      _camLookLocal.applyAxisAngle(THREE.Object3D.DEFAULT_UP, v.yaw);
      _camDesiredLook.set(v.x + _camLookLocal.x, v.y + _camLookLocal.y, v.z + _camLookLocal.z);
      this.camera.position.copy(_camDesiredPos);
      this.camera.lookAt(_camDesiredLook);
      return;
    }

    if (this.cameraMode === 'cinematic') {
      // Exterior dramatic side-rear angle showing roof luggage, straps, wheels & street life
      const sway = Math.sin(elapsedSec * 0.25) * 0.6;
      const angle = v.yaw + Math.PI + 0.72 + sway;
      _camDesiredPos.set(
        v.x + Math.sin(angle) * 6.4,
        v.y + 2.75,
        v.z + Math.cos(angle) * 6.4,
      );
      _camDesiredLook.set(v.x, v.y + 1.48, v.z);
      this.camera.position.lerp(_camDesiredPos, 1 - Math.exp(-4.2 * dt));
      _camLookCurrent.lerp(_camDesiredLook, 1 - Math.exp(-6.0 * dt));
      this.camera.lookAt(_camLookCurrent);
      return;
    }

    // Default Third-Person Chase Camera (dynamic distance + subtle FOV widening with speed)
    const speedNorm = Math.min(1, Math.abs(v.speed) / 26);
    const chaseDist = 7.4 + speedNorm * 1.4;
    const chaseHeight = 3.15 + speedNorm * 0.28;
    _camDesiredPos.set(
      v.x - _fwd.x * chaseDist,
      v.y + chaseHeight,
      v.z - _fwd.z * chaseDist,
    );
    const chaseGroundMin = groundHeightAt(_camDesiredPos.x, _camDesiredPos.z, v.s).y + 0.65;
    if (_camDesiredPos.y < chaseGroundMin) {
      _camDesiredPos.y = chaseGroundMin;
    }
    _camDesiredLook.set(
      v.x + _fwd.x * 7.0,
      v.y + 1.55 + Math.sin(v.pitch) * 5.0,
      v.z + _fwd.z * 7.0,
    );

    if (this.camReturnActive) {
      // Smooth cubic ease-out transition back from inspection/free camera with zero jump
      this.camReturnT = Math.min(1, this.camReturnT + dt / 0.62);
      const ease = 1 - (1 - this.camReturnT) ** 3;
      this.camera.position.lerpVectors(this.camReturnStartPos, _camDesiredPos, ease);
      _camLookCurrent.lerpVectors(this.camReturnStartLook, _camDesiredLook, ease);
      const safeY = groundHeightAt(this.camera.position.x, this.camera.position.z, v.s).y + 0.55;
      if (this.camera.position.y < safeY) this.camera.position.y = safeY;
      if (this.camReturnT >= 1) {
        this.camReturnActive = false;
      }
    } else {
      const smoothPos = 1 - Math.exp(-6.8 * dt);
      const smoothLook = 1 - Math.exp(-9.5 * dt);
      this.camera.position.lerp(_camDesiredPos, smoothPos);
      _camLookCurrent.lerp(_camDesiredLook, smoothLook);
    }
    this.camera.lookAt(_camLookCurrent);

    const targetFov = 58 + speedNorm * 9;
    if (Math.abs(this.camera.fov - targetFov) > 0.1) {
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 4, dt);
      this.camera.updateProjectionMatrix();
    }
  }

  private animateFlagAndBeacon(elapsedSec: number): void {
    // Gentle highland breeze waving Yemen national flag at مدرسة العُلا الظهرين
    const geo = this.env.flagMesh.geometry;
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const bx = this.flagBaseVerts[i * 3];
      const by = this.flagBaseVerts[i * 3 + 1];
      const wave = Math.sin(elapsedSec * 4.2 - bx * 2.1) * (bx / 3.2) * 0.22;
      pos.setZ(i, wave);
      pos.setY(i, by + Math.cos(elapsedSec * 2.6 - bx * 1.4) * (bx / 3.2) * 0.05);
    }
    pos.needsUpdate = true;

    // Gentle scale breath on arrival gate ring
    const s = 1 + Math.sin(elapsedSec * 2.4) * 0.06;
    this.env.destinationBeacon.scale.set(s, s, 1);
  }

  private pushHudSnapshot(): void {
    const v = this.vehicle;
    let currentLm = ROUTE_LANDMARKS[0];
    let nextLm = ROUTE_LANDMARKS[ROUTE_LANDMARKS.length - 1];
    for (let i = 0; i < ROUTE_LANDMARKS.length; i++) {
      if (v.s >= ROUTE_LANDMARKS[i].s) {
        currentLm = ROUTE_LANDMARKS[i];
        nextLm = ROUTE_LANDMARKS[Math.min(ROUTE_LANDMARKS.length - 1, i + 1)];
      }
    }

    const total = Math.max(1, DESTINATION_S - START_S);
    const done = Math.max(0, Math.min(total, v.s - START_S));
    const gps = getRealGpsAtS(v.s);
    const activeEntry = getVehicleEntry(this.activeVehicleId);

    this.onHudUpdate({
      phase: this.phase,
      paused: this.paused,
      speedKmh: Math.round(Math.abs(v.speed) * 3.6),
      rpm: Math.round(v.rpm),
      gear: v.gear,
      gearSelector: v.gearSelector,
      transmissionMode: 'auto',
      engineOn: v.engineOn,
      stalled: v.stalled,
      fuelPct: Math.round(v.fuelPct),
      distanceMeters: Math.round(done),
      totalMeters: Math.round(total),
      progressPct: Math.round((done / total) * 100),
      elapsedSeconds: this.elapsedSeconds,
      currentLandmarkAr: currentLm.nameAr,
      nextLandmarkAr: nextLm.nameAr,
      nextLandmarkDistM: Math.max(0, Math.round(nextLm.s - v.s)),
      cameraMode: this.cameraMode,
      inspectionActive: this.cameraMode === 'inspection',
      timeOfDay: this.timeOfDay,
      autoCycleTime: this.autoCycleTime,
      headlights: this.headlights,
      indicator: this.indicator,
      muted: this.audio.muted,
      slopeDeg: Math.round(THREE.MathUtils.radToDeg(v.slopeAngle) * 10) / 10,
      roadBankDeg: Math.round(THREE.MathUtils.radToDeg(roadBankAt(v.s)) * 10) / 10,
      roadCurvatureDeg: Math.round(THREE.MathUtils.radToDeg(Math.abs(roadCurvatureAt(v.s)) * 20) * 10) / 10,
      roadSurfaceType: roadSurfaceZoneAt(v.s),
      surface: v.surface,
      collisionFlash: v.collisionFlash,
      steeringDeg: Math.round(THREE.MathUtils.radToDeg(v.steerAngle)),
      pitchDeg: Math.round(THREE.MathUtils.radToDeg(v.pitch)),
      rollDeg: Math.round(THREE.MathUtils.radToDeg(v.roll)),
      reachedSpeedMax: Math.round(v.reachedSpeedMax),
      gpsLat: Number(gps.lat.toFixed(5)),
      gpsLon: Number(gps.lon.toFixed(5)),
      elevM: gps.elevM,
      vehicleId: activeEntry.id,
      vehicleNameAr: activeEntry.nameAr,
      vehicleNoticeAr: this.vehicleNoticeAr || undefined,
      cruiseEnabled: Boolean(this.input.cruiseEnabled),
      cruiseTargetKmh: Math.round((this.input.cruiseTargetMs ?? 40 / 3.6) * 3.6),
      worldX: v.x,
      worldZ: v.z,
      yawRad: v.yaw,
      motionBlurEnabled: this.postFx.motionBlurEnabled,
      cloudsEnabled: this.atmosphere.cloudsEnabled,
      colorGrade: this.postFx.gradePreset,
      spawnS: this.spawnS,
    });
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = () => {
    if (this.disposed) return;
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    const elapsedSec = now / 1000;

    if (this.paused) {
      // Keep the exact frozen frame rendered cleanly while physics, actors, dust, camera, and audio are paused
      this.postFx.render(0, 0, 0, this.lastSunsetFactor, this.lastNightFactor, false);
      if (this.isSoftwareGl) {
        this.afterDraw(this.tick);
      } else {
        this.frameId = requestAnimationFrame(this.tick);
      }
      return;
    }

    if (this.phase === 'driving') {
      this.elapsedSeconds += dt;
    }

    const canDrive = this.phase === 'driving';
    if (canDrive && this.input.throttle && (this.cameraMode === 'inspection' || this.cameraMode === 'free')) {
      this.autoReturnFromInspection();
    }
    const activePhysics = getVehicleEntry(this.activeVehicleId).physics;
    const physOut = stepVehiclePhysics(this.vehicle, this.input, dt, canDrive, activePhysics);

    if (physOut.directionChanged) {
      this.audio.playGearShift();
      if (this.vehicle.gearSelector !== 'D' && this.input.cruiseEnabled) {
        this.input.cruiseEnabled = false;
      }
    }

    if (physOut.thudStrength > 0.15) {
      this.audio.playThud(physOut.thudStrength);
    }

    // Check arrival at مدرسة العُلا الظهرين (skip if player intentionally chose to spawn at/near the End!)
    if (this.phase === 'driving' && this.spawnS < DESTINATION_S - 200 && this.vehicle.s >= DESTINATION_S - 10) {
      this.phase = 'arrived';
      this.input.cruiseEnabled = false;
      if (!this.arrivalPlayed) {
        this.arrivalPlayed = true;
        this.audio.playArrivalChime();
      }
      this.pushHudSnapshot();
    }

    const nightFactor = this.applyTimeOfDay(dt, elapsedSec);

    // Living traffic & pedestrians
    const actorsOut = this.actors.update(
      dt,
      this.vehicle.s,
      this.vehicle.lateral,
      Math.abs(this.vehicle.speed),
      this.honking,
      nightFactor,
    );
    if (actorsOut.collisionBounce && canDrive && Math.abs(this.vehicle.speed) > 1.8) {
      this.vehicle.speed *= -0.25;
      this.vehicle.collisionFlash = 0.85;
      if (this.vehicle.bumpCooldown <= 0) {
        this.audio.playThud(0.95);
        this.vehicle.bumpCooldown = 0.45;
      }
    }

    // Indicator blinker cycle (~1.5 Hz)
    this.blinkTimer += dt;
    const blinkOn = Math.floor(this.blinkTimer * 2.2) % 2 === 0;

    this.car.updateLights({
      headlights: this.headlights,
      braking: physOut.braking,
      reversing: physOut.reversing,
      indicator: this.indicator,
      blinkOn,
      nightFactor,
    });

    this.syncVehicleTransform();

    // Dust kicks up behind rear wheels on dusty edges or faster driving
    const speedAbs = Math.abs(this.vehicle.speed);
    this.dustTimer += dt;
    const onDust = this.vehicle.surface === 'dust' || Math.abs(this.vehicle.lateral) > 3.6;
    if (speedAbs > 2.8 && this.dustTimer > (onDust ? 0.06 : 0.16)) {
      this.dustTimer = 0;
      const rearZ = 1.48;
      for (const side of [-0.86, 0.86]) {
        _localPos.set(side, 0.18, rearZ).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.vehicle.yaw);
        this.dust.emit(
          this.vehicle.x + _localPos.x,
          this.vehicle.y + _localPos.y,
          this.vehicle.z + _localPos.z,
          0,
          0.45 + speedAbs * 0.04,
          0,
          0.45,
          onDust ? 3.2 : 2.1,
          onDust ? 0.48 : 0.24,
        );
      }
    }

    // Subtle classic 1985 Land Cruiser exhaust puff
    this.exhaustTimer += dt;
    if (this.vehicle.engineOn && this.exhaustTimer > (physOut.throttleAmount > 0 ? 0.14 : 0.34)) {
      this.exhaustTimer = 0;
      _localPos.copy(this.car.exhaustTipLocal).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.vehicle.yaw);
      this.dust.emit(
        this.vehicle.x + _localPos.x,
        this.vehicle.y + _localPos.y,
        this.vehicle.z + _localPos.z,
        0,
        0.55,
        0,
        0.18,
        0.95,
        0.22 + physOut.throttleAmount * 0.16,
        0x9e9a92,
      );
    }

    this.dust.update(dt, 1 - nightFactor * 0.55);
    this.animateFlagAndBeacon(elapsedSec);
    this.updateCamera(dt, elapsedSec);

    this.audio.update(
      this.vehicle.rpm,
      this.vehicle.speed * 3.6,
      physOut.throttleAmount,
      this.phase === 'driving' && this.vehicle.engineOn && !this.vehicle.stalled,
      this.vehicle.surface,
    );

    this.camera.getWorldDirection(_currCamFwd);
    const panDeltaX = (_currCamFwd.x - _prevCamFwd.x) * (1 / Math.max(0.016, dt)) * 0.04;
    const panDeltaY = (_currCamFwd.y - _prevCamFwd.y) * (1 / Math.max(0.016, dt)) * 0.04;
    _prevCamFwd.copy(_currCamFwd);

    const speedNorm = Math.min(1, Math.abs(this.vehicle.speed) / 28);
    const allowMotionBlur =
      this.phase === 'driving' &&
      this.cameraMode !== 'inspection' &&
      this.cameraMode !== 'free';

    this.postFx.render(
      speedNorm,
      panDeltaX,
      panDeltaY,
      this.lastSunsetFactor,
      this.lastNightFactor,
      allowMotionBlur,
    );

    this.hudTimer += dt;
    if (this.hudTimer >= 0.08) {
      this.hudTimer = 0;
      this.pushHudSnapshot();
    }

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.clearAllInputs);
    window.removeEventListener('pagehide', this.clearAllInputs);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored);

    // Recursively free every geometry & material across scene (env, actors, sky dome, sun, stars)
    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    this.scene.traverse((obj) => {
      const m = obj as THREE.Mesh | THREE.Points | THREE.InstancedMesh;
      if (m.geometry && !disposedGeos.has(m.geometry)) {
        disposedGeos.add(m.geometry);
        m.geometry.dispose();
      }
      if (m.material) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        mats.forEach((mat) => {
          if (!disposedMats.has(mat)) {
            disposedMats.add(mat);
            mat.dispose();
          }
        });
      }
    });

    this.postFx.dispose();
    this.atmosphere.dispose();
    this.actors.dispose?.();
    this.controls.dispose();
    this.audio.dispose();
    this.dust.dispose();
    this.car.dispose();
    if (this.scene.environment) {
      this.scene.environment.dispose();
      this.scene.environment = null;
    }
    this.pbrAssets.dispose();
    this.textures.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
