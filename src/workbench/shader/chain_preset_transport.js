/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {polarSegue} from '../../../generated/shader/shader_workbench.mjs';
import {DEFAULT_PRESET_DWELL, neighbouringPresets} from './chain_preset_bank.js';
import {presetLabel} from './chain_presentation.js';

/** @typedef {import('./chain_preset_bank.js').Bank} Bank */
/** @typedef {import('./chain_preset_bank.js').Edge} Edge */
/** @typedef {{edge: Edge, frame: number, playing: boolean}} Preview */

/** @param {Edge} edge */
export const primesSource = (edge) => edge.freeze_outgoing === true || polarSegue(edge.segue) || edge.segue === 'CIRCLE';

/** @param {Edge} edge */
const snaps = (edge) => edge.segue === 'SNAP' || edge.duration === 0;

/**
 * @param {{bank: () => Bank|null, preset: () => string|null, snap: (id: string) => boolean,
 * adopt: (id: string) => void, start: (edge: Edge) => boolean,
 * evaluate: (edge: Edge, frame: number, seek: boolean) => boolean,
 * update: (preview: Preview|null) => void, requestFrame: () => void, announce: (message: string, title?: string) => void,
 * setTransitionPaused?: (paused: boolean) => void, replaySeek?: () => boolean}} deps
 */
