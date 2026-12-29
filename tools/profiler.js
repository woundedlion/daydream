/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

/** @typedef {[number, string]} Boundary */
/** @typedef {[number, string, number, number, string, number]} ScopeRow */
/** @typedef {{start: number, times: number[], wall: boolean, rows: ScopeRow[]}} ProfileWindow */
/** @typedef {{source: string, file: string, windows: ProfileWindow[], switches: Boundary[]}} Profile */
/** @typedef {{frames: number, frame: number, trace: number[], mean_us: number, p99_us: number,
 *   peak_us: number, setup_us: number, spills: number}} DrawSeries */
/** @typedef {DrawSeries & {effect: string, index: number, port: string, prior: DrawSeries | null,
 *   board_changed?: boolean, presets: Boundary[], profile: Profile | null, delta?: number | null}} EffectRow */
/** @typedef {"effect" | "delta" | "peak_us" | "p99_us" | "mean_us" | "setup_us"} SortKey */
/** @typedef {{rpm: number, segment: number, capture_source: string, build_source?: string,
 *   ports: string[], image: {hex: string}, passed: boolean, limit_exclusive_us: number,
 *   frames: number, spills: number, dma_overruns: number, worst: string}} Run */
/** @typedef {{current: Run, previous: Run | null, effects: EffectRow[]}} Sweep */
/** @typedef {{indent: number, name: string, cycles: number, calls: number, tags: string,
 *   us: number, children: ScopeNode[], closed?: boolean, button?: HTMLButtonElement}} ScopeNode */
/** @typedef {{chart: HTMLCanvasElement, file: HTMLInputElement, list: HTMLTableSectionElement,
 *   match: HTMLButtonElement, pos: HTMLInputElement, query: HTMLInputElement,
 *   sort: HTMLSelectElement, window: HTMLSelectElement}} ProfilerElements */

/** @template {string} Id @param {Id} id */
const $ = id => /** @type {Id extends keyof ProfilerElements ? ProfilerElements[Id] : HTMLElement} */
  (document.getElementById(id));

/**
 * Splits a draw trace at the preset boundaries and summarizes each interval.
 * @param {Boundary[]} boundaries Start frame and preset label pairs, in playback order.
 * @param {number[]} trace Draw times in microseconds starting at frame 2.
 * @param {number} lastFrame Last scheduled frame in the trace.
 * @returns {{name: string, start: number, end: number, mean: number, p99: number, peak: number,
 *   frame: number}[]} Intervals with inclusive scheduled frames `start` and `end`, times in
 *   microseconds, and `frame` the last frame drawn at the peak. Frames before the first boundary
 *   form an interval named `Initial`.
 */
export function presetIntervals(boundaries, trace, lastFrame) {
  const spans = boundaries.filter(([start]) => start <= lastFrame);
  if (!spans.length || spans[0][0] > 2) spans.unshift([2, "Initial"]);
  const intervals = [];
  for (const [i, [first, name]] of spans.entries()) {
    const next = spans[i + 1];
    const start = Math.max(2, first);
    const end = next ? next[0] - 1 : lastFrame;
    if (end < start) continue;
    const values = trace.slice(start - 2, end - 1);
    const mean = values.reduce((a, b) => a + b) / values.length;
    const sorted = [...values].sort((a, b) => a - b);
    const peak = sorted[sorted.length - 1];
    intervals.push({name, start, end, mean, p99: sorted[Math.ceil(0.99 * values.length) - 1],
      peak, frame: start + values.lastIndexOf(peak)});
  }
  return intervals;
}

/**
 * Nests indented scope rows under the nearest earlier row with a smaller indent.
 * @param {ScopeRow[]} rows Counter rows in firmware report order.
 * @returns {ScopeNode[]} Top-level scopes.
 */
export function scopeTree(rows) {
  /** @type {ScopeNode[]} */
  const stack = [];
  /** @type {ScopeNode[]} */
  const roots = [];
  for (const [indent, name, cycles, calls, tags, us] of rows) {
    const node = {indent, name, cycles, calls, tags, us, children: []};
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    (stack.at(-1)?.children || roots).push(node);
    stack.push(node);
  }
  return roots;
}

