/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * Copy text using the async Clipboard API or a textarea fallback.
 * @param {string|Promise<string>} text - Text to copy, optionally pending validation.
 * @returns {Promise<boolean>} Whether the copy succeeded; rejects with a pending text rejection.
 */
export async function copyToClipboard(text) {
  if (typeof text !== 'string' && navigator.clipboard?.write
      && typeof ClipboardItem === 'function') {
    const blob = text.then(value => new Blob([value], { type: 'text/plain' }));
    void blob.catch(() => {});
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      return true;
    } catch {
      text = await text;
    }
  } else if (typeof text !== 'string') {
    text = await text;
  }

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // permission denied or no secure context; fall through to the textarea path
  }

  // execCommand('copy') needs the textarea focused; focus is handed back after.
  // Mounted beside the focused control, it keeps focus inside that control's widget.
  const previouslyFocused = /** @type {?HTMLElement} */ (document.activeElement);
  const mount = (previouslyFocused !== document.body && previouslyFocused?.parentElement)
    || document.body;

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  mount.appendChild(textarea);
  textarea.focus();
  textarea.select();

  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    // execCommand is unavailable or refused; copied stays false
  }
  textarea.remove();
  if (typeof previouslyFocused?.focus === 'function') previouslyFocused.focus();
  return copied;
}
