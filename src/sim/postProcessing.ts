import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

export type ColorGradePreset = 'cinematic' | 'warm' | 'natural' | 'cool';

interface GradeParams {
  contrast: number;
  saturation: number;
  exposure: number;
  vignette: number;
  shadowTint: THREE.Color;
  highlightTint: THREE.Color;
  lift: number;
  gamma: number;
}

const GRADE_PRESETS: Record<ColorGradePreset, GradeParams> = {
  natural: {
    contrast: 1.04,
    saturation: 0.98,
    exposure: 0.90,
    vignette: 0.14,
    shadowTint: new THREE.Color(1.0, 1.0, 1.0),
    highlightTint: new THREE.Color(1.0, 1.0, 1.0),
    lift: -0.004,
    gamma: 1.0,
  },
  cinematic: {
    contrast: 1.07,
    saturation: 1.02,
    exposure: 0.88,
    vignette: 0.20,
    shadowTint: new THREE.Color(0.96, 0.99, 1.03),
    highlightTint: new THREE.Color(1.03, 1.00, 0.96),
    lift: -0.008,
    gamma: 1.0,
  },
  warm: {
    contrast: 1.05,
    saturation: 1.04,
    exposure: 0.89,
    vignette: 0.16,
    shadowTint: new THREE.Color(1.01, 0.98, 0.95),
    highlightTint: new THREE.Color(1.05, 1.00, 0.92),
    lift: -0.006,
    gamma: 0.99,
  },
  cool: {
    contrast: 1.06,
    saturation: 0.92,
    exposure: 0.89,
    vignette: 0.18,
    shadowTint: new THREE.Color(0.94, 0.98, 1.04),
    highlightTint: new THREE.Color(0.97, 1.00, 1.03),
    lift: -0.008,
    gamma: 1.0,
  },
};

