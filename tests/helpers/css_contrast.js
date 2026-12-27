import assert from 'node:assert/strict';

/** WCAG 2.1 SC 1.4.3 contrast floor for normal-size text. */
export const AA_CONTRAST = 4.5;

const cssRuleCache = new Map();

/**
 * Every rule in a stylesheet, comments dropped and selector whitespace
 * collapsed to the single spaces the tables spell them with.
 * @param {string} css - Stylesheet text.
 * @returns {Array<[string, string, string[]]>} Selector, declarations and enclosing at-rules in source order.
 */
export const rules = (css) => {
  const cached = cssRuleCache.get(css);
  if (cached) return cached;

  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = [];
  const collect = (start, end, scope) => {
    let cursor = start;
    while (cursor < end) {
      const open = source.indexOf('{', cursor);
      if (open < 0 || open >= end) return;
      let depth = 1;
      let close = open + 1;
      while (close < end && depth > 0) {
        if (source[close] === '{') depth += 1;
        else if (source[close] === '}') depth -= 1;
        close += 1;
      }
      const selector = source.slice(cursor, open).replace(/\s+/g, ' ').trim();
      if (selector.startsWith('@')) collect(open + 1, close - 1, [...scope, selector]);
      else found.push([selector, source.slice(open + 1, close - 1), scope]);
      cursor = close;
    }
  };
  collect(0, source.length, []);
  cssRuleCache.set(css, found);
  return found;
};

/** Whether a declaration block sets `color` itself, not `background-color`. */
export const declaresColor = (declarations) => /(?:^|;)\s*color\s*:/.test(declarations);

const matchesSelector = (group, selector) => {
  if (group === selector) return true;
  if (!group.includes(',')) return false;
  let start = 0;
  let depth = 0;
  let quote = '';
  for (let i = 0; i < group.length; i++) {
    const ch = group[i];
    if (ch === '\\') i++;
    else if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      if (group.slice(start, i).trim() === selector) return true;
      start = i + 1;
    }
  }
  return group.slice(start).trim() === selector;
};

const withinScope = (ruleScope, scope) => ruleScope.every((rule, index) => rule === scope[index]);

/** The base cascade and each conditional cascade affecting these selectors. */
export function contrastScopes(css, selectors) {
  const scopes = new Map([['[]', []]]);
  const targets = [':root', ...selectors];
  for (const [group, , scope] of rules(css)) {
    if (targets.some((selector) => matchesSelector(group, selector))) {
      scopes.set(JSON.stringify(scope), scope);
    }
  }
  return scopes.values();
}

export function declarationsFor(css, selector, scope) {
  return rules(css)
    .filter(([name, , ruleScope]) => matchesSelector(name, selector) && withinScope(ruleScope, scope))
    .map(([, body]) => body).join(';');
}

/**
 * Declarations for one selector in the base cascade and any active enclosing at-rules.
 * @param {string} css - Stylesheet text.
 * @param {string} selector - A whole selector list or one of its members.
 * @param {string[]} [scope] - Active at-rules, outermost first.
 * @returns {string} Declarations in source order.
 */
export function ruleBody(css, selector, scope = []) {
  const declarations = declarationsFor(css, selector, scope);
  assert.ok(declarations, `the cascade declares no ${selector} rule`);
  return declarations;
}

/**
 * A property's value, with every `var()` reference resolved against :root.
 * @param {string} css - Stylesheet text.
 * @param {string} selector - Rule to read.
 * @param {string} property - Property to read.
 * @param {string[]} [scope] - Active at-rules.
 * @returns {string} The value, as a colour literal.
 */
export function color(css, selector, property, scope = []) {
  const body = ruleBody(css, selector, scope);
  const declarations = [...body
    .matchAll(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g'))];
  const declared = declarations.at(-1);
  assert.ok(declared, `${selector} declares no ${property}`);
  let value = declared[1].trim();
  for (let depth = 0; value.includes('var('); depth += 1) {
    assert.ok(depth < 8,
      `${selector} ${property} resolves to ${value}, a var() this reader loops on`);
    value = value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]+))?\)/g,
      (_, token, fallback) => {
        const local = [...body.matchAll(
          new RegExp(`(?:^|;)\\s*${token}\\s*:\\s*([^;]+)`, 'g'))].at(-1);
        if (local) return local[1].trim();
        const root = declarationsFor(css, ':root', scope).includes(`${token}:`);
        return root ? color(css, ':root', token, scope) : fallback ?? color(css, ':root', token, scope);
      });
  }
  return value;
}

