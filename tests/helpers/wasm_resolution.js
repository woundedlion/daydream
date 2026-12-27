/**
 * @param {import('../../generated/holosphere_wasm.js').HolosphereModule} module - Instance that owns the enum values.
 * @param {import('../../generated/holosphere_wasm.js').ResolutionSetResult} result - Resolution request result.
 * @returns {boolean} Whether the requested resolution is active.
 */
export function resolutionAccepted(module, result) {
  return result === module.ResolutionSetResult.RESIZED || result === module.ResolutionSetResult.ALREADY_ACTIVE;
}
