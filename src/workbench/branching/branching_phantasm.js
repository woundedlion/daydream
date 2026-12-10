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

const FULLSCREEN_VERTEX_SHADER = 'void main() { gl_Position = vec4(position, 1.0); }';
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
const LED_COLOR_FRAGMENT_SHADER = `
  uniform sampler2D uLattice;
  uniform highp usampler2D uSrgbTransfer;
  out highp uvec4 ledColor;
  void main() {
    vec3 srgb = texelFetch(uLattice, ivec2(gl_FragCoord.xy), 0).rgb;
    ivec3 bytes = ivec3(round(srgb * 255.0));
    ledColor = uvec4(
      texelFetch(uSrgbTransfer, ivec2(bytes.r, 0), 0).r,
      texelFetch(uSrgbTransfer, ivec2(bytes.g, 0), 0).r,
      texelFetch(uSrgbTransfer, ivec2(bytes.b, 0), 0).r,
      65535u);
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
  const ledColorTarget = new THREE.WebGLRenderTarget(W, H, {
    format: THREE.RGBAIntegerFormat,
    type: THREE.UnsignedShortType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
  });
  const srgbTransfer = new THREE.DataTexture(RIBBON_TO_LINEAR16, RIBBON_TO_LINEAR16.length, 1,
    THREE.RedIntegerFormat, THREE.UnsignedShortType);
  srgbTransfer.needsUpdate = true;
  const latticeGeometry = new THREE.PlaneGeometry(2, 2);
  const latticeMaterial = new THREE.ShaderMaterial({
    uniforms: { uBranchImage: { value: cubeTarget.texture } },
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: LATTICE_FRAGMENT_SHADER,
  });
  const ledColorMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uLattice: { value: latticeTarget.texture }, uSrgbTransfer: { value: srgbTransfer } },
    vertexShader: FULLSCREEN_VERTEX_SHADER,
    fragmentShader: LED_COLOR_FRAGMENT_SHADER,
  });
  const latticeScene = new THREE.Scene();
  const latticePlane = new THREE.Mesh(latticeGeometry, latticeMaterial);
  latticePlane.frustumCulled = false;
  latticeScene.add(latticePlane);
  const latticeCamera = new THREE.Camera();
  const geometry = createDotGeometry(DOT_RADIUS, COUNT);
  const { material, uniforms } = createDotMaterial(ledColorTarget.texture);
  const mesh = new THREE.InstancedMesh(geometry, material, COUNT);
  mesh.frustumCulled = false;
  mesh.instanceMatrix.array.set(sphereDotMatrices(LATTICE, 1));
  mesh.instanceMatrix.needsUpdate = true;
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
      latticeScene.overrideMaterial = ledColorMaterial;
      renderer.setRenderTarget(ledColorTarget);
      renderer.render(latticeScene, latticeCamera);
    } finally {
      latticeScene.overrideMaterial = null;
      renderer.setRenderTarget(previous, cubeFace, mipLevel);
    }
  };

  const dispose = () => {
    displayScene.remove(mesh);
    mesh.dispose();
    geometry.dispose();
    material.dispose();
    cubeTarget.dispose();
    latticeTarget.dispose();
    ledColorTarget.dispose();
    srgbTransfer.dispose();
    latticeGeometry.dispose();
    latticeMaterial.dispose();
    ledColorMaterial.dispose();
  };

  return { mesh, update, dispose };
}
