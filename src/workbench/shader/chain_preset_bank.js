/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {refusal} from './chain_document_history.js';
import {presetDisplayName} from './chain_presentation.js';

/** @typedef {{preset_id: string, display_name?: string, values: Record<string, *>}} Preset */
/** @typedef {{from: string, to: string, segue?: string, duration: number, easing: string, path_policy: string}} Edge */
/** @typedef {{presets: Preset[], edges: Edge[], absent_edge_fallback: {automatic: string}, choreography: {generated_order: string[], dwell?: Record<string, number>}}} Bank */
/** @typedef {import('./chain_document_store.js').EditResult} EditResult */

export const DEFAULT_PRESET_DWELL = 600;

/** @param {string[]} order @returns {{from: string, to: string}[]} */
export function neighbouringPresets(order) {
  return order.length < 2 ? [] : order.map((from, index) => ({
    from, to: order[(index + 1) % order.length],
  }));
}

/** @param {{from: string, to: string}} edge */
const edgeKey = ({from, to}) => from + '>' + to;

/** @param {*} candidate @param {Bank} previous @param {{from: string, to: string}} [requested] */
export function reconcilePresetEdges(candidate, previous, requested) {
  /** @type {Bank} */
  const bank = candidate.preset_bank;
  const pairs = neighbouringPresets(bank.choreography.generated_order);
  const formerlyAdjacent = new Set(neighbouringPresets(previous.choreography.generated_order).map(edgeKey));
  const adjacent = new Set(pairs.map(edgeKey));
  const ids = new Set(bank.choreography.generated_order);
  bank.edges = bank.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to)
    && (!formerlyAdjacent.has(edgeKey(edge)) || adjacent.has(edgeKey(edge))));
  const existing = new Set(bank.edges.map(edgeKey));
  const missing = pairs.filter((edge) => !existing.has(edgeKey(edge))
    && (!formerlyAdjacent.has(edgeKey(edge)) || (edge.from === requested?.from && edge.to === requested?.to)));
  if (missing.length === 0) return;

  const departures = new Map(previous.edges.filter((edge) => formerlyAdjacent.has(edgeKey(edge)))
    .map((edge) => [edge.from, edge]));
  const defaults = [];
  for (const pair of missing) {
    const departure = departures.get(pair.from);
    if (departure) bank.edges.push({...departure, to: pair.to});
    else defaults.push(pair);
  }
  if (!defaults.length) return;

  const policies = candidate.descriptor.path_policies;
  let parallel = policies.find((/** @type {*} */ policy) => policy.kind === 'PARALLEL');
  if (!parallel) {
    let id = 'parallel';
    for (let suffix = 2; policies.some((/** @type {*} */ policy) => policy.id === id); suffix++)
      id = 'parallel-' + suffix;
    parallel = {id, kind: 'PARALLEL'};
    policies.push(parallel);
  }
  for (const pair of defaults)
    bank.edges.push({...pair, path_policy: parallel.id, easing: 'EASE_IN_OUT_SIN', duration: 480});
}

/** @param {{document: () => *, commit: (candidate: *) => EditResult}} deps */
export function createPresetBankEdits({document, commit}) {
  /** @param {string} id @param {(bank: Bank, preset: Preset) => void} change */
  function edit(id, change) {
    const previous = document();
    const candidate = structuredClone(previous);
    /** @type {Bank} */
    const bank = candidate.preset_bank;
    const preset = bank.presets.find((entry) => entry.preset_id === id);
    if (!preset) return refusal('UNKNOWN_PRESET', '$.preset_bank.presets', 'Unknown preset "' + id + '".');
    change(bank, preset);
    reconcilePresetEdges(candidate, previous.preset_bank);
    return commit(candidate);
  }

  /** @param {string} id */
  function duplicatePreset(id) {
    let presetId = id + '-copy';
    const result = edit(id, (bank, preset) => {
      const {generated_order: order, dwell} = bank.choreography;
      for (let suffix = 2; order.includes(presetId); suffix++)
        presetId = id + '-copy-' + suffix;
      const copy = structuredClone(preset);
      copy.preset_id = presetId;
      copy.display_name = presetDisplayName(id, preset.display_name) + ' Copy';
      bank.presets.splice(bank.presets.indexOf(preset) + 1, 0, copy);
      const index = order.indexOf(id);
      const successor = order[(index + 1) % order.length];
      const departure = bank.edges.find((edge) => edge.from === id && edge.to === successor);
      if (departure) {
        bank.edges.push({...departure, from: presetId});
        departure.to = presetId;
      }
      order.splice(index + 1, 0, presetId);
      if (dwell) dwell[presetId] = dwell[id];
    });
    return result.ok ? {...result, presetId} : result;
  }

  return {
    duplicatePreset,
    /** @param {string} id @param {string} displayName */
    renamePreset: (id, displayName) => edit(id, (bank, preset) => {
      const name = displayName.trim();
      if (name) preset.display_name = name;
      else delete preset.display_name;
    }),
    /** @param {string} id */
    deletePreset(id) {
      if (document().preset_bank.presets.length === 1)
        return refusal('LAST_PRESET', '$.preset_bank.presets', 'The show needs at least one preset.');
      return edit(id, (bank, preset) => {
        bank.presets.splice(bank.presets.indexOf(preset), 1);
        const {generated_order: order, dwell} = bank.choreography;
        order.splice(order.indexOf(id), 1);
        if (dwell) delete dwell[id];
      });
    },
    /** @param {string} id @param {number} index - Final position. */
    movePreset(id, index) {
      if (!Number.isInteger(index) || index < 0 || index >= document().preset_bank.presets.length)
        return refusal('INVALID_PRESET_POSITION', '$.preset_bank.choreography.generated_order',
          'The preset position is outside the rail.');
      return edit(id, (bank) => {
        const order = bank.choreography.generated_order;
        order.splice(order.indexOf(id), 1);
        order.splice(index, 0, id);
      });
    },
    /** @param {string} from @param {string} to @param {Partial<Pick<Edge, 'segue'|'duration'|'easing'|'path_policy'>>} settings */
    setPresetEdge(from, to, settings) {
      const previous = document();
      const candidate = structuredClone(previous);
      reconcilePresetEdges(candidate, previous.preset_bank, {from, to});
      /** @type {Bank} */
      const bank = candidate.preset_bank;
      const edge = bank.edges.find((edge) => edge.from === from && edge.to === to);
      if (!edge) return refusal('ABSENT_EDGE', '$.preset_bank.edges', 'There is no edge between these presets.');
      Object.assign(edge, settings);
      return commit(candidate);
    },
    /** @param {string} id @param {number} value */
    setPresetDwell: (id, value) => edit(id, (bank) => {
      const {generated_order: order, dwell} = bank.choreography;
      bank.choreography.dwell = Object.fromEntries(order.map((key) => [
        key, key === id ? value : (dwell?.[key] ?? DEFAULT_PRESET_DWELL),
      ]));
    }),
  };
}
