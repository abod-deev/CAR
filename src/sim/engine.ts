import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createStreetActors } from './actors';
import { VehicleAudio } from './audio';
import { DustSystem } from './dust';
import { buildSanaaEnvironment } from './environment';
import { buildLandCruiser1985 } from './landCruiser';
import { attachExternalGlbToRig, DEFAULT_FJ60_GLB_URL, tryLoadExternalFj60Glb } from './vehicleLoader';
import { createInitialVehicleState, stepVehiclePhysics, type VehiclePhysicsState } from './physics';
import { DESTINATION_S, START_S } from './road';
import { createTextureLibrary } from './textures';
import {
  ROUTE_LANDMARKS,
  type CameraMode,
  type GamePhase,
  type HeadlightMode,
  type HudSnapshot,
  type IndicatorMode,
  type SimulationControls,
  type TimePreset,
  type TransmissionMode,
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
const _tmpSkyTop = new THREE.Color();
const _tmpSkyHorizon = new THREE.Color();
const _tmpSunCol = new THREE.Color();
const _tmpFogCol = new THREE.Color();
const _tmpHemiSky = new THREE.Color();
const _tmpHemiGnd = new THREE.Color();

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
  private env: ReturnType<typeof buildSanaaEnvironment>;
  private car: ReturnType<typeof buildLandCruiser1985>;
  private actors: ReturnType<typeof createStreetActors>;
  private dust: DustSystem;
  private audio = new VehicleAudio();

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private skyMat: THREE.ShaderMaterial;
  private sunDisc: THREE.Mesh;
  private stars: THREE.Points;
  private fog: THREE.FogExp2;

  private vehicle: VehiclePhysicsState;
  private input: SimulationControls = {
    throttle: false,
    brake: false,
    left: false,
    right: false,
    handbrake: false,
    clutch: false,
  };
  private honking = false;

  private phase: GamePhase = 'title';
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
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored, false);

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(0xd9c2a3, 0.0028);
    this.scene.fog = this.fog;

    // Mandatory studio environment reflection (RoomEnvironment)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(58, w / h, 0.12, 980);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 2.6;
    this.controls.maxDistance = 32;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.enabled = false;

    // Dynamic Gradient Sky Dome
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        topColor: { value: new THREE.Color('#3b6ea5') },
        horizonColor: { value: new THREE.Color('#ead4b7') },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        varying vec3 vWorldPos;
        void main() {
          float h = clamp(normalize(vWorldPos).y, 0.0, 1.0);
          float factor = pow(h, 0.55);
          gl_FragColor = vec4(mix(horizonColor, topColor, factor), 1.0);
        }
      `,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(720, 24, 16), this.skyMat);
    this.scene.add(skyDome);

    // Sun glowing disc
    this.sunDisc = new THREE.Mesh(
      new THREE.CircleGeometry(22, 24),
      new THREE.MeshBasicMaterial({ color: 0xfff0c8, fog: false }),
    );
    this.scene.add(this.sunDisc);

    // Night stars
    const starCount = 450;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(0.15 + Math.random() * 0.85);
      const r = 640;
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi);
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    this.stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0xf4f0e6, size: 2.1, transparent: true, opacity: 0, fog: false }),
    );
    this.scene.add(this.stars);

    // Balanced outdoor rig (warm key sun + cool/warm highland hemisphere fill)
    this.hemiLight = new THREE.HemisphereLight(0xaad0ee, 0x9b744d, 0.85);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffe7c2, 2.2);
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

    // Build textures, world, hero Land Cruiser 1985, traffic & dust
    this.textures = createTextureLibrary(this.renderer);
    this.env = buildSanaaEnvironment(this.textures, this.isSoftwareGl);
    this.scene.add(this.env.group);

    this.flagBaseVerts = new Float32Array((this.env.flagMesh.geometry.attributes.position as THREE.BufferAttribute).array);

    this.car = buildLandCruiser1985(this.textures, this.isSoftwareGl);
    this.scene.add(this.car.root);

    // Optional drop-in licensed GLB asset hook (/public/models/fj60_1985.glb)
    void tryLoadExternalFj60Glb(
      DEFAULT_FJ60_GLB_URL,
      this.renderer.capabilities.getMaxAnisotropy(),
    ).then((loaded) => {
      if (loaded && !this.disposed) {
        attachExternalGlbToRig(this.car, loaded);
      }
    });

    this.actors = createStreetActors(this.textures);
    this.scene.add(this.actors.group);

    this.dust = new DustSystem(this.textures.dustMap, 96);
    this.scene.add(this.dust.group);

    this.vehicle = createInitialVehicleState(START_S);
    this.syncVehicleTransform();
    this.applyTimeOfDay(0);

    // Set crisp initial title shot framing the Land Cruiser + roof luggage at محطة الشيخ صادق المشجاب
    this.camera.position.set(this.vehicle.x - 5.2, this.vehicle.y + 2.45, this.vehicle.z + 5.8);
    _camLookCurrent.set(this.vehicle.x + 1.2, this.vehicle.y + 1.35, this.vehicle.z - 2.4);
    this.camera.lookAt(_camLookCurrent);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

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

    if (this.phase === 'title' && (code === 'Enter' || code === 'KeyW' || code === 'ArrowUp')) {
      this.startDriving();
    }

    switch (code) {
      case 'KeyW':
      case 'ArrowUp':
        this.input.throttle = true;
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.input.brake = true;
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
        break;
      case 'KeyK':
        this.input.clutch = true;
        break;
      case 'KeyX':
      case 'ShiftLeft':
      case 'ShiftRight':
        this.shiftGear(1);
        break;
      case 'KeyZ':
      case 'ControlLeft':
        this.shiftGear(-1);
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

  // --- Public UI API ---
  public startDriving(): void {
    this.audio.unlock();
    if (!this.vehicle.engineOn) {
      this.vehicle.engineOn = true;
      this.vehicle.stalled = false;
    }
    this.audio.playStarter();
    this.phase = 'driving';
    this.pushHudSnapshot();
  }

  public resetToStart(): void {
    this.vehicle = createInitialVehicleState(START_S);
    this.elapsedSeconds = 0;
    this.arrivalPlayed = false;
    this.phase = 'driving';
    this.syncVehicleTransform();
    this.audio.playStarter();
    this.pushHudSnapshot();
  }

  public setTouchControl(key: keyof SimulationControls, active: boolean): void {
    this.audio.unlock();
    this.input[key] = active;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.controls.enabled = mode === 'free';
    if (mode === 'free') {
      this.controls.target.set(this.vehicle.x, this.vehicle.y + 1.35, this.vehicle.z);
    }
    this.pushHudSnapshot();
  }

  public cycleCamera(): void {
    const order: CameraMode[] = ['third_person', 'first_person', 'dashboard', 'cinematic', 'free'];
    const next = order[(order.indexOf(this.cameraMode) + 1) % order.length];
    this.setCameraMode(next);
  }

  public setTransmissionMode(mode: TransmissionMode): void {
    this.vehicle.transmissionMode = mode;
    this.pushHudSnapshot();
  }

  public shiftGear(delta: 1 | -1): void {
    if (this.vehicle.transmissionMode === 'auto') {
      this.vehicle.transmissionMode = 'manual';
    }
    const next = Math.max(-1, Math.min(4, this.vehicle.gear + delta));
    if (next !== this.vehicle.gear) {
      this.vehicle.gear = next;
      this.audio.playGearShift();
      this.pushHudSnapshot();
    }
  }

  public toggleEngine(): void {
    this.audio.unlock();
    this.vehicle.engineOn = !this.vehicle.engineOn;
    if (this.vehicle.engineOn) {
      this.vehicle.stalled = false;
      this.audio.playStarter();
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

  // --- Dynamic Sana'a 24h Sky & Lighting ---
  private applyTimeOfDay(dt: number): number {
    if (this.autoCycleTime && this.phase === 'driving') {
      this.timeOfDay = (this.timeOfDay + dt * 0.25) % 24;
    }

    const h = this.timeOfDay;
    // Sun elevation angle (-1 midnight .. +1 noon)
    const sunAngle = ((h - 6) / 12) * Math.PI;
    const sunElev = Math.sin(sunAngle); // positive during day 06..18
    const nightFactor = THREE.MathUtils.clamp((0.12 - sunElev) / 0.35, 0, 1);

    // Keyframe sky/light colors across Sana'a day
    if (h >= 5 && h < 9.5) {
      const t = (h - 5) / 4.5;
      _tmpSkyTop.set('#2c3e6b').lerp(new THREE.Color('#3b78b5'), t);
      _tmpSkyHorizon.set('#d98b5f').lerp(new THREE.Color('#ebd5b7'), t);
      _tmpSunCol.set('#ffae6b').lerp(new THREE.Color('#fff0d1'), t);
      _tmpFogCol.set('#c48966').lerp(new THREE.Color('#dfc8a9'), t);
    } else if (h >= 9.5 && h < 16.0) {
      _tmpSkyTop.set('#2d6da8');
      _tmpSkyHorizon.set('#dfd2be');
      _tmpSunCol.set('#fff5e0');
      _tmpFogCol.set('#d9cab2');
    } else if (h >= 16.0 && h < 19.5) {
      const t = (h - 16.0) / 3.5;
      _tmpSkyTop.set('#2d6da8').lerp(new THREE.Color('#191f3a'), t);
      _tmpSkyHorizon.set('#dfd2be').lerp(new THREE.Color('#c85f32'), Math.min(1, t * 1.4)).lerp(new THREE.Color('#282436'), Math.max(0, (t - 0.55) / 0.45));
      _tmpSunCol.set('#fff0d1').lerp(new THREE.Color('#ff7a38'), t);
      _tmpFogCol.set('#d9cab2').lerp(new THREE.Color('#8f593b'), Math.min(1, t * 1.2)).lerp(new THREE.Color('#1e1d28'), Math.max(0, (t - 0.6) / 0.4));
    } else {
      _tmpSkyTop.set('#0e1326');
      _tmpSkyHorizon.set('#1f2230');
      _tmpSunCol.set('#7a8fb8');
      _tmpFogCol.set('#191a24');
    }

    this.skyMat.uniforms.topColor.value.copy(_tmpSkyTop);
    this.skyMat.uniforms.horizonColor.value.copy(_tmpSkyHorizon);
    this.fog.color.copy(_tmpFogCol);
    this.fog.density = THREE.MathUtils.lerp(0.0021, 0.0038, nightFactor);

    // Sun/Moon directional light follows player smoothly so shadows remain razor-sharp everywhere
    const sunRadius = 92;
    const sunOffsetX = Math.cos(sunAngle) * sunRadius;
    const sunOffsetY = Math.max(20, Math.abs(sunElev) * sunRadius + 16);
    const sunOffsetZ = 38;
    this.sunLight.position.set(
      this.vehicle.x + sunOffsetX,
      this.vehicle.y + sunOffsetY,
      this.vehicle.z + sunOffsetZ,
    );
    this.sunLight.target.position.set(this.vehicle.x, this.vehicle.y, this.vehicle.z);
    this.sunLight.color.copy(_tmpSunCol);
    this.sunLight.intensity = THREE.MathUtils.lerp(2.4, 0.42, nightFactor);

    _tmpHemiSky.set(nightFactor > 0.6 ? '#2d3b5c' : '#a8d0f0');
    _tmpHemiGnd.set(nightFactor > 0.6 ? '#1d1916' : '#96714d');
    this.hemiLight.color.copy(_tmpHemiSky);
    this.hemiLight.groundColor.copy(_tmpHemiGnd);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.95, 0.28, nightFactor);

    // Position sun disc in sky dome
    this.sunDisc.position.set(
      this.vehicle.x + Math.cos(sunAngle) * 520,
      this.vehicle.y + sunElev * 420,
      this.vehicle.z - 220,
    );
    this.sunDisc.lookAt(this.camera.position);
    this.sunDisc.visible = sunElev > -0.05;

    (this.stars.material as THREE.PointsMaterial).opacity = Math.max(0, (nightFactor - 0.35) / 0.65);
    this.stars.position.set(this.vehicle.x, 0, this.vehicle.z);

    this.env.setNightFactor(nightFactor);
    return nightFactor;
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

    // Secondary luggage sway over bumps & corners
    this.car.luggageGroup.rotation.x = v.luggagePitch;
    this.car.luggageGroup.rotation.z = v.luggageRoll;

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
      // Majestic slow showcase orbit around the parked Land Cruiser at محطة الشيخ صادق المشجاب
      this.cinAngle += dt * 0.22;
      _camDesiredPos.set(
        v.x + Math.sin(this.cinAngle) * 7.2,
        v.y + 2.55,
        v.z + Math.cos(this.cinAngle) * 7.2,
      );
      _camDesiredLook.set(v.x + 1.2, v.y + 1.4, v.z - 1.5);
      this.camera.position.lerp(_camDesiredPos, 1 - Math.exp(-3.5 * dt));
      _camLookCurrent.lerp(_camDesiredLook, 1 - Math.exp(-4.0 * dt));
      this.camera.lookAt(_camLookCurrent);
      return;
    }

    if (this.cameraMode === 'free') {
      this.controls.target.lerp(
        _camDesiredLook.set(v.x, v.y + 1.35, v.z),
        1 - Math.exp(-6 * dt),
      );
      this.controls.update();
      return;
    }

    if (this.cameraMode === 'first_person') {
      // Driver seat left side (LHD) looking past hood & A-pillars
      _localPos.set(-0.42, 1.57, 0.14).applyAxisAngle(THREE.Object3D.DEFAULT_UP, v.yaw);
      _camDesiredPos.set(v.x + _localPos.x, v.y + _localPos.y + v.pitch * 0.15, v.z + _localPos.z);
      _camDesiredLook.set(
        _camDesiredPos.x + _fwd.x * 24 + _right.x * (-v.steerAngle * 3.8),
        _camDesiredPos.y - 0.5 + Math.sin(v.pitch) * 24,
        _camDesiredPos.z + _fwd.z * 24 + _right.z * (-v.steerAngle * 3.8),
      );
      this.camera.position.copy(_camDesiredPos);
      this.camera.lookAt(_camDesiredLook);
      return;
    }

    if (this.cameraMode === 'dashboard') {
      // Classic cockpit view showcasing steering wheel, live gauges & road ahead
      _localPos.set(-0.41, 1.50, 0.44).applyAxisAngle(THREE.Object3D.DEFAULT_UP, v.yaw);
      _camDesiredPos.set(v.x + _localPos.x, v.y + _localPos.y, v.z + _localPos.z);
      _camDesiredLook.set(
        _camDesiredPos.x + _fwd.x * 16,
        _camDesiredPos.y - 1.15 + Math.sin(v.pitch) * 16,
        _camDesiredPos.z + _fwd.z * 16,
      );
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
    _camDesiredLook.set(
      v.x + _fwd.x * 7.0,
      v.y + 1.55 + Math.sin(v.pitch) * 5.0,
      v.z + _fwd.z * 7.0,
    );

    const smoothPos = 1 - Math.exp(-6.8 * dt);
    const smoothLook = 1 - Math.exp(-9.5 * dt);
    this.camera.position.lerp(_camDesiredPos, smoothPos);
    _camLookCurrent.lerp(_camDesiredLook, smoothLook);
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

    this.onHudUpdate({
      phase: this.phase,
      speedKmh: Math.round(Math.abs(v.speed) * 3.6),
      rpm: Math.round(v.rpm),
      gear: v.gear,
      transmissionMode: v.transmissionMode,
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
      timeOfDay: this.timeOfDay,
      autoCycleTime: this.autoCycleTime,
      headlights: this.headlights,
      indicator: this.indicator,
      muted: this.audio.muted,
      slopeDeg: Math.round(THREE.MathUtils.radToDeg(v.slopeAngle) * 10) / 10,
      surface: v.surface,
      collisionFlash: v.collisionFlash,
      steeringDeg: Math.round(THREE.MathUtils.radToDeg(v.steerAngle)),
      pitchDeg: Math.round(THREE.MathUtils.radToDeg(v.pitch)),
      rollDeg: Math.round(THREE.MathUtils.radToDeg(v.roll)),
      reachedSpeedMax: Math.round(v.reachedSpeedMax),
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

    if (this.phase === 'driving') {
      this.elapsedSeconds += dt;
    }

    const canDrive = this.phase === 'driving';
    const physOut = stepVehiclePhysics(this.vehicle, this.input, dt, canDrive);

    if (physOut.thudStrength > 0.15) {
      this.audio.playThud(physOut.thudStrength);
    }

    // Check arrival at مدرسة العُلا الظهرين
    if (this.phase === 'driving' && this.vehicle.s >= DESTINATION_S - 10) {
      this.phase = 'arrived';
      if (!this.arrivalPlayed) {
        this.arrivalPlayed = true;
        this.audio.playArrivalChime();
      }
      this.pushHudSnapshot();
    }

    const nightFactor = this.applyTimeOfDay(dt);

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
      this.vehicle.engineOn && !this.vehicle.stalled,
      this.vehicle.surface,
    );

    this.renderer.render(this.scene, this.camera);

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
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.controls.dispose();
    this.audio.dispose();
    this.dust.dispose();
    this.car.dispose();
    this.textures.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
