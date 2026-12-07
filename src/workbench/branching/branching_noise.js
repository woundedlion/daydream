/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Deterministic 4D (space + time) noise ladder — zero reference, periodic
 * time-sliced white noise, single-octave value noise, and multi-octave FBM,
 * curl, ridged, domain-warped, and cellular Voronoi fields — plus the matching
 * GLSL prelude for the inner sphere backdrop.
 */

/**
 * @typedef {'none'|'white'|'value'|'simplex'|'curl'|'ridged'|'warped'|'cellular'} NoiseType
 * @typedef {'off'|NoiseType} CompareNoiseType
 * @typedef {'deflect'|'align'|'modulated'} SteeringMode
 * @typedef {{
 *   noiseType: NoiseType,
 *   noiseScale: number,
 *   noiseTime: number,
 *   noiseDrift: number,
 *   octaves: number,
 *   lacunarity: number,
 *   gain: number,
 *   seed: number,
 * }} NoiseFieldConfig
 */

export const NOISE_PERIOD = 8;

/** @type {Record<NoiseType, string>} */
export const NOISE_LABELS = {
  none: 'No Noise',
  white: 'White Noise',
  value: 'Value Noise',
  simplex: 'Gradient FBM',
  curl: 'Curl Flow',
  ridged: 'Ridged Multifractal',
  warped: 'Domain Warped',
  cellular: 'Cellular Veins',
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
  return kind !== 'none' && kind !== 'white';
}

/**
 * Whether `kind` accumulates multiple FBM octaves (`octaves`, `lacunarity`, `gain`).
 * @param {NoiseType} kind
 * @returns {boolean}
 */
