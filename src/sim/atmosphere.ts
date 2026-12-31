import * as THREE from 'three';

export interface AtmosphereState {
  skyColorTop: THREE.Color;
  skyColorHorizon: THREE.Color;
  sunColor: THREE.Color;
  fogColor: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  sunDirection: THREE.Vector3;
  sunIntensity: number;
  hemiIntensity: number;
  fogDensity: number;
  nightFactor: number;
  sunsetFactor: number;
}

export interface AtmosphereSystem {
  group: THREE.Group;
  skyMesh: THREE.Mesh;
  stars: THREE.Points;
  cloudsEnabled: boolean;
  setCloudsEnabled: (enabled: boolean) => void;
  update: (
    timeOfDay: number,
    elapsedSec: number,
    cameraPos: THREE.Vector3,
    targetPos: THREE.Vector3,
  ) => AtmosphereState;
  dispose: () => void;
}

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vRayDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vRayDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/**
 * Physically inspired Rayleigh + Henyey-Greenstein Mie Atmospheric Scattering
 * paired with a raymarched 3D Volumetric Cloud slab on the upper hemisphere.
 */
const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uTime;
  uniform float uCloudCoverage;
  uniform float uCloudSteps;
  uniform float uNightFactor;
  uniform float uSunsetFactor;
  uniform float uTurbidity;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uSunTint;

  varying vec3 vRayDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float noise3(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(
        mix(hash31(i + vec3(0.0, 0.0, 0.0)), hash31(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x),
        f.y
      ),
      mix(
        mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x),
        f.y
      ),
      f.z
    );
  }

  // Fast 3-octave billowing 3D cloud fBM
  float fbm3(vec3 p) {
    float v = 0.0;
    float a = 0.54;
    vec3 shift = vec3(1.7, 9.2, 4.3);
    for (int i = 0; i < 3; i++) {
      v += a * noise3(p);
      p = p * 2.06 + shift;
      a *= 0.48;
    }
    return v;
  }

  float henyeyGreenstein(float cosTheta, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.001, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
  }

  // Cloud density within normalized altitude slab [0..1]
  float cloudDensity(vec3 p, float heightFrac) {
    vec3 wind = vec3(uTime * 0.022, 0.0, uTime * 0.014);
    float macro = noise2(p.xz * 0.34 + wind.xz * 0.6);
    float detail = fbm3(p * 1.15 + wind);
    // Rounded cumulus profile: flat condensation base, towering soft crowns
    float verticalProfile = smoothstep(0.0, 0.22, heightFrac) * smoothstep(1.0, 0.46, heightFrac);
    float coverage = mix(0.36, 0.52, uSunsetFactor) * (1.0 - uNightFactor * 0.25);
    float raw = macro * 0.52 + detail * 0.58;
    return clamp((raw - (1.0 - coverage - 0.14)) * 2.25 * verticalProfile, 0.0, 1.0);
  }

  // Physically inspired Rayleigh + Mie sky scattering
  vec3 computeAtmosphericSky(vec3 dir, vec3 sunDir) {
    float elev = clamp(dir.y, -0.05, 1.0);
    float sunElev = sunDir.y;
    float cosTheta = dot(dir, sunDir);

    // Optical depth decay toward zenith (stronger scattering near horizon)
    float zenithFactor = pow(clamp(elev, 0.0, 1.0), 0.48);
    float rayleighPhase = 0.75 * (1.0 + cosTheta * cosTheta);
    float miePhase = henyeyGreenstein(cosTheta, 0.78);
    float mieWide = henyeyGreenstein(cosTheta, 0.42);

    // Base Rayleigh gradient
    vec3 sky = mix(uSkyHorizon, uSkyZenith, zenithFactor);

    // Subtle Rayleigh directional brightening (kept grounded to prevent sky washout)
    sky *= mix(0.95, 1.05, clamp(rayleighPhase * 0.52, 0.0, 1.0));

    // Horizon extinction band (soft muted dust/amber belt at low solar angles)
    float horizonBand = exp(-abs(elev) * mix(9.0, 4.8, uSunsetFactor));
    vec3 scatterBelt = mix(uSkyHorizon * 1.02, vec3(0.84, 0.50, 0.30), uSunsetFactor * (1.0 - uNightFactor));
    sky = mix(sky, scatterBelt, horizonBand * (0.20 + 0.42 * uSunsetFactor) * (1.0 - uNightFactor * 0.78));

    // Mie forward scattering solar aureole & crisp sun disc
    float dayVis = smoothstep(-0.12, 0.14, sunElev);
    float aureole = clamp(miePhase * 0.065 + mieWide * 0.045, 0.0, 0.85) * (0.45 + uTurbidity * 0.25);
    sky += uSunTint * aureole * dayVis * (1.0 - uNightFactor * 0.85);

    // Crisp restrained solar disc (triggers subtle bloom strictly on sun center)
    float sunAngle = acos(clamp(cosTheta, -1.0, 1.0));
    float sunDisc = 1.0 - smoothstep(0.020, 0.032, sunAngle);
    float sunHalo = exp(-sunAngle * 16.0) * 0.24;
    sky += uSunTint * (sunDisc * 2.25 + sunHalo) * dayVis;

    // Subtle moon disc at night opposite sun
    vec3 moonDir = normalize(-sunDir);
    float moonCos = dot(dir, moonDir);
    float moonAngle = acos(clamp(moonCos, -1.0, 1.0));
    float moonDisc = 1.0 - smoothstep(0.02, 0.027, moonAngle);
    float moonHalo = exp(-moonAngle * 10.0) * 0.16;
    sky += vec3(0.72, 0.80, 0.94) * (moonDisc * 1.15 + moonHalo) * uNightFactor * smoothstep(-0.05, 0.15, dir.y);

    // C1-continuous lower-hemisphere haze bounce (no sharp step discontinuity at dir.y = 0)
    if (dir.y < 0.0) {
      float gFade = smoothstep(0.0, 0.38, -dir.y);
      vec3 valleyHaze = mix(uSkyHorizon * 0.92, uSkyHorizon * 0.72, gFade);
      sky = mix(sky, valleyHaze, smoothstep(0.0, 0.14, -dir.y));
    }
    return sky;
  }

  void main() {
    vec3 dir = normalize(vRayDir);
    vec3 sunDir = normalize(uSunDir);
    vec3 skyColor = computeAtmosphericSky(dir, sunDir);

    // Raymarched 3D Volumetric Clouds across upper hemisphere
    if (uCloudCoverage > 0.01 && dir.y > 0.025 && uCloudSteps > 0.5) {
      // Intersect view ray with planar cloud slab (y = 1.0 to 1.68 in normalized cloud space)
      float slabLow = 0.88;
      float slabHigh = 1.62;
      float t0 = slabLow / dir.y;
      float t1 = slabHigh / dir.y;
      // Clamp maximum marching range near horizon to prevent stretching artifacts
      float maxDist = 14.0;
      t0 = min(t0, maxDist);
      t1 = min(t1, maxDist + 2.4);

      if (t1 > t0 + 0.01) {
        int steps = int(uCloudSteps);
        float dt = (t1 - t0) / float(steps);
        // Subtle per-pixel jitter reduces banding smoothly without flickering
        float jitter = hash21(gl_FragCoord.xy) * 0.65;
        float t = t0 + dt * jitter;

        float transmittance = 1.0;
        vec3 cloudLight = vec3(0.0);
        float cosTheta = dot(dir, sunDir);
        float hg = mix(henyeyGreenstein(cosTheta, 0.66), henyeyGreenstein(cosTheta, -0.25), 0.25);

        vec3 sunCol = mix(uSunTint * 0.98, vec3(0.24, 0.29, 0.40), uNightFactor);
        vec3 ambCol = mix(mix(uSkyZenith, uSkyHorizon, 0.58) * 0.62, vec3(0.06, 0.08, 0.12), uNightFactor);

        for (int i = 0; i < 16; i++) {
          if (i >= steps || transmittance < 0.03) break;
          vec3 p = dir * t;
          float hFrac = clamp((p.y - slabLow) / (slabHigh - slabLow), 0.0, 1.0);
          float d = cloudDensity(p, hFrac);

          if (d > 0.008) {
            // 2-tap directional sun self-shadow march (soft realistic cumulus shadows)
            float sh1 = cloudDensity(p + sunDir * 0.26, clamp(hFrac + sunDir.y * 0.32, 0.0, 1.0));
            float sh2 = cloudDensity(p + sunDir * 0.62, clamp(hFrac + sunDir.y * 0.72, 0.0, 1.0));
            float lightOpticalDepth = (sh1 * 0.65 + sh2 * 0.95) * 2.25;
            float beer = exp(-lightOpticalDepth);
            float powder = 1.0 - exp(-d * 3.8);
            float directLight = beer * (0.40 + 0.52 * powder) * (0.72 + clamp(hg * 0.55, 0.0, 0.85));

            // Grounded grey-slate undersides + calm ivory sunlit crowns
            vec3 ambient = mix(ambCol * 0.64, ambCol * 1.08, hFrac);
            vec3 sampleLit = ambient + sunCol * directLight * (0.58 + 0.38 * uSunsetFactor);

            float stepAlpha = 1.0 - exp(-d * dt * 2.2);
            cloudLight += transmittance * sampleLit * stepAlpha;
            transmittance *= 1.0 - stepAlpha;
          }
          t += dt;
        }

        // Smooth horizon aerial perspective fade so clouds melt seamlessly into Rayleigh haze
        float horizonFade = smoothstep(0.03, 0.21, dir.y) * uCloudCoverage;
        vec3 cloudColor = cloudLight + skyColor * transmittance;
        skyColor = mix(skyColor, cloudColor, horizonFade);
      }
    }

    gl_FragColor = vec4(max(skyColor, vec3(0.0)), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createAtmosphereSystem(isSoftwareGl: boolean): AtmosphereSystem {
  const group = new THREE.Group();
  group.name = 'AtmosphereSystem';

  const skyMat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.6, 0.5, -0.4).normalize() },
      uTime: { value: 0 },
      uCloudCoverage: { value: 1.0 },
      uCloudSteps: { value: isSoftwareGl ? 6 : 12 },
      uNightFactor: { value: 0 },
      uSunsetFactor: { value: 0.2 },
      uTurbidity: { value: 1.15 },
      uSkyZenith: { value: new THREE.Color('#255484') },
      uSkyHorizon: { value: new THREE.Color('#cfc3ae') },
      uSunTint: { value: new THREE.Color('#f4e6ce') },
    },
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: isSoftwareGl
      ? SKY_FRAGMENT_SHADER
      : SKY_FRAGMENT_SHADER.replace('#include <tonemapping_fragment>', '').replace('#include <colorspace_fragment>', ''),
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: isSoftwareGl, // Direct-to-canvas software GL needs ACES + sRGB; hardware EffectComposer tone-maps once
  });

  const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(2600, 32, 20), skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -100;
  group.add(skyMesh);

  // Night stars with varied realistic starlight temperatures
  const starCount = 650;
  const starPos = new Float32Array(starCount * 3);
  const starCol = new Float32Array(starCount * 3);
  const tmpCol = new THREE.Color();
  for (let i = 0; i < starCount; i++) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(0.14 + Math.random() * 0.86);
    const r = 2350;
    starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    starPos[i * 3 + 1] = r * Math.cos(phi);
    starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

    const temp = Math.random();
    if (temp < 0.25) tmpCol.set('#ffd9b0');
    else if (temp < 0.72) tmpCol.set('#f5f7ff');
    else tmpCol.set('#b8d4ff');
    const bright = 0.65 + Math.random() * 0.35;
    starCol[i * 3] = tmpCol.r * bright;
    starCol[i * 3 + 1] = tmpCol.g * bright;
    starCol[i * 3 + 2] = tmpCol.b * bright;
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3));
  const starMat = new THREE.PointsMaterial({
    size: 2.3,
    vertexColors: true,
    transparent: true,
    opacity: 0,
    fog: false,
    depthWrite: false,
  });
  const stars = new THREE.Points(starGeo, starMat);
  stars.frustumCulled = false;
  stars.renderOrder = -99;
  group.add(stars);

  let cloudsEnabled = true;

  // Pre-allocated state to avoid per-frame allocations
  const state: AtmosphereState = {
    skyColorTop: new THREE.Color(),
    skyColorHorizon: new THREE.Color(),
    sunColor: new THREE.Color(),
    fogColor: new THREE.Color(),
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    sunDirection: new THREE.Vector3(),
    sunIntensity: 2.2,
    hemiIntensity: 0.9,
    fogDensity: 0.0005,
    nightFactor: 0,
    sunsetFactor: 0,
  };
  const _cA = new THREE.Color();
  const _cB = new THREE.Color();

  const update = (
    timeOfDay: number,
    elapsedSec: number,
    cameraPos: THREE.Vector3,
    targetPos: THREE.Vector3,
  ): AtmosphereState => {
    const h = timeOfDay;
    const sunAngle = ((h - 6) / 12) * Math.PI;
    const sunElev = Math.sin(sunAngle);
    const sunX = Math.cos(sunAngle);
    const sunZ = -0.34;
    state.sunDirection.set(sunX, sunElev, sunZ).normalize();

    const nightFactor = THREE.MathUtils.clamp((0.12 - sunElev) / 0.34, 0, 1);
    // Peak golden/crimson scattering at sunrise & sunset horizons
    const sunsetFactor = THREE.MathUtils.clamp(
      Math.exp(-Math.pow((sunElev - 0.08) / 0.28, 2)) * (1 - nightFactor * 0.7),
      0,
      1,
    );

    if (h >= 5 && h < 9.5) {
      const t = (h - 5) / 4.5;
      state.skyColorTop.copy(_cA.set('#223352')).lerp(_cB.set('#285584'), t);
      state.skyColorHorizon.copy(_cA.set('#b8825e')).lerp(_cB.set('#d2c5ae'), t);
      state.sunColor.copy(_cA.set('#e5a56d')).lerp(_cB.set('#f4e6ce'), t);
      state.fogColor.copy(_cA.set('#9c7f67')).lerp(_cB.set('#c4b7a2'), t);
    } else if (h >= 9.5 && h < 16.0) {
      state.skyColorTop.set('#245180');
      state.skyColorHorizon.set('#c9bfa9');
      state.sunColor.set('#f6ebd8');
      state.fogColor.set('#bdb29d');
    } else if (h >= 16.0 && h < 19.5) {
      const t = (h - 16.0) / 3.5;
      state.skyColorTop.copy(_cA.set('#245180')).lerp(_cB.set('#141b30'), t);
      state.skyColorHorizon
        .copy(_cA.set('#c9bfa9'))
        .lerp(_cB.set('#b26842'), Math.min(1, t * 1.4))
        .lerp(_cB.set('#222030'), Math.max(0, (t - 0.56) / 0.44));
      state.sunColor.copy(_cA.set('#f0dfc2')).lerp(_cB.set('#dc7a44'), t);
      state.fogColor
        .copy(_cA.set('#bdb29d'))
        .lerp(_cB.set('#825740'), Math.min(1, t * 1.2))
        .lerp(_cB.set('#191a26'), Math.max(0, (t - 0.6) / 0.4));
    } else {
      state.skyColorTop.set('#0b1020');
      state.skyColorHorizon.set('#1b1e2c');
      state.sunColor.set('#6e86ad');
      state.fogColor.set('#151722');
    }

    state.nightFactor = nightFactor;
    state.sunsetFactor = sunsetFactor;
    state.sunIntensity = THREE.MathUtils.lerp(1.62, 0.36, nightFactor);
    state.hemiIntensity = THREE.MathUtils.lerp(0.46, 0.18, nightFactor);
    state.fogDensity = THREE.MathUtils.lerp(0.00048, 0.00125, nightFactor) + sunsetFactor * 0.00012;
    state.hemiSky.set(nightFactor > 0.6 ? '#2a3754' : sunsetFactor > 0.5 ? '#aa8f90' : '#8fb4d8');
    state.hemiGround.set(nightFactor > 0.6 ? '#171412' : '#5e4c3a');

    // Sync sky shader uniforms
    skyMat.uniforms.uSunDir.value.copy(state.sunDirection);
    skyMat.uniforms.uTime.value = elapsedSec;
    skyMat.uniforms.uCloudCoverage.value = cloudsEnabled ? 1.0 : 0.0;
    skyMat.uniforms.uNightFactor.value = nightFactor;
    skyMat.uniforms.uSunsetFactor.value = sunsetFactor;
    skyMat.uniforms.uTurbidity.value = THREE.MathUtils.lerp(1.05, 1.85, sunsetFactor);
    skyMat.uniforms.uSkyZenith.value.copy(state.skyColorTop);
    skyMat.uniforms.uSkyHorizon.value.copy(state.skyColorHorizon);
    skyMat.uniforms.uSunTint.value.copy(state.sunColor);

    // Keep sky dome centered on camera so horizon never shifts with travel across 14 km
    skyMesh.position.set(cameraPos.x, targetPos.y * 0.2, cameraPos.z);
    stars.position.set(cameraPos.x, 0, cameraPos.z);
    starMat.opacity = Math.max(0, (nightFactor - 0.3) / 0.7);

    return state;
  };

  return {
    group,
    skyMesh,
    stars,
    get cloudsEnabled() {
      return cloudsEnabled;
    },
    setCloudsEnabled: (enabled: boolean) => {
      cloudsEnabled = enabled;
      skyMat.uniforms.uCloudCoverage.value = enabled ? 1.0 : 0.0;
    },
    update,
    dispose: () => {
      skyMesh.geometry.dispose();
      skyMat.dispose();
      starGeo.dispose();
      starMat.dispose();
    },
  };
}
