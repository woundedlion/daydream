/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/**
 * Dependency-free fatal-error banners and failure reporting for the simulator
 * and tool pages. bootstrapTool() is the tool-page entry.
 */

/**
 * @param {unknown} error - Caught value.
 * @returns {string} The message or the string form of the thrown value.
 */
export function errorText(error) {
  if (error && typeof error === 'object' && 'message' in error && error.message) return String(error.message);
  return String(error);
}

/**
 * @param {unknown} error - Thrown value.
 * @returns {string} `Name: message` for a thrown error, else its string form.
 * @details Duck-typed rather than `instanceof Error`, so an error crossing a
 *   realm boundary — a worker, an iframe — still renders as one.
 */
export function errorDetail(error) {
  if (error && typeof error === 'object' && 'message' in error &&
      typeof error.message === 'string') {
    const name = 'name' in error && typeof error.name === 'string' ? error.name : '';
    return name ? `${name}: ${error.message}` : error.message;
  }
  return String(error);
}

/**
 * Build the banner shell — a message slot and a dismiss button — and attach it
 * to the page. Dismissing removes the element; the next failure builds a fresh
 * one.
 * @returns {HTMLElement} The banner element, attached when the page has a parent.
 */
function buildBanner() {
  const el = document.createElement('div');
  el.id = 'fatal-error-overlay';
  el.setAttribute('role', 'alert');
  Object.assign(el.style, {
    position: 'fixed', top: '0', left: '0', right: '0', zIndex: '9999',
    display: 'flex', alignItems: 'center', gap: '12px',
    padding: '12px 16px', background: '#7f1d1d', color: '#fff',
    font: '14px/1.4 system-ui, sans-serif', textAlign: 'center',
    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.4)',
  });

  const message = document.createElement('span');
  message.className = 'fatal-error-message';
  message.style.flex = '1';
  el.appendChild(message);

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'fatal-error-dismiss';
  dismiss.textContent = '✕';
  dismiss.setAttribute('aria-label', 'Dismiss');
  Object.assign(dismiss.style, {
    flex: '0 0 auto', padding: '0 4px', border: '0', background: 'transparent',
    color: 'inherit', font: 'inherit', fontSize: '16px', lineHeight: '1',
    minWidth: '24px', minHeight: '24px',
    cursor: 'pointer',
  });
  dismiss.addEventListener('click', () => el.remove());
  el.appendChild(dismiss);

  const parent = document.body || document.documentElement;
  if (parent) parent.appendChild(el);
  return el;
}

/** @param {string} message @returns {string} */
const bannerText = (message) => `⚠ ${message}`;

/**
 * Remove only the banner carrying the recovered failure.
 * @param {string} message - The message owned by the recovered operation.
 * @returns {void}
 */
export function clearFatalError(message) {
  const el = document.getElementById('fatal-error-overlay');
  if (el?.querySelector('.fatal-error-message')?.textContent === bannerText(message)) el.remove();
}

/**
 * Render a visible error banner across the top of the page. Idempotent —
 * repeated calls update the single banner. Dismissible.
 *
 * @param {string} message - Human-readable failure description.
 * @returns {void}
 */
export function showFatalError(message) {
  const el = document.getElementById('fatal-error-overlay') || buildBanner();
  const slot = /** @type {HTMLElement} */ (el.querySelector('.fatal-error-message'));
  slot.textContent = bannerText(message);
}

/**
 * Route every uncaught error and unhandled rejection on the page to the console
 * plus the fatal banner. preventDefault() on a rejection suppresses the
 * browser's duplicate console report.
 *
 * @param {string} label - Page name used in the messages, e.g. 'Lissajous tool'.
 * @param {EventTarget} [target=window] - Where to listen for the failures.
 * @returns {Array<[string, EventListener]>} The registered listeners as
 *   [type, handler] pairs, for a page that tears itself down on discard.
 */
export function reportPageFailures(label, target = window) {
  /**
   * @param {string} kind - Failure category named in the message.
   * @param {any} detail - The thrown value, or a message string.
   * @returns {void}
   */
  const surface = (kind, detail) => {
    console.error(`${label} ${kind}:`, detail);
    const reason = errorDetail(detail ?? 'unknown error');
    showFatalError(`The ${label} hit an error — ${reason} — see the browser console for details.`);
  };
  /**
   * @param {Event} event - The uncaught-error event.
   * @returns {void}
   */
  const onError = (event) => {
    const e = /** @type {ErrorEvent} */ (event);
    // A failed subresource fires an error event that does not bubble, so only a
    // script error reaches this listener with the target still the window.
    if (e.target && e.target !== target) return;
    surface('error', e.error ?? e.message);
  };
  /**
   * @param {Event} event - The unhandled-rejection event.
   * @returns {void}
   */
  const onRejection = (event) => {
    const e = /** @type {PromiseRejectionEvent} */ (event);
    e.preventDefault?.();
    surface('unhandled rejection', e.reason);
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return [['error', onError], ['unhandledrejection', onRejection]];
}

/**
 * Run a tool page's initializer on window load and route any failure to the
 * console plus a fatal banner. Accepts a synchronous or an async init: a thrown
 * error and a rejected promise take the same path. Also installs
 * reportPageFailures, so failures after init reach the same banner.
 *
 * @param {Function} init - The page's initializer; may return a promise.
 * @param {string} label - Page name used in both messages, e.g. 'Lissajous tool'.
 * @param {EventTarget} [target=window] - Where to listen for load and failures.
 * @returns {void}
 */
export function bootstrapTool(init, label, target = window) {
  const failures = reportPageFailures(label, target);
  const onLoad = () => {
    /**
     * @param {any} e - The thrown value or rejection reason.
     * @returns {void}
     */
    const fail = (e) => {
      console.error(`${label} failed to initialize:`, e);
      const reason = errorDetail(e ?? 'unknown error');
      showFatalError(`The ${label} failed to initialize — ${reason} — see the browser console for details.`);
    };
    try {
      const started = init();
      if (started && typeof started.catch === 'function') started.catch(fail);
    } catch (e) {
      fail(e);
    }
  };
  const onPageHide = (/** @type {Event} */ event) => {
    if ((/** @type {PageTransitionEvent} */ (event)).persisted) return;
    target.removeEventListener('load', onLoad);
    target.removeEventListener('pagehide', onPageHide);
    for (const [type, listener] of failures) target.removeEventListener(type, listener);
  };
  target.addEventListener('load', onLoad);
  target.addEventListener('pagehide', onPageHide);
}
