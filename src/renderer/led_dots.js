/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import * as THREE from "three";
import { dotDetailFor } from "./dot_detail.js";

/** @param {number} radius @param {number} count */
export function createDotGeometry(radius, count) {
  const detail = dotDetailFor(count);
  return new THREE.SphereGeometry(radius, detail, detail, 0, Math.PI);
}

/**
 * Creates the LED material and its camera and column-fill uniforms.
 */
export function createDotMaterial() {
  const material = new THREE.MeshBasicMaterial({
    side: THREE.FrontSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.MaxEquation,
    depthWrite: false
  });

  const uniforms = {
    uCameraPos: { value: new THREE.Vector3(0, 0, 1) },
    uCullThreshold: { value: -0.06 },
    uColumnFillArc: { value: 0 }
  };

  material.onBeforeCompile = (shader) => {
    if (!shader.vertexShader.includes('#include <begin_vertex>'))
      throw new Error('Dot shader is missing the begin_vertex chunk');
    shader.uniforms.uCameraPos = uniforms.uCameraPos;
    shader.uniforms.uCullThreshold = uniforms.uCullThreshold;
    shader.uniforms.uColumnFillArc = uniforms.uColumnFillArc;

    shader.vertexShader = 'uniform vec3 uCameraPos;\nuniform float uCullThreshold;\nuniform float uColumnFillArc;\n' + shader.vertexShader;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
        #include <begin_vertex>
        #ifdef USE_INSTANCING_COLOR
           vec3 ledColor = instanceColor;
           // Hide black pixels
           if (dot(ledColor, ledColor) < 1e-10) {
               transformed *= 0.0;
           }
           vec3 instPos = (instanceMatrix[3]).xyz;
           // Translate the two x-halves apart by ext to keep the caps round.
           // ext is the cell half-arc times COLUMN_FILL_OVERLAP and sinPhi.
           // Overlaps take the per-channel maximum. Zero fill leaves round dots.
           float sinPhi = length(instPos.xz) / max(length(instPos), 1e-6);
           float ext = uColumnFillArc * sinPhi;
           transformed.x += sign(transformed.x) * ext;
           // Backface cull: dot of instance position with camera direction
           float facing = dot(normalize(instPos), normalize(uCameraPos));
           if (facing < uCullThreshold) {
               transformed *= 0.0;
           }
        #endif
        `
    );
  };
  return { material, uniforms };
}
