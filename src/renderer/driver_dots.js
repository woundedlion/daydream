/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import * as THREE from "three";
import { createDotGeometry, createDotMaterial } from "./led_dots.js";

/** @typedef {import('./driver.js').RgbMesh} RgbMesh */

/**
 * (Re)build the InstancedMesh of dots, one instance per pixel (W*H). Disposes
 * any previous mesh, lazily builds the dot material (whose injected shader
 * hides black pixels and back-face-culls the far hemisphere), and picks a
 * sphere tessellation that drops as pixel count rises to cap geometry cost.
 * @param {import('./driver.js').Daydream} driver - Display state.
 */
export function setupDots(driver) {
  driver.releaseDotMesh();

  initializeDotMaterial(driver);

  const totalPixels = driver.W * driver.H;
  driver.dotGeometry = createDotGeometry(driver.DOT_SIZE, totalPixels);

  driver.dotMesh = /** @type {RgbMesh} */ (new THREE.InstancedMesh(
    driver.dotGeometry,
    /** @type {THREE.MeshBasicMaterial} */ (driver.dotMaterial),
    totalPixels
  ));

  driver.dotMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  driver.dotMesh.count = totalPixels;
  driver.dotMesh.frustumCulled = false;
  driver.scene.add(driver.dotMesh);
}

/** @param {import('./driver.js').Daydream} driver */
function initializeDotMaterial(driver) {
  if (driver.dotMaterial) return;
  const { material, uniforms } = createDotMaterial();
  driver.dotMaterial = material;
  driver.cullUniforms = uniforms;
}
