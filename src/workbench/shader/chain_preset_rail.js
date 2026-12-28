/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {polarControl, polarSegue, PRESET_EASINGS, presetSegue, SEGUE_KINDS} from '../../../generated/shader/shader_workbench.mjs';
import {titleCase} from '../../shared/labels.js';
import {FPS} from '../../renderer/frame_constants.js';
import {neighbouringPresets, DEFAULT_PRESET_DWELL} from './chain_preset_bank.js';
import {presetLabel} from './chain_presentation.js';
import {presetDrag} from './chain_preset_drag.js';
import {createPointerDeferral} from './chain_pointer.js';
import {presetSourceKind} from './chain_planar_source.js';

/** @typedef {import('./chain_document_store.js').ChainStore} ChainStore */
/** @typedef {import('./chain_document_store.js').EditResult} EditResult */
/** @typedef {import('./chain_preset_bank.js').Edge} Edge */
/** @typedef {ReturnType<typeof import('./chain_preset_transport.js').createPresetTransport>} Transport */
/** @typedef {{code?: string, message: string, parameter_id?: string, preset_id?: string, from?: string, to?: string}} PromotionIssue */

/**
 * @param {{doc: Document, mount: HTMLElement, store: () => ChainStore|null, preset: () => string|null,
 * choose: (id: string) => void, edit: (result: EditResult, id?: string) => void, transport: Transport,
 * catalog: () => *, diagnostics: () => PromotionIssue[], jump: (issue: PromotionIssue) => void}} options
 */
