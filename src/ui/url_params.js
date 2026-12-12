/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

import {
  getActiveURLSync, overlayUrlParam, URL_FLUSH_DEBOUNCE_MS, writeUrl,
} from '../app/state.js';

/** @typedef {((key: string, value: string|number|boolean|null|undefined) => void) & {cancel: () => void}} UrlWriter */

/**
 * The last query string parsed per window. Repeated reads clone the cached
 * entries without decoding the query string again.
 * @type {WeakMap<Window, {search: string, params: URLSearchParams}>}
 */
const parsedSearchCache = new WeakMap();

/** @typedef {{pending: Map<string, string|number|boolean|null|undefined>, forget: (key: string) => void}} PendingWriter */
/** @type {WeakMap<Window, Set<PendingWriter>>} */
const fallbackWriters = new WeakMap();

/** @param {Window} win */
const readQuery = (win) => {
  const search = win.location.search;
  let cached = parsedSearchCache.get(win);
  if (cached?.search !== search) {
    cached = { search, params: new URLSearchParams(search) };
    parsedSearchCache.set(win, cached);
  }
  return new URLSearchParams(cached.params);
};

/**
 * Reads the current URL query string into a parsed params object, then applies
 * what the URL writer has decided but not yet flushed: the keys a scheduled
 * reset will drop, and the buffered writes that will replace their query-string
 * values.
 * @param {Window} [win] - The window whose location is read.
 * @returns {URLSearchParams} The query parameters of the current location.
 */
export const getUrlParams = (win = window) => {
  const sync = getActiveURLSync();
  const params = sync?.pendingBase ? new URLSearchParams(sync.pendingBase) : readQuery(win);
  if (sync) {
    sync.applyPendingReset(params);
    sync.overlayPending(params);
  } else {
    for (const {pending} of fallbackWriters.get(win) ?? []) {
      for (const [key, value] of pending) overlayUrlParam(params, key, value);
    }
  }
  return params;
};

/**
 * Builds a debounced URL-param writer with its own pending-writes buffer and
 * timer, one per DeepLinkGUI subtree. Writes go through the app's URLSync when
 * present, else a fallback writer; they accumulate per key and merge in one
 * flush.
 * @param {Window|null} [win] - The window this writer reads and rewrites; the
 *   ambient one when omitted.
 * @returns {UrlWriter}
 *   A writer; `value` null/undefined deletes the key.
 */
const makeUrlParamWriter = (win = null) => {
  /** @type {number|undefined} */
  let urlTimer;
  /** @type {Window|null} */
  let scheduledWindow = null;
  /** @type {PendingWriter} */
  const buffer = {
    pending: new Map(),
    forget(key) {
      buffer.pending.delete(key);
      if (!buffer.pending.size) cancel();
    },
  };
  const cancel = () => {
    if (scheduledWindow) {
      scheduledWindow.clearTimeout(urlTimer);
      fallbackWriters.get(scheduledWindow)?.delete(buffer);
    }
    buffer.pending.clear();
    scheduledWindow = null;
    urlTimer = undefined;
  };
  const commit = () => {
    const target = scheduledWindow;
    if (!target) return;
    const sync = getActiveURLSync();
    if (sync) {
      const writes = [...buffer.pending];
      cancel();
      for (const [key, value] of writes) sync.setParam(key, value);
      return;
    }
    const params = readQuery(target);
    for (const [key, value] of buffer.pending) overlayUrlParam(params, key, value);
    cancel();
    writeUrl(params, target);
  };
  /** @type {UrlWriter} */
  const writer = (key, value) => {
    const sync = getActiveURLSync();
    if (sync) {
      commit();
      sync.setParam(key, value);
      return;
    }
    const target = win ?? window;
    let writers = fallbackWriters.get(target);
    if (!writers) {
      writers = new Set();
      fallbackWriters.set(target, writers);
    }
    for (const other of writers) if (other !== buffer) other.forget(key);
    writers.add(buffer);
    buffer.pending.set(key, value);
    target.clearTimeout(urlTimer);
    scheduledWindow = target;
    urlTimer = target.setTimeout(commit, URL_FLUSH_DEBOUNCE_MS);
  };
  writer.cancel = cancel;
  return writer;
};

export { makeUrlParamWriter };

/**
 * Removes deep-link URL params, preserving the given keys. Delegates to the
 * app's URLSync when present, else rewrites the query string directly.
 * @param {Array<string>} [excludedKeys=[]] - Param keys to preserve.
 * @param {Window} [win] - The window whose query string is rewritten.
 * @returns {void}
 */
export const resetGUI = (excludedKeys = [], win = window) => {
  const sync = getActiveURLSync();
  if (sync) {
    sync.reset(excludedKeys);
    return;
  }
  const params = getUrlParams(win);
  for (const key of Array.from(params.keys())) {
    if (!excludedKeys.includes(key)) {
      params.delete(key);
    }
  }
  for (const writer of fallbackWriters.get(win) ?? []) {
    for (const key of writer.pending.keys()) {
      if (!excludedKeys.includes(key)) writer.forget(key);
    }
  }
  writeUrl(params, win);
};
