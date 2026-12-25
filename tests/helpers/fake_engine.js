import { enumeration } from './fake_enums.js';
import { suppliesFragment } from '../../generated/shader/shader_workbench.mjs';
import { CHAIN_SNAPSHOT_SCHEMA_VERSION, supportedSnapshotSchema } from '../../src/workbench/shader/shader_deeplink.js';
import { canonicalEffectId } from "../../src/effects/effect_identity.js";
import {
  BAKED_AXIAL_FREQUENCY_MAX, BAKED_MODULATION_SCALE_MAX, UNIT_MODULATION_AMOUNT_MAX, UNIT_MODULATION_AMOUNT_MIN,
} from '../../src/workbench/shader/chain_presentation.js';
import { readFileSync } from 'node:fs';

// Engine fakes consume the installed, generated binding contract.
import { CLASS_METHODS } from '../../generated/engine_contract.mjs';

/** Frames each palette fade spans; mirror of `GeneratedPaletteBank::FADE_FRAMES`. */
export const PALETTE_FADE_FRAMES = 600;
/** Sequence headroom limit; mirror of `GeneratedPaletteBank::MAX_SNAPSHOT_SEQUENCE`. */
export const PALETTE_MAX_SNAPSHOT_SEQUENCE = 2 ** 31;
/** Base-hue advance per generated palette; mirror of `GeneratedPaletteBank::HUE_STEP`. */
export const PALETTE_HUE_STEP = 159;
/** Initial interpreter program. */
export const DEFAULT_CHAIN = Object.freeze([
  { instance: 'camera', operator: 'sphere.rotate.v2' },
  { instance: 'project', operator: 'project.stereographic.v2' },
  { instance: 'sample', operator: 'sample.grid.v4' },
  { instance: 'colorize', operator: 'colorize.generated-palette.v4' },
].map((entry) => Object.freeze(entry)));

const RIPPLE_WAVE_COUNT = 16;
const RIPPLE_MIN_SNAPSHOT_AGE = -49;
const RIPPLE_RETIRED_AGE = 1000;

const SHADER_CHAIN_BINDING_METHODS = CLASS_METHODS.ShaderChainBindings;

export const ParamSetResult = enumeration('ParamSetResult');
export const ClipSetResult = enumeration('ClipSetResult');
export const ResolutionSetResult = enumeration('ResolutionSetResult');
export const EffectSetResult = enumeration('EffectSetResult');
export const ChainStatus = enumeration('ChainStatus');
export const ChainSnapshotRestoreResult = enumeration('ChainSnapshotRestoreResult');

const CHAIN_CATALOG_TEXT = readFileSync(
  new URL('../../generated/shader/engine_catalog.json', import.meta.url), 'utf8',
);

/** Builds an enabled modulation recipe with zero amount. @returns {Object} Fresh, mutable recipe. */
export function modulationRecipe() {
  const sine = () => ({axis: [0, 1, 0], frequency: 1, offset: 0, speed: 0});
  const interference = () => ({...sine(), axisB: [1, 0, 0], frequencyB: 1, offsetB: 0});
  return {enabled: true, source: 0, version: 1, evaluation: 1, seed: 6047,
    noise: {scale: 1, speed: 0, contrast: 0, basis: 0, variant: 0},
    sine: sine(), interference: interference(), grid: interference(), mechanic: {kind: 0, amount: 0}};
}

const MODULATION_PATHS = {
  'modulation-enabled': ['enabled'], 'modulation-source': ['source'],
  'modulation-evaluation': ['evaluation'], 'modulation-mechanic': ['mechanic', 'kind'],
  'modulation-amount': ['mechanic', 'amount'], 'pattern-noise-basis': ['noise', 'basis'],
  'pattern-noise-variant': ['noise', 'variant'],
};
for (const field of ['scale', 'speed', 'contrast']) MODULATION_PATHS[`pattern-${field}`] = ['noise', field];
for (const source of ['sine', 'interference', 'grid']) {
  for (const [index, axis] of ['x', 'y', 'z'].entries()) {
    MODULATION_PATHS[`${source}-axis-${axis}`] = [source, 'axis', index];
    if (source !== 'sine') MODULATION_PATHS[`${source}-axis-b-${axis}`] = [source, 'axisB', index];
  }
  for (const field of ['frequency', 'offset', 'speed']) MODULATION_PATHS[`${source}-${field}`] = [source, field];
  if (source !== 'sine') {
    MODULATION_PATHS[`${source}-frequency-b`] = [source, 'frequencyB'];
    MODULATION_PATHS[`${source}-offset-b`] = [source, 'offsetB'];
  }
}

