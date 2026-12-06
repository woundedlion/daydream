/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Three.js scene for tools/branching.html: instanced anti-aliased branch
 * ribbons with live GPU fade/taper/energy uniforms, glowing active tip
 * particles, and an inner sphere with optional live 4D noise visualization.
 */

import * as THREE from 'three';
import { initScene } from '../shared.js';
import { glslSphereNoisePrelude } from './branching_noise.js';
import { MAX_SEGMENTS, MAX_TIP_CAP, PALETTES } from './branching_sim.js';

const NOISE_TYPE_IDS = {
  simplex: 0,
  curl: 1,
  ridged: 2,
  warped: 3,
  cellular: 4,
};

const FADE_CURVE_IDS = {
  smooth: 0,
  linear: 1,
  afterglow: 2,
  crisp: 3,
};

const COLOR_MODE_IDS = {
  depth: 0,
  age: 1,
  noise: 2,
  lineage: 3,
};

const BACKDROP_VERTEX_SHADER = `
  varying vec3 vNormalDir;
  varying vec3 vWorldPos;
  void main() {
    vNormalDir = normalize(position);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const BACKDROP_FRAGMENT_SHADER = `
  ${glslSphereNoisePrelude}
  uniform int uShowNoise;
  uniform int uNoiseType;
  uniform float uNoiseScale;
  uniform float uNoiseTime;
  uniform float uNoiseDrift;
  uniform int uOctaves;
  uniform float uLacunarity;
  uniform float uGain;
  uniform float uSeed;
  uniform float uOpacity;
  uniform vec3 uAccentA;
  uniform vec3 uAccentB;
  varying vec3 vNormalDir;
  varying vec3 vWorldPos;

  void main() {
    vec3 n = normalize(vNormalDir);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float rim = 1.0 - max(0.0, dot(n, viewDir));
    vec3 baseDark = mix(vec3(0.035, 0.055, 0.105), vec3(0.075, 0.115, 0.20), pow(rim, 1.8));

    if (uShowNoise == 1) {
      float field = hsSampleBackdropField(
        n, uNoiseType, uNoiseScale, uNoiseTime, uNoiseDrift,
        uOctaves, uLacunarity, uGain, uSeed
      );
      float unitField = clamp(0.5 + 0.5 * field, 0.0, 1.0);
      float contour = 1.0 - smoothstep(0.0, 0.08, abs(fract(unitField * 6.0 + 0.5) - 0.5));
      vec3 tint = mix(uAccentB * 0.28, uAccentA * 0.42, unitField);
      baseDark = mix(baseDark, tint, 0.48) + uAccentA * (contour * 0.09);
    }

    gl_FragColor = vec4(baseDark, uOpacity);
  }