export function usesMultiOctave(kind) {
  return kind !== 'none' && kind !== 'white' && kind !== 'value';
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

/** @param {number} t @returns {number} */
function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** @param {number} t @returns {number} */
function smooth3(t) {
  return t * t * (3 - 2 * t);
}

/** @param {number} a @param {number} b @param {number} t @returns {number} */
function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Integer lattice hash for 4D coordinates.
 * @param {number} ix
 * @param {number} iy
 * @param {number} iz
 * @param {number} iw
 * @param {number} seed
 * @returns {number}
 */
function hash4(ix, iy, iz, iw, seed) {
  let h = seed | 0;
  h = Math.imul(h ^ ix, 0x27d4eb2d);
  h = Math.imul(h ^ iy, 0x165667b1);
  h = Math.imul(h ^ iz, 0x9e3779b1);
  h = Math.imul(h ^ iw, 0x85ebca77);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}

/**
 * Spatially uncorrelated per-node white noise in [-1, 1] that still evolves and
 * loops smoothly over `NOISE_PERIOD` time slices via Hermite cross-fading.
 * @param {number} nodeKey - Per-joint or quantized spatial identifier.
 * @param {number} channel - Independent component stream.
 * @param {number} w - Time phase.
 * @param {number} seed - Base seed.
 * @returns {number} Value in [-1, 1].
 */
export function whiteNoisePeriodic(nodeKey, channel, w, seed) {
  const wf = Math.floor(w);
  const slice0 = ((wf % NOISE_PERIOD) + NOISE_PERIOD) % NOISE_PERIOD;
  const slice1 = (slice0 + 1) % NOISE_PERIOD;
  const blend = smooth3(w - wf);
  const s0 = slice0 === 0 ? (seed >>> 0) : mixSeed(seed, slice0 * 16 + 0x5bd1);
  const v0 = seededUnit(mixSeed(s0, nodeKey), channel) * 2 - 1;
  if (blend === 0) return v0;
  const s1 = slice1 === 0 ? (seed >>> 0) : mixSeed(seed, slice1 * 16 + 0x5bd1);
  const v1 = seededUnit(mixSeed(s1, nodeKey), channel) * 2 - 1;
  return lerp(v0, v1, blend);
}

/**
 * Evaluates dot(grad, delta) on one 4D hypercube corner using 32 balanced 4D
 * edge directions.
 * @param {number} hash
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} w
 * @returns {number}
 */
function grad4(hash, x, y, z, w) {
  const h = hash & 31;
  const a = h < 24 ? x : y;
  const b = h < 16 ? y : z;
  const c = h < 8 ? z : w;
  return ((h & 1) === 0 ? a : -a)
    + ((h & 2) === 0 ? b : -b)
    + ((h & 4) === 0 ? c : -c);
}

/**
 * Smooth 4D gradient noise in approximately [-1, 1].
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} w
 * @param {number} seed
 * @returns {number}
 */
export function gradientNoise4D(x, y, z, w, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const iw = Math.floor(w);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const fw = w - iw;
  const ux = fade(fx);
  const uy = fade(fy);
  const uz = fade(fz);
  const uw = fade(fw);

  const fx1 = fx - 1;
  const fy1 = fy - 1;
  const fz1 = fz - 1;
  const fw1 = fw - 1;

  const n0000 = grad4(hash4(ix, iy, iz, iw, seed), fx, fy, fz, fw);
  const n1000 = grad4(hash4(ix + 1, iy, iz, iw, seed), fx1, fy, fz, fw);
  const n0100 = grad4(hash4(ix, iy + 1, iz, iw, seed), fx, fy1, fz, fw);
  const n1100 = grad4(hash4(ix + 1, iy + 1, iz, iw, seed), fx1, fy1, fz, fw);
  const n0010 = grad4(hash4(ix, iy, iz + 1, iw, seed), fx, fy, fz1, fw);
  const n1010 = grad4(hash4(ix + 1, iy, iz + 1, iw, seed), fx1, fy, fz1, fw);
  const n0110 = grad4(hash4(ix, iy + 1, iz + 1, iw, seed), fx, fy1, fz1, fw);
  const n1110 = grad4(hash4(ix + 1, iy + 1, iz + 1, iw, seed), fx1, fy1, fz1, fw);

  const n0001 = grad4(hash4(ix, iy, iz, iw + 1, seed), fx, fy, fz, fw1);
  const n1001 = grad4(hash4(ix + 1, iy, iz, iw + 1, seed), fx1, fy, fz, fw1);
  const n0101 = grad4(hash4(ix, iy + 1, iz, iw + 1, seed), fx, fy1, fz, fw1);
  const n1101 = grad4(hash4(ix + 1, iy + 1, iz, iw + 1, seed), fx1, fy1, fz, fw1);
  const n0011 = grad4(hash4(ix, iy, iz + 1, iw + 1, seed), fx, fy, fz1, fw1);
  const n1011 = grad4(hash4(ix + 1, iy, iz + 1, iw + 1, seed), fx1, fy, fz1, fw1);
  const n0111 = grad4(hash4(ix, iy + 1, iz + 1, iw + 1, seed), fx, fy1, fz1, fw1);
  const n1111 = grad4(hash4(ix + 1, iy + 1, iz + 1, iw + 1, seed), fx1, fy1, fz1, fw1);

  const nx000 = lerp(n0000, n1000, ux);
  const nx100 = lerp(n0100, n1100, ux);
  const nx010 = lerp(n0010, n1010, ux);
  const nx110 = lerp(n0110, n1110, ux);
  const nx001 = lerp(n0001, n1001, ux);
  const nx101 = lerp(n0101, n1101, ux);
  const nx011 = lerp(n0011, n1011, ux);
  const nx111 = lerp(n0111, n1111, ux);

  const nxy00 = lerp(nx000, nx100, uy);
  const nxy10 = lerp(nx010, nx110, uy);
  const nxy01 = lerp(nx001, nx101, uy);
  const nxy11 = lerp(nx011, nx111, uy);

  const nxyz0 = lerp(nxy00, nxy10, uz);
  const nxyz1 = lerp(nxy01, nxy11, uz);

  return Math.max(-1, Math.min(1, lerp(nxyz0, nxyz1, uw) * 0.82));
}

/**
 * Multi-octave 4D fractional Brownian motion in [-1, 1].
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} w
 * @param {number} octaves
 * @param {number} lacunarity
 * @param {number} gain
 * @param {number} seed
 * @returns {number}
 */
export function fbm4D(x, y, z, w, octaves, lacunarity, gain, seed) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let fx = x;
  let fy = y;
  let fz = z;
  let fw = w;
  for (let i = 0; i < octaves; i++) {
    sum += amp * gradientNoise4D(fx, fy, fz, fw, mixSeed(seed, i * 101 + 7));
    norm += amp;
    amp *= gain;
    fx *= lacunarity;
    fy *= lacunarity;
    fz *= lacunarity;
    fw *= 1.35;
  }
  return norm > 0 ? Math.max(-1, Math.min(1, sum / norm)) : 0;
}

