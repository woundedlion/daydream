/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Noise field labels and availability for tools/branching.html.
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