const MOTION_BLUR_COLOR_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uBlurDir: { value: new THREE.Vector2(0, 0) },
    uRadialBlur: { value: 0.0 },
    uExposure: { value: 0.90 },
    uContrast: { value: 1.04 },
    uSaturation: { value: 0.98 },
    uLift: { value: -0.004 },
    uGamma: { value: 1.0 },
    uShadowTint: { value: new THREE.Color(1.0, 1.0, 1.0) },
    uHighlightTint: { value: new THREE.Color(1.0, 1.0, 1.0) },
    uVignette: { value: 0.14 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uBlurDir;
    uniform float uRadialBlur;
    uniform float uExposure;
    uniform float uContrast;
    uniform float uSaturation;
    uniform float uLift;
    uniform float uGamma;
    uniform vec3 uShadowTint;
    uniform vec3 uHighlightTint;
    uniform float uVignette;

    varying vec2 vUv;

    // Krzysztof Narkowicz ACES Filmic approximation (single-pass HDR -> display linear)
    vec3 acesFilm(vec3 x) {
      const float a = 2.51;
      const float b = 0.03;
      const float c = 2.43;
      const float d = 0.59;
      const float e = 0.14;
      return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
    }

    vec3 linearToSrgb(vec3 c) {
      return mix(
        c * 12.92,
        1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
        step(vec3(0.0031308), c)
      );
    }

    void main() {
      // --- 1. Peripheral Speed Radial + Camera-Turn Directional Motion Blur ---
      vec2 centerDelta = vUv - vec2(0.5);
      float edgeDist = length(centerDelta);
      // Keep hero Land Cruiser and cockpit center razor-sharp
      float centerMask = smoothstep(0.16, 0.62, edgeDist);
      vec2 blurVec = centerDelta * uRadialBlur * centerMask + uBlurDir * (0.35 + 0.65 * centerMask);
      float blurLen = length(blurVec);

      vec3 hdr;
      if (blurLen > 0.0005) {
        // 8-tap centered motion blur with soft Gaussian-like taper
        vec3 acc = vec3(0.0);
        float wSum = 0.0;
        for (int i = 0; i < 8; i++) {
          float t = (float(i) / 7.0) - 0.5;
          float w = 1.0 - abs(t) * 1.15;
          vec2 uv = clamp(vUv + blurVec * t, 0.001, 0.999);
          acc += texture2D(tDiffuse, uv).rgb * w;
          wSum += w;
        }
        hdr = acc / max(wSum, 0.001);
      } else {
        hdr = texture2D(tDiffuse, vUv).rgb;
      }

      // --- 2. HDR Exposure & ACES Filmic Tone Mapping ---
      vec3 col = acesFilm(max(hdr, vec3(0.0)) * uExposure);

      // --- 3. Filmic Color Grading (Lift / Gamma / Split Tone / Contrast / Saturation) ---
      col = max(col + uLift, vec3(0.0));
      col = pow(col, vec3(uGamma));

      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 splitTint = mix(uShadowTint, uHighlightTint, smoothstep(0.18, 0.78, luma));
      col *= splitTint;

      // S-curve contrast pivot around mid-grey
      col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 1.0);
      float gradedLuma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = max(mix(vec3(gradedLuma), col, uSaturation), vec3(0.0));

      // Subtle cinema vignette
      float vig = smoothstep(0.82, 0.28, edgeDist);
      col *= mix(1.0 - uVignette, 1.0, vig);

      gl_FragColor = vec4(linearToSrgb(clamp(col, 0.0, 1.0)), 1.0);
    }
  `,
};

export interface PostProcessingPipeline {
  enabled: boolean;
  motionBlurEnabled: boolean;
  gradePreset: ColorGradePreset;
  setMotionBlurEnabled: (enabled: boolean) => void;
  setGradePreset: (preset: ColorGradePreset) => void;
  resize: (width: number, height: number, pixelRatio: number) => void;
  render: (
    speedNorm: number,
    panDeltaX: number,
    panDeltaY: number,
    sunsetFactor: number,
    nightFactor: number,
    allowMotionBlur: boolean,
  ) => void;
  dispose: () => void;
}

export function createPostProcessingPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
  isSoftwareGl: boolean,
): PostProcessingPipeline {
  if (isSoftwareGl) {
    // Software WebGL bypass: keep direct single-pass render with built-in ACES Filmic tone mapping
    let motionBlurEnabled = true;
    let gradePreset: ColorGradePreset = 'natural';
    return {
      enabled: false,
      get motionBlurEnabled() {
        return motionBlurEnabled;
      },
      get gradePreset() {
        return gradePreset;
      },
      setMotionBlurEnabled: (v: boolean) => {
        motionBlurEnabled = v;
      },
      setGradePreset: (p: ColorGradePreset) => {
        gradePreset = p;
      },
      resize: () => {},
      render: () => {
        renderer.render(scene, camera);
      },
      dispose: () => {},
    };
  }

  // Disable renderer-level tone mapping so HDR passes stay linear until our single ACES Color Grade pass
  renderer.toneMapping = THREE.NoToneMapping;

  const rt = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    samples: 2,
  });

  const composer = new EffectComposer(renderer, rt);
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  // Restrained HDR bloom strictly on sun center, glowing headlights, and night streetlights
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2))),
    0.09,
    0.35,
    1.85,
  );
  composer.addPass(bloomPass);

  const gradePass = new ShaderPass(MOTION_BLUR_COLOR_GRADE_SHADER);
  gradePass.renderToScreen = true;
  composer.addPass(gradePass);

  let motionBlurEnabled = true;
  let gradePreset: ColorGradePreset = 'natural';
  let smoothRadial = 0;
  let smoothPanX = 0;
  let smoothPanY = 0;

  const _dynShadow = new THREE.Color();
  const _dynHigh = new THREE.Color();

  return {
    enabled: true,
    get motionBlurEnabled() {
      return motionBlurEnabled;
    },
    get gradePreset() {
      return gradePreset;
    },
    setMotionBlurEnabled: (v: boolean) => {
      motionBlurEnabled = v;
    },
    setGradePreset: (p: ColorGradePreset) => {
      gradePreset = p;
    },
    resize: (w: number, h: number, pr: number) => {
      composer.setPixelRatio(pr);
      composer.setSize(w, h);
      bloomPass.resolution.set(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
    },
    render: (speedNorm, panDeltaX, panDeltaY, sunsetFactor, nightFactor, allowMotionBlur) => {
      // Smooth camera-pan & speed-driven peripheral motion blur
      const targetRadial =
        motionBlurEnabled && allowMotionBlur ? Math.pow(Math.max(0, speedNorm - 0.14), 1.35) * 0.048 : 0;
      const targetPx =
        motionBlurEnabled && allowMotionBlur ? THREE.MathUtils.clamp(panDeltaX * 0.022, -0.022, 0.022) : 0;
      const targetPy =
        motionBlurEnabled && allowMotionBlur ? THREE.MathUtils.clamp(panDeltaY * 0.015, -0.015, 0.015) : 0;

      smoothRadial = THREE.MathUtils.lerp(smoothRadial, targetRadial, 0.18);
      smoothPanX = THREE.MathUtils.lerp(smoothPanX, targetPx, 0.22);
      smoothPanY = THREE.MathUtils.lerp(smoothPanY, targetPy, 0.22);

      gradePass.uniforms.uRadialBlur.value = smoothRadial;
      gradePass.uniforms.uBlurDir.value.set(smoothPanX, smoothPanY);

      // Blend selected color grading preset with dynamic time-of-day mood
      const p = GRADE_PRESETS[gradePreset];
      _dynShadow.copy(p.shadowTint);
      _dynHigh.copy(p.highlightTint);
      if (sunsetFactor > 0.05) {
        _dynHigh.lerp(new THREE.Color(1.06, 0.96, 0.88), sunsetFactor * 0.35);
        _dynShadow.lerp(new THREE.Color(0.95, 0.97, 1.04), sunsetFactor * 0.25);
      }
      if (nightFactor > 0.05) {
        _dynShadow.lerp(new THREE.Color(0.92, 0.96, 1.05), nightFactor * 0.45);
      }

      gradePass.uniforms.uExposure.value = THREE.MathUtils.lerp(p.exposure, p.exposure + 0.14, nightFactor);
      gradePass.uniforms.uContrast.value = p.contrast + sunsetFactor * 0.02;
      gradePass.uniforms.uSaturation.value = THREE.MathUtils.lerp(
        p.saturation + sunsetFactor * 0.03,
        p.saturation * 0.92,
        nightFactor,
      );
      gradePass.uniforms.uLift.value = p.lift;
      gradePass.uniforms.uGamma.value = p.gamma;
      gradePass.uniforms.uVignette.value = p.vignette + smoothRadial * 1.2;
      gradePass.uniforms.uShadowTint.value.copy(_dynShadow);
      gradePass.uniforms.uHighlightTint.value.copy(_dynHigh);

      // Keep bloom strictly restrained to sun disc & emissive headlights/lamps
      bloomPass.strength = 0.08 + sunsetFactor * 0.05 + nightFactor * 0.10;
      bloomPass.threshold = THREE.MathUtils.lerp(1.85, 1.25, nightFactor);

      composer.render();
    },
    dispose: () => {
      rt.dispose();
      bloomPass.dispose();
      composer.dispose();
    },
  };
}