/**
 * Multi-octave ridged multifractal noise in [-1, 1], peaking along sharp creases.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} w
 * @param {number} octaves
 * @param {number} lacunarity
 * @param {number} gain
 * @param {number} seed
 * @returns {number}
 */
export function ridged4D(x, y, z, w, octaves, lacunarity, gain, seed) {
  let sum = 0;
  let amp = 1;
  let weight = 1;
  let norm = 0;
  let fx = x;
  let fy = y;
  let fz = z;
  let fw = w;
  for (let i = 0; i < octaves; i++) {
    const raw = gradientNoise4D(fx, fy, fz, fw, mixSeed(seed, i * 131 + 19));
    let ridge = 1 - Math.abs(raw);
    ridge *= ridge * weight;
    weight = Math.max(0.15, Math.min(1, ridge * 1.6));
    sum += ridge * amp;
    norm += amp;
    amp *= gain;
    fx *= lacunarity;
    fy *= lacunarity;
    fz *= lacunarity;
    fw *= 1.35;
  }
  return norm > 0 ? Math.max(-1, Math.min(1, (sum / norm) * 2 - 1)) : 0;
}

/**
 * Animated 3D Worley cell-boundary (F2 - F1) noise mapped to [-1, 1], peaking on
 * Voronoi ridges and evolving smoothly with `w`.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} w
 * @param {number} seed
 * @returns {number}
 */
export function cellular4D(x, y, z, w, seed) {
  const bx = Math.floor(x);
  const by = Math.floor(y);
  const bz = Math.floor(z);
  let d1 = 1e9;
  let d2 = 1e9;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = bx + dx;
        const cy = by + dy;
        const cz = bz + dz;
        const h0 = hash4(cx, cy, cz, 11, seed);
        const h1 = hash4(cx, cy, cz, 37, seed);
        const h2 = hash4(cx, cy, cz, 73, seed);
        const p0 = (h0 & 0xffff) / 65535;
        const p1 = (h1 & 0xffff) / 65535;
        const p2 = (h2 & 0xffff) / 65535;
        const ph0 = ((h0 >>> 16) / 65535) * 6.2831853;
        const ph1 = ((h1 >>> 16) / 65535) * 6.2831853;
        const ph2 = ((h2 >>> 16) / 65535) * 6.2831853;
        const jx = cx + 0.5 + 0.36 * Math.sin(w * (0.8 + 0.4 * p0) + ph0);
        const jy = cy + 0.5 + 0.36 * Math.sin(w * (0.8 + 0.4 * p1) + ph1);
        const jz = cz + 0.5 + 0.36 * Math.sin(w * (0.8 + 0.4 * p2) + ph2);
        const rx = jx - x;
        const ry = jy - y;
        const rz = jz - z;
        const distSq = rx * rx + ry * ry + rz * rz;
        if (distSq < d1) {
          d2 = d1;
          d1 = distSq;
        } else if (distSq < d2) {
          d2 = distSq;
        }
      }
    }
  }
  const edge = Math.sqrt(d2) - Math.sqrt(d1);
  return Math.max(-1, Math.min(1, 1 - edge * 2.6));
}

/**
 * Quintic interpolation of scalar values on a 4D lattice.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @param {number} w
 * @param {number} seed
 * @returns {number} Value in [-1, 1].
 */
