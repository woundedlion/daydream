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
 * @param {THREE.Texture} [colorTexture] - RGBA16UI texels in row-major instance order.
 */
export function createDotMaterial(colorTexture) {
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

  if (colorTexture) material.defines = { USE_DOT_COLOR_TEXTURE: 1 };
  material.onBeforeCompile = (shader) => {
    if (!shader.vertexShader.includes('#include <begin_vertex>'))
      throw new Error('Dot shader is missing the begin_vertex chunk');
    shader.uniforms.uCameraPos = uniforms.uCameraPos;
    shader.uniforms.uCullThreshold = uniforms.uCullThreshold;
    shader.uniforms.uColumnFillArc = uniforms.uColumnFillArc;

    if (colorTexture) {
      shader.uniforms.uDotColorTexture = { value: colorTexture };
      shader.fragmentShader = 'varying vec3 vDotColor;\n' + shader.fragmentShader
        .replace('#include <color_fragment>', 'diffuseColor.rgb *= vDotColor;');
      shader.vertexShader = `
        uniform highp usampler2D uDotColorTexture;
        varying vec3 vDotColor;
        ` + shader.vertexShader.replace('#include <color_vertex>', `
          int width = textureSize(uDotColorTexture, 0).x;
          ivec2 cell = ivec2(gl_InstanceID % width, gl_InstanceID / width);
          vDotColor = vec3(texelFetch(uDotColorTexture, cell, 0).rgb) / 65535.0;
        `);
    }

    shader.vertexShader = 'uniform vec3 uCameraPos;\nuniform float uCullThreshold;\nuniform float uColumnFillArc;\n' + shader.vertexShader;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
        #include <begin_vertex>
        #if defined(USE_INSTANCING_COLOR) || defined(USE_DOT_COLOR_TEXTURE)
           #ifdef USE_DOT_COLOR_TEXTURE
             vec3 ledColor = vDotColor;
           #else
             vec3 ledColor = instanceColor;
           #endif
           // Hide black pixels
           if (dot(ledColor, ledColor) < 1e-10) {
               transformed *= 0.0;
           }
           vec3 instPos = (instanceMatrix[3]).xyz;
           // Column gap-fill (uColumnFillArc > 0): extend each
           // dot east-west into a PILL whose STRAIGHT (full-radius) middle
           // reaches the column-cell boundary, so a run of lit columns tiles
           // flush — flat seams, no scalloping — and only the run's terminal
           // caps stay rounded. The dot's local +x is the longitude (sweep)
           // tangent after the per-instance lookAt. We TRANSLATE the two
           // x-halves apart by ext (not scale — scaling a sphere yields an
           // oval): the bridge between them becomes a full-radius cylinder and
           // the original rounded caps ride OUT past the cell boundary into the
           // neighbour cell. Where the neighbour is lit, its own straight body
           // buries this cap (flat join); where the neighbour is dark (culled
           // to nothing) the cap shows as the rounded terminal. ext = the cell
           // half-arc times COLUMN_FILL_OVERLAP = uColumnFillArc * sinPhi; sinPhi (latitude
           // foreshortening from instPos) shrinks the cell toward the poles.
           // uColumnFillArc == 0 leaves round dots.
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
