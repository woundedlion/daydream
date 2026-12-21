/*
 * Required Notice: Copyright 2025 Gabriel Levy. All rights reserved.
 * Licensed under the Polyform Noncommercial License 1.0.0
 */

const $ = id => document.getElementById(id);

/**
 * @param {[number, string][]} boundaries Preset labels paired with their start frames, in playback order.
 * @param {number[]} trace Draw times in microseconds starting at frame 2.
 * @param {number} lastFrame Last scheduled frame in the trace.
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

function render({current, previous, effects}) {
  if (!Number.isSafeInteger(current?.limit_exclusive_us) || current.limit_exclusive_us <= 0 ||
      !Array.isArray(effects) || !effects.length ||
      !effects.every(row => Array.isArray(row.trace) && row.frames > 0 && row.trace.length === row.frames))
    throw new Error("Choose a Phantasm report.json produced by phantasm_report.py.");
  document.querySelector(".workspace").hidden = false;
  const ms = us => (us / 1000).toFixed(3);
  const delta = us => (us > 0 ? "+" : "") + ms(us);
  const number = n => n.toLocaleString("en-US");
  const short = sha => sha.slice(0, 9);
  const build = run => short(run.build_source || run.capture_source);
  const budget = current.limit_exclusive_us;
  const canvas = $("chart"), pos = $("pos");
  let selected, boundaries;

  function add(parent, tag, text, style = "") {
    const node = document.createElement(tag);
    node.textContent = text;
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
  $("provenance").textContent = [current, previous].filter(Boolean).map(run => {
    const capture = run.build_source && run.build_source !== run.capture_source
      ? " · captured at " + short(run.capture_source) : "";
    return build(run) + capture + " · HEX " + run.image.hex.slice(0, 12) + " · " + run.ports.join(", ");
  }).join(" / ");
  $("sort").value = "peak_us";
  $("query").value = "";
  $("sort").querySelector('[value="delta"]').hidden = !previous;
  $("comparison").textContent = previous ? "Δ ms" : "Mean ms";
  for (const row of effects) row.delta = row.prior ? row.peak_us - row.prior.peak_us : null;

  function table() {
    const key = $("sort").value;
    const query = $("query").value.trim().toLowerCase();
    const rows = effects.filter(r => r.effect.toLowerCase().includes(query));
    rows.sort((a, b) => key === "effect" ? a.effect.localeCompare(b.effect)
      : (b[key] ?? -Infinity) - (a[key] ?? -Infinity));
    $("list").replaceChildren();
    if (!rows.length) add(add($("list"), "tr", ""), "td", "No matching effects").colSpan = 4;
    for (const row of rows) {
      const tr = add($("list"), "tr", "");
      tr.dataset.id = row.index;
      tr.setAttribute("aria-selected", row === selected);
      add(add(tr, "td", ""), "button", row.effect);
      add(tr, "td", ms(row.peak_us), row.peak_us >= budget ? "warn" : "");
      add(tr, "td", previous ? (row.prior ? delta(row.delta) : "—") : ms(row.mean_us));
      add(tr, "td", ms(row.p99_us));
      tr.onclick = () => show(row);
    }
  }

  function show(row) {
    selected = row;
    for (const tr of $("list").rows) tr.setAttribute("aria-selected", Number(tr.dataset.id) === row.index);
    $("title").textContent = row.effect;
    $("device").textContent = row.port + " · " + number(row.frames) + " live draws";
    $("previous").hidden = !row.prior;
    if (row.prior) $("previous").textContent = build(previous);
    const warnings = [];
    if (previous && !row.prior) warnings.push("No previous capture for this effect.");
    if (row.prior && row.board_changed) warnings.push("Different Teensy boards.");
    if (row.prior && row.frames !== row.prior.frames) warnings.push("Different lengths. Only shared frames are overlaid.");
    $("warning").textContent = warnings.join(" ");
    $("stats").replaceChildren();
    const stats = [["Live peak", ms(row.peak_us)], row.prior ? ["Peak change", delta(row.delta)]
      : ["Mean draw", ms(row.mean_us)], ["Headroom", ms(budget - row.peak_us)]];
    for (const [label, value] of stats) {
      const stat = add($("stats"), "div", "");
      add(stat, "small", label);
      add(stat, "strong", value + " ms");
    }
    $("summary").replaceChildren();
    for (const r of [row, row.prior].filter(Boolean)) {
      const tr = add($("summary"), "tr", "");
      add(tr, "td", build(r === row ? current : previous), r === row ? "now" : "then");
      for (const v of [ms(r.mean_us), ms(r.p99_us), ms(r.peak_us), r.frame, ms(r.setup_us), r.spills])
        add(tr, "td", v);
    }
    pos.min = 2;
    pos.max = row.frames + 1;
    pos.value = row.frame;
    boundaries = row.presets.length ? row.presets : row.profile?.switches || [];
    $("markers").hidden = !boundaries.length;
    if (boundaries.length) $("markers").textContent = row.presets.length ? "Preset holds · authored"
      : "Reference switches · " + short(row.profile.source);
    showIntervals(row);
    draw();
    showProfile(row.profile);
  }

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
        pos.value = frame;
        draw();
      };
    }
  }

  function draw() {
    const ctx = canvas.getContext("2d"), d = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * d;
    canvas.height = h * d;
    ctx.scale(d, d);
    const r = selected, frame = Number(pos.value);
    const high = Math.max(budget, r.peak_us, r.prior?.peak_us || 0);
    const x = f => 38 + (f - 2) * (w - 50) / Math.max(1, r.frames - 1);
    const y = v => h - 24 - (h - 44) * v / high;
    function line(x1, y1, x2, y2, color) {
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.font = "12px system-ui";
    ctx.fillStyle = "#afc6ce";
    for (let tick = 0; tick <= 4; tick++) {
      const v = tick * budget / 4;
      line(38, y(v), w - 12, y(v), v === budget ? "#ffbd6d" : "#314854");
      ctx.fillText(v / 1000, 5, y(v) + 4);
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
    for (const series of [r.prior, r].filter(Boolean)) {
      ctx.beginPath();
      ctx.strokeStyle = series === r ? "#74ead0" : "#c7a9ff";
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
    const preset = boundaries.findLast(([start]) => start <= frame);
    if (preset) add(text, "small", (r.presets.length ? "  ·  " : "  ·  Ref. ") + preset[1]);
    $("match").textContent = "Find frame " + frame;
    $("match").disabled = !selected.profile?.windows.some(win =>
      frame >= win.start && frame < win.start + win.times.length);
  }

  function showProfile(profile) {
    $("detail").hidden = !profile;
    $("source").textContent = profile ? "Instrumented · " + short(profile.source) : "";
    $("origin").textContent = profile
      ? "Separate capture from " + profile.file + ". " +
        (profile.source === current.capture_source ? "Same source, instrumented firmware."
          : "Different revision. Frame numbers are for reference only.")
      : "No instrumented capture available. The full image records draw times only.";
    if (!profile) return;
    const picker = $("window");
    picker.replaceChildren();
    let best = 0, max = -1;
    profile.windows.forEach((win, i) => {
      const end = win.start + win.times.length - 1;
      const peak = Math.max(...win.times);
      const kind = win.wall ? "wall" : "render";
      const option = add(picker, "option", "Frames " + win.start + "–" + end +
        " · " + ms(peak) + " ms " + kind + " peak");
      option.value = i;
      if (win.start > 1 && peak > max) {
        best = i;
        max = peak;
      }
    });
    $("hottest").hidden = max < 0;
    $("hottest").onclick = () => {
      picker.value = best;
      showWindow();
    };
    $("match").onclick = () => {
      picker.value = profile.windows.findIndex(w => +pos.value >= w.start && +pos.value < w.start + w.times.length);
      showWindow();
    };
    $("hottest").onclick();
  }

  function showWindow() {
    const win = selected.profile.windows[$("window").value];
    const root = win.rows.find(row => row[1] === "frame")[2];
    const n = win.times.length;
    const stack = [], roots = [];
    for (const [indent, name, cycles, calls, tags, us] of win.rows) {
      const node = {indent, name, cycles, calls, tags, us, children:[]};
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();
      (stack.at(-1)?.children || roots).push(node);
      stack.push(node);
    }
    function render(nodes, depth) {
      nodes.sort((a, b) => b.cycles - a.cycles);
      for (const node of nodes) {
        const tr = add($("scope"), "tr", "");
        const label = add(tr, "td", "");
        label.style.paddingLeft = (6 + depth * 16) + "px";
        if (node.children.length) {
          const button = add(label, "button", (node.closed ? "▸ " : "▾ ") + node.name);
          button.setAttribute("aria-expanded", !node.closed);
          button.onclick = () => {
            node.closed = !node.closed;
            refresh(node);
          };
          node.button = button;
        } else {
          add(label, "span", "  " + node.name);
        }
        if (node.tags) add(label, "small", node.tags, "warn");
        const share = 100 * node.cycles / root;
        add(tr, "td", share.toFixed(1) + "%", "bar").style.setProperty("--share", Math.min(100, share) + "%");
        add(tr, "td", ms(node.us / n));
        add(tr, "td", (node.calls / n).toFixed(2));
        add(tr, "td", number(Math.round(node.cycles / n)));
        if (!node.closed) render(node.children, depth + 1);
      }
    }
    function refresh(focus) {
      $("scope").replaceChildren();
      render(roots, 0);
      focus?.button.focus({preventScroll:true});
    }
    refresh();
    $("method").textContent = "Averages over " + n + " draws. Each parent includes its children. " +
      "Shares use the frame counter, including buffer waits. " +
      "Mixed parents and repeated names retain the firmware’s labels.";
  }

  $("sort").onchange = $("query").oninput = table;
  $("window").onchange = showWindow;
  pos.oninput = draw;
  $("peak").onclick = () => { pos.value = selected.frame; draw(); };
  canvas.onpointermove = canvas.onpointerdown = e => {
    pos.value = 2 + Math.round((e.offsetX - 38) / (canvas.clientWidth - 50) * (selected.frames - 1));
    draw();
  };
  window.onresize = draw;
  table();
  show(effects.find(r => r.effect === location.hash.slice(1)) || effects.find(r => r.effect === current.worst) || effects[0]);
}

let selection = 0;

async function load(read) {
  const id = ++selection;
  try {
    const data = await read();
    if (id !== selection) return;
    render(data);
    $("failure").textContent = "";
  } catch (error) {
    if (id === selection) $("failure").textContent = "Could not load sweep. " + error.message;
  }
}

$("open").onclick = () => $("file").click();
$("file").onchange = () => {
  const file = $("file").files[0];
  if (file) load(async () => JSON.parse(await file.text()));
  $("file").value = "";
};

load(async () => {
  const embedded = $("embedded-sweep");
  if (embedded) return JSON.parse(embedded.textContent);
  const response = await fetch("./profiler.json", {cache: "no-cache"});
  if (!response.ok) throw new Error("Use Open sweep to choose a report.json.");
  return response.json();
});