function valueNoise4D(x, y, z, w, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const iw = Math.floor(w);
  const tx = fade(x - ix);
  const ty = fade(y - iy);
  const tz = fade(z - iz);
  const tw = fade(w - iw);

  let sum = 0;
  for (let dw = 0; dw <= 1; dw++) {
    const weightW = dw === 0 ? 1 - tw : tw;
    for (let dz = 0; dz <= 1; dz++) {
      const weightZ = dz === 0 ? 1 - tz : tz;
      for (let dy = 0; dy <= 1; dy++) {
        const weightY = dy === 0 ? 1 - ty : ty;
        const a = hash4(ix, iy + dy, iz + dz, iw + dw, seed) / 0x80000000 - 1;
        const b = hash4(ix + 1, iy + dy, iz + dz, iw + dw, seed) / 0x80000000 - 1;
        sum += lerp(a, b, tx) * weightY * weightZ * weightW;
      }
    }
  }
  return sum;
}

/**
 * Evaluates the configured scalar noise field at 3D world point (px, py, pz).
 * @param {number} px
 * @param {number} py
 * @param {number} pz
 * @param {NoiseFieldConfig} cfg
 * @param {number} [nodeKey=0] - Optional node identifier for uncorrelated white noise.
 * @param {number} [channel=0] - Optional independent channel salt.
 * @returns {number} Value in [-1, 1].
 */
export function sampleNoiseScalar(px, py, pz, cfg, nodeKey = 0, channel = 0) {
  if (cfg.noiseType === 'none') return 0;
  if (cfg.noiseType === 'white') {
    const key = nodeKey !== 0
      ? nodeKey
      : hash4(Math.round(px * 4096), Math.round(py * 4096), Math.round(pz * 4096), channel, cfg.seed);
    return whiteNoisePeriodic(key, channel, cfg.noiseTime, cfg.seed);
  }

  const s = cfg.noiseScale;
  const w = cfg.noiseTime;
  const drift = cfg.noiseDrift * w;
  const x = px * s + drift * 0.63;
  const y = py * s + drift * 0.41;
  const z = pz * s - drift * 0.52;
  const seed = channel !== 0 ? mixSeed(cfg.seed, channel * 97 + 13) : cfg.seed;

  if (cfg.noiseType === 'value') {
    return valueNoise4D(x, y, z, w, mixSeed(seed, 7));
  }

  const oct = Math.max(1, Math.min(6, cfg.octaves | 0));

  switch (cfg.noiseType) {
    case 'ridged':
      return ridged4D(x, y, z, w, oct, cfg.lacunarity, cfg.gain, seed);
    case 'warped': {
      const wx = gradientNoise4D(x * 0.8, y * 0.8, z * 0.8, w * 0.7, mixSeed(seed, 503));
      const wy = gradientNoise4D(x * 0.8, y * 0.8, z * 0.8, w * 0.7, mixSeed(seed, 509));
      const wz = gradientNoise4D(x * 0.8, y * 0.8, z * 0.8, w * 0.7, mixSeed(seed, 521));
      return fbm4D(x + wx * 1.15, y + wy * 1.15, z + wz * 1.15, w,
        oct, cfg.lacunarity, cfg.gain, seed);
    }
    case 'cellular': {
      let sum = 0;
      let amp = 1;
      let norm = 0;
      let cx = x;
      let cy = y;
      let cz = z;
      let cw = w;
      const cellOctaves = Math.min(oct, 3);
      for (let i = 0; i < cellOctaves; i++) {
        sum += amp * cellular4D(cx, cy, cz, cw, mixSeed(seed, 701 + i * 37));
        norm += amp;
        amp *= cfg.gain;
        cx *= cfg.lacunarity;
        cy *= cfg.lacunarity;
        cz *= cfg.lacunarity;
        cw *= 1.25;
      }
      return norm > 0 ? sum / norm : 0;
    }
    case 'curl':
    case 'simplex':
    default:
      return fbm4D(x, y, z, w, oct, cfg.lacunarity, cfg.gain, seed);
  }
}

/**
 * Samples spherical tangent flow (gradient and divergence-free curl) in the
 * local tangent basis (heading h, lateral b = p × h).
 * @param {number} px - Unit sphere x.
 * @param {number} py - Unit sphere y.
 * @param {number} pz - Unit sphere z.
 * @param {number} hx - Unit tangent heading x.
 * @param {number} hy - Unit tangent heading y.
 * @param {number} hz - Unit tangent heading z.
 * @param {NoiseFieldConfig} cfg - Active noise parameters.
 * @param {number} [nodeKey=0] - Optional node identifier for white noise.
 * @returns {{scalar: number, gradH: number, gradB: number, curlH: number, curlB: number}}
 */
