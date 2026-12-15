/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 *
 * Page module for tools/mobius.html.
 */
import * as THREE from 'three';
import { formatFloatCpp } from '../../shared/cpp_format.js';
import { initScene, bootstrapTool, wireCopyBlock } from '../shared.js';
import { onPageTeardown } from '../../shared/page_lifecycle.js';
import { createPointerDrag, innerRect } from '../../shared/pointer_drag.js';
import { createSliderProxy } from '../../shared/slider.js';
import {
  elliptic, hyperbolic, loxodromic, parabolic,
  inversion, tumble, cayley, snapCoefficientComponent, axisKeyValue,
  glslComplexFunctions, glslProjectionFunctions, mobiusCodeString,
  MOBIUS_GRID_SCALE_R, isDegenerate,
} from './mobius_transforms.js';

/** @typedef {import('./mobius_transforms.js').Complex} Complex */
/** @typedef {import('./mobius_transforms.js').Coefficients} Coefficients */
/**
 * @typedef {{id: string, name: string, desc: string, animate: boolean,
 *   setup?: () => Coefficients, update?: (t: number) => Coefficients}} Preset
 */

/** @returns {Coefficients} The identity transform's coefficients. */
function identityCoefficients() {
  return {A: {re: 1, im: 0}, B: {re: 0, im: 0}, C: {re: 0, im: 0}, D: {re: 1, im: 0}};
}

const config = {
  ...identityCoefficients(),
  MAX_EXTENT: 2.0,
};

/** @type {Record<string, () => void>} */
const uiUpdaters = {};
let isAnimating = false;
/** @type {Preset|null} */
let activePreset = null;
let animationTime = 0;
// Timestamp (ms) of the previous animated frame; 0 means "seed on next
// frame". animationTime advances by real elapsed time.
let lastAnimTime = 0;

/** @type {THREE.Scene} */
let scene;
/** @type {THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>|undefined} */
let sphereMesh;

