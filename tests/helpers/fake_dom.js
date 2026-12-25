// Shared element, document and window doubles with install/restore helpers.
// Layout, CSS, hit-testing and browser input behavior are not modeled.
import { afterEach } from 'node:test';

// Nodes standing in for ones the page already carries. A parentless node is
// connected only if it is in here, so isConnected derives from the parent chain
// and a fresh element reads disconnected as in the DOM.
const rooted = new WeakSet();
const NON_BUBBLING = new Set(['focus', 'blur', 'mouseenter', 'mouseleave',
  'pointerenter', 'pointerleave', 'load', 'scroll']);

// The ownerDocument every fake element carries: enough of a document to build
// a node.
const ownerDocument = { createElement: (tag) => fakeElement(tag) };

/**
 * The installed document stand-in, when there is one. It carries the
 * activeElement the modules read focus from.
 * @returns {Object|null} The document, or null when none is installed.
 */
function activeDocument() {
  const doc = globalThis.document;
  return doc && typeof doc === 'object' ? doc : null;
}

/**
 * Hands focus to the body when a node leaving its parent holds it, as the DOM
 * does: removal blurs, and a re-insert does not give the focus back.
 * @param {any} node - Node leaving its parent.
 * @returns {void}
 */
function blurRemoved(node) {
  const doc = activeDocument();
  const focused = doc && doc.activeElement;
  if (!focused || !node || typeof node.contains !== 'function') return;
  if (node.contains(focused)) doc.activeElement = doc.body || null;
}

/**
 * Links appended element nodes back to their parent. Strings (text nodes) carry
 * no parent and are skipped.
 * @param {Array<any>} nodes - Nodes just inserted.
 * @param {Object|null} parent - New parent, or null on removal.
 * @returns {void}
 */
function reparent(nodes, parent) {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    node.parentNode = parent;
    if (parent) continue;
    // A removal takes the node out of the page, so a stand-in for one the page
    // carried stops reading as connected.
    rooted.delete(node);
    blurRemoved(node);
  }
}

/**
 * Unlinks nodes from the child list they currently sit in, so an insert moves a
 * node. Re-appending a node to its own parent moves it to the end.
 * @param {Array<any>} nodes - Nodes about to be inserted somewhere.
 * @returns {void}
 */
function detach(nodes) {
  for (const node of nodes) {
    const parent = node && typeof node === 'object' ? node.parentNode : null;
    if (!parent || !Array.isArray(parent.childNodes)) continue;
    const at = parent.childNodes.indexOf(node);
    if (at < 0) continue;
    parent.childNodes.splice(at, 1);
    blurRemoved(node);
  }
}

/**
 * Normalizes the third addEventListener/removeEventListener argument to the
 * capture flag the DOM keys listeners on: a bare boolean, an options bag's
 * `capture`, or false when omitted.
 * @param {boolean|Object|undefined} options - Legacy useCapture or options bag.
 * @returns {boolean} The capture flag.
 */
function captureFlag(options) {
  if (typeof options === 'boolean') return options;
  return Boolean(options && options.capture);
}

/**
 * @param {{type: string, handler: Function, options: any, capture: boolean}[]} listeners
 * @param {(type: string, capture: boolean) => void} [onMissing]
 * @returns {Object} Listener registration methods.
 */
function listenerRegistry(listeners, onMissing) {
  const indexOf = (type, handler, capture) => listeners.findIndex((listener) =>
    listener.type === type && listener.handler === handler && listener.capture === capture);
  return {
    addEventListener(type, handler, options) {
      const capture = captureFlag(options);
      if (indexOf(type, handler, capture) >= 0) return;
      listeners.push({ type, handler, options, capture });
    },
    removeEventListener(type, handler, options) {
      const capture = captureFlag(options);
      const at = indexOf(type, handler, capture);
      if (at < 0) {
        onMissing?.(type, capture);
        return;
      }
      listeners.splice(at, 1);
    },
  };
}

/**
 * Matches ID, class, attribute-presence, tag and compound tag selectors.
 * Other selector forms throw.
 * @param {Object} node - Candidate element.
 * @param {string} selector - '#id', '.class', '[attr]', a tag name, 'tag.class', or 'tag[attr]'.
 * @returns {boolean} True when the node matches.
 */
