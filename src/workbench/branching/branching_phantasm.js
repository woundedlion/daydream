/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import * as THREE from 'three';
import { createDotGeometry, createDotMaterial } from '../../renderer/led_dots.js';
import { FPS, PHANTASM_DISPLAY } from '../../renderer/frame_constants.js';
import { DISPLAY_SPHERE_RADIUS, sphereDotMatrices } from '../../renderer/geometry.js';
import { PovSweep } from '../../renderer/pov_sweep.js';
import { srgbToLinearFloat } from '../../shared/color.js';

const { w: W, h: H, dotSize } = PHANTASM_DISPLAY;
const DOT_RADIUS = dotSize / DISPLAY_SPHERE_RADIUS;
const LATTICE = { W, H, DISPLAY_NORTH_PHI: 0, DISPLAY_SOUTH_PHI: Math.PI };
const COUNT = W * H;
const RIBBON_TO_LINEAR16 = Uint16Array.from({ length: 256 },
  (_, byte) => Math.round(srgbToLinearFloat(byte / 255) * 65535));

const LATTICE_FRAGMENT_SHADER = `
  uniform samplerCube uBranchImage;
  const float PI = 3.141592653589793;
  void main() {
    float theta = 2.0 * PI * floor(gl_FragCoord.x) / ${W}.0;
    float phi = PI * floor(gl_FragCoord.y) / ${H - 1}.0;
    vec3 direction = vec3(cos(theta) * sin(phi), cos(phi), sin(theta) * sin(phi));
    gl_FragColor = textureCube(uBranchImage, direction);
  }
`;

/**
 * Samples an inside-out branch scene on the Phantasm LED lattice and presents
 * successive half-turns through the shared POV response.
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.Scene} captureScene - Source geometry viewed from the sphere center.
 * @param {THREE.Scene} displayScene - Scene that holds the LED mesh.
 */
export function createBranchingPhantasm(renderer, captureScene, displayScene) {
  const cubeTarget = new THREE.WebGLCubeRenderTarget(W, { generateMipmaps: false });
  const cubeCamera = new THREE.CubeCamera(0.01, 16, cubeTarget);
  const latticeTarget = new THREE.WebGLRenderTarget(W, H, { depthBuffer: false });
  const latticeGeometry = new THREE.PlaneGeometry(2, 2);
  const latticeMaterial = new THREE.ShaderMaterial({
    uniforms: { uBranchImage: { value: cubeTarget.texture } },
    vertexShader: 'void main() { gl_Position = vec4(position, 1.0); }',
    fragmentShader: LATTICE_FRAGMENT_SHADER,
  });
  const latticeScene = new THREE.Scene();
  const latticePlane = new THREE.Mesh(latticeGeometry, latticeMaterial);
  latticePlane.frustumCulled = false;
  latticeScene.add(latticePlane);
  const latticeCamera = new THREE.Camera();
  const rgba = new Uint8Array(COUNT * 4);
  const pixels = new Uint16Array(COUNT * 3);

  const geometry = createDotGeometry(DOT_RADIUS, COUNT);
  const { material, uniforms } = createDotMaterial();
  const mesh = new THREE.InstancedMesh(geometry, material, COUNT);
  mesh.frustumCulled = false;
  mesh.instanceMatrix.array.set(sphereDotMatrices(LATTICE, 1));
  mesh.instanceMatrix.needsUpdate = true;
  const colors = new THREE.InstancedBufferAttribute(new Uint16Array(pixels.length), 3, true);
  colors.setUsage(THREE.StreamDrawUsage);
  mesh.instanceColor = colors;
  displayScene.add(mesh);
  uniforms.uCullThreshold.value = -DOT_RADIUS;
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    uniforms.uCameraPos.value.copy(camera.position);
  };

  /** @type {PovSweep|null} */
  let sweep = null;
  let halfTurn = -1;

  const sample = () => {
    const previous = renderer.getRenderTarget();
    const cubeFace = renderer.getActiveCubeFace();
    const mipLevel = renderer.getActiveMipmapLevel();
    try {
      cubeCamera.update(renderer, captureScene);
      renderer.setRenderTarget(latticeTarget);
      renderer.render(latticeScene, latticeCamera);
      renderer.readRenderTargetPixels(latticeTarget, 0, 0, W, H, rgba);
    } finally {
      renderer.setRenderTarget(previous, cubeFace, mipLevel);
    }

    // The capture shaders write display-referred sRGB values.
    for (let i = 0; i < COUNT; i++) {
      pixels[i * 3] = RIBBON_TO_LINEAR16[rgba[i * 4]];
      pixels[i * 3 + 1] = RIBBON_TO_LINEAR16[rgba[i * 4 + 1]];
      pixels[i * 3 + 2] = RIBBON_TO_LINEAR16[rgba[i * 4 + 2]];
    }
  };

  /**
   * @param {number} elapsed - Shared POV clock, in seconds.
   * @param {() => boolean} refresh - Updates capture state and reports whether the source changed.
   * @param {boolean} reset - Immediately presents an edited or newly enabled view.
   */
  const update = (elapsed, refresh, reset) => {
    const phase = elapsed * FPS;
    const turn = Math.floor(phase);
    if (reset || turn !== halfTurn) {
      for (let missed = halfTurn + 1; sweep && !reset && missed < turn; missed++) {
        sweep.beginFrame(pixels);
      }
      if (refresh() || !sweep) sample();
      sweep ??= new PovSweep(W, H, pixels, 0, 1000 / FPS);
      if (reset || halfTurn < 0) sweep.reset(pixels);
      else sweep.beginFrame(pixels);
      halfTurn = turn;
    }
    if (!sweep) return;
    colors.array.set(sweep.visualPixels(phase - turn));
    colors.needsUpdate = true;
  };

  const dispose = () => {
    displayScene.remove(mesh);
    mesh.dispose();
    geometry.dispose();
    material.dispose();
    cubeTarget.dispose();
    latticeTarget.dispose();
    latticeGeometry.dispose();
    latticeMaterial.dispose();
  };

  return { mesh, update, dispose };
}
