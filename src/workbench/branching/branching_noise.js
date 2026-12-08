/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Noise field labels, capability predicates, and deterministic integer seeding
 * utilities for tools/branching.html (field evaluation runs in C++ WASM).
 */

/**
 * @typedef {'none'|'simplex'|'curl'|'ridged'|'warped'} NoiseType
 * @typedef {'off'|NoiseType} CompareNoiseType
 * @typedef {'deflect'|'align'|'modulated'} SteeringMode
 */

/** @type {Record<NoiseType, string>} */
export const NOISE_LABELS = {
  none: 'No Noise',
  simplex: 'Gradient FBM',
  curl: 'Curl Flow',
  ridged: 'Ridged Multifractal',
  warped: 'Domain Warped',
};

/**
 * Whether `kind` applies nonzero perturbation.
 * @param {NoiseType} kind
 * @returns {boolean}
 */
export function usesAnyNoise(kind) {
  return kind !== 'none';
}

/**
 * Whether `kind` varies coherently with spatial frequency (`noiseScale`).
 * @param {NoiseType} kind
 * @returns {boolean}
 */
export function usesSpatialFrequency(kind) {
  return kind !== 'none';
}

/**
 * Whether `kind` accumulates multiple FBM octaves (`octaves`, `lacunarity`, `gain`).
 * @param {NoiseType} kind
 * @returns {boolean}
 */
export function usesMultiOctave(kind) {
  return kind !== 'none';
}

/**
 * Mixes two 32-bit integers into an avalanche-hashed unsigned 32-bit seed.
 * @param {number} seed - Base seed.
 * @param {number} salt - Stream salt.
 * @returns {number} Unsigned 32-bit mixed seed.
 */
export function mixSeed(seed, salt) {
  let h = (seed ^ Math.imul(salt | 0, 0x9e3779b9)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Maps an unsigned integer seed to a deterministic float in [0, 1).
 * @param {number} seed - Input seed.
 * @param {number} salt - Stream index.
 * @returns {number} Uniform float in [0, 1).
 */
export function seededUnit(seed, salt) {
  return mixSeed(seed, salt) / 4294967296;
}

/**
 * Builds a stateful Mulberry32 PRNG returning floats in [0, 1).
 * @param {number} seed - Initial integer seed.
 * @returns {() => number} Generator function.
 */
export function createRng(seed) {
  let a = mixSeed(seed, 0x6d2b79f5);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