`;

const RIBBON_VERTEX_SHADER = `
  attribute vec3 aStart;
  attribute vec3 aEnd;
  attribute vec4 aMeta;
  attribute vec2 aExtra;

  uniform float uTime;
  uniform float uFadeEnabled;
  uniform float uFadeDuration;
  uniform float uDepthFadeScale;
  uniform float uWidthTaper;
  uniform float uBaseWorldWidth;
  uniform float uSurfaceLift;

  varying float vAcross;
  varying float vCapCoord;
  varying float vBodyRatio;
  varying float vHalfW;
  varying float vAge;
  varying float vEnergy;
  varying float vDepth;
  varying float vHue;
  varying float vNoise;

  void main() {
    float gen = max(0.0, aMeta.y);
    float life = max(0.05, uFadeDuration * pow(uDepthFadeScale, gen));
    float age = (uTime - aMeta.x) / life;
    if (uFadeEnabled > 0.5 && age >= 1.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    vec3 p0 = aStart * uSurfaceLift;
    vec3 p1 = aEnd * uSurfaceLift;
    vec3 delta = p1 - p0;
    float segLen = length(delta);
    vec3 tangent = segLen > 1e-6 ? delta / segLen : vec3(1.0, 0.0, 0.0);

    float clampedAge = clamp(age, 0.0, 1.0);
    float taper = pow(max(0.12, 1.0 - uWidthTaper * 0.45), gen);
    float fadeShrink = uFadeEnabled > 0.5 ? mix(1.0, 0.45, clampedAge * clampedAge) : 1.0;
    float halfW = max(0.0011, uBaseWorldWidth * taper * fadeShrink);

    vec3 mid = 0.5 * (p0 + p1);
    vec3 toCam = cameraPosition - mid;
    float camDist = length(toCam);
    vec3 viewDir = camDist > 1e-5 ? toCam / camDist : vec3(0.0, 0.0, 1.0);

    vec3 side = cross(viewDir, tangent);
    float sideLen = length(side);
    if (sideLen < 1e-4) {
      side = cross(vec3(0.0, 1.0, 0.0), tangent);
      sideLen = length(side);
      if (sideLen < 1e-4) side = vec3(1.0, 0.0, 0.0);
      else side /= sideLen;
    } else {
      side /= sideLen;
    }

    float totalHalfLen = 0.5 * segLen + halfW;
    float alongCentered = (position.x * 2.0 - 1.0) * totalHalfLen;
    vec3 worldPos = mid + tangent * alongCentered + side * (position.y * halfW);

    vAcross = position.y;
    vCapCoord = alongCentered;
    vBodyRatio = 0.5 * segLen;
    vHalfW = halfW;
    vAge = clampedAge;
    vEnergy = clamp(aMeta.z, 0.0, 1.0);
    vDepth = aExtra.x;
    vHue = aExtra.y;
    vNoise = aMeta.w;

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const RIBBON_FRAGMENT_SHADER = `
  uniform float uFadeEnabled;
  uniform int uFadeCurve;
  uniform int uColorMode;
  uniform float uGlowIntensity;
  uniform vec3 uStop0;
  uniform vec3 uStop1;
  uniform vec3 uStop2;
  uniform vec3 uStop3;

  varying float vAcross;
  varying float vCapCoord;
  varying float vBodyRatio;
  varying float vHalfW;
  varying float vAge;
  varying float vEnergy;
  varying float vDepth;
  varying float vHue;
  varying float vNoise;

  vec3 samplePalette(float t) {
    float x = clamp(t, 0.0, 1.0) * 3.0;
    if (x < 1.0) return mix(uStop0, uStop1, x);
    if (x < 2.0) return mix(uStop1, uStop2, x - 1.0);
    return mix(uStop2, uStop3, x - 2.0);
  }

  vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
  }

  void main() {
    float capExcess = max(0.0, abs(vCapCoord) - vBodyRatio) / max(0.0008, vHalfW);
    float radial = length(vec2(capExcess, vAcross));
    if (radial > 1.0) discard;

    float crossAlpha = 1.0 - smoothstep(0.30, 1.0, radial);
    float fadeAlpha = 1.0;
    float flash = 0.0;

    if (uFadeEnabled > 0.5) {
      if (uFadeCurve == 0) {
        fadeAlpha = 1.0 - smoothstep(0.0, 1.0, vAge);
      } else if (uFadeCurve == 1) {
        fadeAlpha = 1.0 - vAge;
      } else if (uFadeCurve == 2) {
        fadeAlpha = pow(max(0.0, 1.0 - vAge), 2.1);
        flash = exp(-vAge * 12.0) * (0.4 + 0.5 * vEnergy);
      } else {
        fadeAlpha = 1.0 - smoothstep(0.66, 1.0, vAge);
      }
    }

    float colorT = vDepth;
    if (uColorMode == 1) {
      colorT = uFadeEnabled > 0.5 ? vAge : vDepth;
    } else if (uColorMode == 2) {
      colorT = clamp(vNoise, 0.0, 1.0);
    }

    vec3 baseColor = uColorMode == 3
      ? mix(samplePalette(vDepth), hsv2rgb(vec3(fract(vHue + vDepth * 0.16), 0.72, 0.96)), 0.62)
      : samplePalette(colorT);

    float energyBoost = mix(0.72, 1.32, vEnergy);
    float core = exp(-radial * radial * 4.2) * uGlowIntensity * energyBoost;
    vec3 litColor = baseColor * (0.9 + core * 0.62) + uStop0 * (core * 0.3 + flash * 0.5);
    float alpha = clamp(crossAlpha * fadeAlpha * mix(0.82, 0.98, vEnergy), 0.0, 1.0);
    if (alpha < 0.004) discard;

    gl_FragColor = vec4(litColor, alpha);
  }
`;

const TIP_VERTEX_SHADER = `
  attribute vec3 color;
  uniform float uPointSize;
  varying vec3 vColor;
  void main() {
    vColor = color;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(uPointSize / max(0.25, -mvPos.z), 2.0, 28.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const TIP_FRAGMENT_SHADER = `
  varying vec3 vColor;
  void main() {
    vec2 uv = gl_PointCoord * 2.0 - 1.0;
    float r = dot(uv, uv);
    if (r > 1.0) discard;
    float glow = exp(-r * 3.4);
    gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.45) * glow, glow * 0.92);
  }
