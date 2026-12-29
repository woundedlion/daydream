/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {paramControlKind, selectorControlValue, acceptedParamValue, engineParamValue,
  enumChoices, replayParameterWrites} from '../effects/param_sync.js';
import {shaderControls, controlVisible, controlChoices} from '../effects/shader_controls.js';
import {stageGrouping} from '../effects/shader_stages.js';
import {knotworkFaceLabel, knotworkMotif, modulationValueLimits} from '../shared/shader_parameter_rules.js';
import {addParamControl, nameStageControl, paramWarningTexts, presentReadonlyParam,
  updateParamRange} from './effect_param_controls.js';

/** @typedef {import('./effect_gui.js').EffectRecord} EffectRecord */
/** @typedef {import('./effect_gui.js').PauseToggle} PauseToggle */
/** @typedef {import('./effect_param_controls.js').ParameterDefinition} ParameterDefinition */
/** @typedef {import('./effect_param_controls.js').GuiController} GuiController */

/**
 * @param {object} deps - Parameter editing and persistence callbacks.
 * @param {() => {external: true}|null} deps.paramFilter - External parameter ownership.
 * @param {() => boolean} deps.usesChainSnapshot - Snapshot persistence availability.
 * @param {() => number|undefined} deps.paramGeneration - Current schema generation.
 * @param {() => ParameterDefinition[]} deps.getParameterDefinitions - Current engine parameters.
 * @param {() => Node|null} deps.focusedElement - Current keyboard focus.
 * @param {(fx: EffectRecord, edited: string) => void} deps.onSchemaChange - Persist values replaced by a schema edit.
 * @param {() => import('../shared/shader_parameter_rules.js').OperatorCatalog|null} deps.getShaderCatalog - Shader field gates.
 * @param {(message: string) => void} deps.logWarn - Parameter grouping warning sink.
 * @param {(name: string, value: number, gesture?: object) => boolean} deps.setEngineParam - Main-engine parameter writer.
 * @param {(name: string, value: number) => void} deps.setWorkerParam - Worker parameter writer.
 * @param {(pause: PauseToggle) => void} deps.adoptEnginePause - Pause state reconciliation.
 */
