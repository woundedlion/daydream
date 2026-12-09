/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import * as THREE from 'three';
import { createDotGeometry, createDotMaterial } from '../../renderer/led_dots.js';
import { PHANTASM_DISPLAY } from '../../renderer/frame_constants.js';
import { DISPLAY_SPHERE_RADIUS, sphereDotMatrices } from '../../renderer/geometry.js';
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
 * Presents a branch scene on the Phantasm LED lattice.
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
  const colors = new THREE.InstancedBufferAttribute(pixels, 3, true);
  colors.setUsage(THREE.StreamDrawUsage);
  mesh.instanceColor = colors;
  displayScene.add(mesh);
  uniforms.uCullThreshold.value = -DOT_RADIUS;
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    uniforms.uCameraPos.value.copy(camera.position);
  };

  const update = () => {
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
