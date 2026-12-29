/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * Clipboard helpers for the tool pages.
 */

import { copyToClipboard } from './copy_text.js';

export { copyToClipboard };

/**
 * An element carrying the in-flight revert of a flashed label, so a re-entry
 * restores the label the element had before the first flash.
 * @typedef {HTMLElement & {copyAttempt?: symbol, copyFeedback?: {timer: number, original: string?}}} FeedbackElement
 */

/**
 * Copy `text`, then briefly swap an element's label to a "copied" message
 * (optionally toggling CSS classes) and restore it after `revertMs`.
 *
 * @param {string|Promise<string>} text - Text to copy, optionally pending validation.
 * @param {Object} [opts] - Feedback options.
 * @param {FeedbackElement|null|undefined} [opts.element] - Element whose label flips on copy.
 * @param {string} [opts.copiedText='Copied!'] - Label shown on success.
 * @param {string} [opts.failedText='Copy failed'] - Label shown on failure.
 * @param {string} [opts.revertText] - Label to restore (default: current text).
 * @param {number} [opts.revertMs=1500] - How long the flashed label stays.
 * @param {string[]} [opts.copiedClasses=[]] - Classes added on success, removed on revert.
 * @param {string[]} [opts.failedClasses=[]] - Classes added on failure, removed on revert.
 * @param {string[]} [opts.idleClasses=[]] - Classes removed while flashed, restored on revert.
 * @returns {Promise<boolean>} Whether the copy succeeded; rejects with a pending text rejection.
 */
export async function copyWithFeedback(text, opts = {}) {
  const { element } = opts;
  const attempt = Symbol();
  if (element) element.copyAttempt = attempt;
  const success = await copyToClipboard(text);
  if (element?.copyAttempt === attempt) showCopyFeedback(success, opts);
  return success;
}

/**
 * Flash a clipboard outcome, including failures before clipboard access.
 * @param {boolean} success - Whether the export succeeded.
 * @param {Parameters<typeof copyWithFeedback>[1]} [opts] - Feedback options.
 * @returns {void}
 */
export function showCopyFeedback(success, opts = {}) {
  const {
    element,
    copiedText = 'Copied!',
    failedText = 'Copy failed',
    revertText,
    revertMs = 1500,
    copiedClasses = [],
    failedClasses = [],
    idleClasses = [],
  } = opts;

  if (element) {
    delete element.copyAttempt;
    const pending = element.copyFeedback;
    if (pending) clearTimeout(pending.timer);
    const original = pending ? pending.original
      : (revertText !== undefined ? revertText : element.textContent);
    const flashClasses = success ? copiedClasses : failedClasses;
    element.textContent = success ? copiedText : failedText;
    // Clear both outcome class sets so a re-entry drops the prior outcome's.
    if (copiedClasses.length) element.classList.remove(...copiedClasses);
    if (failedClasses.length) element.classList.remove(...failedClasses);
    if (flashClasses.length) element.classList.add(...flashClasses);
    if (idleClasses.length) element.classList.remove(...idleClasses);
    const timer = setTimeout(() => {
      element.textContent = original;
      if (flashClasses.length) element.classList.remove(...flashClasses);
      if (idleClasses.length) element.classList.add(...idleClasses);
      delete element.copyFeedback;
    }, revertMs);
    element.copyFeedback = { timer, original };
  }
}

/**
 * Default copied/failed/idle color classes for the tool pages' copy prompts.
 * Spread into a copyWithFeedback opts object: `copyWithFeedback(text, { element, revertText: '', ...COPY_FEEDBACK })`.
 */
export const COPY_FEEDBACK = {
  copiedClasses: ['text-green-400'],
  failedClasses: ['text-amber-400'],
  idleClasses: ['text-gray-300'],
};

/**
 * Copies the export and flashes feedback on button or block clicks.
 * Selecting text inside the block suppresses its click-to-copy action.
 *
 * @param {Object} opts
 * @param {HTMLElement|null} opts.source - Element whose textContent is copied; null wires nothing.
 * @param {HTMLElement|null} [opts.button] - Button that triggers the copy.
 * @param {FeedbackElement|null} [opts.prompt] - Element whose label flashes on copy.
 * @param {HTMLElement|null} [opts.block] - Element (e.g. the <pre>) that also copies on click.
 * @returns {() => void} Removes the copy listeners.
 */
export function wireCopyBlock({ source, button, prompt, block }) {
  if (!source) return () => {};
  const handleCopy = () => {
    copyWithFeedback(source.textContent ?? '',
      { element: prompt, revertText: '', ...COPY_FEEDBACK });
  };
  const handleBlockClick = () => {
    const selection = globalThis.document?.getSelection?.();
    if (selection && !selection.isCollapsed && block?.contains(selection.anchorNode)) return;
    handleCopy();
  };
  button?.addEventListener('click', handleCopy);
  block?.addEventListener('click', handleBlockClick);
  return () => {
    button?.removeEventListener('click', handleCopy);
    block?.removeEventListener('click', handleBlockClick);
  };
}