export function createPresetTransport({bank, preset, snap, adopt, start, evaluate, update, requestFrame, announce,
  setTransitionPaused = () => {}, replaySeek = () => false,
}) {
  /** @type {Preview|null} */
  let active = null;
  /** @type {Edge|null} */
  let selected = null;
  let showing = false;
  let paused = false;
  let dwell = 0;
  let seeking = false;
  /** @type {number|null} */
  let replayTarget = null;
  let priming = false;

  /** @param {string|null} id @returns {Edge|null} */
  function nextEdge(id) {
    const current = bank();
    if (!current || id === null) return null;
    const pair = neighbouringPresets(current.choreography.generated_order)
      .find((pair) => pair.from === id);
    if (!pair) return null;
    return current.edges.find((edge) => edge.from === pair.from && edge.to === pair.to) ?? null;
  }

  /** @param {boolean} value */
  function setPaused(value) {
    if (paused === value) return;
    paused = value;
    setTransitionPaused(value);
  }

  function clear() {
    setPaused(false);
    active = null;
    selected = null;
    showing = false;
    seeking = false;
    replayTarget = null;
    priming = false;
    dwell = 0;
    update(null);
  }

  /** @param {Edge} edge */
  function begin(edge) {
    if (snaps(edge)) {
      if (!snap(edge.to)) {
        clear();
        return false;
      }
      selected = null;
      if (showing) setDwell(edge.to);
      update(null);
      return true;
    }
    if (!start(edge)) {
      clear();
      return false;
    }
    selected = edge;
    priming = primesSource(edge) && (!showing || !replaySeek());
    active = {edge, frame: 0, playing: true};
    update(active);
    return true;
  }

  /** @param {string} id */
  function setDwell(id) {
    dwell = bank()?.choreography.dwell?.[id] ?? DEFAULT_PRESET_DWELL;
  }

  /** @param {string[]} order @param {string} from @param {string} to @param {boolean} [automatic] */
  function announceMissingEdge(order, from, to, automatic = false) {
    const transition = automatic ? 'Automatic transition' : 'Transition';
    const origin = presetLabel(order.indexOf(from));
    const target = presetLabel(order.indexOf(to));
    announce(`${transition} from ${origin} to ${target} was refused because the edge is missing.`,
      `${from} → ${to}`);
  }

  function tick() {
    if (seeking && active) {
      const {edge, frame} = active;
      seeking = false;
      if (evaluate(edge, frame, true)) update(active);
      else clear();
      return;
    }
    if (paused) return;
    if (replayTarget !== null && active) {
      if (active.frame === replayTarget) {
        if (active.frame === 0 && !evaluate(active.edge, 0, false)) {
          clear();
          return;
        }
        priming = false;
        setPaused(true);
        update(active);
        return;
      }
      const frame = priming ? 0 : active.frame + 1;
      priming = false;
      if (!evaluate(active.edge, frame, false)) {
        clear();
        return;
      }
      active.frame = frame;
      update(active);
      requestFrame();
      return;
    }
    if (active?.playing && active.frame >= active.edge.duration) {
      const {to} = active.edge;
      selected = null;
      active = null;
      adopt(to);
      if (showing) {
        setDwell(to);
        update(null);
      } else {
        clear();
        return;
      }
    }
    if (!active && showing && --dwell <= 0) {
      const current = bank();
      const id = preset();
      const edge = nextEdge(id);
      if (edge) {
        if (!begin(edge)) return;
      } else if (current && id !== null) {
        const order = current.choreography.generated_order;
        const next = order[(order.indexOf(id) + 1) % order.length];
        if (next !== id && current.absent_edge_fallback.automatic === 'REJECT') {
          clear();
          announceMissingEdge(order, id, next, true);
          return;
        }
        if (next !== id && !snap(next)) {
          clear();
          return;
        }
        setDwell(next);
        if (next !== id) update(null);
      }
    }
    if (active?.playing) {
      const frame = priming ? 0 : active.frame + 1;
      priming = false;
      if (evaluate(active.edge, frame, false)) {
        active.frame = frame;
        update(active);
      } else clear();
    }
  }

  /** @param {Edge} edge */
  function play(edge) {
    clear();
    if ((snaps(edge) || snap(edge.from)) && begin(edge)) requestFrame();
  }

  function show() {
    const id = preset();
    if (id === null) return;
    clear();
    if (!snap(id)) return;
    showing = true;
    setDwell(id);
    update(null);
    requestFrame();
  }

  /** @param {number} delta */
  function move(delta) {
    const current = bank();
    const from = preset();
    if (!current || from === null) return false;
    const order = current.choreography.generated_order;
    const index = order.indexOf(from);
    if (index < 0 || order.length < 2) return false;
    const to = order[(index + delta + order.length) % order.length];
    if (active?.playing && active.edge.from === from && active.edge.to === to) return true;
    const edge = current.edges.find((edge) => edge.from === from && edge.to === to);
    if (edge) play(edge);
    else if (current.absent_edge_fallback.manual === 'SNAP') {
      clear();
      if (snap(to)) {
        update(null);
        requestFrame();
      }
    } else {
      announceMissingEdge(order, from, to);
    }
    return true;
  }

  const playing = () => !paused && (showing || (active?.playing ?? false));

  return {
    tick,
    clear,
    inProgress: () => active !== null || showing,
    next() {
      if (active?.playing) return;
      const edge = selected ?? nextEdge(preset());
      if (edge) play(edge);
      else move(1);
    },
    move,
    show,
    togglePlayback() {
      if (replayTarget !== null || (!paused && !playing())) {
        show();
        return;
      }
      setPaused(!paused);
      if (active) active.playing = !paused;
      update(active);
      requestFrame();
    },
    /** @param {Edge} edge */
    selectEdge(edge) {
      clear();
      if (!snap(edge.from)) return;
      selected = edge;
      update(null);
    },
    /** @param {number} frame */
    seek(frame) {
      const edge = selected ?? nextEdge(preset());
      if (edge === null || snaps(edge)) return;
      const target = Math.min(edge.duration, Math.max(0, frame));
      if (replaySeek()) {
        // The compiled effect advances one real draw per frame. Keep replay on
        // the render loop so a long edge never monopolizes the UI thread.
        const sameEdge = active?.edge.from === edge.from && active.edge.to === edge.to;
        if (!active || !sameEdge || target < active.frame) {
          clear();
          if (!snap(edge.from) || !begin(edge)) return;
        }
        if (!active) return;
        showing = false;
        setPaused(false);
        active.playing = false;
        replayTarget = target;
        update(active);
        requestFrame();
        return;
      }
      showing = false;
      setPaused(false);
      replayTarget = null;
      active = {edge, frame: target, playing: false};
      seeking = true;
      update(active);
      requestFrame();
    },
    /** Schedules a seek that restores an interpreter edge after the chain host is rebuilt. */
    refreshHeldPreview() {
      if (!replaySeek() && active) seeking = true;
    },
    stop() {
      const id = preset();
      clear();
      if (id !== null) snap(id);
    },
    view() {
      const edge = selected ?? nextEdge(preset());
      const canAdvance = edge !== null || (bank()?.choreography.generated_order.length ?? 0) > 1;
      return {active, selected: edge, canAdvance, showing, playing: playing()};
    },
  };
}