export function sampleSphereTangentField(px, py, pz, hx, hy, hz, cfg, nodeKey = 0) {
  if (cfg.noiseType === 'none') {
    return { scalar: 0, gradH: 0, gradB: 0, curlH: 0, curlB: 0 };
  }
  if (cfg.noiseType === 'white') {
    const key = nodeKey !== 0
      ? nodeKey
      : hash4(Math.round(px * 4096), Math.round(py * 4096), Math.round(pz * 4096), 0, cfg.seed);
    const scalar = whiteNoisePeriodic(key, 0, cfg.noiseTime, cfg.seed);
    const gradH = whiteNoisePeriodic(key, 1, cfg.noiseTime, cfg.seed);
    const gradB = whiteNoisePeriodic(key, 2, cfg.noiseTime, cfg.seed);
    return { scalar, gradH, gradB, curlH: -gradB, curlB: gradH };
  }

  const bx = py * hz - pz * hy;
  const by = pz * hx - px * hz;
  const bz = px * hy - py * hx;
  const eps = Math.max(0.015, Math.min(0.12, 0.22 / Math.max(0.25, cfg.noiseScale)));
  const scalar = sampleNoiseScalar(px, py, pz, cfg);

  const ph = sampleNoiseScalar(px + hx * eps, py + hy * eps, pz + hz * eps, cfg);
  const mh = sampleNoiseScalar(px - hx * eps, py - hy * eps, pz - hz * eps, cfg);
  const pb = sampleNoiseScalar(px + bx * eps, py + by * eps, pz + bz * eps, cfg);
  const mb = sampleNoiseScalar(px - bx * eps, py - by * eps, pz - bz * eps, cfg);

  const invSpan = 0.5 / eps;
  const gradH = (ph - mh) * invSpan;
  const gradB = (pb - mb) * invSpan;
  // Spherical curl n × grad(psi) in the (h, b) basis, where p × h = b and p × b = -h.
  const curlH = -gradB;
  const curlB = gradH;
  return { scalar, gradH, gradB, curlH, curlB };
}

/**
 * GLSL fragment helpers mirroring the noise bases for the interactive inner
 * sphere field preview.
 */