export function createParamControllers({paramFilter, usesChainSnapshot, logWarn, paramGeneration, onSchemaChange,
  setEngineParam, setWorkerParam, adoptEnginePause, getShaderCatalog, getParameterDefinitions, focusedElement}) {
  let unstagedWarned = '';
  /**
   * Build one controller per engine parameter, recording the value-stream order.
   * @param {EffectRecord} fx - The effect record being built.
   * @param {Array<ParameterDefinition>} params - The engine's parameter definitions.
   * @param {PauseToggle} pause - The effect's pause toggle.
   * @param {Set<string>|null} [previousParamNames=null] - Names present before a schema rebuild.
   * @returns {void}
   */
  function addParamControllers(fx, params, pause, previousParamNames = null) {
    /** @type {Record<string, number|boolean>} */
    const state = {};
    /** @type {{name: string, value: number, apply: () => boolean, persist: () => void}[]} */
    const hydrationWrites = [];
    const external = paramFilter() !== null;
    // Fixed for the schema this build is committed to.
    const persistParamKeys = !usesChainSnapshot();
    fx.paramNames = params.map(p => p.name);
    fx.writableParamNames = external ? [] : params.filter(p => !p.readonly).map(p => p.name);
    fx.controllerByName = new Map();
    fx.hasParams = !external && params.length > 0;
    fx.hasEnumControls = false;
    fx.hasAnimatedEnums = false;
    fx.paramWarnings = paramWarningTexts(params);
    fx.paramsExternal = external;
    const grouping = external ? null : stageGrouping(params);
    const stageAssignments = grouping?.assignments ?? null;
    const unstagedParams = stageAssignments
      ? params.filter((parameter) => !stageAssignments.has(parameter.name))
        .map((parameter) => parameter.name)
      : [];
    const unstaged = unstagedParams.join(', ');
    if (unstaged !== '' && unstaged !== unstagedWarned) {
      logWarn(`Effect GUI: no pipeline stage claims ${unstaged}`);
    }
    unstagedWarned = unstaged;
    const stageFolders = new Map();
    fx.stageFolders = stageFolders;
    if (external) return;
    const rows = grouping?.titles.has('Colorize') ? shaderControls(params, getShaderCatalog()) : null;
    const folders = rows ? new Map(rows.map(row => [row.folder, row.title])) : grouping?.titles;
    for (const [key, title] of folders ?? []) {
      if (key) stageFolders.set(key, fx.gui.addDisplayFolder(title));
    }
    const ordered = rows ?? params.map(p => ({p, folder: p.group?.name, integer: false, label: undefined}));
    ordered.forEach(({p, folder, integer, label}) => {
      state[p.name] = paramControlKind(p) === 'enum'
        ? selectorControlValue(p)
        : p.value;

      const controlGui = folder ? stageFolders.get(folder) : fx.gui;
      const controller = addParamControl(controlGui, state, integer ? {...p, step: 1} : p, {
        hydrate: !previousParamNames?.has(p.name),
        persist: persistParamKeys,
      });
      if (folder) nameStageControl(controller, folder, p.name, label, folders?.get(folder));
      fx.controllerByName.set(p.name, controller);
      if (controller.isEnum) {
        fx.hasEnumControls = true;
        if (p.animated) fx.hasAnimatedEnums = true;
      }

      if (p.readonly) {
        presentReadonlyParam(controller);
        return;
      }
      if (controller.isContinuous) {
        fx.edits.trackDrag(/** @type {GuiController & {dragging: boolean}} */ (controller));
      }
      fx.edits.trackKeyboard(controller);

      const kind = paramControlKind(p);
      const acceptedValue = (/** @type {ParameterDefinition} */ parameter) => {
        const value = acceptedParamValue(parameter);
        return kind === 'boolean' ? engineParamValue(value) > 0.5 : value;
      };
      let acceptedControlValue = acceptedValue(p);
      const persistValue = () => {
        controller.acceptUrlValue?.(acceptedControlValue);
        const edited = { name: p.name, accepted: acceptedControlValue };
        fx.edits.persist(controller, edited);
      };
      const applyValue = (/** @type {number|boolean} */ v) => {
        const value = engineParamValue(v);
        const offered = !p.optionValues || p.optionValues.includes(value);
        const accepted = offered && setEngineParam(p.name, value, fx.edits.dragGesture(controller)) !== false;
        if (!offered) {
          controller.object[controller.property] = acceptedControlValue;
          controller.updateDisplay();
        } else if (accepted) {
          acceptedControlValue = v;
          setWorkerParam(p.name, value);
          fx.advisoriesDirty = true;
          if (controller.isEnum || controller.affectsVisibility) fx.refreshControls?.();
        } else {
          const current = getParameterDefinitions().find(parameter => parameter.name === p.name);
          if (current) acceptedControlValue = acceptedValue(current);
        }
        if (!fx.hydrating) adoptEnginePause(pause);
        fx.warningsDirty = true;
        return accepted;
      };
      controller.onChange((/** @type {number|boolean} */ v) => {
        if (fx.hydrating) {
          hydrationWrites.push({
            name: p.name,
            value: engineParamValue(v),
            apply: () => applyValue(v),
            persist: () => {
              persistValue();
              if (persistParamKeys) fx.gui.writeStoredValue(p.name, acceptedControlValue);
            },
          });
          return;
        }
        const generation = persistParamKeys ? paramGeneration() : undefined;
        const accepted = applyValue(v);
        if (accepted && persistParamKeys && generation !== paramGeneration()) {
          onSchemaChange(fx, p.name);
        } else {
          persistValue();
        }
      });
    });
    if (rows) hydrationWrites.sort((a, b) => fx.paramNames.indexOf(a.name) - fx.paramNames.indexOf(b.name));
    const hydrationByName = new Map(hydrationWrites.map(write => [write.name, write]));
    replayParameterWrites(hydrationWrites,
      (name) => hydrationByName.get(name)?.apply() ?? false, { APPLIED: true, INADMISSIBLE: false });
    for (const write of hydrationWrites) write.persist();
    if (rows) {
      fx.refreshControls = shaderRefresh(fx, rows, focusedElement);
      fx.refreshControls();
    }
  }
  return addParamControllers;
}

