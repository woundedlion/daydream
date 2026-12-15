/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {presetSegue} from '../../../generated/shader/shader_workbench.mjs';
import {titleCase} from '../../shared/labels.js';
import {FPS} from '../../renderer/frame_constants.js';
import {neighbouringPresets, DEFAULT_PRESET_DWELL} from './chain_preset_bank.js';
import {presetDrag} from './chain_preset_drag.js';
import {createPointerDeferral} from './chain_pointer.js';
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
  let prior = '';
  let seconds = true;
  /** @type {ReturnType<typeof presetDrag>|undefined} */
  let drag;
  /** @type {HTMLElement|undefined} */
  let lastTrack;
  let lastActive = '';
  /** @type {HTMLDetailsElement|null} */
  let opened = null;
  const win = doc.defaultView;

  function positionMenu() {
    if (!win || !opened) return;
    const anchor = opened.querySelector('summary')?.getBoundingClientRect();
    const panel = /** @type {HTMLElement|null} */ (opened.querySelector('.preset-popover'));
    if (!anchor || !panel) return;
    const left = Math.min(win.innerWidth - panel.offsetWidth - 8, anchor.right - panel.offsetWidth);
    const above = anchor.top - panel.offsetHeight - 6;
    const below = Math.min(win.innerHeight - panel.offsetHeight - 6, anchor.bottom + 6);
    panel.style.left = Math.max(8, left) + 'px';
    panel.style.top = Math.max(6, above >= 6 ? above : below) + 'px';
  }

  /** @param {Event} event */
  function outside(event) {
    if (!opened?.contains(/** @type {Node} */ (event.target))) closeMenu();
  }

  function closeMenu() {
    if (!opened) return;
    opened.open = false;
    opened = null;
    doc.removeEventListener('pointerdown', outside, true);
    doc.removeEventListener('focusin', outside, true);
    win?.removeEventListener('resize', positionMenu);
    win?.removeEventListener('scroll', positionMenu, true);
  }

  /** @param {HTMLDetailsElement} details @param {string} title @param {string} key */
  function menu(details, title, key) {
    const label = doc.createElement('summary');
    label.textContent = key === 'edge' ? '⋮' : '•••';
    label.title = title;
    label.setAttribute('aria-label', title);
    label.dataset.railFocus = key;
    const panel = doc.createElement('div');
    panel.className = 'preset-popover';
    details.append(label, panel);
    details.addEventListener('toggle', () => {
      if (!details.isConnected || !details.open) {
        if (opened === details) closeMenu();
        return;
      }
      closeMenu();
      opened = details;
      positionMenu();
      doc.addEventListener('pointerdown', outside, true);
      doc.addEventListener('focusin', outside, true);
      win?.addEventListener('resize', positionMenu);
      win?.addEventListener('scroll', positionMenu, true);
    });
    details.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      details.open = false;
      label.focus();
    });
    return panel;
  }

  /** @param {string} text @param {() => void} action @param {string} [label] */
  function button(text, action, label = text) {
    const control = doc.createElement('button');
    control.type = 'button';
    control.textContent = text;
    control.setAttribute('aria-label', label);
    control.addEventListener('click', action);
    return control;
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
    input.min = input.step = String(1 / scale);
    input.value = String(frames / scale);
    input.dataset.railFocus = kind;
    input.setAttribute('aria-label', (hold ? 'Dwell' : 'Transition duration') + ' for ' + name
      + (seconds ? ' in seconds' : ' in frames'));
    input.title = name + ' · ' + frames + ' frames · ' + frames / FPS + ' s';
    const fit = () => { input.style.width = 'calc(' + Math.max(2, input.value.length) + 'ch + 22px)'; };
    fit();
    input.addEventListener('input', fit);
    input.addEventListener('focus', () => input.select());
    input.addEventListener('change', () => {
      const next = Math.round(input.valueAsNumber * scale);
      const valid = Number.isSafeInteger(next) && next > 0 && (seconds || Number.isInteger(input.valueAsNumber));
      input.value = String((valid ? next : frames) / scale);
      fit();
      if (valid && next !== frames) change(next);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        input.value = String(frames / scale);
        fit();
        input.blur();
      } else if (event.key === 'Enter') {
        input.blur();
      } else if (event.key === 'Tab' && input.value !== String(frames / scale)
          && !event.altKey && !event.ctrlKey && !event.metaKey) {
        const fields = Array.from(mount.querySelectorAll('input[type="number"]'));
        const next = fields.indexOf(input) + (event.shiftKey ? -1 : 1);
        if (!fields[next]) return;
        event.preventDefault();
        input.blur();
        /** @type {HTMLInputElement|undefined} */ (mount.querySelectorAll('input[type="number"]')[next])?.focus();
      }
    });
    label.append(input, unit);
    return label;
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
  previous.className = 'preset-icon preset-previous';
  nextButton.className = 'preset-icon preset-next';
  showButton.className = 'preset-icon preset-show';
  stopButton.className = 'preset-icon preset-stop';
  for (const control of [previous, nextButton, showButton, stopButton]) control.title = control.textContent;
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

  const pointer = createPointerDeferral(doc);
  mount.addEventListener('pointerdown', pointer.pointerDown, true);

  function render() {
    pointer.run(renderRail);
  }

  function renderRail() {
    const current = store();
    const active = preset();
    const focused = mount.contains(doc.activeElement) ? doc.activeElement : null;
    closeMenu();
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

    prior = order[(order.indexOf(active) + order.length - 1) % order.length];
    previous.disabled = order.length < 2;

    const header = doc.createElement('div');
    header.className = 'preset-actions';
    const add = button('+ Preset', () => {
      const result = current.duplicatePreset(active);
      edit(result, result.ok ? result.presetId : undefined);
    }, 'Add preset');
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
    const names = new Map(bank.presets.map((record) =>
      [record.preset_id, presetDisplayName(record.preset_id, record.display_name)]));
    const track = doc.createElement('div');
    track.className = 'shader-preset-track';
    track.setAttribute('role', 'group');
    track.setAttribute('aria-label', 'Preset order');

    drag = presetDrag(doc, track, (id, index) => edit(current.movePreset(id, index)));
    for (const [index, id] of order.entries()) {
      const name = names.get(id) ?? id;
      const tile = doc.createElement('div');
      tile.className = 'shader-preset-tile';
      tile.dataset.preset = id;
      const select = button(name, () => choose(id));
      select.title = [name, sourceName(id), 'Drag to reorder · Alt + ← / →'].filter(Boolean).join(' · ');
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
      const actions = doc.createElement('details');
      const panel = menu(actions, 'Edit ' + name, 'edit-preset');
      const rename = doc.createElement('input');
      rename.value = name;
      rename.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') rename.value = name;
        if (event.key === 'Enter') rename.blur();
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
      panel.append(labelled('Preset name', rename), duplicate, earlier, later, remove);
      tile.append(select, actions, hold);
      drag.attach(select, id, index);
      track.appendChild(tile);

      const pair = edges.find((edge) => edge.from === id);
      if (!pair) continue;
      const edge = bank.edges.find((edge) => edge.from === id && edge.to === pair.to);
      const segue = edge && presetSegue(document.descriptor, edge);
      const group = doc.createElement('div');
      group.className = 'shader-preset-edge';
      group.dataset.from = id;
      group.dataset.to = pair.to;
      const route = name + ' → ' + (names.get(pair.to) ?? pair.to);
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', 'Transition ' + route);
      tile.appendChild(group);
      if (!edge || !segue) {
        missing = true;
        group.appendChild(button('Add edge', () => edit(current.setPresetEdge(id, pair.to, {}))));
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
      const type = selector('Segue', segue, ['LERP', 'FADE', 'COLLAPSE', 'SNAP'], (segue) => save({segue}));
      type.dataset.railFocus = 'segue';
      group.appendChild(type);
      if (segue === 'SNAP') {
        const instant = doc.createElement('span');
        instant.textContent = 'Instant';
        group.appendChild(instant);
      } else {
        frames += edge.duration;
        group.appendChild(timing(edge.duration, route, 'duration', (duration) => save({duration})));
      }
      const details = doc.createElement('details');
      const settings = menu(details, 'Transition settings for ' + route, 'edge');
      const heading = doc.createElement('span');
      heading.textContent = route + morph;
      settings.appendChild(heading);
      if (segue === 'LERP') {
        const easing = selector('Easing', edge.easing, ['EASE_IN_OUT_SIN', 'LINEAR'], (easing) => save({easing}));
        const path = selector('Path policy', edge.path_policy,
          document.descriptor.path_policies.map((/** @type {*} */ policy) => policy.id),
          (path_policy) => save({path_policy}));
        settings.append(labelled('Easing', easing), labelled('Path', path));
      }
      settings.appendChild(button('Preview edge', () => transport.selectEdge(edge)));
      group.appendChild(details);
    }
    total.textContent = missing ? '' : (seconds ? frames / FPS + ' s' : frames + ' fr') + ' loop';

    const report = doc.createElement('details');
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
      const control = button('Off-rail edge ' + edge.from + ' → ' + edge.to, () => transport.selectEdge(edge));
      control.dataset.offrail = 'true';
      control.dataset.from = edge.from;
      control.dataset.to = edge.to;
      report.appendChild(control);
    }
    const scrollTop = lastTrack?.scrollTop ?? 0;
    // Keep the range input mounted during a drag, including interpreter handoff.
    if (toolbar.parentElement === mount) {
      for (const section of Array.from(mount.children).slice(1)) section.remove();
      mount.append(header, track, report);
    } else {
      mount.replaceChildren(toolbar, header, track, report);
    }
    track.scrollTop = scrollTop;
    lastTrack = track;
    const dwellInput = /** @type {HTMLInputElement} */ (track.querySelector('#shader-preset-dwell'));
    if (active !== lastActive && lastActive && (!focused || toolbar.contains(focused))) {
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

  return {render, sync};
}