/**
 * Finds the window with the highest peak, skipping those that include frame 1.
 * @param {ProfileWindow[]} windows
 * @returns {number} Index of the first such window, or -1 when none qualifies.
 */
export function hottestWindow(windows) {
  let best = -1, max = -Infinity;
  for (const [i, win] of windows.entries()) {
    const peak = Math.max(...win.times);
    if (win.start > 1 && peak > max) {
      best = i;
      max = peak;
    }
  }
  return best;
}

/**
 * @param {string} source Instrumented capture revision.
 * @param {Pick<Run, "capture_source" | "build_source">} run Sweep provenance.
 * @returns {string} Relationship of the instrumented capture to the sweep.
 */
export function profileRevision(source, run) {
  const revisions = [run.capture_source, run.build_source].filter(Boolean);
  if (revisions.includes(source)) return "Same source, instrumented firmware.";
  if (revisions.some(revision => source === revision + "-dirty"))
    return "Instrumented firmware built from the same commit with uncommitted changes.";
  return "Different revision. Frame numbers are for reference only.";
}

/** @param {Sweep} sweep */
function render({current, previous, effects}) {
  if (!Number.isSafeInteger(current?.limit_exclusive_us) || current.limit_exclusive_us <= 0 ||
      !Array.isArray(effects) || !effects.length ||
      !effects.every(row => Array.isArray(row.trace) && row.frames > 0 && row.trace.length === row.frames))
    throw new Error("Choose a Phantasm report.json produced by phantasm_report.py.");
  const workspace = /** @type {HTMLElement} */ (document.querySelector(".workspace"));
  workspace.hidden = false;
  /** @param {number} us */
  const ms = us => (us / 1000).toFixed(3);
  /** @param {number} us */
  const delta = us => (us > 0 ? "+" : "") + ms(us);
  /** @param {number} n */
  const number = n => n.toLocaleString("en-US");
  /** @param {string} sha */
  const short = sha => sha.slice(0, 9) + (sha.endsWith("-dirty") ? "-dirty" : "");
  /** @param {Run} run */
  const build = run => short(run.build_source || run.capture_source);
  const budget = current.limit_exclusive_us;
  const canvas = $("chart"), pos = $("pos");
  const chartStyle = getComputedStyle(canvas);
  const limitColor = chartStyle.getPropertyValue("--gold").trim();
  const currentColor = chartStyle.getPropertyValue("--mint").trim();
  const previousColor = chartStyle.getPropertyValue("--lilac").trim();
  let selected = effects.find(r => r.effect === location.hash.slice(1)) ||
    effects.find(r => r.effect === current.worst) || effects[0];
  /** @type {Boundary[]} */
  let boundaries = [];

  /** @template {keyof HTMLElementTagNameMap} Tag @param {HTMLElement} parent
   * @param {Tag} tag @param {string | number} text @param {string} [style] */
  function add(parent, tag, text, style = "") {
    const node = document.createElement(tag);
    node.textContent = String(text);
    node.className = style;
    parent.append(node);
    return node;
  }

  $("meta").textContent = "PHANTASM   /   " + current.rpm + " RPM   /   SEGMENT " + current.segment;
  $("heading").textContent = "Full sweep · " + effects.length + " effects";
  $("status").textContent = current.passed ? "Passed" : "Failed";
  $("status").className = current.passed ? "now" : "warn";
  $("count").textContent = " · " + number(current.frames) + " live draws";
  $("totals").textContent = current.spills + " spills · " + current.dma_overruns + " DMA overruns";
  $("current").textContent = build(current);
  $("limit").textContent = budget / 1000 + " ms limit";
  $("provenance").textContent = (previous ? [current, previous] : [current]).map(run => {
    const capture = run.build_source && run.build_source !== run.capture_source
      ? " · captured at " + short(run.capture_source) : "";
    return build(run) + capture + " · HEX " + run.image.hex.slice(0, 12) + " · " + run.ports.join(", ");
  }).join(" / ");
  $("sort").value = "peak_us";
  $("query").value = "";
  const deltaOption = /** @type {HTMLOptionElement} */ ($("sort").querySelector('[value="delta"]'));
  deltaOption.hidden = !previous;
  $("comparison").textContent = previous ? "Δ ms" : "Mean ms";
  for (const row of effects) row.delta = row.prior ? row.peak_us - row.prior.peak_us : null;

  function updateSelection() {
    for (const tr of Array.from($("list").rows)) {
      const active = String(Number(tr.dataset.id) === selected.index);
      tr.setAttribute("aria-selected", active);
      tr.querySelector("button")?.setAttribute("aria-current", active);
    }
  }

  function table() {
    const key = /** @type {SortKey} */ ($("sort").value);
    const query = $("query").value.trim().toLowerCase();
    const rows = effects.filter(r => r.effect.toLowerCase().includes(query));
    rows.sort((a, b) => key === "effect" ? a.effect.localeCompare(b.effect)
      : (b[key] ?? -Infinity) - (a[key] ?? -Infinity));
    $("list").replaceChildren();
    if (!rows.length) add(add($("list"), "tr", ""), "td", "No matching effects").colSpan = 4;
    for (const row of rows) {
      const tr = add($("list"), "tr", "");
      tr.dataset.id = String(row.index);
      add(add(tr, "td", ""), "button", row.effect);
      add(tr, "td", ms(row.peak_us), row.peak_us >= budget ? "warn" : "");
      add(tr, "td", previous ? (row.delta == null ? "—" : delta(row.delta)) : ms(row.mean_us));
      add(tr, "td", ms(row.p99_us));
      tr.onclick = () => show(row);
    }
    updateSelection();
  }

  /** @param {EffectRow} row */
  function show(row) {
    selected = row;
    updateSelection();
    $("title").textContent = row.effect;
    $("device").textContent = row.port + " · " + number(row.frames) + " live draws";
    $("previous").hidden = !row.prior;
    if (row.prior && previous) $("previous").textContent = build(previous);
    const warnings = [];
    if (previous && !row.prior) warnings.push("No previous capture for this effect.");
    if (row.prior && row.board_changed) warnings.push("Different Teensy boards.");
    if (row.prior && row.frames !== row.prior.frames) warnings.push("Different lengths. Only shared frames are overlaid.");
    $("warning").textContent = warnings.join(" ");
    $("stats").replaceChildren();
    const stats = [["Live peak", ms(row.peak_us)], row.delta != null ? ["Peak change", delta(row.delta)]
      : ["Mean draw", ms(row.mean_us)], ["Headroom", ms(budget - row.peak_us)]];
    for (const [label, value] of stats) {
      const stat = add($("stats"), "div", "");
      add(stat, "small", label);
      add(stat, "strong", value + " ms");
    }
    $("summary").replaceChildren();
    /** @param {DrawSeries} r @param {Run} run @param {string} style */
    const showSeries = (r, run, style) => {
      const tr = add($("summary"), "tr", "");
      add(tr, "td", build(run), style);
      for (const v of [ms(r.mean_us), ms(r.p99_us), ms(r.peak_us), r.frame, ms(r.setup_us), r.spills])
        add(tr, "td", v);
    };
    showSeries(row, current, "now");
    if (row.prior && previous) showSeries(row.prior, previous, "then");
    pos.min = "2";
    pos.max = String(row.frames + 1);
    pos.value = String(row.frame);
    boundaries = row.presets.length ? row.presets : row.profile?.switches ?? [];
    $("markers").hidden = !boundaries.length;
    if (row.presets.length) $("markers").textContent = "Preset holds · authored";
    else if (row.profile) $("markers").textContent = "Reference switches · " + short(row.profile.source);
    showIntervals(row);
    draw();
    showProfile(row.profile);
  }

  /** @param {EffectRow} row */
  function showIntervals(row) {
    $("intervals").hidden = !boundaries.length;
    $("interval-list").replaceChildren();
    if (!boundaries.length) return;
    $("interval-note").textContent = row.presets.length
      ? "Live draws from each authored hold start through the outgoing transition."
      : "Approximate grouping by switch frames from the separate instrumented run. Times come from the full sweep.";
    for (const {name, start, end, mean, p99, peak, frame} of presetIntervals(boundaries, row.trace, +pos.max)) {
      const tr = add($("interval-list"), "tr", "");
      for (const value of [name, start + "–" + end, ms(mean), ms(p99), ms(peak)])
        add(tr, "td", value);
      add(add(tr, "td", ""), "button", "Frame " + frame, "now").onclick = () => {
        pos.value = String(frame);
        draw();
      };
    }
  }

  function draw() {
    const ctx = canvas.getContext("2d"), d = window.devicePixelRatio || 1;
    if (!ctx) throw new Error("The frame chart requires a 2D canvas.");
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * d;
    canvas.height = h * d;
    ctx.scale(d, d);
    const r = selected, frame = Number(pos.value);
    const high = Math.max(budget, r.peak_us, r.prior?.peak_us || 0);
    /** @param {number} frame */
    const x = frame => 38 + (frame - 2) * (w - 50) / Math.max(1, r.frames - 1);
    /** @param {number} value */
    const y = value => h - 24 - (h - 44) * value / high;
    /** @param {number} x1 @param {number} y1 @param {number} x2 @param {number} y2 @param {string} color */
    const line = (x1, y1, x2, y2, color) => {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    ctx.font = "12px system-ui";
    ctx.fillStyle = "#afc6ce";
    for (let tick = 0; tick <= 4; tick++) {
      const v = tick * budget / 4;
      line(38, y(v), w - 12, y(v), v === budget ? limitColor : "#314854");
      ctx.fillText(String(v / 1000), 5, y(v) + 4);
    }
    ctx.fillText("ms", 5, 10);
    ctx.fillText("Frame 2", 38, h - 4);
    ctx.textAlign = "right";
    ctx.fillText(pos.max, w - 12, h - 4);
    ctx.setLineDash([2, 4]);
    for (const [start] of boundaries) {
      if (start > 2 && start <= +pos.max) line(x(start), 10, x(start), h - 24, "#adbdc9");
    }
    ctx.setLineDash([]);
    for (const series of r.prior ? [r.prior, r] : [r]) {
      ctx.beginPath();
      ctx.strokeStyle = series === r ? currentColor : previousColor;
      ctx.globalAlpha = series === r ? 0.9 : 0.65;
      ctx.lineWidth = 0.9;
      for (let j = 0; j < Math.min(r.frames, series.frames); ++j) ctx.lineTo(x(j + 2), y(series.trace[j]));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    line(x(frame), 10, x(frame), h - 24, "#fff");
    const us = r.trace[frame - 2], old = r.prior?.trace[frame - 2];
    pos.setAttribute("aria-valuetext", "Frame " + frame + ", draw time " + ms(us) + " milliseconds" +
      (old === undefined ? "" : ", previous build " + ms(old) + " milliseconds"));
    ctx.fillStyle = "white";
    ctx.beginPath();
    ctx.arc(x(frame), y(us), 3, 0, Math.PI * 2);
    ctx.fill();
    const text = $("readout");
    text.textContent = "Frame " + frame + "  ·  ";
    add(text, "b", ms(us) + " ms", "now");
    if (old !== undefined) {
      add(text, "span", "  /  " + ms(old) + " ms", "then");
      add(text, "span", "  Δ " + delta(us - old) + " ms");
    }
    for (let i = boundaries.length - 1; i >= 0; i--) {
      if (boundaries[i][0] > frame) continue;
      add(text, "small", (r.presets.length ? "  ·  " : "  ·  Ref. ") + boundaries[i][1]);
      break;
    }
    $("match").textContent = "Find frame " + frame;
    $("match").disabled = !selected.profile?.windows.some(win =>
      frame >= win.start && frame < win.start + win.times.length);
  }

  /** @param {Profile | null} profile */
  function showProfile(profile) {
    $("detail").hidden = !profile;
    $("source").textContent = profile ? "Instrumented · " + short(profile.source) : "";
    if (!profile) {
      $("origin").textContent = "No instrumented capture available. The full image records draw times only.";
      return;
    }
    const revision = profileRevision(profile.source, current);
    $("origin").textContent = "Separate capture from " + profile.file + ". " + revision;
    const picker = $("window");
    picker.replaceChildren();
    profile.windows.forEach((win, i) => {
      const end = win.start + win.times.length - 1;
      const peak = Math.max(...win.times);
      const kind = win.wall ? "wall" : "render";
      const option = add(picker, "option", "Frames " + win.start + "–" + end +
        " · " + ms(peak) + " ms " + kind + " peak");
      option.value = String(i);
    });
    const hottest = hottestWindow(profile.windows);
    $("hottest").hidden = hottest < 0;
    const showHottest = () => {
      picker.value = String(Math.max(0, hottest));
      showWindow();
    };
    $("hottest").onclick = showHottest;
    $("match").onclick = () => {
      picker.value = String(profile.windows.findIndex(w => +pos.value >= w.start && +pos.value < w.start + w.times.length));
      showWindow();
    };
    showHottest();
  }

  function showWindow() {
    const win = selected.profile?.windows[Number($("window").value)];
    if (!win) return;
    const root = win.rows.find(row => row[1] === "frame");
    if (!root) throw new Error("The counter window is missing the frame counter.");
    const rootCycles = root[2];
    const n = win.times.length;
    const roots = scopeTree(win.rows);
    /** @param {ScopeNode[]} nodes @param {number} depth */
    function renderScopes(nodes, depth) {
      nodes.sort((a, b) => b.cycles - a.cycles);
      for (const node of nodes) {
        const tr = add($("scope"), "tr", "");
        const label = add(tr, "td", "");
        label.style.paddingLeft = (6 + depth * 16) + "px";
        if (node.children.length) {
          const button = add(label, "button", (node.closed ? "▸ " : "▾ ") + node.name);
          button.setAttribute("aria-expanded", String(!node.closed));
          button.onclick = () => {
            node.closed = !node.closed;
            refresh(node);
          };
          node.button = button;
        } else {
          add(label, "span", "  " + node.name);
        }
        if (node.tags) add(label, "small", node.tags, "warn");
        const share = 100 * node.cycles / rootCycles;
        add(tr, "td", share.toFixed(1) + "%", "bar").style.setProperty("--share", Math.min(100, share) + "%");
        add(tr, "td", ms(node.us / n));
        add(tr, "td", (node.calls / n).toFixed(2));
        add(tr, "td", number(Math.round(node.cycles / n)));
        if (!node.closed) renderScopes(node.children, depth + 1);
      }
    }
    /** @param {ScopeNode} [focus] */
    function refresh(focus) {
      $("scope").replaceChildren();
      renderScopes(roots, 0);
      focus?.button?.focus({preventScroll:true});
    }
    refresh();
    $("method").textContent = "Averages over " + n + " draws. Each parent includes its children. " +
      "Shares use the frame counter, including buffer waits. " +
      "Mixed parents and repeated names retain the firmware’s labels.";
  }

  $("sort").onchange = $("query").oninput = table;
  $("window").onchange = showWindow;
  pos.oninput = draw;
  $("peak").onclick = () => { pos.value = String(selected.frame); draw(); };
  canvas.onpointermove = canvas.onpointerdown = e => {
    pos.value = String(2 + Math.round((e.offsetX - 38) / (canvas.clientWidth - 50) * (selected.frames - 1)));
    draw();
  };
  window.onresize = draw;
  table();
  show(selected);
}

let selection = 0;

/** @param {() => Promise<Sweep>} read */
async function load(read) {
  const id = ++selection;
  try {
    const data = await read();
    if (id !== selection) return;
    render(data);
    $("failure").textContent = "";
  } catch (error) {
    if (id === selection) $("failure").textContent = "Could not load sweep. " + (error instanceof Error ? error.message : String(error));
  }
}

$("open").onclick = () => $("file").click();
$("file").onchange = () => {
  const file = $("file").files?.[0];
  if (file) load(async () => JSON.parse(await file.text()));
  $("file").value = "";
};

load(async () => {
  const embedded = document.getElementById("embedded-sweep");
  if (embedded) return JSON.parse(embedded.textContent ?? "");
  const response = await fetch("./profiler.json", {cache: "no-cache"});
  if (!response.ok) throw new Error("Use Open sweep to choose a report.json.");
  return response.json();
});