`;

const DEFAULT_CAMERA_POS = /** @type {[number, number, number]} */ ([1.55, 1.15, 2.45]);

/**
 * Mounts the branching 3D viewport and binds GPU buffers to a `BranchingSimulator`.
 * @param {import('./branching_sim.js').BranchingSimulator} sim
 * @param {{
 *   containerId?: string,
 *   canvasId?: string,
 *   onFrame?: (dt: number) => void,
 *   initSceneFn?: typeof initScene,
 * }} [opts]
 */
export function createBranchingScene(sim, opts = {}) {
  const {
    containerId = 'canvasContainer',
    canvasId = 'threeCanvas',
    onFrame = null,
    initSceneFn = initScene,
  } = opts;

  let lastFrameMs = 0;
  /** @type {(() => void)|null} */
  let syncGpuState = null;

  const sceneHandle = initSceneFn(containerId, canvasId, {
    sphereOpacity: 0.14,
    sphereRadius: 1.0,
    showSphere: true,
    cameraPosition: [...DEFAULT_CAMERA_POS],
    minDistance: 1.45,
    maxDistance: 8.0,
    autoRotate: sim.params.autoRotate,
    autoRotateSpeed: 1.2,
    onAnimate: () => {
      if (!syncGpuState) return;
      const now = performance.now();
      const dt = lastFrameMs > 0 ? Math.min(0.1, (now - lastFrameMs) / 1000) : 1 / 60;
      lastFrameMs = now;
      onFrame?.(dt);
      syncGpuState();
    },
  });

  const { scene, camera, controls, sphere } = sceneHandle;

  const backdropGeo = new THREE.SphereGeometry(0.992, 64, 48);
  const initialStops = PALETTES[sim.params.palette].stops;
  const backdropUniforms = {
    uShowNoise: { value: sim.params.showNoiseField ? 1 : 0 },
    uNoiseType: { value: NOISE_TYPE_IDS[sim.params.noiseType] },
    uNoiseScale: { value: sim.params.noiseScale },
    uNoiseTime: { value: sim.noiseTime },
    uNoiseDrift: { value: sim.params.noiseDrift },
    uOctaves: { value: sim.params.octaves },
    uLacunarity: { value: sim.params.lacunarity },
    uGain: { value: sim.params.gain },
    uSeed: { value: (sim.params.seed % 997) * 0.13 },
    uOpacity: { value: 0.96 },
    uAccentA: { value: new THREE.Vector3(...initialStops[1]) },
    uAccentB: { value: new THREE.Vector3(...initialStops[3]) },
  };
  const backdropMat = new THREE.ShaderMaterial({
    uniforms: backdropUniforms,
    vertexShader: BACKDROP_VERTEX_SHADER,
    fragmentShader: BACKDROP_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: true,
  });
  const backdropMesh = new THREE.Mesh(backdropGeo, backdropMat);
  backdropMesh.renderOrder = -1;
  scene.add(backdropMesh);

  const ribbonGeo = new THREE.InstancedBufferGeometry();
  ribbonGeo.setAttribute('position', new THREE.Float32BufferAttribute([
    0, -1, 0,
    1, -1, 0,
    0, 1, 0,
    1, 1, 0,
  ], 3));
  ribbonGeo.setIndex([0, 1, 2, 2, 1, 3]);

  const attrStart = new THREE.InstancedBufferAttribute(sim.segStart, 3);
  const attrEnd = new THREE.InstancedBufferAttribute(sim.segEnd, 3);
  const attrMeta = new THREE.InstancedBufferAttribute(sim.segMeta, 4);
  const attrExtra = new THREE.InstancedBufferAttribute(sim.segExtra, 2);
  attrStart.setUsage(THREE.StreamDrawUsage);
  attrEnd.setUsage(THREE.StreamDrawUsage);
  attrMeta.setUsage(THREE.StreamDrawUsage);
  attrExtra.setUsage(THREE.StreamDrawUsage);

  ribbonGeo.setAttribute('aStart', attrStart);
  ribbonGeo.setAttribute('aEnd', attrEnd);
  ribbonGeo.setAttribute('aMeta', attrMeta);
  ribbonGeo.setAttribute('aExtra', attrExtra);
  ribbonGeo.instanceCount = sim.segmentTotal;

  const ribbonUniforms = {
    uTime: { value: sim.simTime },
    uFadeEnabled: { value: sim.params.fadeEnabled ? 1 : 0 },
    uFadeDuration: { value: sim.params.fadeDuration },
    uDepthFadeScale: { value: sim.params.depthFadeScale },
    uWidthTaper: { value: sim.params.widthTaper },
    uFadeCurve: { value: FADE_CURVE_IDS[sim.params.fadeCurve] },
    uColorMode: { value: COLOR_MODE_IDS[sim.params.colorMode] },
    uGlowIntensity: { value: sim.params.glowIntensity },
    uBaseWorldWidth: { value: sim.params.lineWidth * 0.0042 },
    uSurfaceLift: { value: sim.params.space === 'surface' ? 1.004 : 1.0 },
    uStop0: { value: new THREE.Vector3(...initialStops[0]) },
    uStop1: { value: new THREE.Vector3(...initialStops[1]) },
    uStop2: { value: new THREE.Vector3(...initialStops[2]) },
    uStop3: { value: new THREE.Vector3(...initialStops[3]) },
  };

  const ribbonMat = new THREE.ShaderMaterial({
    uniforms: ribbonUniforms,
    vertexShader: RIBBON_VERTEX_SHADER,
    fragmentShader: RIBBON_FRAGMENT_SHADER,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const segmentMesh = new THREE.Mesh(ribbonGeo, ribbonMat);
  segmentMesh.frustumCulled = false;
  segmentMesh.renderOrder = 2;
  scene.add(segmentMesh);

  const tipGeo = new THREE.BufferGeometry();
  const attrTipPos = new THREE.BufferAttribute(sim.tipPositions, 3);
  const attrTipCol = new THREE.BufferAttribute(sim.tipColors, 3);
  attrTipPos.setUsage(THREE.StreamDrawUsage);
  attrTipCol.setUsage(THREE.StreamDrawUsage);
  tipGeo.setAttribute('position', attrTipPos);
  tipGeo.setAttribute('color', attrTipCol);
  tipGeo.setDrawRange(0, Math.min(MAX_TIP_CAP, sim.activeTips.length));

  const tipUniforms = {
    uPointSize: { value: 26 },
  };
  const tipMat = new THREE.ShaderMaterial({
    uniforms: tipUniforms,
    vertexShader: TIP_VERTEX_SHADER,
    fragmentShader: TIP_FRAGMENT_SHADER,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const tipPoints = new THREE.Points(tipGeo, tipMat);
  tipPoints.frustumCulled = false;
  tipPoints.renderOrder = 3;
  scene.add(tipPoints);

  let uploadedSegVersion = -1;
  let uploadedTipsVersion = -1;

  syncGpuState = () => {
    const p = sim.params;
    const stops = PALETTES[p.palette].stops;

    controls.autoRotate = p.autoRotate;
    if (sphere) sphere.visible = p.showWireframe;

    const isSurface = p.space === 'surface';
    backdropUniforms.uShowNoise.value = p.showNoiseField ? 1 : 0;
    backdropUniforms.uNoiseType.value = NOISE_TYPE_IDS[p.noiseType];
    backdropUniforms.uNoiseScale.value = p.noiseScale;
    backdropUniforms.uNoiseTime.value = sim.noiseTime;
    backdropUniforms.uNoiseDrift.value = p.noiseDrift;
    backdropUniforms.uOctaves.value = p.octaves;
    backdropUniforms.uLacunarity.value = p.lacunarity;
    backdropUniforms.uGain.value = p.gain;
    backdropUniforms.uSeed.value = (p.seed % 997) * 0.13;
    backdropUniforms.uOpacity.value = isSurface ? 0.97 : (p.showNoiseField ? 0.24 : 0.07);
    backdropUniforms.uAccentA.value.set(stops[1][0], stops[1][1], stops[1][2]);
    backdropUniforms.uAccentB.value.set(stops[3][0], stops[3][1], stops[3][2]);
    if (backdropMat.depthWrite !== isSurface) {
      backdropMat.depthWrite = isSurface;
      backdropMat.needsUpdate = true;
    }

    ribbonUniforms.uTime.value = sim.simTime;
    ribbonUniforms.uFadeEnabled.value = p.fadeEnabled ? 1 : 0;
    ribbonUniforms.uFadeDuration.value = p.fadeDuration;
    ribbonUniforms.uDepthFadeScale.value = p.depthFadeScale;
    ribbonUniforms.uWidthTaper.value = p.widthTaper;
    ribbonUniforms.uFadeCurve.value = FADE_CURVE_IDS[p.fadeCurve];
    ribbonUniforms.uColorMode.value = COLOR_MODE_IDS[p.colorMode];
    ribbonUniforms.uGlowIntensity.value = p.glowIntensity;
    ribbonUniforms.uBaseWorldWidth.value = p.lineWidth * 0.0042;
    ribbonUniforms.uSurfaceLift.value = isSurface ? 1.004 : 1.0;
    ribbonUniforms.uStop0.value.set(stops[0][0], stops[0][1], stops[0][2]);
    ribbonUniforms.uStop1.value.set(stops[1][0], stops[1][1], stops[1][2]);
    ribbonUniforms.uStop2.value.set(stops[2][0], stops[2][1], stops[2][2]);
    ribbonUniforms.uStop3.value.set(stops[3][0], stops[3][1], stops[3][2]);

    if (sim.segmentsVersion !== uploadedSegVersion) {
      uploadedSegVersion = sim.segmentsVersion;
      ribbonGeo.instanceCount = Math.min(MAX_SEGMENTS, sim.segmentTotal);
      attrStart.needsUpdate = true;
      attrEnd.needsUpdate = true;
      attrMeta.needsUpdate = true;
      attrExtra.needsUpdate = true;
    }

    const showActiveTips = p.showTips && p.growthMode !== 'instant';
    tipPoints.visible = showActiveTips;
    tipUniforms.uPointSize.value = 16 + p.lineWidth * 5.5;
    if (sim.tipsVersion !== uploadedTipsVersion) {
      uploadedTipsVersion = sim.tipsVersion;
      tipGeo.setDrawRange(0, Math.min(MAX_TIP_CAP, sim.activeTips.length));
      attrTipPos.needsUpdate = true;
      attrTipCol.needsUpdate = true;
    }
  };

  syncGpuState();

  const resetCamera = () => {
    camera.position.set(DEFAULT_CAMERA_POS[0], DEFAULT_CAMERA_POS[1], DEFAULT_CAMERA_POS[2]);
    if ('target' in controls && controls.target && typeof controls.target.set === 'function') {
      controls.target.set(0, 0, 0);
    }
    controls.update();
  };

  const dispose = () => {
    backdropGeo.dispose();
    backdropMat.dispose();
    ribbonGeo.dispose();
    ribbonMat.dispose();
    tipGeo.dispose();
    tipMat.dispose();
    sceneHandle.dispose();
  };

  return {
    scene,
    camera,
    controls,
    backdropMesh,
    segmentMesh,
    tipPoints,
    syncGpuState,
    resetCamera,
    dispose,
  };
}
