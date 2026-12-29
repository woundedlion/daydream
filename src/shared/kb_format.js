/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

// Formats bytes in KiB.


/**
 * Format a byte count in KiB (1024 bytes), rounded to a fixed number of fractional
 * digits. The unit suffix is left to the caller, whose surrounding text varies.
 * @param {number} bytes - The byte count.
 * @param {number} [digits=1] - Fractional digits to round to.
 * @returns {string} The KiB figure (e.g. "12.3").
 */
export function formatKiB(bytes, digits = 1) {
  return (bytes / 1024).toFixed(digits);
}