/**
 * A rule's fill, whichever of the two properties declares it.
 * @param {string} css - Stylesheet text.
 * @param {string} selector - Rule to read.
 * @param {string[]} [scope] - Active at-rules.
 * @returns {string} The value, as a colour literal.
 */
export const fill = (css, selector, scope = []) => {
  const declarations = [...ruleBody(css, selector, scope)
    .matchAll(/(?:^|;)\s*(background-color|background)\s*:/g)];
  const property = declarations.at(-1)?.[1];
  assert.ok(property, `${selector} declares no background`);
  return color(css, selector, property, scope);
};

/**
 * A colour literal's channels.
 * @param {string} value - A `#rgb`, `#rrggbb`, `white`, `rgb()`, `rgba()` or
 *   `color-mix(in srgb, #rrggbb N%, #rrggbb|transparent)` literal.
 * @returns {number[]} `[red, green, blue]` over 255, then alpha over 1.
 */
export function channels(value) {
  const literal = value.trim() === 'white' ? '#ffffff' : value.trim();
  const mixed = literal.match(/^color-mix\(in srgb, (#[0-9a-f]{6}) ([\d.]+)%, (#[0-9a-f]{6}|transparent)\)$/i);
  if (mixed) {
    const first = channels(mixed[1]);
    const second = mixed[3] === 'transparent' ? [0, 0, 0, 0] : channels(mixed[3]);
    const weight = Number(mixed[2]) / 100;
    const alpha = first[3] * weight + second[3] * (1 - weight);
    return [...first.slice(0, 3).map((value, index) => alpha === 0 ? 0
      : (value * first[3] * weight + second[index] * second[3] * (1 - weight)) / alpha), alpha];
  }
  const hex = literal.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (hex) {
    const pairs = hex.length === 3 ? [...hex].map((c) => c + c) : hex.match(/../g);
    return [...pairs.map((pair) => parseInt(pair, 16)), 1];
  }
  const inside = literal.match(/^rgba?\(([^)]*)\)$/)?.[1];
  const parts = inside?.replace('/', ' ').trim().split(/[\s,]+/).map(Number);
  if (parts && (parts.length === 3 || parts.length === 4) && parts.every((n) => !Number.isNaN(n))) {
    return [...parts.slice(0, 3), parts.length === 4 ? parts[3] : 1];
  }
  return assert.fail(`${value} is a colour this reader cannot measure`);
}

/**
 * WCAG relative luminance of a colour.
 * @param {number[]} rgb - Channels over 255.
 * @returns {number} Its luminance in [0, 1].
 */
export function luminance(rgb) {
  const linear = rgb.slice(0, 3).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

/**
 * The colour a stack of fills composites to, front to back.
 * @param {string} css - Stylesheet text.
 * @param {string|string[]} selectors - Rules declaring the fills.
 * @param {string[]} [scope] - Active at-rules.
 * @returns {number[]} Channels of the opaque result.
 */
export function surface(css, selectors, scope = []) {
  const stack = [].concat(selectors).map((selector) => channels(fill(css, selector, scope)));
  assert.equal(stack.at(-1)[3], 1,
    `${[].concat(selectors).at(-1)} is the backmost fill of a pair and has to be opaque`);
  return stack.reduceRight((back, front) => [
    ...front.slice(0, 3).map((c, at) => c * front[3] + back[at] * (1 - front[3])), 1]);
}

/**
 * Contrast ratio between one rule's text colour and the surface under it.
 * @param {string} css - Stylesheet text.
 * @param {string} text - Rule declaring `color`.
 * @param {string|string[]} surfaces - Rules declaring the fills under it.
 * @param {string[]} [scope] - Active at-rules.
 * @returns {number} The WCAG contrast ratio.
 */
export function contrast(css, text, surfaces, scope = []) {
  const ink = channels(color(css, text, 'color', scope));
  assert.equal(ink[3], 1, `${text} is translucent; measure it against what it composites over`);
  const [light, dark] = [ink, surface(css, surfaces, scope)].map(luminance).sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}
