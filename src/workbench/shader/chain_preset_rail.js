/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {presetSegue} from '../../../generated/shader/shader_workbench.mjs';
import {titleCase} from '../../shared/labels.js';
import {FPS} from '../../renderer/frame_constants.js';
import {neighbouringPresets, DEFAULT_PRESET_DWELL} from './chain_preset_bank.js';
import {presetDisplayName} from './chain_presentation.js';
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
  /** @param {number} frames */
  const secondsLabel = (frames) => (frames / FPS).toFixed(2).replace(/\.?0+$/, '') + ' s';
  let prior = '';
  /** @type {string|null} */
  let openEdge = null;
  /** @type {string|null} */
  let dragged = null;

  /** @param {string} text @param {() => void} action @param {string} [label] */
  function button(text, action, label = text) {
    const control = doc.createElement('button');
    control.type = 'button';
    control.textContent = text;
    control.setAttribute('aria-label', label);
    control.addEventListener('click', action);
    return control;
  }

  /** @param {number} value @param {string} label @param {(value: number) => void} change */
  function frameCount(value, label, change) {
    const input = doc.createElement('input');
    input.type = 'number';
    input.min = '1';
    input.step = '1';
    input.value = String(value);
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => {
      if (input.value === '' || !input.checkValidity()) {
        input.value = String(value);
        return;
      }
      change(input.valueAsNumber);
    });
    return input;
  }

  /** @param {string} label @param {string} value @param {string[]} choices @param {(value: string) => void} change */
  function selector(label, value, choices, change) {
    const input = doc.createElement('select');
    input.setAttribute('aria-label', label);
    for (const choice of choices) {
      const option = doc.createElement('option');
      option.value = choice;
      option.textContent = choice === 'EASE_IN_OUT_SIN' ? 'Ease in-out sine' : titleCase(choice.toLowerCase());
      input.appendChild(option);
    }
    input.value = value;
    input.addEventListener('change', () => change(input.value));
    return input;
  }

  /** @param {string} label @param {HTMLElement} control */
  function labelled(label, control) {
    const element = doc.createElement('label');
    element.append(label, control);
    return element;
  }

  const toolbar = doc.createElement('div');
  toolbar.className = 'shader-preset-transport';
  const previous = button('Previous', () => choose(prior));
  const nextButton = button('Next', transport.next);
  const showButton = button('Show', () => transport.view().showing ? transport.stop() : transport.show());
  const stopButton = button('Stop', transport.stop);
  const scrubber = doc.createElement('input');
  scrubber.type = 'range';
  scrubber.min = '0';
  scrubber.step = '1';
  scrubber.setAttribute('aria-label', 'Transition frame');
  scrubber.addEventListener('input', () => transport.seek(scrubber.valueAsNumber));
  const progress = doc.createElement('output');
  progress.setAttribute('aria-label', 'Transition progress');
  toolbar.append(previous, nextButton, showButton, stopButton, scrubber, progress);

  function sync() {
    const {active, selected, showing} = transport.view();
    const frame = active?.frame ?? 0;
    const total = selected?.segue === 'SNAP' ? 0 : selected?.duration ?? 0;
    scrubber.max = String(total);
    scrubber.value = String(frame);
    scrubber.disabled = total === 0;
    progress.textContent = total === 0 ? '' : Math.round(frame * 100 / total) + '%';
    nextButton.disabled = selected === null;
    stopButton.disabled = !active && !showing;
    showButton.setAttribute('aria-pressed', String(showing));
  }

  /** @param {Element} control */
  function focusKey(control) {
    const scope = control.closest('[data-preset], [data-from]');
    return JSON.stringify([scope?.getAttribute('data-preset'), scope?.getAttribute('data-from'),
      scope?.getAttribute('data-to'), control.tagName,
      control.getAttribute('data-rail-focus') ?? control.getAttribute('aria-label')]);
  }

  /** @param {Element} focused @param {HTMLInputElement} dwell */
  function restoreFocus(focused, dwell) {
    const key = focusKey(focused);
    const controls = /** @type {NodeListOf<HTMLElement & {disabled?: boolean}>} */ (
      mount.querySelectorAll('button, input, select, summary'));
    const replacement = Array.from(controls).find((control) => !control.disabled && focusKey(control) === key);
    if (replacement) {
      for (let parent = replacement.parentElement; parent && parent !== mount; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS' && replacement !== parent.firstElementChild)
          (/** @type {HTMLDetailsElement} */ (parent)).open = true;
      }
      replacement.focus();
      return;
    }
    const id = focused.closest('[data-preset]')?.getAttribute('data-preset')
      ?? focused.closest('[data-from]')?.getAttribute('data-from');
    const tile = Array.from(mount.querySelectorAll('[data-preset]')).find((tile) => tile.getAttribute('data-preset') === id);
    const select = /** @type {HTMLButtonElement|null|undefined} */ (tile?.querySelector('button[aria-pressed]'));
    (select ?? dwell).focus();
  }

  let held = false;
  let pending = false;
  mount.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || held) return;
    held = true;
    /** @param {PointerEvent} end */
    const release = (end) => {
      if (end.pointerId !== event.pointerId) return;
      doc.removeEventListener('pointerup', release, true);
      doc.removeEventListener('pointercancel', release, true);
      held = false;
      if (pending) setTimeout(() => {
        if (pending) render();
      }, 0);
    };
    doc.addEventListener('pointerup', release, true);
    doc.addEventListener('pointercancel', release, true);
  }, true);

  function render() {
    // A blur commit between pointerdown and click must preserve the click target.
    if (held) {
      pending = true;
      return;
    }
    pending = false;
    const current = store();
    const active = preset();
    if (!current || active === null) {
      mount.replaceChildren();
      return;
    }
    const bank = current.presetBankView();
    const order = bank.choreography.generated_order;
    const edges = neighbouringPresets(order);
    const issues = diagnostics();
    const operators = catalog()?.operators ?? [];
    const document = current.document();
    const source = current.chainView().find((entry) =>
      operators.some((/** @type {*} */ operator) => operator.id === entry.operator && operator.output === 'field'));
    const definition = operators.find((/** @type {*} */ operator) => operator.id === source?.operator);
    /** @param {string} id */
    const sourceName = (id) => {
      const values = current.presetValuesView(id);
      const kind = source && values ? presetSourceKind(source.operator, source.label, values, definition) : null;
      return kind ? titleCase(kind) : definition?.name ?? '';
    };

    const focused = mount.contains(doc.activeElement) ? doc.activeElement : null;
    prior = order[(order.indexOf(active) + order.length - 1) % order.length];
    previous.disabled = order.length < 2;

    const dwell = bank.choreography.dwell;
    const frames = dwell?.[active] ?? DEFAULT_PRESET_DWELL;
    const timing = doc.createElement('div');
    timing.className = 'shader-preset-timing';
    timing.id = 'shader-preset-dwell';
    timing.tabIndex = -1;
    const dwellInput = frameCount(frames, 'Dwell frames',
      (value) => edit(current.setPresetDwell(active, value)));
    const seconds = doc.createElement('span');
    seconds.textContent = secondsLabel(frames);
    timing.append(labelled('Dwell frames', dwellInput), seconds);

    const track = doc.createElement('div');
    track.className = 'shader-preset-track';
    track.setAttribute('role', 'group');
    track.setAttribute('aria-label', 'Preset order');

    for (const [index, id] of order.entries()) {
      const presetRecord = bank.presets.find((candidate) => candidate.preset_id === id);
      const name = presetDisplayName(id, presetRecord?.display_name);
      const tile = doc.createElement('div');
      tile.className = 'shader-preset-tile';
      tile.dataset.preset = id;
      tile.draggable = true;
      tile.addEventListener('dragstart', (event) => {
        dragged = id;
        event.dataTransfer?.setData('text/plain', id);
      });
      tile.addEventListener('dragend', () => { dragged = null; });
      tile.addEventListener('dragover', (event) => { if (dragged !== null) event.preventDefault(); });
      tile.addEventListener('drop', (event) => {
        event.preventDefault();
        if (dragged !== null && dragged !== id) edit(current.movePreset(dragged, index));
        dragged = null;
      });
      const select = button(name, () => choose(id));
      select.setAttribute('aria-pressed', String(id === active));
      select.dataset.railFocus = 'select-preset';
      select.addEventListener('keydown', (event) => {
        if (!event.altKey) return;
        const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        if (!offset) return;
        event.preventDefault();
        if (order[index + offset] !== undefined) edit(current.movePreset(id, index + offset));
      });
      const sourceLabel = doc.createElement('span');
      sourceLabel.textContent = sourceName(id);
      const actions = doc.createElement('details');
      const label = doc.createElement('summary');
      label.textContent = 'Edit';
      label.setAttribute('aria-label', 'Edit ' + name);
      label.dataset.railFocus = 'edit-preset';
      const rename = doc.createElement('input');
      rename.value = name;
      rename.draggable = true;
      rename.addEventListener('dragstart', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      rename.setAttribute('aria-label', 'Preset name');
      rename.addEventListener('change', () => edit(current.renamePreset(id, rename.value)));
      const duplicate = button('Duplicate', () => {
        const result = current.duplicatePreset(id);
        edit(result, result.ok ? result.presetId : undefined);
      });
      const remove = button('Delete', () => edit(current.deletePreset(id), id === active ? (order[index + 1] ?? order[index - 1]) : active));
      remove.disabled = order.length === 1;
      const earlier = button('Move left', () => edit(current.movePreset(id, index - 1)));
      earlier.disabled = index === 0;
      const later = button('Move right', () => edit(current.movePreset(id, index + 1)));
      later.disabled = index === order.length - 1;
      actions.append(label, rename, duplicate, earlier, later, remove);
      tile.append(select, sourceLabel, actions);
      track.appendChild(tile);

      const pair = edges.find((edge) => edge.from === id);
      if (!pair) continue;
      const edge = bank.edges.find((edge) => edge.from === id && edge.to === pair.to);
      const details = doc.createElement('details');
      details.className = 'shader-preset-edge';
      details.dataset.from = id;
      details.dataset.to = pair.to;
      const summary = doc.createElement('summary');
      summary.dataset.railFocus = 'edge';
      const toSource = sourceName(pair.to);
      const segue = edge && presetSegue(document.descriptor, edge);
      const nameAndTime = !edge || !segue ? 'Add edge' : segue === 'SNAP' ? 'Snap'
        : titleCase(segue.toLowerCase()) + ' ' + secondsLabel(edge.duration);
      summary.textContent = nameAndTime
        + (segue === 'LERP' && sourceLabel.textContent && toSource && sourceLabel.textContent !== toSource
          ? ' · morph ' + sourceLabel.textContent + ' → ' + toSource : ' →');
      details.open = openEdge === id;
      details.addEventListener('toggle', () => {
        if (details.open) openEdge = id;
        else if (openEdge === id) openEdge = null;
      });
      details.appendChild(summary);
      if (edge && segue) {
        const refusal = issues.find((issue) => issue.from === edge.from && issue.to === edge.to);
        if (refusal) summary.title = refusal.message;
        /** @param {Partial<Edge>} settings */
        const save = (settings) => edit(current.setPresetEdge(edge.from, edge.to, settings));
        const settings = doc.createElement('div');
        settings.className = 'shader-preset-edge-settings';
        settings.append(button('Preview edge', () => transport.selectEdge(edge)),
          labelled('Segue', selector('Segue', segue, ['LERP', 'FADE', 'COLLAPSE', 'SNAP'], (segue) => save({segue}))));
        if (segue !== 'SNAP')
          settings.append(labelled('Duration frames', frameCount(edge.duration, 'Transition duration frames',
            (duration) => save({duration}))));
        if (segue === 'LERP') {
          const easing = selector('Easing', edge.easing, ['EASE_IN_OUT_SIN', 'LINEAR'], (easing) => save({easing}));
          const more = doc.createElement('details');
          const moreLabel = doc.createElement('summary');
          moreLabel.textContent = 'More';
          moreLabel.dataset.railFocus = 'more-edge-settings';
          more.append(moreLabel, labelled('Path', selector('Path policy', edge.path_policy,
            document.descriptor.path_policies.map((/** @type {*} */ policy) => policy.id), (path_policy) => save({path_policy}))));
          settings.append(labelled('Easing', easing), more);
        }
        details.appendChild(settings);
      } else {
        details.appendChild(button('Add edge', () => edit(current.setPresetEdge(id, pair.to, {}))));
      }
      track.appendChild(details);
    }
    track.appendChild(button('+', () => {
      const result = current.duplicatePreset(active);
      edit(result, result.ok ? result.presetId : undefined);
    }, 'Add preset'));

    const report = doc.createElement('details');
    const summary = doc.createElement('summary');
    summary.dataset.railFocus = 'promotion-report';
    const extras = bank.edges.filter((edge) => !edges.some((pair) => pair.from === edge.from && pair.to === edge.to));
    summary.textContent = issues.length || extras.length ? 'Promotion issues' : 'Promotable';
    report.appendChild(summary);
    for (const issue of issues) {
      report.appendChild(button(issue.message, () => jump(issue)));
    }
    for (const edge of extras) {
      const control = button('Off-rail edge ' + edge.from + ' → ' + edge.to, () => transport.selectEdge(edge));
      control.dataset.offrail = 'true';
      control.dataset.from = edge.from;
      control.dataset.to = edge.to;
      report.appendChild(control);
    }
    // Keep the range input mounted during a drag, including interpreter handoff.
    if (toolbar.parentElement === mount) {
      for (const section of Array.from(mount.children).slice(1)) section.remove();
      mount.append(timing, track, report);
    } else {
      mount.replaceChildren(toolbar, timing, track, report);
    }
    sync();
    if (focused && (!mount.contains(focused) || /** @type {{disabled?: boolean}} */ (focused).disabled)) {
      restoreFocus(focused, dwellInput);
    }
  }

  return {render, sync};
}