const signed32 = (value) => Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff;

const finiteFloat = (value) => Number.isFinite(value) && Number.isFinite(Math.fround(value));
const doublePhase = (value) => Number.isFinite(value) && value >= 0 && value < 1;
const subFrame = (cycle) => Math.fround(cycle.subFrame ?? 0);
const phase = (value) => finiteFloat(value) && Math.fround(value) >= 0 && Math.fround(value) < 1;
const angle = (value) => finiteFloat(value) && Math.abs(Math.fround(value)) < Math.fround(2 * Math.PI);
const sourceClock = (state) => angle(state?.primary) && angle(state.secondary) && angle(state.angle);
/** `source-clock-v1` slots an operator leaves unused; a snapshot must hold zero in them. */
const UNUSED_SOURCE_CLOCKS = {
  'sphere.lens.twist.v2': ['angle'],
  'sphere.displace.potential.v1': ['secondary', 'angle'],
  'sphere.displace.rossby-haurwitz.v1': ['secondary', 'angle'],
  'sphere.displace.symmetric.v2': ['secondary', 'angle'],
};

function dot(left, right) {
  return left.reduce((sum, value, i) =>
    Math.fround(sum + Math.fround(Math.fround(value) * Math.fround(right[i]))), 0);
}

function unit(values, size) {
  return Array.isArray(values) && values.length === size && Array.from(values).every(finiteFloat)
    && Math.abs(dot(values, values) - 1) < Math.fround(1e-4);
}

function synchronizeClock(clock, {source, version}) {
  if (!clock.initialized || clock.source !== source || clock.version !== version)
    Object.assign(clock, {source, version, phaseTurns: 0, initialized: true});
}

function validModulationRecipe(recipe, definitions, instance) {
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)
      || typeof recipe.enabled !== 'boolean' || recipe.version !== 1 || !signed32(recipe.seed)) return false;
  for (const source of ['sine', 'interference', 'grid']) {
    if (!Array.isArray(recipe[source]?.axis) || recipe[source].axis.length !== 3
        || (source !== 'sine' && (!Array.isArray(recipe[source]?.axisB)
          || recipe[source].axisB.length !== 3))) return false;
  }
  for (const [field, path] of Object.entries(MODULATION_PATHS)) {
    const value = path.reduce((value, key) => value?.[key], recipe);
    const definition = definitions.find((entry) => entry.name === `${instance}.${field}`);
    const numeric = field === 'modulation-enabled' ? Number(value) : value;
    if (!definition || typeof numeric !== 'number' || !Number.isFinite(numeric)
        || Math.fround(numeric) < definition.min || Math.fround(numeric) > definition.max
        || (definition.options && !Number.isInteger(numeric))) return false;
  }
  if (recipe.mechanic.kind !== 0 && (recipe.mechanic.amount < UNIT_MODULATION_AMOUNT_MIN
      || recipe.mechanic.amount > UNIT_MODULATION_AMOUNT_MAX)) return false;
  if (recipe.source === 4) return true;
  const baked = recipe.evaluation === 1;
  if (recipe.source === 0) {
    if (recipe.noise.variant === 0 && (recipe.noise.basis !== 0 || recipe.noise.contrast !== 0)) return false;
    return !baked || Math.fround(recipe.noise.scale) <= BAKED_MODULATION_SCALE_MAX;
  }
  const source = [null, recipe.sine, recipe.interference, recipe.grid][recipe.source];
  const squaredLength = (axis) => axis.reduce((sum, value) => sum + value * value, 0);
  const axisValid = (axis) => Array.isArray(axis) && axis.length === 3
    && axis.every(Number.isFinite) && squaredLength(axis) >= 1e-12;
  if (!source || !axisValid(source.axis)) return false;
  if (recipe.source !== 1 && !axisValid(source.axisB)) return false;
  return !baked || bakedAxialBand(recipe.source, source) <= BAKED_AXIAL_FREQUENCY_MAX;
}

