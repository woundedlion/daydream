import { NUMERIC_ENUMS } from '../../generated/engine_contract.mjs';

/**
 * Builds an embind-style enum from the generated engine contract.
 * @param {string} name - Enum name in `NUMERIC_ENUMS`.
 * @returns {Readonly<Record<string, {value: number}>>} Frozen enumerators by key.
 */
export const enumeration = (name) => Object.freeze(Object.fromEntries(
  Object.entries(NUMERIC_ENUMS[name]).map(([key, value]) => [key, Object.freeze({ value })])));