const vertexShader = `
    varying vec3 vPosition;
    void main() {
      vPosition = position;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;

const fragmentShader = `
    ${glslComplexFunctions}
    ${glslProjectionFunctions}
    uniform CNum u_a;
    uniform CNum u_b;
    uniform CNum u_c;
    uniform CNum u_d;
    varying vec3 vPosition;

    const float GRID_SCALE_R = ${formatFloatCpp(MOBIUS_GRID_SCALE_R).replace(/f$/, '')};
    const float GRID_SCALE_THETA = 12.0;
    const float PI = 3.141592653589793;

    float phase(float y, float x) {
      return x == 0.0 ? sign(y) * (PI * 0.5) : atan(y, x);
    }

    float pattern(float val, float fw, float thickness) {
      float edge = fw * thickness;
      if (edge <= 0.0) return 0.0;
      float dist = abs(fract(val + 0.5) - 0.5);
      return 1.0 - smoothstep(0.0, edge, dist);
    }

    void main() {
      vec3 p = normalize(vPosition);
      // stereo() and project_div() are the engine's own maps, constants
      // included: the pole cap keeps its azimuth at the sentinel magnitude
      // and the divide guard is relative.
      CNum w = stereo(p);
      CNum num = cadd(cmult(u_a, w), u_b);
      CNum den = cadd(cmult(u_c, w), u_d);
      CNum w_prime = project_div(num, den);

      float r = length(vec2(w_prime.re, w_prime.im));
      float theta = phase(w_prime.im, w_prime.re);
      float oppositeTheta = phase(-w_prime.im, -w_prime.re);
      float log_r = log(r + 0.0001);
      float u = log_r * GRID_SCALE_R;
      float v = (theta / PI) * GRID_SCALE_THETA;
      float oppositeV = (oppositeTheta / PI) * GRID_SCALE_THETA;

      float gridR = pattern(u, fwidth(u), 1.5);
      float gridTheta = pattern(v, min(fwidth(v), fwidth(oppositeV)), 1.5);
      float grid = max(gridR, gridTheta);

      vec3 colorBg = vec3(0.059, 0.09, 0.165);
      vec3 colorLine = vec3(0.506, 0.549, 0.973);
      vec3 baseColor = mix(colorBg, colorBg * 1.5, 0.5 + 0.5*sin(theta));
      vec3 finalColor = mix(baseColor, colorLine, grid);

      gl_FragColor = vec4(finalColor, 1.0);
    }
  `;

const updateMobiusUniforms = () => {
  updateDegenerateWarning();
  updateCodeSnippet();
  if (!sphereMesh || !sphereMesh.material.uniforms) return;
  const u = sphereMesh.material.uniforms;
  u.u_a.value.re = config.A.re; u.u_a.value.im = config.A.im;
  u.u_b.value.re = config.B.re; u.u_b.value.im = config.B.im;
  u.u_c.value.re = config.C.re; u.u_c.value.im = config.C.im;
  u.u_d.value.re = config.D.re; u.u_d.value.im = config.D.im;
};

/** @type {string|null} */
let lastCode = null;
/** @type {HTMLElement|null} */
let codeOutput = null;
let lastCodeTime = -Infinity;
const updateCodeSnippet = () => {
  const now = performance.now();
  if (isAnimating && now - lastCodeTime < 100) return;
  codeOutput ??= document.getElementById('mobius_code_output');
  if (!codeOutput) return;
  lastCodeTime = now;
  const code = mobiusCodeString(config.A, config.B, config.C, config.D);
  if (code === lastCode) return;
  codeOutput.textContent = code;
  lastCode = code;
};

// A Möbius transform (az+b)/(cz+d) is invertible only when its complex
// determinant ad − bc ≠ 0; at det ≈ 0 the map collapses to a constant.
const DEGENERATE_WARNING =
  '⚠ Degenerate transform (ad − bc ≈ 0): the map collapses to a constant.';

const updateDegenerateWarning = () => {
  const el = document.getElementById('degenerateWarning');
  if (!el) return;
  const degenerate = isDegenerate(config);
  const text = degenerate ? DEGENERATE_WARNING : '';
  if (el.textContent !== text) el.textContent = text;
};

/** @param {Partial<Coefficients>} newVals */
const applyConfig = (newVals) => {
  if (newVals.A) { config.A.re = newVals.A.re; config.A.im = newVals.A.im; }
  if (newVals.B) { config.B.re = newVals.B.re; config.B.im = newVals.B.im; }
  if (newVals.C) { config.C.re = newVals.C.re; config.C.im = newVals.C.im; }
  if (newVals.D) { config.D.re = newVals.D.re; config.D.im = newVals.D.im; }
  Object.values(uiUpdaters).forEach(u => u());
  updateMobiusUniforms();
};

/** @type {Preset[]} */
const presets = [
  {
    id: 'identity',
    name: 'Identity',
    desc: 'Reset to default state. f(z) = z',
    animate: false,
    setup: identityCoefficients
  },
  {
    id: 'elliptic',
    name: 'Elliptic (Rotation)',
    desc: 'Continuous rotation around the poles.',
    animate: true,
    update: (t) => elliptic(t)
  },
  {
    id: 'hyperbolic',
    name: 'Hyperbolic (Zoom)',
    desc: 'Continuous flow from Source to Sink.',
    animate: true,
    update: (t) => hyperbolic(t)
  },
  {
    id: 'loxodromic',
    name: 'Loxodromic (Spiral)',
    desc: 'Seamless spiral flow.',
    animate: true,
    update: (t) => loxodromic(t)
  },
  {
    id: 'parabolic',
    name: 'Parabolic (Drift)',
    desc: 'Continuous translation bouncing between -2 and 2 on the real axis.',
    animate: true,
    update: (t) => parabolic(t)
  },
  {
    id: 'inversion',
    name: 'Inversion (Rotation)',
    desc: 'Continuous rotation around Real axis (swaps 0 and ∞).',
    animate: true,
    update: (t) => inversion(t)
  },
  {
    id: 'tumble',
    name: 'Tumble',
    desc: 'Rotation around Imaginary axis.',
    animate: true,
    update: (t) => tumble(t)
  },
  {
    id: 'cayley',
    name: 'Cayley Transform',
    desc: 'Transition: Identity -> Cayley.',
    animate: true,
    update: (t) => cayley(t)
  }
];

const stopAnimation = () => {
  isAnimating = false;
  updateCodeSnippet();
  activePreset = null;
  document.querySelectorAll('.preset-btn').forEach(b => {
    b.classList.remove('active');
    b.setAttribute('aria-pressed', 'false');
  });
  // Clear the mobile dropdown back to its placeholder: <select> fires
  // 'change' only on a value change, so the stopped preset must be deselected.
  const presetSelect = /** @type {HTMLSelectElement|null} */ (document.getElementById('presetSelect'));
  if (presetSelect) presetSelect.value = '';
};

/** @param {Preset} preset */
const startPreset = (preset) => {
  stopAnimation();
  activePreset = preset;
  /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.preset-btn')).forEach(b => {
    const selected = b.dataset.id === preset.id;
    b.classList.toggle('active', selected);
    b.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });
  const presetSelect = /** @type {HTMLSelectElement|null} */ (document.getElementById('presetSelect'));
  if (presetSelect) presetSelect.value = preset.id;

  if (preset.animate) {
    isAnimating = true;
    animationTime = 0;
    lastAnimTime = 0; // re-seed the delta clock for the new preset
  } else if (preset.setup) {
    applyConfig(preset.setup());
  }
};

/**
 * @param {string} id - Coefficient name.
 * @param {number} maxExtent - Largest magnitude of either part.
 * @returns {{planeElement: HTMLDivElement, reElement: HTMLSpanElement, imElement: HTMLSpanElement,
 *   labelElement: HTMLDivElement, dotElement: HTMLDivElement}|null} The pad's elements, or null without its container.
 */
function createComplexPlaneElements(id, maxExtent) {
  const container = document.getElementById(`${id}_control_container`);
  if (!container) return null;

  const controlId = `${id}_plane`;
  const dotId = `${id}_dot`;
  const labelId = `${id}_label`;
  const reId = `${id}_re_axis`;
  const imId = `${id}_im_axis`;

  /** @param {string} className @param {string} [elementId] */
  const makeDiv = (className, elementId) => {
    const el = document.createElement('div');
    el.className = className;
    if (elementId) el.id = elementId;
    return el;
  };

  // The pad is exposed as a group of two per-axis sliders: each off-screen
  // handle takes the arrow keys for its own part and carries the value in
  // aria-valuenow/aria-valuetext.
  /** @param {string} axisId @param {string} axisLabel @param {string} keyshortcuts @param {boolean} vertical */
  const makeAxis = (axisId, axisLabel, keyshortcuts, vertical) => {
    return createSliderProxy({ id: axisId, label: axisLabel,
      min: -maxExtent, max: maxExtent, keys: keyshortcuts,
      orientation: vertical ? 'vertical' : 'horizontal' });
  };

  const planeElement = makeDiv('complex-plane-control focus-ring-within', controlId);
  planeElement.setAttribute('role', 'group');
  planeElement.setAttribute('aria-label', `Parameter ${id} complex value`);

  const inner = makeDiv('complex-plane-inner');
  const dotElement = makeDiv('complex-plane-dot', dotId);
  inner.append(makeDiv('axis-h'), makeDiv('axis-v'), dotElement);

  const axisKeyShortcuts = 'ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown Home End 0';
  const reElement = makeAxis(reId, `Parameter ${id} real part`,
    axisKeyShortcuts, false);
  const imElement = makeAxis(imId, `Parameter ${id} imaginary part`,
    axisKeyShortcuts, true);
  planeElement.append(inner, reElement, imElement);

  const labelElement = makeDiv('complex-plane-label', labelId);
  container.replaceChildren(planeElement, labelElement);

  return {planeElement, reElement, imElement, labelElement, dotElement};
}

/**
 * @param {Complex} paramObj - Coefficient the pad shows.
 * @param {number} maxExtent - Largest magnitude of either part.
 * @param {{reElement: HTMLElement, imElement: HTMLElement, labelElement: HTMLElement, dotElement: HTMLElement}} elements
 * @returns {() => void} Repaints the pad from the coefficient.
 */
function createComplexPlanePainter(paramObj, maxExtent,
  {reElement, imElement, labelElement, dotElement}) {
  /** @type {string|null} */
  let lastLabel = null;
  /** @type {string|null} */
  let lastLeft = null;
  /** @type {string|null} */
  let lastTop = null;
  const updateUI = () => {
    const re = paramObj.re;
    const im = paramObj.im;
    const sign = im >= 0 ? '+' : '-';
    const label = `${re.toFixed(2)} ${sign} ${Math.abs(im).toFixed(2)}i`;
    if (label !== lastLabel) {
      labelElement.textContent = label;
      const reText = re.toFixed(2);
      const imText = im.toFixed(2);
      reElement.setAttribute('aria-valuenow', reText);
      reElement.setAttribute('aria-valuetext', reText);
      imElement.setAttribute('aria-valuenow', imText);
      imElement.setAttribute('aria-valuetext', `${imText}i`);
      lastLabel = label;
    }
    const xPercent = ((re / maxExtent) * 0.5 + 0.5) * 100;
    const yPercent = ((-im / maxExtent) * 0.5 + 0.5) * 100;
    const left = `${Math.min(100, Math.max(0, xPercent))}%`;
    const top = `${Math.min(100, Math.max(0, yPercent))}%`;
    if (left !== lastLeft) {
      dotElement.style.left = left;
      lastLeft = left;
    }
    if (top !== lastTop) {
      dotElement.style.top = top;
      lastTop = top;
    }
  };

  return updateUI;
}

/**
 * @param {string} id - Coefficient name.
 * @param {Complex} paramObj - Coefficient the pad edits.
 * @param {number} maxExtent - Largest magnitude of either part.
 * @param {() => void} onChange - Called after each edit.
 * @returns {(() => void)|undefined} Removes the pad's listeners, or undefined without its container.
 */
const createComplexPlaneControl = (id, paramObj, maxExtent, onChange) => {
  const elements = createComplexPlaneElements(id, maxExtent);
  if (!elements) return;
  const {planeElement, reElement, imElement, labelElement, dotElement} = elements;

  const updateUI = createComplexPlanePainter(paramObj, maxExtent,
    {reElement, imElement, labelElement, dotElement});

  uiUpdaters[id] = updateUI;

  /** @param {number} value */
  const clampSnap = (value) =>
    snapCoefficientComponent(Math.max(-maxExtent, Math.min(maxExtent, value)));
  /** @param {number} re @param {number} im */
  const commit = (re, im) => {
    if (activePreset) stopAnimation();
    paramObj.re = re;
    paramObj.im = im;
    updateUI();
    onChange();
  };

  /** @param {number} clientX @param {number} clientY */
  const handleInput = (clientX, clientY) => {
    // The dot rides .complex-plane-inner, which spans the pad's padding box,
    // not the border box getBoundingClientRect() reports.
    const rect = innerRect(planeElement);
    if (rect.width <= 0 || rect.height <= 0) return;
    const width = rect.width;
    const height = rect.height;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const nx = (x / width) * 2 - 1;
    const ny = -((y / height) * 2 - 1);
    commit(clampSnap(nx * maxExtent), clampSnap(ny * maxExtent));
  };

  // The plane carries touch-action: none, which is what stops the page
  // scrolling under a touch drag.
  const planeDrag = createPointerDrag({
    element: planeElement,
    onStart: (e) => {
      planeElement.style.cursor = 'grabbing';
      handleInput(e.clientX, e.clientY);
    },
    onMove: (e) => {
      e.preventDefault();
      handleInput(e.clientX, e.clientY);
    },
    onEnd: () => {
      planeElement.style.cursor = 'grab';
    },
  });

  // Keyboard equivalent of dragging the dot: a handle's arrows nudge its own
  // part, decreasing on Left/Down and increasing on Right/Up (Shift for a
  // coarser step); Home and End move its part to the minimum and maximum, and
  // 0 recenters both parts to the origin.
  /** @param {'re'|'im'} axis */
  const onAxisKeyDown = (axis) => (/** @type {KeyboardEvent} */ e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const current = axis === 're' ? paramObj.re : paramObj.im;
    const value = axisKeyValue(e.key, current, e.shiftKey, maxExtent);
    if (value === null) return;
    e.preventDefault();
    if (value === 'recenter') {
      commit(0, 0);
      return;
    }
    if (axis === 're') commit(value, paramObj.im);
    else commit(paramObj.re, value);
  };

  const reKeyDown = onAxisKeyDown('re');
  const imKeyDown = onAxisKeyDown('im');
  reElement.addEventListener('keydown', reKeyDown);
  imElement.addEventListener('keydown', imKeyDown);
  updateUI();
  return () => {
    planeDrag.stop();
    planeDrag.remove();
    reElement.removeEventListener('keydown', reKeyDown);
    imElement.removeEventListener('keydown', imKeyDown);
    delete uiUpdaters[id];
  };
};

const initThree = () => {
  const result = initScene('canvasContainer', 'threeCanvas', {
    cameraPosition: [2.5, 2.5, 4],
    maxDistance: 15,
    showSphere: false,
    onAnimate: () => {
      if (isAnimating && activePreset && activePreset.update) {
        const now = performance.now();
        const dt = lastAnimTime ? (now - lastAnimTime) / 1000 : 0;
        lastAnimTime = now;
        animationTime += dt * 0.6;
        const newVals = activePreset.update(animationTime);
        applyConfig(newVals);
      }
    },
  });
  scene = result.scene;

  // Each struct uniform keeps its own stable value object; updateMobiusUniforms
  // mutates these in place.
  const uniforms = {
    u_a: { value: { re: config.A.re, im: config.A.im } },
    u_b: { value: { re: config.B.re, im: config.B.im } },
    u_c: { value: { re: config.C.re, im: config.C.im } },
    u_d: { value: { re: config.D.re, im: config.D.im } }
  };

  const geometry = new THREE.SphereGeometry(1.5, 64, 64);
  const material = new THREE.ShaderMaterial({
    uniforms: uniforms,
    vertexShader: vertexShader,
    fragmentShader: fragmentShader,
    side: THREE.DoubleSide
  });

  sphereMesh = new THREE.Mesh(geometry, material);
  scene.add(sphereMesh);

  updateMobiusUniforms();
  return () => {
    if (sphereMesh) {
      sphereMesh.geometry.dispose();
      sphereMesh.material.dispose();
    }
    result.dispose();
  };
};

const init = () => {
  const presetList = /** @type {HTMLElement} */ (document.getElementById('presetList'));
  const presetSelect = /** @type {HTMLSelectElement} */ (document.getElementById('presetSelect'));
  presets.forEach(preset => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-btn';
    btn.setAttribute('aria-pressed', 'false');
    btn.dataset.id = preset.id;
    const name = document.createElement('div');
    name.className = 'font-semibold';
    name.textContent = preset.name;
    const desc = document.createElement('div');
    desc.className = 'preset-desc';
    desc.textContent = preset.desc;
    btn.append(name, desc);
    btn.addEventListener('click', () => startPreset(preset));
    presetList.appendChild(btn);

    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    presetSelect.appendChild(opt);
  });
  presetSelect.addEventListener('change', () => {
    const preset = presets.find(p => p.id === presetSelect.value);
    if (preset) startPreset(preset);
    else stopAnimation();
  });

  const onParamChange = () => updateMobiusUniforms();

  const controlTeardowns = [
    createComplexPlaneControl('A', config.A, config.MAX_EXTENT, onParamChange),
    createComplexPlaneControl('B', config.B, config.MAX_EXTENT, onParamChange),
    createComplexPlaneControl('C', config.C, config.MAX_EXTENT, onParamChange),
    createComplexPlaneControl('D', config.D, config.MAX_EXTENT, onParamChange),
  ];

  /** @type {HTMLElement} */ (document.getElementById('resetBtn')).addEventListener('click', () => {
    stopAnimation();
    applyConfig(identityCoefficients());
  });

  onPageTeardown(wireCopyBlock({
    source: document.getElementById('mobius_code_output'),
    button: document.getElementById('copy_code_button'),
    prompt: document.getElementById('copy_code_prompt'),
    block: document.getElementById('code_pre_block'),
  }));

  updateCodeSnippet();
  const teardownThree = initThree();
  onPageTeardown(() => {
    for (const teardown of controlTeardowns) teardown?.();
    teardownThree();
  });
};

bootstrapTool(init, 'Möbius tool');
