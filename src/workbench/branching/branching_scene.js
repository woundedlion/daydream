/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Three.js scene for tools/branching.html: instanced anti-aliased branch
 * ribbons with live GPU fade/taper/energy uniforms, glowing active tip
 * particles, inner sphere 4D noise visualization, and synchronized single-WebGL
 * split-viewport comparison rendering.
 */

import * as THREE from 'three';
import { initScene } from '../shared.js';
import { createBranchingPhantasm } from './branching_phantasm.js';
import { glslSphereNoisePrelude } from './branching_noise.js';
import { MAX_SEGMENTS, MAX_TIP_CAP, PALETTES } from './branching_sim.js';

const NOISE_TYPE_IDS = {
  none: -1,
  simplex: 0,
  curl: 1,
  ridged: 2,
  warped: 3,
  cellular: 4,
  white: 5,
  value: 6,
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

    if (uShowNoise == 1 && uNoiseType >= 0) {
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
 * Builds the GPU backdrop, instanced ribbon mesh, and active-tip point cloud
 * bound to one `BranchingSimulator` inside `targetScene`.
 * @param {THREE.Scene} targetScene
 * @param {import('./branching_sim.js').BranchingSimulator} targetSim
 * @param {THREE.WebGLRenderer} renderer
 */
function createRenderAssembly(targetScene, targetSim, renderer) {
  const backdropGeo = new THREE.SphereGeometry(0.992, 64, 48);
  const initialStops = PALETTES[targetSim.params.palette].stops;
  const backdropUniforms = {
    uShowNoise: { value: targetSim.params.showNoiseField ? 1 : 0 },
    uNoiseType: { value: NOISE_TYPE_IDS[targetSim.params.noiseType] },
    uNoiseScale: { value: targetSim.params.noiseScale },
    uNoiseTime: { value: targetSim.noiseTime },
    uNoiseDrift: { value: targetSim.params.noiseDrift },
    uOctaves: { value: targetSim.params.octaves },
    uLacunarity: { value: targetSim.params.lacunarity },
    uGain: { value: targetSim.params.gain },
    uSeed: { value: (targetSim.params.seed % 997) * 0.13 },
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
  targetScene.add(backdropMesh);

  const ribbonGeo = new THREE.InstancedBufferGeometry();
  ribbonGeo.setAttribute('position', new THREE.Float32BufferAttribute([
    0, -1, 0,
    1, -1, 0,
    0, 1, 0,
    1, 1, 0,
  ], 3));
  ribbonGeo.setIndex([0, 1, 2, 2, 1, 3]);

  const attrStart = new THREE.InstancedBufferAttribute(targetSim.segStart, 3);
  const attrEnd = new THREE.InstancedBufferAttribute(targetSim.segEnd, 3);
  const attrMeta = new THREE.InstancedBufferAttribute(targetSim.segMeta, 4);
  const attrExtra = new THREE.InstancedBufferAttribute(targetSim.segExtra, 2);
  const segmentAttributes = [attrStart, attrEnd, attrMeta, attrExtra];
  let queuedResetCount = -1;
  let queuedWrites = 0;
  let uploadedResetCount = -1;
  let uploadedWrites = 0;
  for (const attr of segmentAttributes) {
    attr.setUsage(THREE.StreamDrawUsage);
    attr.onUpload(() => {
      // All four attributes upload together. Initial buffer creation leaves ranges queued.
      uploadedResetCount = queuedResetCount;
      uploadedWrites = queuedWrites;
      attr.clearUpdateRanges();
    });
  }

  ribbonGeo.setAttribute('aStart', attrStart);
  ribbonGeo.setAttribute('aEnd', attrEnd);
  ribbonGeo.setAttribute('aMeta', attrMeta);
  ribbonGeo.setAttribute('aExtra', attrExtra);
  ribbonGeo.instanceCount = targetSim.segmentTotal;

  const ribbonUniforms = {
    uTime: { value: targetSim.simTime },
    uFadeEnabled: { value: targetSim.params.fadeEnabled ? 1 : 0 },
    uFadeDuration: { value: targetSim.params.fadeDuration },
    uDepthFadeScale: { value: targetSim.params.depthFadeScale },
    uWidthTaper: { value: targetSim.params.widthTaper },
    uFadeCurve: { value: FADE_CURVE_IDS[targetSim.params.fadeCurve] },
    uColorMode: { value: COLOR_MODE_IDS[targetSim.params.colorMode] },
    uGlowIntensity: { value: targetSim.params.glowIntensity },
    uBaseWorldWidth: { value: targetSim.params.lineWidth * 0.0042 },
    uSurfaceLift: { value: targetSim.params.space === 'surface' ? 1.004 : 1.0 },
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
  targetScene.add(segmentMesh);

  const tipGeo = new THREE.BufferGeometry();
  const attrTipPos = new THREE.BufferAttribute(targetSim.tipPositions, 3);
  const attrTipCol = new THREE.BufferAttribute(targetSim.tipColors, 3);
  attrTipPos.setUsage(THREE.StreamDrawUsage);
  attrTipCol.setUsage(THREE.StreamDrawUsage);
  tipGeo.setAttribute('position', attrTipPos);
  tipGeo.setAttribute('color', attrTipCol);
  tipGeo.setDrawRange(0, Math.min(MAX_TIP_CAP, targetSim.activeTips.length));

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
  targetScene.add(tipPoints);

  let syncedSegVersion = -1;
  let uploadedTipsVersion = -1;

  const ribbonBackground = targetScene.background;
  const phantasmBackground = new THREE.Color(0x000000);
  /** @type {ReturnType<typeof createBranchingPhantasm>|null} */
  let phantasm = null;
  /** @type {THREE.ShaderMaterial|null} */
  let captureBackdropMaterial = null;
  /** @type {THREE.ShaderMaterial|null} */
  let captureTipMaterial = null;
  /** @type {((force: boolean) => boolean)|null} */
  let syncCapture = null;

  const createPhantasm = () => {
    const capture = new THREE.Scene();
    capture.background = phantasmBackground;
    captureBackdropMaterial = new THREE.ShaderMaterial({
      uniforms: backdropUniforms,
      vertexShader: BACKDROP_VERTEX_SHADER,
      fragmentShader: BACKDROP_FRAGMENT_SHADER,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
    });
    const captureBackdrop = new THREE.Mesh(backdropGeo, captureBackdropMaterial);
    captureBackdrop.renderOrder = backdropMesh.renderOrder;
    const captureRibbons = new THREE.Mesh(ribbonGeo, ribbonMat);
    captureRibbons.frustumCulled = false;
    captureRibbons.renderOrder = segmentMesh.renderOrder;
    captureTipMaterial = tipMat.clone();
    const captureTips = new THREE.Points(tipGeo, captureTipMaterial);
    captureTips.renderOrder = tipPoints.renderOrder;
    captureTips.frustumCulled = false;
    capture.add(captureBackdrop, captureRibbons, captureTips);

    /** @type {typeof targetSim.params|null} */
    let lastParams = null;
    let lastSegments = -1;
    let lastTips = -1;
    let lastFadeTime = -1;
    let lastNoiseTime = -1;
    syncCapture = (force) => {
      const p = targetSim.params;
      const fadeTime = p.fadeEnabled ? targetSim.simTime : 0;
      const noiseTime = p.showNoiseField ? targetSim.noiseTime : 0;
      const tips = p.showTips ? targetSim.tipsVersion : 0;
      const changed = force || lastParams !== p || lastSegments !== targetSim.segmentsVersion
        || lastTips !== tips || lastFadeTime !== fadeTime || lastNoiseTime !== noiseTime;
      lastParams = p;
      lastSegments = targetSim.segmentsVersion;
      lastTips = tips;
      lastFadeTime = fadeTime;
      lastNoiseTime = noiseTime;
      captureBackdrop.visible = p.showNoiseField;
      captureTips.visible = p.showTips && p.growthMode !== 'instant';
      if (captureTipMaterial) captureTipMaterial.uniforms.uPointSize.value = tipUniforms.uPointSize.value / 5;
      return changed;
    };
    return createBranchingPhantasm(renderer, capture, targetScene);
  };

  /**
   * @param {number} displayTime - Shared display clock in seconds.
   * @param {boolean} refresh - Whether to present a control edit immediately.
   */
  const sync = (displayTime, refresh) => {
    const p = targetSim.params;
    const stops = PALETTES[p.palette].stops;
    const isSurface = p.space === 'surface';

    backdropUniforms.uShowNoise.value = p.showNoiseField ? 1 : 0;
    backdropUniforms.uNoiseType.value = NOISE_TYPE_IDS[p.noiseType];
    backdropUniforms.uNoiseScale.value = p.noiseScale;
    backdropUniforms.uNoiseTime.value = targetSim.noiseTime;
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

    ribbonUniforms.uTime.value = targetSim.simTime;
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

    if (targetSim.segmentsVersion !== syncedSegVersion) {
      syncedSegVersion = targetSim.segmentsVersion;
      ribbonGeo.instanceCount = targetSim.segmentTotal;
      const { segmentResetCount, segmentWrites } = targetSim;
      const firstWrite = segmentResetCount === uploadedResetCount ? uploadedWrites : 0;
      const count = segmentWrites - firstWrite;
      if (count > 0) {
        const start = count >= MAX_SEGMENTS ? 0 : firstWrite % MAX_SEGMENTS;
        const firstCount = Math.min(count, MAX_SEGMENTS - start);
        const wrapCount = Math.min(count, MAX_SEGMENTS) - firstCount;
        queuedResetCount = segmentResetCount;
        queuedWrites = segmentWrites;
        for (const attr of segmentAttributes) {
          const size = attr.itemSize;
          attr.clearUpdateRanges();
          attr.addUpdateRange(start * size, firstCount * size);
          if (wrapCount > 0) attr.addUpdateRange(0, wrapCount * size);
          attr.needsUpdate = true;
        }
      }
    }

    const showActiveTips = p.showTips && p.growthMode !== 'instant';
    tipPoints.visible = showActiveTips;
    tipUniforms.uPointSize.value = 16 + p.lineWidth * 5.5;
    if (targetSim.tipsVersion !== uploadedTipsVersion) {
      uploadedTipsVersion = targetSim.tipsVersion;
      tipGeo.setDrawRange(0, Math.min(MAX_TIP_CAP, targetSim.activeTips.length));
      attrTipPos.needsUpdate = true;
      attrTipCol.needsUpdate = true;
    }

    const usePhantasm = p.renderMode === 'phantasm';
    const resetPhantasm = refresh || !phantasm?.mesh.visible;
    backdropMesh.visible = !usePhantasm;
    segmentMesh.visible = !usePhantasm;
    tipPoints.visible = showActiveTips && !usePhantasm;
    targetScene.background = usePhantasm ? phantasmBackground : ribbonBackground;
    if (usePhantasm) phantasm ??= createPhantasm();
    if (phantasm) {
      phantasm.mesh.visible = usePhantasm;
      if (usePhantasm) phantasm.update(displayTime, () => syncCapture?.(resetPhantasm) ?? false, resetPhantasm);
    }
  };

  const dispose = () => {
    phantasm?.dispose();
    captureBackdropMaterial?.dispose();
    captureTipMaterial?.dispose();
    backdropGeo.dispose();
    backdropMat.dispose();
    ribbonGeo.dispose();
    ribbonMat.dispose();
    tipGeo.dispose();
    tipMat.dispose();
  };

  return {
    rootScene: targetScene,
    backdropMesh,
    segmentMesh,
    tipPoints,
    sync,
    dispose,
  };
}

/**
 * Adjusts `camera.aspect` and widens vertical FOV on narrow panes so the unit
 * sphere never clips horizontally in side-by-side split comparison mode.
 * @param {THREE.PerspectiveCamera} camera
 * @param {number} paneW
 * @param {number} paneH
 */
function syncPaneProjection(camera, paneW, paneH) {
  const aspect = Math.max(1, paneW) / Math.max(1, paneH);
  const targetFov = aspect < 0.95
    ? Math.min(72, 2 * Math.atan(Math.tan(22.5 * Math.PI / 180) / Math.max(0.42, aspect / 0.95)) * (180 / Math.PI))
    : 45;
  if (Math.abs(camera.aspect - aspect) > 1e-5 || Math.abs(camera.fov - targetFov) > 1e-4) {
    camera.aspect = aspect;
    camera.fov = targetFov;
    camera.updateProjectionMatrix();
  }
}

/**
 * Mounts the branching 3D viewport and binds GPU buffers to `sim` (and an
 * optional synchronized `compareSim` for split-viewport noise comparison).
 * @param {import('./branching_sim.js').BranchingSimulator} sim
 * @param {{
 *   compareSim?: import('./branching_sim.js').BranchingSimulator | null,
 *   containerId?: string,
 *   canvasId?: string,
 *   doc?: Document,
 *   onFrame?: (dt: number) => void,
 *   initSceneFn?: typeof initScene,
 * }} [opts]
 */
export function createBranchingScene(sim, opts = {}) {
  const {
    compareSim = null,
    containerId = 'canvasContainer',
    canvasId = 'threeCanvas',
    doc = typeof document !== 'undefined' ? document : null,
    onFrame = null,
    initSceneFn = initScene,
  } = opts;

  let lastFrameMs = 0;
  let displayTime = 0;
  let wasSplit = false;
  /** @type {((dt?: number) => void)|null} */
  let syncGpuState = null;
  /** @type {(() => void)|null} */
  let preparePrimaryViewport = null;
  /** @type {(() => void)|null} */
  let renderCompareViewport = null;

  const onVisibilityChange = () => {
    if (doc && doc.hidden) lastFrameMs = 0;
  };
  if (doc) doc.addEventListener('visibilitychange', onVisibilityChange);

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
      if (!syncGpuState || !preparePrimaryViewport) return;
      if (doc && doc.hidden) {
        lastFrameMs = 0;
        return;
      }
      const now = performance.now();
      const dt = lastFrameMs > 0 ? Math.min(0.1, (now - lastFrameMs) / 1000) : 1 / 60;
      lastFrameMs = now;
      onFrame?.(dt);
      syncGpuState(dt);
      preparePrimaryViewport();
    },
    onAfterRender: () => {
      if (renderCompareViewport) renderCompareViewport();
    },
    onAfterResize: () => {
      wasSplit = true;
    },
  });

  const { scene, camera, renderer, controls, sphere } = sceneHandle;
  const hasViewportApi = typeof renderer.setScissorTest === 'function';
  const primaryAssembly = createRenderAssembly(scene, sim, renderer);

  /** @type {ReturnType<typeof createRenderAssembly>|null} */
  let compareAssembly = null;
  /** @type {THREE.Mesh|null} */
  let compareSphere = null;

  if (compareSim) {
    const compareScene = new THREE.Scene();
    compareScene.background = scene.background;
    if (sphere) {
      compareSphere = new THREE.Mesh(sphere.geometry, sphere.material);
      compareSphere.renderOrder = 0;
      compareScene.add(compareSphere);
    }
    compareAssembly = createRenderAssembly(compareScene, compareSim, renderer);
  }

  const measureStage = () => {
    const stageEl = doc ? doc.getElementById(containerId) : null;
    const w = Math.max(1, stageEl?.clientWidth || 800);
    const h = Math.max(1, stageEl?.clientHeight || 600);
    return { w, h };
  };

  preparePrimaryViewport = () => {
    const { w, h } = measureStage();
    const isSplit = Boolean(compareAssembly && sim.params.compareNoise !== 'off');
    if (isSplit) {
      const leftW = Math.max(1, Math.floor(w / 2));
      syncPaneProjection(camera, leftW, h);
      if (hasViewportApi) {
        renderer.setScissorTest(true);
        renderer.setViewport(0, 0, leftW, h);
        renderer.setScissor(0, 0, leftW, h);
      }
      wasSplit = true;
    } else {
      syncPaneProjection(camera, w, h);
      if (wasSplit) {
        if (hasViewportApi) {
          renderer.setScissorTest(false);
          renderer.setViewport(0, 0, w, h);
        }
        wasSplit = false;
      }
    }
  };

  renderCompareViewport = () => {
    if (!compareAssembly || sim.params.compareNoise === 'off') return;
    const { w, h } = measureStage();
    const leftW = Math.max(1, Math.floor(w / 2));
    const rightW = Math.max(1, w - leftW);
    syncPaneProjection(camera, rightW, h);
    if (hasViewportApi) {
      renderer.setViewport(leftW, 0, rightW, h);
      renderer.setScissor(leftW, 0, rightW, h);
      renderer.render(compareAssembly.rootScene, camera);
    }
  };

  syncGpuState = (dt) => {
    displayTime += dt ?? 0;
    const p = sim.params;
    controls.autoRotate = p.autoRotate;
    if (sphere) sphere.visible = p.showWireframe;
    if (compareSphere) compareSphere.visible = p.showWireframe;

    primaryAssembly.sync(displayTime, dt === undefined);
    if (compareAssembly && p.compareNoise !== 'off') {
      compareAssembly.sync(displayTime, dt === undefined);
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
    if (doc) doc.removeEventListener('visibilitychange', onVisibilityChange);
    primaryAssembly.dispose();
    if (compareAssembly) {
      compareAssembly.dispose();
      compareAssembly.rootScene.clear();
    }
    sceneHandle.dispose();
  };

  return {
    scene,
    compareScene: compareAssembly?.rootScene ?? null,
    camera,
    controls,
    backdropMesh: primaryAssembly.backdropMesh,
    segmentMesh: primaryAssembly.segmentMesh,
    tipPoints: primaryAssembly.tipPoints,
    compareSegmentMesh: compareAssembly?.segmentMesh ?? null,
    syncGpuState,
    resetCamera,
    dispose,
  };
}