export function createPresetRail({doc, mount, store, preset, choose, edit, transport, catalog,
  diagnostics, jump}) {
  let prior = '';
  let seconds = true;
  /** @type {ReturnType<typeof presetDrag>|undefined} */
  let drag;
  /** @type {HTMLElement|undefined} */
  let lastTrack;
  let lastActive = '';
  /** @type {ChainStore|null} */
  let draftStore = null;
  let pendingRender = false;

  /** @param {string} text @param {() => void} action @param {string} [label] */
  function button(text, action, label = text) {
    const control = doc.createElement('button');
    control.type = 'button';
    control.textContent = text;
    control.setAttribute('aria-label', label);
    control.addEventListener('click', action);
    return control;
  }

  /** @param {HTMLInputElement} input @param {() => void} commit @param {() => void} restore */
  function bindNumber(input, commit, restore) {
    const owner = store();
    input.addEventListener('input', () => { draftStore = owner; });
    input.addEventListener('change', () => {
      if (store() !== owner) return;
      draftStore = null;
      commit();
      if (pendingRender) render();
    });
    input.addEventListener('blur', () => {
      draftStore = null;
      if (pendingRender) render();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        draftStore = null;
        restore();
      } else if (event.key !== 'Enter') return;
      input.blur();
      if (pendingRender) render();
    });
  }

  /**
   * @param {number} frames
   * @param {string} name
   * @param {'dwell'|'duration'} kind
   * @param {(value: number) => void} change
   */
  function timing(frames, name, kind, change) {
    const scale = seconds ? FPS : 1;
    const hold = kind === 'dwell';
    const label = doc.createElement('label');
    label.className = 'preset-time';
    if (hold) label.textContent = 'Hold';
    const unit = doc.createElement('span');
    unit.textContent = seconds ? 's' : 'fr';
    const input = doc.createElement('input');
    input.type = 'number';
    input.inputMode = seconds ? 'decimal' : 'numeric';
    input.step = String(1 / scale);
    input.min = hold ? input.step : '0';
    input.value = String(frames / scale);
    input.dataset.railFocus = kind;
    input.setAttribute('aria-label', (hold ? 'Hold' : 'Transition duration') + ' for ' + name
      + (seconds ? ' in seconds' : ' in frames'));
    input.title = name + ' · ' + frames + ' frames · ' + frames / FPS + ' s';
    const fit = () => { input.style.width = 'calc(' + Math.max(2, input.value.length) + 'ch + ' + (seconds ? 15 : 19) + 'px)'; };
    fit();
    input.addEventListener('input', fit);
    input.addEventListener('focus', () => input.select());
    bindNumber(input, () => {
      const next = Math.round(input.valueAsNumber * scale);
      const valid = Number.isSafeInteger(next) && next >= (hold ? 1 : 0) && (seconds || Number.isInteger(input.valueAsNumber));
      input.value = String((valid ? next : frames) / scale);
      fit();
      if (valid && next !== frames) change(next);
    }, () => {
      input.value = String(frames / scale);
      fit();
    });
    keepTabOrder(input, String(frames / scale));
    label.append(input, unit);
    return label;
  }

  /** @param {string} label @param {string} value @param {readonly string[]} choices @param {(value: string) => void} change */
  function selector(label, value, choices, change) {
    const input = doc.createElement('select');
    input.setAttribute('aria-label', label);
    for (const choice of choices) {
      const option = doc.createElement('option');
      option.value = choice;
      const curve = /^EASE_(IN_OUT|IN|OUT)_(.+)$/.exec(choice);
      if (curve) {
        const family = curve[2] === 'SIN' ? 'Sine' : titleCase(curve[2].toLowerCase());
        option.textContent = family + ' ' + curve[1].toLowerCase().replace('_', '-');
      } else {
        option.textContent = titleCase(choice.toLowerCase());
      }
      input.appendChild(option);
    }
    input.value = value;
    input.addEventListener('change', () => change(input.value));
    return input;
  }

  /** @param {Edge} edge @param {(settings: Partial<Edge>) => void} save */
  function freezeControl(edge, save) {
    const freeze = doc.createElement('label');
    const toggle = doc.createElement('input');
    toggle.type = 'checkbox';
    toggle.setAttribute('aria-label', 'Freeze outgoing');
    toggle.checked = edge.freeze_outgoing ?? polarSegue(edge.segue);
    toggle.addEventListener('change', () => save({freeze_outgoing: toggle.checked}));
    freeze.className = 'preset-freeze';
    freeze.title = 'Freeze outgoing';
    freeze.append('Freeze', toggle);
    return freeze;
  }

  /** @param {'noise'|'viscosity'|'antialias'} key @param {number} control @param {(settings: Partial<Edge>) => void} save */
  function segueParameter(key, control, save) {
    const isWidth = key === 'antialias';
    const name = isWidth ? 'Antialias width' : titleCase(key);
    const max = isWidth ? 16 : 1;
    const label = doc.createElement('label');
    label.className = 'preset-time preset-polar';
    label.textContent = name;
    if (isWidth) label.title = 'Antialias width in pixels';
    const input = doc.createElement('input');
    input.type = 'number';
    input.setAttribute('aria-label', name);
    input.min = '0';
    input.max = String(max);
    input.step = isWidth ? '0.1' : '0.01';
    input.value = String(control);
    bindNumber(input, () => {
      const value = input.valueAsNumber;
      if (value === control) return;
      if (value >= 0 && value <= max) save({[key]: value});
      else input.value = String(control);
    }, () => { input.value = String(control); });
    keepTabOrder(input, String(control));
    label.appendChild(input);
    return label;
  }

  const toolbar = doc.createElement('div');
  toolbar.className = 'shader-preset-transport';
  const previous = button('Previous', () => choose(prior));
  const nextButton = button('Next', transport.next);
  const playback = button('Play', transport.togglePlayback);
  const stopButton = button('Stop', transport.stop);
  previous.className = 'preset-icon preset-previous';
  nextButton.className = 'preset-icon preset-next';
  playback.className = 'preset-icon preset-show';
  playback.dataset.railFocus = 'playback';
  stopButton.className = 'preset-icon preset-stop';
  for (const control of [previous, nextButton, playback, stopButton]) control.title = control.textContent;
  const scrubber = doc.createElement('input');
  scrubber.type = 'range';
  scrubber.min = '0';
  scrubber.step = '1';
  scrubber.setAttribute('aria-label', 'Transition frame');
  scrubber.addEventListener('input', () => transport.seek(scrubber.valueAsNumber));
  const progress = doc.createElement('output');
  progress.setAttribute('aria-label', 'Transition progress');
  progress.setAttribute('aria-live', 'off');
  toolbar.append(previous, nextButton, playback, stopButton, scrubber, progress);

  function sync() {
    const {active, selected, canAdvance, showing, playing} = transport.view();
    const frame = active?.frame ?? 0;
    const total = selected?.segue === 'SNAP' ? 0 : selected?.duration ?? 0;
    scrubber.max = String(total);
    scrubber.value = String(frame);
    scrubber.disabled = total === 0;
    progress.textContent = total === 0 ? '' : Math.round(frame * 100 / total) + '%';
    nextButton.disabled = !canAdvance;
    stopButton.disabled = !active && !showing;
    const playingState = String(playing);
    if (playback.dataset.playing !== playingState) {
      const action = playing ? 'Pause' : 'Play';
      playback.textContent = action;
      playback.setAttribute('aria-label', action);
      playback.title = action;
      playback.dataset.playing = playingState;
    }
  }

  /** @param {Element} control */
  function focusKey(control) {
    const scope = control.closest('[data-preset], [data-from]');
    return JSON.stringify([scope?.getAttribute('data-preset'), scope?.getAttribute('data-from'),
      scope?.getAttribute('data-to'), control.tagName,
      control.getAttribute('data-rail-focus') ?? control.getAttribute('aria-label')]);
  }

  function focusableControls() {
    const controls = /** @type {NodeListOf<HTMLElement & {disabled?: boolean}>} */ (
      mount.querySelectorAll('button, input, select, summary'));
    return Array.from(controls).filter((control) => !control.disabled);
  }

  /** @param {HTMLInputElement} input @param {string} initialValue */
  function keepTabOrder(input, initialValue) {
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || input.value === initialValue
          || event.altKey || event.ctrlKey || event.metaKey) return;
      const controls = focusableControls();
      const index = controls.indexOf(input);
      const neighbour = controls[index + (event.shiftKey ? -1 : 1)];
      if (index < 0 || !neighbour) return;
      const key = focusKey(neighbour);
      event.preventDefault();
      input.blur();
      focusableControls().find((control) => focusKey(control) === key)?.focus();
    });
  }

  /** @param {Element} focused @param {HTMLInputElement} dwell */
  function restoreFocus(focused, dwell) {
    const key = focusKey(focused);
    const replacement = focusableControls().find((control) => focusKey(control) === key);
    if (replacement) {
      replacement.focus();
      return;
    }
    const id = focused.closest('[data-preset]')?.getAttribute('data-preset')
      ?? focused.closest('[data-from]')?.getAttribute('data-from');
    const tile = Array.from(mount.querySelectorAll('[data-preset]')).find((tile) => tile.getAttribute('data-preset') === id)
      ?? (id ? dwell.closest('.shader-preset-tile') : null);
    const select = /** @type {HTMLButtonElement|null|undefined} */ (tile?.querySelector('button[aria-pressed]'));
    (select ?? dwell).focus();
  }

  const pointer = createPointerDeferral(doc);
  mount.addEventListener('pointerdown', pointer.pointerDown, true);
  let rendering = false;
  let renderAgain = false;

  function render() {
    pointer.run(renderRail);
  }

  function renderRail() {
    if (draftStore && draftStore === store()) {
      pendingRender = true;
      sync();
      return;
    }
    draftStore = null;
    pendingRender = false;
    if (rendering) {
      renderAgain = true;
      return;
    }
    rendering = true;
    try {
      do {
        renderAgain = false;
        renderRailOnce();
      } while (renderAgain);
    } finally {
      rendering = false;
    }
  }

  function renderRailOnce() {
    const current = store();
    const active = preset();
    const focused = mount.contains(doc.activeElement) ? doc.activeElement : null;
    drag?.cancel();
    if (!current || active === null) {
      mount.replaceChildren();
      lastTrack = undefined;
      lastActive = '';
      return;
    }
    const bank = current.presetBankView();
    const order = bank.choreography.generated_order;
    const edges = neighbouringPresets(order);
    const issues = diagnostics();
    const operators = catalog()?.operators ?? [];
    const chain = current.chainView();
    const source = chain.find((entry) =>
      operators.some((/** @type {*} */ operator) => operator.id === entry.operator && operator.output === 'field'));
    const definition = operators.find((/** @type {*} */ operator) => operator.id === source?.operator);
    /** @param {string} id */
    const sourceName = (id) => {
      const values = current.presetValuesView(id);
      const kind = source && values ? presetSourceKind(source.operator, source.label, values, definition) : null;
      return kind ? titleCase(kind) : definition?.name ?? '';
    };

    prior = order[(order.indexOf(active) + order.length - 1) % order.length];
    previous.disabled = order.length < 2;

    const header = doc.createElement('div');
    header.className = 'preset-actions';
    const add = button('+ Preset', () => {
      const id = preset();
      if (id === null) return;
      const result = current.appendPreset(id);
      edit(result, result.ok ? result.presetId : undefined);
    }, 'Add preset');
    add.dataset.railFocus = 'add-preset';
    const total = doc.createElement('span');
    total.className = 'preset-total';
    total.title = 'Total dwell and transitions, including the return to the first preset';
    const units = doc.createElement('div');
    units.className = 'preset-units';
    units.setAttribute('role', 'group');
    units.setAttribute('aria-label', 'Timing units');
    for (const name of ['Seconds', 'Frames']) {
      const useSeconds = name === 'Seconds';
      const toggle = button(name, () => {
        if (seconds === useSeconds) return;
        seconds = useSeconds;
        render();
      }, 'Show timings in ' + name.toLowerCase());
      toggle.setAttribute('aria-pressed', String(seconds === useSeconds));
      units.appendChild(toggle);
    }
    header.append(add, total, units);
    let frames = 0;
    let missing = false;
    const track = doc.createElement('div');
    track.className = 'shader-preset-track';
    track.setAttribute('role', 'group');
    track.setAttribute('aria-label', 'Preset order');

    drag = presetDrag(doc, track, (id, index) => edit(current.movePreset(id, index)));
    for (const [index, id] of order.entries()) {
      const name = presetLabel(index);
      const tile = doc.createElement('div');
      tile.className = 'shader-preset-tile';
      tile.dataset.preset = id;
      tile.addEventListener('click', (event) => {
        const target = /** @type {Element} */ (event.target);
        if (!target.closest('button, input, select, label')) choose(id);
      });
      const select = button(String(index + 1), () => choose(id), name);
      select.className = 'preset-select';
      select.title = 'Drag to reorder · Alt + ← / →';
      const grip = doc.createElement('span');
      grip.className = 'preset-grip';
      grip.setAttribute('aria-hidden', 'true');
      select.appendChild(grip);
      select.setAttribute('aria-pressed', String(id === active));
      select.dataset.railFocus = 'select-preset';
      select.addEventListener('keydown', (event) => {
        if (!event.altKey) return;
        const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        if (!offset) return;
        event.preventDefault();
        if (order[index + offset] !== undefined) edit(current.movePreset(id, index + offset));
      });
      const dwell = bank.choreography.dwell?.[id] ?? DEFAULT_PRESET_DWELL;
      frames += dwell;
      const hold = timing(dwell, name, 'dwell', (value) => edit(current.setPresetDwell(id, value)));
      if (id === active) /** @type {HTMLInputElement} */ (hold.querySelector('input')).id = 'shader-preset-dwell';
      const remove = button('Delete', () => edit(current.deletePreset(id),
        id === active ? (order[index + 1] ?? order[index - 1]) : active), 'Delete ' + name);
      remove.className = 'preset-icon preset-delete';
      remove.title = 'Delete ' + name;
      remove.disabled = order.length === 1;
      const group = doc.createElement('div');
      group.className = 'shader-preset-edge';
      tile.append(select, hold, group, remove);
      drag.attach(select, id, index);
      track.appendChild(tile);

      const pair = edges.find((edge) => edge.from === id);
      if (!pair) {
        group.textContent = 'Add a second preset for segues';
        continue;
      }
      const edge = bank.edges.find((edge) => edge.from === id && edge.to === pair.to);
      const segue = edge && presetSegue({chain}, edge);
      group.dataset.from = id;
      group.dataset.to = pair.to;
      const route = `${name} → ${presetLabel((index + 1) % order.length)}`;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', 'Transition ' + route);
      if (!edge || !segue) {
        missing = true;
        group.appendChild(button('Add segue', () => edit(current.setPresetEdge(id, pair.to, {}))));
        continue;
      }
      const fromSource = sourceName(id);
      const toSource = sourceName(pair.to);
      const morph = segue === 'LERP' && fromSource && toSource && fromSource !== toSource
        ? ' · morph ' + fromSource + ' → ' + toSource : '';
      const refusal = issues.find((issue) => issue.from === edge.from && issue.to === edge.to);
      group.title = [route + morph, refusal?.message].filter(Boolean).join(' · ');
      /** @param {Partial<Edge>} settings */
      const save = (settings) => edit(current.setPresetEdge(edge.from, edge.to, settings));
      const type = selector('Segue', segue, SEGUE_KINDS, (segue) => save({segue}));
      type.dataset.railFocus = 'segue';
      type.title = 'Segue';
      if (segue !== 'SNAP') group.appendChild(freezeControl(edge, save));
      group.appendChild(type);
      if (segue === 'SNAP') {
        const instant = doc.createElement('span');
        instant.textContent = 'Instant';
        group.appendChild(instant);
      } else {
        frames += edge.duration;
        group.appendChild(timing(edge.duration, route, 'duration', (duration) => save({duration})));
        const easing = selector('Easing', edge.easing, PRESET_EASINGS, (easing) => save({easing}));
        easing.title = 'Easing';
        group.appendChild(easing);
        const control = polarControl(edge);
        if (control !== undefined)
          group.appendChild(segueParameter(segue === 'CRUMBLE' ? 'noise' : 'viscosity', control, save));
        if (segue === 'CIRCLE')
          group.appendChild(segueParameter('antialias', edge.antialias ?? 0, save));
      }
    }
    total.textContent = missing ? '' : (seconds ? frames / FPS + ' s' : frames + ' fr') + ' loop';

    const report = doc.createElement('details');
    report.open = mount.querySelector('details')?.open ?? false;
    const summary = doc.createElement('summary');
    summary.dataset.railFocus = 'promotion-report';
    const extras = bank.edges.filter((edge) => !edges.some((pair) => pair.from === edge.from && pair.to === edge.to));
    summary.textContent = issues.length || extras.length ? 'Promotion issues' : 'Promotable';
    summary.title = 'Checks for converting this document to a compiled effect';
    report.appendChild(summary);
    for (const issue of issues) {
      report.appendChild(button(issue.message, () => jump(issue)));
    }
    for (const edge of extras) {
      const from = presetLabel(order.indexOf(edge.from));
      const to = presetLabel(order.indexOf(edge.to));
      const control = button(`Off-rail edge ${from} → ${to}`, () => transport.selectEdge(edge));
      control.title = `${edge.from} → ${edge.to}`;
      control.dataset.offrail = 'true';
      control.dataset.from = edge.from;
      control.dataset.to = edge.to;
      report.appendChild(control);
    }
    const scrollTop = lastTrack?.scrollTop ?? 0;
    const scrollLeft = lastTrack?.scrollLeft ?? 0;
    // Keep the range input mounted during a drag, including interpreter handoff.
    if (toolbar.parentElement === mount) {
      for (const section of Array.from(mount.children).slice(1)) section.remove();
      mount.append(header, track, report);
    } else {
      mount.replaceChildren(toolbar, header, track, report);
    }
    track.scrollTop = scrollTop;
    track.scrollLeft = scrollLeft;
    lastTrack = track;
    const dwellInput = /** @type {HTMLInputElement} */ (track.querySelector('#shader-preset-dwell'));
    if (active !== lastActive && lastActive
      && (!focused || toolbar.contains(focused) || focused.closest('.preset-actions'))) {
      const tile = dwellInput?.closest('.shader-preset-tile');
      if (tile && track.scrollHeight > track.clientHeight) {
        const item = tile.getBoundingClientRect();
        const bounds = track.getBoundingClientRect();
        if (item.top < bounds.top) track.scrollTop += item.top - bounds.top;
        else if (item.bottom > bounds.bottom) track.scrollTop += item.bottom - bounds.bottom;
      }
    }
    lastActive = active;
    sync();
    if (focused && (!mount.contains(focused) || /** @type {{disabled?: boolean}} */ (focused).disabled)) {
      restoreFocus(focused, dwellInput);
    }
  }

  function destroy() {
    pendingRender = false;
    draftStore = null;
    pointer.cancel();
    drag?.cancel();
    mount.removeEventListener('pointerdown', pointer.pointerDown, true);
    mount.replaceChildren();
  }

  return {render, sync, destroy};
}