/** Axial band a baked cube must hold; mirror of the band in `Pullback::Modulation::valid`. */
function bakedAxialBand(kind, source) {
  const frequency = Math.fround(source.frequency);
  if (kind === 1) return frequency;
  const frequencyB = Math.fround(source.frequencyB);
  return kind === 2 ? Math.max(frequency, frequencyB) : Math.fround(frequency + frequencyB);
}

/**
 * Stand-in for the chain-capable engine surface: setShaderChain with the
 * module's payload-shape checks, parameter definitions rebuilt from the pinned
 * catalog on every APPLIED (with the generation bump the real engine makes),
 * and an injectable refusal.
 */
export class FakeChainEngine {
  #validPotentialTerms(definitions, name = '', value = 0) {
    const read = (field) => name === field ? value
      : definitions.find((definition) => definition.name === field)?.requestedValue;
    for (const {instance, operator} of this.program) {
      if (operator !== 'sphere.displace.potential.v1') continue;
      for (const {name: field} of definitions) {
        if (!field.startsWith(instance + '.term-') || !field.endsWith('-type') || read(field) !== 0)
          continue;
        const term = field.slice(0, -4);
        if (read(term + 'm') > read(term + 'l')) return false;
      }
    }
    return true;
  }

  constructor(catalog = JSON.parse(CHAIN_CATALOG_TEXT)) {
    this.catalog = catalog;
    this.bindings = {
      setShaderChain: (entries) => this.#setShaderChain(entries),
      setShaderChainParameters: (writes) => this.#setShaderChainParameters(writes),
      getShaderChainParameterRanges: () => this.definitions
        .filter((definition) => !definition.options && !definition.readonly
          && Number.isFinite(definition.min) && Number.isFinite(definition.max))
        .map(({name, min, max}) => ({name, min, max})),
    };
    this.effect = null;
    this.generation = 1;
    this.effectGeneration = 0;
    /** @type {Array<*>} Payloads handed to setShaderChain, in call order. */
    this.chainCalls = [];
    /**
     * Requested values for accepted setParameter and setShaderChainParameters writes.
     * Snapshot restores are excluded.
     * @type {Array<[string, number]>}
     */
    this.writes = [];
    /** @type {?{code: string, entryIndex: number}} Injected next refusal. */
    this.nextChainResult = null;
    this.definitions = [];
    this.paused = false;
  }

  setEffect(name) {
    this.effectGeneration += 1;
    this.effect = name;
    this.definitions = [];
    this.generation += 1;
    if (canonicalEffectId(name) === canonicalEffectId('ShaderChain')) {
      const result = this.#setShaderChain(DEFAULT_CHAIN);
      this.chainCalls.pop();
      if (result.code !== 'APPLIED') throw new Error('default chain failed');
    }
    return EffectSetResult.INSTALLED;
  }

  #setShaderChain(entries) {
    this.chainCalls.push(entries);
    const refusal = (code, entryIndex = -1) => ({ status: ChainStatus[code], code, entryIndex });
    if (canonicalEffectId(this.effect) !== canonicalEffectId('ShaderChain')) return refusal('NOT_CHAIN_EFFECT');
    if (!Array.isArray(entries)) return refusal('MALFORMED_PAYLOAD');
    if (entries.length > this.catalog.budgets.max_chain_ops) return refusal('TOO_LONG');
    for (const [index, entry] of entries.entries()) {
      if (entry === null || typeof entry !== 'object'
          || typeof entry.instance !== 'string'
          || typeof entry.operator !== 'string') return refusal('MALFORMED_PAYLOAD', index);
    }
    if (this.nextChainResult !== null) {
      const injected = this.nextChainResult;
      this.nextChainResult = null;
      if (injected.code === 'APPLIED') throw new Error('Injected chain results must be refusals');
      return { ...injected, status: ChainStatus[injected.code] };
    }
    if (entries.length === 0) return refusal('EMPTY');
    const instances = new Set();
    const operators = new Map(this.catalog.operators.map((op) => [op.id, op]));
    const definitions = [];
    for (const [index, entry] of entries.entries()) {
      if (entry.instance.length > this.catalog.budgets.max_instance_id_length
          || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(entry.instance))
        return refusal('MALFORMED_INSTANCE', index);
      if (instances.has(entry.instance)) return refusal('DUPLICATE_INSTANCE', index);
      instances.add(entry.instance);
      const operator = operators.get(entry.operator);
      if (!operator) return refusal('UNKNOWN_OPERATOR', index);
      for (const field of operator.params) {
        const base = {
          name: `${entry.instance}.${field.id}`,
          animated: true, readonly: false, preset: true,
        };
        const value = field.topology ? field.values.indexOf(field.default) : Math.fround(field.default);
        definitions.push({ ...base, value, requestedValue: value, acceptedValue: value,
          ...(field.topology
            ? { min: 0, max: field.values.length - 1, step: 1, options: [...field.values] }
            : { min: Math.fround(field.min), max: Math.fround(field.max) }),
        });
      }
    }
    const chain = entries.map(entry => operators.get(entry.operator));
    for (const [index, {fragment_input: required}] of chain.entries()) {
      if (required && (index === 0 || !suppliesFragment(chain[index - 1].fragment_output, required)))
        return refusal('FRAGMENT_MISMATCH', index);
    }
    if (chain[0].input !== 'sphere') return refusal('ENTRY_FAMILY', 0);
    if (chain.at(-1).output !== 'color') return refusal('EXIT_FAMILY', chain.length - 1);
    for (let index = 1; index < chain.length; index++) {
      if (chain[index].input !== chain[index - 1].output) return refusal('CARRIER_MISMATCH', index);
    }
    if (definitions.length > this.catalog.budgets.max_params) return refusal('PARAM_OVERFLOW');
    this.program = structuredClone(entries);
    this.definitions = definitions;
    this.runtime = entries.flatMap(({ instance, operator }) => {
      // Geometry caches are rebuilt from the operator parameters on restore.
      if (operator === 'sample.spherical-tiling.v1' || operator === 'sample.spherical-knotwork.v1') return [];
      const stateSize = this.catalog.operators.find((entry) => entry.id === operator).blocks.state.size;
      if (stateSize <= 1) return [];
      let kind;
      let state;
      if (operator === 'sphere.rotate.v2' || operator.startsWith('project.')) {
        kind = 'spatial-walk-v2';
        state = { noiseSeed: 1337, walkTime: 0, position: [0, 1, 0], direction: [1, 0, 0],
          wander: [1, 0, 0, 0], angularVelocity: 0, spinPhase: 0 };
      } else if (operator === 'field.coverage.probability.v1') {
        kind = 'probability-clock-v1';
        state = {seed: 1337, frame: 0};
      } else if (operator.startsWith('colorize.')) {
        kind = 'color-clock-v3';
        state = { oscillationPhase: 0 };
      } else if (operator === 'color.modulate.v1') {
        kind = 'modulation-clock-v1';
        state = {source: 0, version: 1, phaseTurns: 0, initialized: true};
      } else if (operator.startsWith('warp.affine.')) {
        kind = 'affine-clock-v1';
        state = { phase: 0, rotation: 0 };
      } else if (operator.includes('noise') || operator.includes('curl') || operator.includes('displace.direct')) {
        kind = 'noise-clock-v1';
        state = { phase: 0, noiseSeed: 1337 };
      } else if (operator === 'sphere.displace.ripple.v2') {
        kind = 'ripple-burst-v1';
        state = { phase: 0, seed: 1337, burstCount: 0, frames: 0,
          waves: Array.from({length: RIPPLE_WAVE_COUNT}, () => ({age: RIPPLE_RETIRED_AGE, burst: 0})) };
      } else if (operator === 'sample.planar.v1') {
        kind = 'planar-source-clock-v1';
        state = {grid: {primary: 0, secondary: 0, angle: 0},
          twinWave: {primary: 0, secondary: 0, angle: 0}, projectedNoise: {phase: 0, noiseSeed: 1337}};
      } else if (operator.startsWith('sample.') || operator === 'sphere.lens.twist.v2'
          || operator === 'sphere.displace.potential.v1'
          || operator === 'sphere.displace.rossby-haurwitz.v1'
          || operator === 'sphere.displace.symmetric.v2') {
        kind = 'source-clock-v1';
        state = { primary: 0, secondary: 0, angle: 0 };
      } else {
        kind = 'phase-clock-v1';
        state = { phase: 0 };
      }
      return [{ instance, kind, state }];
    });
    this.paletteBank = { chroma: Math.fround(0.15), hues: Array(3).fill(PALETTE_HUE_STEP), cycles: Array.from({ length: 3 },
      () => ({ frame: 0, subFrame: 0, nextSequence: 2, fadeActive: false, displayDirty: true })) };
    this.modulation = entries.filter(({operator}) => operator === 'color.modulate.v1')
      .map(({instance}) => ({instance, recipe: modulationRecipe()}));
    this.generation += 1;
    return { status: ChainStatus.OK, code: 'APPLIED', entryIndex: -1 };
  }

  #captureRuntime() {
    const runtime = structuredClone(this.runtime);
    for (const {instance, recipe} of this.modulation)
      synchronizeClock(runtime.find((entry) => entry.instance === instance).state, recipe);
    return runtime;
  }

  getShaderChainBindings() {
    if (canonicalEffectId(this.effect) !== canonicalEffectId('ShaderChain')) return null;
    const generation = this.effectGeneration;
    let released = false;
    const isValid = () => !released && this.effectGeneration === generation;
    return {
      isValid,
      getProgram: () => isValid() ? structuredClone(this.program) : null,
      getSnapshot: () => isValid() ? {
        schemaVersion: CHAIN_SNAPSHOT_SCHEMA_VERSION, chain: structuredClone(this.program),
        parameters: this.definitions.filter((d) => !this.modulation.some((entry) =>
          d.name.startsWith(`${entry.instance}.`) && MODULATION_PATHS[d.name.split('.')[1]]))
          .map((d) => ({name: d.name, value: d.acceptedValue})),
        modulation: structuredClone(this.modulation),
        animationsPaused: this.paused,
        runtime: this.#captureRuntime(),
        paletteBank: structuredClone(this.paletteBank),
      } : null,
      restoreSnapshot: (snapshot) => {
        if (!isValid()) return ChainSnapshotRestoreResult.NOT_SHADER_CHAIN;
        if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)
            || !Number.isInteger(snapshot.schemaVersion) || snapshot.schemaVersion < 0
            || snapshot.schemaVersion > 0xffffffff) return ChainSnapshotRestoreResult.INVALID_VALUE;
        if (!supportedSnapshotSchema(snapshot.schemaVersion)) return ChainSnapshotRestoreResult.UNSUPPORTED_VERSION;
        if (typeof snapshot.animationsPaused !== 'boolean') return ChainSnapshotRestoreResult.INVALID_VALUE;
        if (!Array.isArray(snapshot.chain) || !Array.isArray(snapshot.parameters) || !Array.isArray(snapshot.modulation))
          return ChainSnapshotRestoreResult.INVALID_VALUE;
        if (snapshot.chain.length > this.catalog.budgets.max_chain_ops
            || snapshot.parameters.length > this.catalog.budgets.max_params
            || snapshot.modulation.length > this.catalog.budgets.max_chain_ops)
          return ChainSnapshotRestoreResult.INVALID_LENGTH;
        if (snapshot.chain.some((entry) => !entry || typeof entry.instance !== 'string'
            || typeof entry.operator !== 'string')
            || snapshot.parameters.some((entry) => !entry || typeof entry.name !== 'string'
              || !Number.isFinite(entry.value)))
          return ChainSnapshotRestoreResult.INVALID_VALUE;
        if (snapshot.runtime !== undefined && !Array.isArray(snapshot.runtime))
          return ChainSnapshotRestoreResult.INVALID_VALUE;
        if (snapshot.runtime?.length > this.catalog.budgets.max_chain_ops)
          return ChainSnapshotRestoreResult.INVALID_LENGTH;
        const unsigned = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
        const spatial = (state) => state && signed32(state.noiseSeed) && unsigned(state.walkTime)
          && unit(state.position, 3) && unit(state.direction, 3) && unit(state.wander, 4)
          && Math.abs(dot(state.position, state.direction)) <= Math.fround(1e-3)
          && finiteFloat(state.angularVelocity) && angle(state.spinPhase);
        if (snapshot.runtime?.some((entry) => {
          if (!entry || typeof entry.instance !== 'string' || typeof entry.kind !== 'string'
              || !entry.state || Array.isArray(entry.state)) return true;
          if (entry.kind === 'spatial-walk-v2') return !spatial(entry.state);
          if (entry.kind === 'probability-clock-v1')
            return !unsigned(entry.state.seed) || !unsigned(entry.state.frame);
          if (entry.kind === 'ripple-burst-v1')
            return !doublePhase(entry.state.phase) || !unsigned(entry.state.seed)
              || !unsigned(entry.state.burstCount) || !unsigned(entry.state.frames)
              || !Array.isArray(entry.state.waves) || entry.state.waves.length !== RIPPLE_WAVE_COUNT
              || entry.state.waves.some((wave) => !finiteFloat(wave?.age) || !unsigned(wave.burst)
                || Math.fround(wave.age) < RIPPLE_MIN_SNAPSHOT_AGE
                || Math.fround(wave.age) > RIPPLE_RETIRED_AGE);
          const {state} = entry;
          switch (entry.kind) {
            case 'planar-source-clock-v1':
              return !sourceClock(state.grid) || !sourceClock(state.twinWave)
                || !phase(state.projectedNoise?.phase) || !signed32(state.projectedNoise.noiseSeed);
            case 'source-clock-v1': return !sourceClock(state);
            case 'noise-clock-v1': return !phase(state.phase) || !signed32(state.noiseSeed);
            case 'affine-clock-v1': return !phase(state.phase) || !angle(state.rotation);
            case 'phase-clock-v1': return !phase(state.phase);
            case 'color-clock-v3': return !phase(state.oscillationPhase);
            case 'modulation-clock-v1':
              return !unsigned(state.source) || state.source > 4 || state.version !== 1
                || typeof state.initialized !== 'boolean' || !phase(state.phaseTurns)
                || (!state.initialized && Math.fround(state.phaseTurns) !== 0);
            default: return true;
          }
        })) return ChainSnapshotRestoreResult.INVALID_VALUE;
        const palette = snapshot.paletteBank;
        if (palette !== undefined && (palette === null || typeof palette !== 'object'
            || !Number.isFinite(palette.chroma) || !Array.isArray(palette.hues)
            || !Array.isArray(palette.cycles)))
          return ChainSnapshotRestoreResult.INVALID_VALUE;
        if (palette !== undefined && (palette.hues.length !== 3 || palette.cycles.length !== 3))
          return ChainSnapshotRestoreResult.INVALID_LENGTH;
        if (palette !== undefined && (palette.hues.some((hue) => !unsigned(hue))
            || palette.cycles.some((cycle) => !cycle || !unsigned(cycle.frame)
              || (cycle.subFrame !== undefined && !finiteFloat(cycle.subFrame))
              || !unsigned(cycle.nextSequence)
              || typeof cycle.fadeActive !== 'boolean' || typeof cycle.displayDirty !== 'boolean')))
          return ChainSnapshotRestoreResult.INVALID_VALUE;
        if (snapshot.chain.length === 0) return ChainSnapshotRestoreResult.INVALID_LENGTH;
        const chroma = Math.fround(palette?.chroma);
        if (palette !== undefined && (chroma < 0 || chroma > 1
            || palette.cycles.some((cycle, index) => cycle.nextSequence < 2
              || cycle.nextSequence > PALETTE_MAX_SNAPSHOT_SEQUENCE
              || cycle.frame >= (cycle.fadeActive ? PALETTE_FADE_FRAMES : 1)
              || cycle.frame !== palette.cycles[0].frame
              || !phase(cycle.subFrame ?? 0)
              || subFrame(cycle) !== subFrame(palette.cycles[0])
              || cycle.nextSequence !== palette.cycles[0].nextSequence
              || cycle.fadeActive !== palette.cycles[0].fadeActive
              || palette.hues[index] !== (((cycle.nextSequence - 1) * PALETTE_HUE_STEP) >>> 0))))
          return ChainSnapshotRestoreResult.INVALID_VALUE;
        const candidate = new FakeChainEngine(this.catalog);
        candidate.effect = 'ShaderChain';
        if (candidate.#setShaderChain(snapshot.chain).code !== 'APPLIED')
          return ChainSnapshotRestoreResult.INVALID_CHAIN;
        const modulationInstances = new Set(candidate.modulation.map(({instance}) => instance));
        for (const entry of snapshot.modulation) {
          if (!modulationInstances.delete(entry?.instance)
              || !validModulationRecipe(entry.recipe, candidate.definitions, entry.instance))
            return ChainSnapshotRestoreResult.INVALID_VALUE;
        }
        if (modulationInstances.size) return ChainSnapshotRestoreResult.INVALID_VALUE;
        const names = new Set();
        for (const write of snapshot.parameters) {
          const definition = candidate.definitions.find((d) => d.name === write?.name);
          const value = Math.fround(write.value);
          if (!definition || names.has(write.name) || !Number.isFinite(value)
              || candidate.modulation.some((entry) => write.name.startsWith(`${entry.instance}.`)
                && MODULATION_PATHS[write.name.split('.')[1]])
              || value < definition.min || value > definition.max
              || (definition.options && !Number.isInteger(value)))
            return ChainSnapshotRestoreResult.INVALID_VALUE;
          names.add(write.name);
        }
        if (snapshot.runtime !== undefined) {
          const remaining = new Map(candidate.runtime.map((entry) => [entry.instance, entry.kind]));
          for (const entry of snapshot.runtime) {
            if (remaining.get(entry.instance) !== entry.kind)
              return ChainSnapshotRestoreResult.INVALID_VALUE;
            const {operator} = snapshot.chain.find(({instance}) => instance === entry.instance);
            if (UNUSED_SOURCE_CLOCKS[operator]?.some((slot) => Math.fround(entry.state[slot]) !== 0))
              return ChainSnapshotRestoreResult.INVALID_VALUE;
            if (entry.kind === 'modulation-clock-v1') {
              const recipe = snapshot.modulation.find((value) => value.instance === entry.instance)?.recipe;
              if (!recipe || entry.state.source !== recipe.source
                  || entry.state.version !== recipe.version)
                return ChainSnapshotRestoreResult.INVALID_VALUE;
            }
            remaining.delete(entry.instance);
          }
          if (remaining.size) return ChainSnapshotRestoreResult.INVALID_VALUE;
        }
        if (candidate.#setShaderChainParameters(snapshot.parameters) !== ParamSetResult.APPLIED)
          return ChainSnapshotRestoreResult.INVALID_VALUE;
        const outcome = this.#setShaderChain(snapshot.chain);
        this.chainCalls.pop();
        if (outcome.code !== 'APPLIED') return ChainSnapshotRestoreResult.INVALID_CHAIN;
        const writesBefore = this.writes.length;
        const written = this.#setShaderChainParameters(snapshot.parameters);
        this.writes.length = writesBefore;
        if (written !== ParamSetResult.APPLIED) throw new Error('snapshot parameter restore was refused');
        this.modulation = structuredClone(snapshot.modulation);
        for (const {instance, recipe} of this.modulation) {
          for (const [field, path] of Object.entries(MODULATION_PATHS)) {
            const definition = this.definitions.find((d) => d.name === `${instance}.${field}`);
            if (!definition) continue;
            const value = Number(path.reduce((value, key) => value[key], recipe));
            Object.assign(definition, {value, requestedValue: value, acceptedValue: value});
          }
        }
        this.paused = snapshot.animationsPaused;
        if (snapshot.runtime !== undefined) this.runtime = structuredClone(snapshot.runtime);
        if (palette !== undefined) {
          this.paletteBank = structuredClone(palette);
          this.paletteBank.chroma = chroma;
          for (const cycle of this.paletteBank.cycles) cycle.subFrame = subFrame(cycle);
        }
        return ChainSnapshotRestoreResult.APPLIED;
      },
      setShaderChain: (entries) => isValid() ? this.bindings.setShaderChain(entries)
        : { code: 'NOT_CHAIN_EFFECT', status: ChainStatus.NOT_CHAIN_EFFECT, entryIndex: -1 },
      setShaderChainParameters: (writes) => isValid() ? this.bindings.setShaderChainParameters(writes)
        : ParamSetResult.NO_EFFECT,
      getShaderChainParameterRanges: () => isValid() ? this.bindings.getShaderChainParameterRanges() : [],
      delete: () => { released = true; },
    };
  }

  getParameterDefinitions() {
    return this.definitions.map((definition) => ({
      ...definition,
      ...(definition.options ? { options: [...definition.options] } : {}),
    }));
  }

  getParameterAdvisories() { return []; }

  getDocumentParameterDefinitions() { return []; }

  setDocumentParameter() { return ParamSetResult.UNKNOWN_PARAM; }

  setParameter(name, value) {
    return this.#writeParameter(name, value, true);
  }

  #writeParameter(name, value, validate) {
    const definition = this.definitions.find((d) => d.name === name);
    if (!definition) return ParamSetResult.UNKNOWN_PARAM;
    if (typeof value !== 'number' || !Number.isFinite(value))
      return ParamSetResult.NON_FINITE;
    const accepted = Math.fround(Math.max(definition.min, Math.min(definition.max,
      definition.options ? Math.round(value) : value)));
    if (validate && !this.#validPotentialTerms(this.definitions, name, accepted))
      return ParamSetResult.INADMISSIBLE;
    const [instance, field] = name.split('.');
    const recipe = this.modulation?.find((entry) => entry.instance === instance)?.recipe;
    const path = MODULATION_PATHS[field];
    if (validate && recipe && path) {
      const candidate = structuredClone(recipe);
      const target = path.slice(0, -1).reduce((value, key) => value[key], candidate);
      target[path.at(-1)] = field === 'modulation-enabled' ? Boolean(accepted) : accepted;
      if (!validModulationRecipe(candidate, this.definitions, instance))
        return ParamSetResult.INADMISSIBLE;
    }
    definition.value = accepted;
    definition.requestedValue = accepted;
    definition.acceptedValue = accepted;
    if (recipe && path) {
      const target = path.slice(0, -1).reduce((value, key) => value[key], recipe);
      target[path.at(-1)] = field === 'modulation-enabled' ? Boolean(accepted) : accepted;
      if (field === 'modulation-source') {
        const clock = this.runtime.find((entry) => entry.instance === instance)?.state;
        if (clock) synchronizeClock(clock, recipe);
      }
    }
    this.paused = true;
    this.writes.push([name, value]);
    return ParamSetResult.APPLIED;
  }

  #setShaderChainParameters(writes) {
    if (!Array.isArray(writes)) return ParamSetResult.MALFORMED_PAYLOAD;
    if (writes.length > this.catalog.budgets.max_params) return ParamSetResult.TOO_LONG;
    for (const entry of writes) {
      if (entry === null || typeof entry !== 'object'
          || typeof entry.name !== 'string' || typeof entry.value !== 'number')
        return ParamSetResult.MALFORMED_PAYLOAD;
    }
    for (const { name, value } of writes) {
      if (!this.definitions.some((definition) => definition.name === name))
        return ParamSetResult.UNKNOWN_PARAM;
      if (!Number.isFinite(value))
        return ParamSetResult.NON_FINITE;
    }
    const candidate = new FakeChainEngine(this.catalog);
    candidate.definitions = structuredClone(this.definitions);
    candidate.modulation = structuredClone(this.modulation);
    candidate.runtime = structuredClone(this.runtime);
    candidate.paused = this.paused;
    for (const { name, value } of writes) candidate.#writeParameter(name, value, false);
    if (!this.#validPotentialTerms(candidate.definitions) || candidate.modulation.some(({instance, recipe}) =>
      !validModulationRecipe(recipe, candidate.definitions, instance)))
      return ParamSetResult.INADMISSIBLE;
    this.definitions = candidate.definitions;
    this.modulation = candidate.modulation;
    this.runtime = candidate.runtime;
    this.paused = candidate.paused;
    this.writes.push(...candidate.writes);
    return ParamSetResult.APPLIED;
  }

  getAnimationsPaused() { return this.paused; }
  setAnimationsPaused(paused) { this.paused = paused; }

  getParamGeneration() {
    return this.generation;
  }
}

/**
 * @param {Object} obj - Instance or prototype to inspect.
 * @param {string[]} methods - Pinned methods.
 * @returns {string[]} Unpinned methods, sorted.
 */
function unpinnedMethods(obj, methods) {
  const pinned = new Set(methods);
  const names = new Set();
  for (let o = obj; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
    for (const name of Object.getOwnPropertyNames(o)) names.add(name);
  return [...names].filter(name => name !== 'constructor'
    && typeof obj[name] === 'function' && !pinned.has(name)).sort();
}

/**
 * Audits an engine fake and its shader authoring handle against the pinned surface.
 * @param {Object} obj - Fake engine instance or object literal.
 * @returns {string[]} Unpinned methods, prefixed for handle methods, sorted.
 */
export function unpinnedEngineMethods(obj) {
  const methods = unpinnedMethods(obj, CLASS_METHODS.HolosphereEngine);
  const bindings = obj.getShaderChainBindings?.();
  if (bindings) {
    try {
      methods.push(...unpinnedMethods(bindings, SHADER_CHAIN_BINDING_METHODS)
        .map(name => `ShaderChainBindings.${name}`));
    } finally { bindings.delete?.(); }
  }
  return methods.sort();
}
