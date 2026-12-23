/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {errorDetail} from '../../shared/banner.js';
import {PLANAR_SOURCE, simplifiedSourcePreservesSettings} from './chain_planar_source.js';

/** Creates the clipboard and file export actions for the current shader document.
 * @param {{state: import('./shader_document_state.js').PersistenceState,
 * win: *, download: (filename: string, source: string) => void,
 * flushDeepLink: () => Promise<*>, currentDocument: () => *, exportableDocument: () => *,
 * copyText: (source: string) => Promise<boolean>,
 * showStatus: (message: string) => void, showError: (message: string) => void}} dependencies */
export function createShaderDocumentPersistence({state, win, download, flushDeepLink,
  currentDocument, exportableDocument, copyText, showStatus, showError}) {
  let pending = false;
  let copies = 0;

  /** @param {string} suggestedName @param {string} source @returns {Promise<string|null>} */
  const writeCopy = async (suggestedName, source) => {
    if (typeof win.showSaveFilePicker !== 'function') {
      const entered = win.prompt('Save shader as:', suggestedName);
      if (entered === null) return null;
      const name = entered.trim();
      if (!name) throw new Error('Enter a filename for the shader document.');
      const filename = name.toLowerCase().endsWith('.json') ? name
        : `${name.replace(/\.shader$/i, '')}.shader.json`;
      download(filename, source);
      return filename;
    }

    /** @type {FileSystemFileHandle} */
    let file;
    try {
      file = await win.showSaveFilePicker({
        suggestedName,
        types: [{ description: 'Shader document', accept: { 'application/json': ['.json'] } }],
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      throw error;
    }
    const writable = await file.createWritable();
    try {
      await writable.write(source);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
    return file.name;
  };

  /** @param {boolean} saveCopy @returns {Promise<boolean>} */
  const persist = async (saveCopy) => {
    const active = state.active;
    if (!active || pending) return false;
    pending = true;
    try {
      void flushDeepLink();
      const document = currentDocument();
      const exported = exportableDocument();
      const chain = document.descriptor.chain;
      const coversAllStages = exported.descriptor.chain.length === chain.length
        && exported.descriptor.chain.every((/** @type {*} */ stage, /** @type {number} */ index) => {
          const original = chain[index];
          return stage.label === original.label && (stage.operator === original.operator
            || (original.operator === PLANAR_SOURCE
              && simplifiedSourcePreservesSettings(document, stage.label, stage.operator)));
        });
      const documentBaseline = JSON.stringify(document);
      if (saveCopy) exported.document_id = `${exported.document_id}-copy${copies + 1}`;
      const source = state.compiler.exportShaderDocumentJson(exported);
      let filename = null;
      if (saveCopy) {
        filename = await writeCopy(`${exported.document_id}.shader.json`, source);
        if (filename === null) return false;
        copies += 1;
      } else if (!await copyText(source)) {
        if (state.active === active) showError('The shader document could not be copied to the clipboard.');
        return false;
      }
      if (state.active === active) {
        if (coversAllStages) active.documentBaseline = documentBaseline;
        showStatus(filename === null ? 'Copied the shader document to the clipboard.' : `Saved ${filename}.`);
      }
      return true;
    } catch (error) {
      if (state.active === active) {
        const action = saveCopy ? 'saved' : 'exported';
        showError(`The shader document could not be ${action}: ${errorDetail(error)}`);
      }
      return false;
    } finally {
      pending = false;
    }
  };

  return { exportShader: () => persist(false), saveAs: () => persist(true) };
}