function matchesOne(node, selector) {
  const compound = /^([a-z][\w-]*)(\.[\w-]+|\[[\w-]+\])$/i.exec(selector);
  if (compound) return matchesOne(node, compound[1]) && matchesOne(node, compound[2]);
  if (!/^(?:[.#][\w-]+|\[[\w-]+\]|[a-z][\w-]*)$/i.test(selector)) {
    throw new Error(`unsupported selector: ${selector}`);
  }
  if (selector.startsWith('#')) return node.id === selector.slice(1);
  if (selector.startsWith('.')) return node.classList.contains(selector.slice(1));
  if (selector.startsWith('[')) return node.getAttribute(selector.slice(1, -1)) !== null;
  return node.tagName === selector.toUpperCase();
}

/**
 * Matches one node against a selector list.
 * @param {Object} node - Candidate element.
 * @param {string} selector - Comma-separated selectors.
 * @returns {boolean} True when the node matches any of them.
 */
function matches(node, selector) {
  return selector.split(',').some((one) => matchesOne(node, one.trim()));
}

/**
 * The attribute a dataset key reads and writes, under the DOM's camelCase to
 * `data-*` mapping.
 * @param {string} key - Dataset key.
 * @returns {string} Attribute name.
 */
function datasetAttribute(key) {
  return `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

/**
 * The dataset key a `data-*` attribute is exposed under.
 * @param {string} name - Attribute name, `data-` prefix included.
 * @returns {string} Dataset key.
 */
function datasetKey(name) {
  return name.slice('data-'.length).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

/**
 * DOMStringMap stand-in: a live view over the element's `data-*` attributes
 * that stringifies every write.
 * @param {Object} element - Element the map belongs to.
 * @returns {Object} The dataset view.
 */
function fakeDataset(element) {
  const attributeFor = (key) => (typeof key === 'string' ? datasetAttribute(key) : null);
  const present = (key) => {
    const name = attributeFor(key);
    return name !== null && name in element.attributes;
  };
  return new Proxy({}, {
    get: (_, key) => (present(key) ? element.attributes[attributeFor(key)] : undefined),
    set: (_, key, value) => {
      element.attributes[datasetAttribute(String(key))] = String(value);
      return true;
    },
    has: (_, key) => present(key),
    deleteProperty: (_, key) => {
      if (present(key)) delete element.attributes[attributeFor(key)];
      return true;
    },
    ownKeys: () => Object.keys(element.attributes)
      .filter((name) => name.startsWith('data-')).map(datasetKey),
    getOwnPropertyDescriptor: (_, key) => (present(key)
      ? {
        value: element.attributes[attributeFor(key)],
        writable: true,
        enumerable: true,
        configurable: true,
      }
      : undefined),
  });
}

// A CSS <length>/<percentage>, or a bare zero, which needs no unit.
const CSS_NUMBER = '-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const LENGTH = `(?:0|${CSS_NUMBER}(?:px|em|rem|%|vw|vh|ch))`;
const SIZE = `(?:${LENGTH}|(?:calc|min|max|clamp)\\(.+\\))`;
// One grid track: a size, a fraction, or a content keyword.
const TRACK = `(?:auto|min-content|max-content|${LENGTH}|${CSS_NUMBER}fr)`;
const TRACK_SIZE = `(?:${TRACK}|minmax\\(\\s*${TRACK}\\s*,\\s*${TRACK}\\s*\\))`;
const TRACKS = `(?:${TRACK_SIZE}(?:\\s+${TRACK_SIZE})*)`;
// A track list, `repeat()` included. The repetition count is a positive
// integer: repeat(0, …) is the shape a row that counted no children emits, and
// a browser drops the whole declaration rather than laying out one column.
const TRACK_LIST = new RegExp(
  `^(?:|none|${TRACKS}|repeat\\(\\s*[1-9]\\d*\\s*,\\s*${TRACKS}\\s*\\))$`);

// The value each of these properties accepts, the empty string (which clears a
// declaration) included. A property with no entry takes any value STYLE_REJECTED
// below does not catch.
const STYLE_VALUES = {
  display: /^(?:|none|block|inline|inline-block|flex|inline-flex|grid|inline-grid|contents)$/,
  gridAutoFlow: /^(?:|row|column|dense|row dense|column dense)$/,
  gridTemplateColumns: TRACK_LIST,
  gridTemplateRows: TRACK_LIST,
  left: new RegExp(`^(?:|auto|${SIZE})$`),
  top: new RegExp(`^(?:|auto|${SIZE})$`),
  right: new RegExp(`^(?:|auto|${SIZE})$`),
  bottom: new RegExp(`^(?:|auto|${SIZE})$`),
  width: new RegExp(`^(?:|auto|min-content|max-content|fit-content|${SIZE})$`),
  height: new RegExp(`^(?:|auto|min-content|max-content|fit-content|${SIZE})$`),
  zIndex: /^(?:|auto|-?\d+)$/,
  opacity: new RegExp(`^(?:|${CSS_NUMBER}%?)$`),
  position: /^(?:|static|relative|absolute|fixed|sticky)$/,
};

// Tokens no property takes: what a template literal leaves behind when the
// number or object it interpolated was missing.
const STYLE_REJECTED = /undefined|NaN|Infinity|\[object [A-Za-z]*\]/;
const FOCUSABLE_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);

/** @param {Object} node - Candidate summary. */
function isDetailsSummary(node) {
  return node.tagName === 'SUMMARY' && node.parentElement?.tagName === 'DETAILS'
    && node.parentElement.children.find((child) => child.tagName === 'SUMMARY') === node;
}

// Tags carrying a `disabled` IDL attribute, which reads false until written.
const DISABLEABLE_TAGS = new Set(
  ['BUTTON', 'FIELDSET', 'INPUT', 'OPTGROUP', 'OPTION', 'SELECT', 'TEXTAREA']);
// Disabled controls suppress activation, mouse buttons, keyboard, and value changes.
// Pointer, mouse-move, focus, and custom events still reach their listeners.
const DISABLED_DEAF_EVENTS = new Set([
  'auxclick', 'change', 'click', 'contextmenu', 'dblclick', 'input',
  'keydown', 'keypress', 'keyup',
  'mousedown', 'mouseup',
]);

/**
 * Whether a node sits this event out because it is a disabled form control.
 * Activation events (click, auxclick, dblclick) are not dispatched at all.
 * Other gated event types skip this node's listeners but still reach ancestors.
 * @param {Object} node - Node the event has reached.
 * @param {string} type - Event type.
 * @returns {boolean} True when the node's own listeners must not run.
 */
function deafToEvent(node, type) {
  return node.disabled === true && DISABLEABLE_TAGS.has(node.tagName)
    && DISABLED_DEAF_EVENTS.has(type);
}

/**
 * Whether every parenthesis in a declaration closes, as a parser needs before
 * it can read the value at all.
 * @param {string} text - The value written.
 * @returns {boolean} True when the value is balanced.
 */
function balancedParens(text) {
  let depth = 0;
  for (const character of text) {
    if (character === '(') depth += 1;
    else if (character === ')' && (depth -= 1) < 0) return false;
  }
  return depth === 0;
}

/**
 * CSSStyleDeclaration stand-in. Writes are stringified, and a value the
 * property does not accept is dropped so the previous one stands: STYLE_VALUES
 * grammars where one exists, and for every property a check that the value
 * carries no STYLE_REJECTED token and closes its parentheses. The fake models camelCase
 * property names and custom properties through setProperty/getPropertyValue.
 * Direct dashed writes throw. An undeclared property reads back as
 * the empty string.
 * @returns {Object} The style view.
 */
function fakeStyle() {
  const custom = new Map();
  return new Proxy({}, {
    get: (declared, key) => {
      if (key === 'setProperty') return (name, value) => {
        if (!name.startsWith('--')) throw new Error(`unsupported style property ${name}`);
        custom.set(name, String(value));
      };
      if (key === 'getPropertyValue') return (name) => custom.get(name) ?? '';
      return typeof key === 'symbol' || key in declared ? declared[key] : '';
    },
    set: (declared, key, value) => {
      const name = String(key);
      if (name.includes('-')) {
        throw new Error(`the fake style models camelCase keys only; "${name}" is unsupported`);
      }
      const text = String(value);
      if (STYLE_REJECTED.test(text) || !balancedParens(text)) return true;
      const accepts = STYLE_VALUES[name];
      if (!accepts || accepts.test(text)) {
        declared[name] = name === 'gridTemplateColumns' || name === 'gridTemplateRows'
          ? text.replace(/minmax\(\s*0\s*,/g, 'minmax(0px,')
          : text;
      }
      return true;
    },
  });
}

/**
 * Element stand-in carrying the attribute, class, child, and listener surface.
 * Non-empty innerHTML assignments throw. setAttribute, textContent and dataset
 * stringify what they are given; dataset is a view over the `data-*`
 * attributes.
 *
 * Listeners are recorded with their options bag; a {once} listener drops as it
 * fires, a listener an earlier handler removed does not fire, and removal pairs
 * on the capture flag. Removing a listener that was never added throws unless
 * {allowRedundantRemoval: true}. focusCalls counts accepted focus() calls;
 * scrollIntoViewCalls counts every call. focus() keeps its last options bag in
 * focusOptions and points the installed document's activeElement at the node;
 * unparenting a node that holds focus drops it to the body.
 *
 * The box metrics (client, offset and scroll widths, heights and offsets) are
 * plain writable fields reading zero; getBoundingClientRect() reports the
 * offset box.
 *
 * childNodes lists every inserted node; children is the elements-only view.
 * append() accepts strings as text nodes; appendChild() throws on a non-node.
 * insertBefore() appends on a null reference and throws on a reference that is
 * not a child; removeChild() throws on a node that is not a child.
 *
 * dispatch() propagates over the parentNode chain: capture listeners run
 * root-first, then the dispatching node's capture listeners, then its bubble
 * listeners, then the non-capture listeners back up to the root. For a
 * connected node, the installed document's listeners sit above the root.
 * The event carries `target` (the dispatching node unless the caller names one),
 * `currentTarget`, preventDefault(), stopPropagation() and
 * stopImmediatePropagation(); these methods overwrite any the caller passed. Focus,
 * blur, enter/leave, load and scroll do not bubble unless `bubbles` is set.
 * Activation events (click, auxclick, dblclick) on a disabled form control are
 * not dispatched; other DISABLED_DEAF_EVENTS skip its own listeners and still
 * reach ancestors.
 * @param {string} [tag] - Tag name.
 * @param {Object} [options] - Fake-element options.
 * @param {boolean} [options.allowRedundantRemoval] - Let removeEventListener
 *   no-op on a listener that is not registered.
 * @param {boolean} [options.connected] - Stand in for a node the page already
 *   carries, so it and its subtree read as connected.
 * @returns {Object} Fake element.
 */
export function fakeElement(tag = 'div', options = {}) {
  const allowRedundantRemoval = Boolean(options && options.allowRedundantRemoval);
  const inPage = Boolean(options && options.connected);
  const classes = new Set();
  const syncClassAttribute = () => {
    element.attributes.class = [...classes].join(' ');
  };
  const listeners = [];
  const element = {
    listeners,
    tagName: String(tag).toUpperCase(),
    ownerDocument,
    style: fakeStyle(),
    attributes: {},
    childNodes: [],
    parentNode: null,
    focusCalls: 0,
    focusOptions: undefined,
    scrollIntoViewCalls: 0,
    // The pointer ids the element holds. Events are not re-routed to the
    // capturing node, so only the bookkeeping is modelled.
    capturedPointers: new Set(),
    // The box metrics, as an element no layout has measured reports them.
    clientWidth: 0,
    clientHeight: 0,
    clientTop: 0,
    clientLeft: 0,
    offsetWidth: 0,
    offsetHeight: 0,
    offsetTop: 0,
    offsetLeft: 0,
    scrollWidth: 0,
    scrollHeight: 0,
    scrollTop: 0,
    scrollLeft: 0,
    // Derived from the parent chain, as in the DOM: a node whose ancestor left
    // its parent is disconnected along with it, and a node that never reached
    // the page is disconnected until it is appended somewhere that has.
    get isConnected() {
      if (this.parentNode) return Boolean(this.parentNode.isConnected);
      return rooted.has(this);
    },
    // Elements-only view of childNodes, as in the DOM: appended strings are
    // text nodes and appear in neither this nor firstElementChild.
    get children() {
      return this.childNodes.filter((node) => node && typeof node === 'object');
    },
    get firstChild() { return this.childNodes[0] ?? null; },
    get nextSibling() {
      const siblings = this.parentNode?.childNodes;
      return siblings?.[siblings.indexOf(this) + 1] ?? null;
    },
    get parentElement() { return this.parentNode?.tagName ? this.parentNode : null; },
    get firstElementChild() {
      return this.children[0] || null;
    },
    classList: {
      add: (...names) => {
        for (const name of names) classes.add(name);
        syncClassAttribute();
      },
      remove: (...names) => {
        for (const name of names) classes.delete(name);
        syncClassAttribute();
      },
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const on = force === undefined ? !classes.has(name) : force;
        if (on) classes.add(name); else classes.delete(name);
        syncClassAttribute();
        return on;
      },
    },
    setAttribute(name, value) {
      if (name === 'id') this.id = value;
      else if (name === 'class') this.className = value;
      else this.attributes[name] = String(value);
    },
    getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; },
    removeAttribute(name) {
      if (name === 'class') classes.clear();
      delete this.attributes[name];
    },
    append(...nodes) { detach(nodes); reparent(nodes, this); this.childNodes.push(...nodes); },
    appendChild(node) {
      if (!node || typeof node !== 'object') {
        throw new TypeError(
          `appendChild: parameter 1 is not of type 'Node' (${typeof node})`);
      }
      detach([node]);
      reparent([node], this);
      this.childNodes.push(node);
      return node;
    },
    insertBefore(node, reference) {
      if (!node || typeof node !== 'object') {
        throw new TypeError(`insertBefore: parameter 1 is not of type 'Node' (${typeof node})`);
      }
      if (reference === null || reference === undefined) return this.appendChild(node);
      const at = this.childNodes.indexOf(reference);
      if (at < 0) throw new Error('insertBefore: the reference node is not a child');
      if (node === reference) return node;
      detach([node]);
      reparent([node], this);
      this.childNodes.splice(this.childNodes.indexOf(reference), 0, node);
      return node;
    },
    removeChild(node) {
      const at = this.childNodes.indexOf(node);
      if (at < 0) throw new Error('removeChild: the node is not a child');
      this.childNodes.splice(at, 1);
      reparent([node], null);
      return node;
    },
    remove() {
      detach([this]);
      reparent([this], null);
    },
    matches(selector) { return matches(this, selector); },
    closest(selector) {
      for (let node = this; node; node = node.parentNode) {
        if (node.classList && matches(node, selector)) return node;
      }
      return null;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    querySelectorAll(selector) {
      const found = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (!child.classList) continue;
          if (matches(child, selector)) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    },
    replaceChildren(...nodes) {
      detach(nodes);
      reparent(this.childNodes, null);
      reparent(nodes, this);
      this.childNodes = nodes;
    },
    contains(node) {
      if (node === this) return true;
      return this.children.some(
        (child) => typeof child.contains === 'function' && child.contains(node));
    },
    ...listenerRegistry(listeners, allowRedundantRemoval ? undefined : (type, capture) => {
      throw new Error(`removeEventListener: no ${type} listener registered with capture=${capture}`);
    }),
    dispatch(type, event = {}) {
      // Propagation path: the dispatching node, then each ancestor.
      const path = [];
      for (let node = this; node; node = node.parentNode) path.push(node);
      const doc = activeDocument();
      if (this.isConnected && doc?.listeners && !path.includes(doc)) path.push(doc);
      const ancestors = path.slice(1);

      let passive = false;
      let stopped = false;
      let stoppedHere = false;
      // The type and the propagation/default controls belong to the event, so
      // they overwrite anything the caller supplied rather than the reverse.
      const dispatched = {
        target: this,
        bubbles: !NON_BUBBLING.has(type),
        ...event,
        type,
        currentTarget: null,
        defaultPrevented: false,
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; stoppedHere = true; },
        preventDefault() { if (!passive) dispatched.defaultPrevented = true; },
      };

      if (this.disabled === true && DISABLEABLE_TAGS.has(this.tagName)
          && ['click', 'auxclick', 'dblclick'].includes(type)) return dispatched;

      /**
       * Runs one node's listeners for this event.
       * @param {Object} node - Node the event has reached.
       * @param {boolean} capture - Capture flag to run.
       * @returns {void}
       */
      const fire = (node, capture) => {
        if (deafToEvent(node, type)) return;
        dispatched.currentTarget = node;
        stoppedHere = false;
        for (const l of [...node.listeners]) {
          if (stoppedHere) break;
          if (l.type !== type) continue;
          if (l.capture !== capture) continue;
          // Re-check membership: an earlier handler may have removed this one,
          // and the DOM skips a listener removed after the dispatch began.
          const at = node.listeners.indexOf(l);
          if (at < 0) continue;
          if (l.options && l.options.once) node.listeners.splice(at, 1);
          passive = Boolean(l.options?.passive);
          try { l.handler(dispatched); } finally { passive = false; }
        }
      };

      for (const node of [...ancestors].reverse()) {
        if (stopped) break;
        fire(node, true);
      }
      if (!stopped) fire(this, true);
      if (!stopped) fire(this, false);
      if (dispatched.bubbles) {
        for (const node of ancestors) {
          if (stopped) break;
          fire(node, false);
        }
      }
      return dispatched;
    },
    dispatchEvent(event) { return !this.dispatch(event.type).defaultPrevented; },
    getBoundingClientRect() {
      return {
        x: this.offsetLeft, y: this.offsetTop,
        left: this.offsetLeft, top: this.offsetTop,
        right: this.offsetLeft + this.offsetWidth,
        bottom: this.offsetTop + this.offsetHeight,
        width: this.offsetWidth, height: this.offsetHeight,
      };
    },
    focus(options) {
      if (this.disabled === true) return;
      if (this.getAttribute('tabindex') === null && !FOCUSABLE_TAGS.has(this.tagName)
          && !isDetailsSummary(this) && !(this.tagName === 'A' && this.getAttribute('href') !== null)) return;
      const doc = activeDocument();
      if (!this.isConnected || !doc) return;
      this.focusCalls++;
      this.focusOptions = options;
      doc.activeElement = this;
    },
    blur() {
      const doc = activeDocument();
      if (doc?.activeElement === this) doc.activeElement = doc.body || null;
    },
    select() {},
    scrollIntoView() { this.scrollIntoViewCalls++; },
    setPointerCapture(pointerId) { this.capturedPointers.add(pointerId); },
    releasePointerCapture(pointerId) { this.capturedPointers.delete(pointerId); },
    hasPointerCapture(pointerId) { return this.capturedPointers.has(pointerId); },
  };
  Object.defineProperty(element, 'id', {
    enumerable: true,
    configurable: true,
    get() { return element.attributes.id ?? ''; },
    set(value) { element.attributes.id = String(value); },
  });
  Object.defineProperty(element, 'tabIndex', {
    enumerable: true,
    configurable: true,
    get() {
      const attribute = element.attributes.tabindex;
      if (attribute !== undefined) {
        const parsed = Number.parseInt(attribute, 10);
        return Number.isNaN(parsed) ? -1 : parsed;
      }
      return FOCUSABLE_TAGS.has(element.tagName) || isDetailsSummary(element) || element.tagName === 'A' ? 0 : -1;
    },
    set(value) { element.attributes.tabindex = String(value); },
  });
  // className and classList are two views of one class set, as in the DOM: a
  // module may set the string and later read the list, or the reverse.
  Object.defineProperty(element, 'className', {
    enumerable: true,
    // Configurable so a test can wrap the accessor to count writes.
    configurable: true,
    get() { return [...classes].join(' '); },
    set(value) {
      classes.clear();
      const text = String(value);
      for (const name of text.split(/\s+/)) if (name) classes.add(name);
      element.attributes.class = text;
    },
  });
  Object.defineProperty(element, 'innerHTML', {
    set(value) {
      if (value !== '') throw new Error('innerHTML must not be used');
      element.replaceChildren();
    },
  });
  // textContent is a DOMString: a write of anything else comes back stringified,
  // and null (or a missing argument) reads back as the empty string.
  Object.defineProperty(element, 'textContent', {
    enumerable: true,
    configurable: true,
    get() {
      return element.childNodes.map((node) =>
        typeof node === 'string' ? node : node.textContent ?? '').join('');
    },
    set(value) {
      const text = value === null || value === undefined ? '' : String(value);
      element.replaceChildren(...(text === '' ? [] : [text]));
    },
  });
  Object.defineProperty(element, 'dataset', {
    enumerable: true,
    configurable: true,
    value: fakeDataset(element),
  });
  if (DISABLEABLE_TAGS.has(element.tagName)) {
    Object.defineProperty(element, 'disabled', {
      enumerable: true,
      configurable: true,
      get() { return Object.hasOwn(element.attributes, 'disabled'); },
      set(value) {
        if (value) element.setAttribute('disabled', '');
        else element.removeAttribute('disabled');
        const doc = activeDocument();
        if (element.disabled && doc?.activeElement === element) doc.activeElement = doc.body;
      },
    });
  }
  if (element.tagName === 'INPUT') {
    let inputValue = '';
    let checked = false;
    Object.defineProperties(element, {
      value: {
        enumerable: true, configurable: true,
        get() { return inputValue; },
        set(value) { inputValue = value === null ? '' : String(value); },
      },
      checked: {
        enumerable: true, configurable: true,
        get() { return checked; },
        set(value) { checked = Boolean(value); },
      },
    });
  }
  // An <option>'s value falls back to its text, as in the DOM, and `selected`
  // is the flag the owning <select>'s selection views read.
  if (element.tagName === 'OPTION') {
    let selected = false;
    Object.defineProperty(element, 'selected', {
      enumerable: true, configurable: true,
      get() { return selected; },
      set(value) {
        selected = Boolean(value);
        const parent = element.closest('select');
        if (selected && parent?.tagName === 'SELECT' && !parent.multiple) {
          for (const sibling of parent.options) {
            if (sibling !== element) sibling.selected = false;
          }
        }
      },
    });
    let optionValue = null;
    Object.defineProperty(element, 'value', {
      enumerable: true,
      configurable: true,
      get() { return optionValue === null ? element.textContent : optionValue; },
      set(value) { optionValue = String(value); },
    });
  }
  // An explicit empty selection persists until the option list changes.
  if (element.tagName === 'SELECT') {
    const options = () => element.querySelectorAll('option');
    let clearedOptions = null;
    const selection = () => {
      const current = options();
      const chosen = current.filter((option) => option.selected);
      if (chosen.length > 0) return chosen;
      if (clearedOptions?.length === current.length
          && current.every((option, index) => option === clearedOptions[index])) return [];
      clearedOptions = null;
      return current.slice(0, 1);
    };
    Object.defineProperty(element, 'options', {
      enumerable: true, configurable: true, get: options,
    });
    Object.defineProperty(element, 'selectedOptions', {
      enumerable: true, configurable: true, get: selection,
    });
    Object.defineProperty(element, 'selectedIndex', {
      enumerable: true,
      configurable: true,
      get() { return options().indexOf(selection()[0]); },
      set(at) {
        const current = options();
        for (const [i, option] of current.entries()) option.selected = i === Number(at);
        clearedOptions = current.some((option) => option.selected) ? null : current;
      },
    });
    Object.defineProperty(element, 'value', {
      enumerable: true,
      configurable: true,
      get() { return selection()[0]?.value ?? ''; },
      set(value) {
        element.selectedIndex =
          options().findIndex((option) => option.value === String(value));
      },
    });
  }
  Object.defineProperty(element, 'hidden', {
    enumerable: true, configurable: true,
    get() { return Object.hasOwn(element.attributes, 'hidden'); },
    set(value) {
      if (value) element.setAttribute('hidden', '');
      else element.removeAttribute('hidden');
    },
  });
  if (inPage) rooted.add(element);
  return element;
}

/**
 * Document-level listener surface, spread into an installDocument() surface.
 * dispatch(type, event) runs capture listeners before bubble listeners over
 * an event whose `target` defaults to the installed document and whose `type`,
 * preventDefault(), stopPropagation() and stopImmediatePropagation() are the
 * event's own and overwrite any the caller passed; removing a listener that was
 * never added throws. listenerCount() reports what is still attached.
 * @returns {Object} addEventListener, removeEventListener, listenerCount and dispatch.
 */
export function documentEvents() {
  /** @type {Array<{type: string, handler: Function, capture: boolean, options: any}>} */
  const listeners = [];
  return {
    listeners,
    ...listenerRegistry(listeners, (type) => {
      throw new Error(`no ${type} listener on the document to remove`);
    }),
    /** @param {string} type @returns {number} Listeners registered for the type. */
    listenerCount(type) {
      return listeners.filter((listener) => listener.type === type).length;
    },
    /** @param {string} type @param {Object} [event] @returns {Object} The dispatched event. */
    dispatch(type, event = {}) {
      return fakeElement().dispatch.call(this, type, { target: globalThis.document, ...event });
    },
  };
}

/**
 * Snapshots the named globalThis slots.
 * @param {...string} names - Global names to save.
 * @returns {() => void} Restores each saved value, deleting a slot that was
 *   undefined.
 */
export function stashGlobals(...names) {
  const saved = names.map((name) => [name, globalThis[name]]);
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  };
}

/**
 * Registers an afterEach that restores the named globalThis slots to their
 * pre-suite values.
 * @param {...string} names - Global names to restore.
 * @returns {void}
 */
export function restoreGlobalsAfterEach(...names) {
  afterEach(stashGlobals(...names));
}

/**
 * Installs a fake globalThis.document.
 * @param {Object} [surface] - Document members the module under test reads.
 * @returns {Object} The installed document.
 */
export function installDocument(surface = {}) {
  globalThis.document = surface;
  return surface;
}

/**
 * Registers an afterEach that restores globalThis.document to its pre-suite
 * value, so an installed stub never leaks into another test or suite.
 * @returns {void}
 */
export function restoreDocumentAfterEach() {
  restoreGlobalsAfterEach('document');
}

/**
 * Installs a fake globalThis.window: a location, a history whose replaceState
 * is a no-op, and timers delegating to the ambient globals, so a suite's
 * mock.timers reaches a module that arms through the window as it does one
 * that arms through the global. Each member given in `surface` replaces the
 * default of the same name whole, except `location`, whose fields are merged.
 * @param {Object} [surface] - Window members the module under test reads.
 * @returns {Object} The installed window.
 */
export function installWindow(surface = {}) {
  const win = {
    history: { replaceState() {} },
    setTimeout: (callback, delay) => setTimeout(callback, delay),
    clearTimeout: (handle) => clearTimeout(handle),
    ...surface,
    location: { search: '', pathname: '/', hash: '', ...surface.location },
  };
  globalThis.window = win;
  return win;
}

/**
 * Registers an afterEach that restores globalThis.window to its pre-suite
 * value, so an installed stub never leaks into another test or suite.
 * @returns {void}
 */
export function restoreWindowAfterEach() {
  restoreGlobalsAfterEach('window');
}

/**
 * Installs animation-frame globals whose callbacks run when `flush()` is called.
 * Each callback is handed the DOMHighResTimeStamp a browser passes it; `flush`
 * takes one so a suite can drive a frame clock of its own.
 * @returns {{pending: number, flush: (timestamp?: number) => void,
 *   restore: () => void}} The frame queue.
 */
export function installAnimationFrames() {
  const savedRequest = globalThis.requestAnimationFrame;
  const savedCancel = globalThis.cancelAnimationFrame;
  const queued = new Map();
  let nextHandle = 1;

  globalThis.requestAnimationFrame = (callback) => {
    const handle = nextHandle++;
    queued.set(handle, callback);
    return handle;
  };
  globalThis.cancelAnimationFrame = (handle) => queued.delete(handle);

  return {
    get pending() { return queued.size; },
    flush(timestamp = performance.now()) {
      for (const handle of [...queued.keys()]) {
        const callback = queued.get(handle);
        if (!callback) continue;
        queued.delete(handle);
        callback(timestamp);
      }
    },
    restore() {
      queued.clear();
      if (savedRequest === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = savedRequest;
      if (savedCancel === undefined) delete globalThis.cancelAnimationFrame;
      else globalThis.cancelAnimationFrame = savedCancel;
    },
  };
}

/**
 * Builds a document over an id map, without installing it.
 * @param {Record<string, Object>} byId - Elements by id.
 * @returns {Object} getElementById, null for an unlisted id, and createElement.
 */
export const fakeDocumentById = byId => ({
  getElementById: id => byId[id] ?? null,
  createElement: tag => fakeElement(tag),
});

/**
 * Builds a window whose replaceState moves its location, without installing it.
 * @param {string|URL} url - Initial absolute URL.
 * @param {{setTimeout: Function, clearTimeout: Function}} [timers] - Window timers.
 * @returns {Object} The window.
 */
export function urlWindow(url, {setTimeout, clearTimeout} = globalThis) {
  const win = {
    location: new URL(url),
    setTimeout,
    clearTimeout,
    history: {replaceState(state, title, url) { win.location = new URL(url, win.location); }},
  };
  return win;
}

/**
 * Installs a fake globalThis.window whose replaceState records each URL and
 * moves the location to it.
 * @param {{search?: string, pathname?: string, hash?: string}} [location] - Initial location.
 * @returns {{calls: Array<string|URL>, written: () => string|URL}} The replaced URLs in
 *   order, and a reader for the last one, or `/` before any.
 */
export function installRecordingWindow({search = '', pathname = '/', hash = ''} = {}) {
  const calls = [];
  installWindow({location: {search, pathname, hash}, history: {
    replaceState(state, title, url) {
      calls.push(url);
      const target = new URL(url, 'https://example.test');
      Object.assign(globalThis.window.location,
        {pathname: target.pathname, search: target.search, hash: target.hash});
    },
  }});
  return {calls, written: () => calls.at(-1) ?? '/'};
}