export const glslSphereNoisePrelude = `
  float hsHash31(vec3 p, float seed) {
    vec3 q = fract(p * vec3(0.1031, 0.1030, 0.0973) + seed * 0.0173);
    q += dot(q, q.yxz + 33.33);
    return fract((q.x + q.y) * q.z) * 2.0 - 1.0;
  }

  float hsWhitePeriodic(vec3 dir, float w, float seed) {
    float wf = floor(w);
    float s0 = mod(wf, 8.0);
    float s1 = mod(wf + 1.0, 8.0);
    float blend = fract(w);
    blend = blend * blend * (3.0 - 2.0 * blend);
    vec3 cell = floor(dir * 96.0);
    float a = hsHash31(cell, seed + s0 * 19.37);
    float b = hsHash31(cell, seed + s1 * 19.37);
    return mix(a, b, blend);
  }

  float hsValueNoise4(vec3 p, float w, float seed) {
    float w0 = floor(w);
    float wf = fract(w);
    wf = wf * wf * (3.0 - 2.0 * wf);
    vec3 i = floor(p);
    vec3 f = fract(p);
    vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

    float s0 = seed + w0 * 13.37;
    float s1 = seed + (w0 + 1.0) * 13.37;

    float a000 = hsHash31(i + vec3(0.0, 0.0, 0.0), s0);
    float a100 = hsHash31(i + vec3(1.0, 0.0, 0.0), s0);
    float a010 = hsHash31(i + vec3(0.0, 1.0, 0.0), s0);
    float a110 = hsHash31(i + vec3(1.0, 1.0, 0.0), s0);
    float a001 = hsHash31(i + vec3(0.0, 0.0, 1.0), s0);
    float a101 = hsHash31(i + vec3(1.0, 0.0, 1.0), s0);
    float a011 = hsHash31(i + vec3(0.0, 1.0, 1.0), s0);
    float a111 = hsHash31(i + vec3(1.0, 1.0, 1.0), s0);
    float v0 = mix(mix(mix(a000, a100, u.x), mix(a010, a110, u.x), u.y),
                   mix(mix(a001, a101, u.x), mix(a011, a111, u.x), u.y), u.z);

    float b000 = hsHash31(i + vec3(0.0, 0.0, 0.0), s1);
    float b100 = hsHash31(i + vec3(1.0, 0.0, 0.0), s1);
    float b010 = hsHash31(i + vec3(0.0, 1.0, 0.0), s1);
    float b110 = hsHash31(i + vec3(1.0, 1.0, 0.0), s1);
    float b001 = hsHash31(i + vec3(0.0, 0.0, 1.0), s1);
    float b101 = hsHash31(i + vec3(1.0, 0.0, 1.0), s1);
    float b011 = hsHash31(i + vec3(0.0, 1.0, 1.0), s1);
    float b111 = hsHash31(i + vec3(1.0, 1.0, 1.0), s1);
    float v1 = mix(mix(mix(b000, b100, u.x), mix(b010, b110, u.x), u.y),
                   mix(mix(b001, b101, u.x), mix(b011, b111, u.x), u.y), u.z);
    return mix(v0, v1, wf);
  }

  float hsCellular(vec3 p, float w, float seed) {
    vec3 b = floor(p);
    float d1 = 1e6;
    float d2 = 1e6;
    for (int dz = -1; dz <= 1; dz++) {
      for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
          vec3 c = b + vec3(float(dx), float(dy), float(dz));
          float h0 = hsHash31(c, seed + 1.1);
          float h1 = hsHash31(c, seed + 5.7);
          float h2 = hsHash31(c, seed + 9.3);
          vec3 j = c + 0.5 + 0.36 * sin(vec3(h0, h1, h2) * 3.14159 + w);
          vec3 r = j - p;
          float d = dot(r, r);
          if (d < d1) { d2 = d1; d1 = d; }
          else if (d < d2) { d2 = d; }
        }
      }
    }
    return clamp(1.0 - (sqrt(d2) - sqrt(d1)) * 2.6, -1.0, 1.0);
  }

  float hsSampleBackdropField(vec3 dir, int noiseType, float scale, float w,
                              float drift, int octaves, float lacunarity,
                              float gain, float seed) {
    if (noiseType < 0) return 0.0;
    if (noiseType == 5) return hsWhitePeriodic(dir, w, seed);
    vec3 p = dir * scale + vec3(0.63, 0.41, -0.52) * (drift * w);
    if (noiseType == 6) return hsValueNoise4(p, w, seed + 29.0);
    if (noiseType == 3) {
      vec3 warp = vec3(
        hsValueNoise4(p * 0.8, w * 0.7, seed + 17.0),
        hsValueNoise4(p * 0.8, w * 0.7, seed + 43.0),
        hsValueNoise4(p * 0.8, w * 0.7, seed + 89.0)
      );
      p += warp * 1.15;
    }
    float sum = 0.0;
    float amp = 1.0;
    float norm = 0.0;
    float weight = 1.0;
    float fw = w;
    for (int i = 0; i < 6; i++) {
      if (i >= octaves) break;
      if (noiseType == 4) {
        if (i >= 3) break;
        sum += amp * hsCellular(p, fw, seed + float(i) * 19.0);
      } else if (noiseType == 2) {
        float r = 1.0 - abs(hsValueNoise4(p, fw, seed + float(i) * 23.0));
        r = r * r * weight;
        weight = clamp(r * 1.6, 0.15, 1.0);
        sum += r * amp * 2.0 - amp;
      } else {
        sum += amp * hsValueNoise4(p, fw, seed + float(i) * 29.0);
      }
      norm += amp;
      amp *= gain;
      p *= lacunarity;
      fw *= 1.35;
    }
    return norm > 0.0 ? clamp(sum / norm, -1.0, 1.0) : 0.0;
  }
`;