/**
 * @param {EffectRecord} fx - Mounted parameter controllers.
 * @param {ReturnType<typeof shaderControls>} rows - Shader panel layout.
 * @param {() => Node|null} focusedElement - Current keyboard focus.
 * @returns {() => void} Refreshes visibility without rebuilding or writing parameters.
 */
function shaderRefresh(fx, rows, focusedElement) {
  const values = new Map();
  const bindings = rows.map(row => {
    const controller = /** @type {GuiController} */ (fx.controllerByName.get(row.p.name));
    const resource = row.modulation || row.potential ? row.prefix + '.' : '';
    const key = resource + row.field;
    controller.affectsVisibility = row.affectsVisibility;
    return {row, controller, key, value: (/** @type {string} */ field) => values.get(resource + field)};
  });
  return () => {
    for (const {row: {p}, controller, key} of bindings) {
      const raw = controller.getValue();
      values.set(key, p.options ? p.options[p.optionValues?.indexOf(raw) ?? raw] : raw);
    }
    const visible = new Set();
    const focused = focusedElement();
    let hiddenFocus;
    for (const {row, controller, value} of bindings) {
      const {p, field, folder} = row;
      const show = !folder || controlVisible(row, value);
      const display = show ? '' : 'none';
      if (controller.domElement.style.display !== display) {
        if (!show && focused && controller.domElement.contains(focused)) hiddenFocus = folder;
        controller.domElement.style.display = display;
      }
      if (!show) continue;
      visible.add(folder);
      const label = row.knot && knotworkFaceLabel(field, value('solid'));
      if (label) nameStageControl(controller, folder, p.name, label, row.title);
      const choices = controlChoices(row, value);
      if (choices && p.options) {
        const selected = value(field);
        const effective = row.knot && field.endsWith('motif') ? knotworkMotif(selected, value('ports')) : selected;
        const ids = choices.map(option => {
          const index = p.options?.indexOf(option === effective ? selected : option) ?? -1;
          return p.optionValues?.[index] ?? index;
        });
        if (!controller.choiceIds || ids.length !== controller.choiceIds.length ||
            ids.some((id, index) => id !== controller.choiceIds[index])) {
          controller.choiceIds = ids;
          controller.options(enumChoices(choices, ids));
        }
      }
      if (row.modulation && value('modulation-source') !== undefined && controller.isContinuous) {
        const limits = modulationValueLimits(field, value);
        const min = Math.max(Number(p.min), limits?.min ?? -Infinity);
        const max = Math.min(Number(p.max), limits?.max ?? Infinity);
        updateParamRange(controller, min, max);
      }
    }
    for (const [key, folder] of fx.stageFolders) {
      const display = visible.has(key) ? '' : 'none';
      if (folder.domElement.style.display !== display) {
        if (display === 'none' && focused && folder.titleElement?.contains(focused)) hiddenFocus = key;
        folder.domElement.style.display = display;
      }
    }
    if (hiddenFocus !== undefined) {
      const folder = visible.has(hiddenFocus) ? fx.stageFolders.get(hiddenFocus) : null;
      (folder?.titleElement ?? fx.gui.titleElement)?.focus({preventScroll: true});
    }
  };
}
