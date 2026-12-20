(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  const el = (id) => document.getElementById(id);
  const axis = el('axis');
  const plot = el('plot');
  const scroller = el('scroller');
  const filterInput = el('filter');
  const windowSelect = el('window');

  const GUTTER = 88; // width of the channel-name column
  const AXIS_HEIGHT = 36;
  const ROW_MIN = 18;
  const PRESETS = [1, 2, 5, 10, 20, 30, 60, 120, 300, 600];
  const MARK_COLOURS = 6;

  const saved = vscode.getState() || {};
  let header = null;
  let annotations = [];
  const markColour = new Map(); // annotation text -> palette slot
  let visible = []; // signals shown, after the channel filter
  let series = new Map(); // signal index -> most recent data for it
  let start = 0; // left edge of the view, in seconds
  let windowSec = 10; // seconds shown across the view
  let zoom = 1; // amplitude multiplier applied on top of the automatic scale
  const baseScale = new Map(); // unit -> signal range that fits one row at zoom 1
  let requestId = 0;
  let requestQueued = false;
  let drawQueued = false;
  let wheelTravel = 0;
  let rowHeight = ROW_MIN;

  const colour = (name) => getComputedStyle(document.body).getPropertyValue(name).trim();
  const plotWidth = () => Math.max(100, scroller.clientWidth - GUTTER);
  const xOf = (t) => GUTTER + ((t - start) / windowSec) * plotWidth();

  // Round to the nearest 1, 2 or 5 times a power of ten.
  function nice(value) {
    if (!(value > 0) || !Number.isFinite(value)) return 1;
    const power = Math.pow(10, Math.floor(Math.log10(value)));
    const fraction = value / power;
    return (fraction < 1.5 ? 1 : fraction < 3.5 ? 2 : fraction < 7.5 ? 5 : 10) * power;
  }

  function formatNumber(value) {
    const abs = Math.abs(value);
    if (abs >= 100 || abs === 0) return value.toFixed(0);
    if (abs >= 10) return value.toFixed(1);
    if (abs >= 1) return value.toFixed(2);
    return value.toPrecision(2);
  }

  function formatTime(t, step) {
    const decimals = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step) - 1e-9));
    if (header.duration < 120) return `${t.toFixed(decimals)} s`;
    const rounded = Number(t.toFixed(decimals));
    const hours = Math.floor(rounded / 3600);
    const minutes = Math.floor((rounded % 3600) / 60);
    const seconds = (rounded - hours * 3600 - minutes * 60).toFixed(decimals).padStart(decimals ? decimals + 3 : 2, '0');
    return header.duration >= 3600
      ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
      : `${minutes}:${seconds}`;
  }

  function formatDuration(seconds) {
    if (seconds < 120) return `${formatNumber(seconds)} s`;
    if (seconds < 7200) return `${formatNumber(seconds / 60)} min`;
    return `${formatNumber(seconds / 3600)} h`;
  }

  function saveState() {
    vscode.setState({ start, windowSec, zoom, filter: filterInput.value });
  }

  function clampStart() {
    start = Math.max(0, Math.min(start, header.duration - windowSec));
  }

  function fillWindowOptions() {
    const options = PRESETS.filter((s) => s < header.duration).map((s) => [s, `${s} s`]);
    options.push([header.duration, `All (${formatDuration(header.duration)})`]);
    windowSelect.replaceChildren(
      ...options.map(([value, label]) => {
        const option = document.createElement('option');
        option.value = String(value);
        option.textContent = label;
        return option;
      })
    );
  }

  function setWindow(seconds, anchor) {
    const values = Array.from(windowSelect.options, (o) => Number(o.value));
    const next = values.reduce((best, v) => (Math.abs(v - seconds) < Math.abs(best - seconds) ? v : best), values[0]);
    // Keep the moment under `anchor` (0 = left edge, 1 = right edge) in place.
    const pivot = start + windowSec * anchor;
    windowSec = next;
    start = pivot - windowSec * anchor;
    windowSelect.value = String(next);
    clampStart();
    requestData();
  }

  function stepWindow(direction, anchor) {
    const values = Array.from(windowSelect.options, (o) => Number(o.value));
    const at = values.indexOf(windowSec);
    const next = values[Math.max(0, Math.min(values.length - 1, at + direction))];
    if (next !== windowSec) setWindow(next, anchor);
  }

  function pan(fraction) {
    start += windowSec * fraction;
    clampStart();
    requestData();
  }

  function setZoom(factor) {
    zoom = Math.max(1 / 512, Math.min(512, zoom * factor));
    saveState();
    queueDraw();
  }

  function applyFilter() {
    const terms = filterInput.value.toLowerCase().split(/[\s,]+/).filter(Boolean);
    visible = header.signals.filter(
      (s) => terms.length === 0 || terms.some((term) => s.label.toLowerCase().includes(term))
    );
  }

  function requestData() {
    if (!header || requestQueued) return;
    requestQueued = true;
    requestAnimationFrame(() => {
      requestQueued = false;
      saveState();
      draw(); // move what we already have straight away
      requestId += 1;
      vscode.postMessage({
        type: 'window',
        id: requestId,
        start,
        duration: windowSec,
        points: Math.round(plotWidth()),
        channels: visible.map((s) => s.index),
      });
    });
  }

  function queueDraw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      draw();
    });
  }

  // Centre each trace on its own average and, the first time a unit is seen,
  // choose a row scale that fits the typical signal with some headroom.
  function prepare(channels) {
    const spreads = new Map();
    for (const c of channels) {
      const values = c.mode === 'raw' ? c.y : c.min.concat(c.max);
      let sum = 0;
      for (const v of values) sum += v;
      c.mean = values.length ? sum / values.length : 0;

      const signal = header.signals.find((s) => s.index === c.index);
      if (!signal || baseScale.has(signal.unit)) continue;
      const sorted = Float64Array.from(values).sort();
      const spread = sorted[Math.floor(sorted.length * 0.95)] - sorted[Math.floor(sorted.length * 0.05)];
      if (!spreads.has(signal.unit)) spreads.set(signal.unit, []);
      spreads.get(signal.unit).push(spread);
    }
    for (const [unit, list] of spreads) {
      list.sort((a, b) => a - b);
      baseScale.set(unit, nice(list[Math.floor(list.length / 2)]));
    }
  }

  const rowScale = (signal) => (baseScale.get(signal.unit) || 1) / zoom;

  function sizeCanvas(canvas, width, height) {
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return ctx;
  }

  function draw() {
    if (!header) return;
    const width = scroller.clientWidth;
    const rows = visible.length;
    rowHeight = Math.max(ROW_MIN, Math.floor(scroller.clientHeight / Math.max(1, rows)));
    const height = Math.max(1, rows * rowHeight);
    const span = plotWidth();
    const fg = colour('--fg');
    const muted = colour('--muted');
    const grid = colour('--grid');
    const font = getComputedStyle(document.body).font;

    const ctx = sizeCanvas(plot, width, height);
    const top = sizeCanvas(axis, width, AXIS_HEIGHT);
    ctx.font = font;
    top.font = font;
    top.textBaseline = 'middle';

    // Time grid and tick labels.
    const step = nice(windowSec / Math.max(2, span / 110));
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    top.fillStyle = muted;
    top.textAlign = 'center';
    for (let k = Math.ceil(start / step - 1e-9); k * step <= start + windowSec + 1e-9; k++) {
      const x = Math.round(xOf(k * step)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
      const label = formatTime(k * step, step);
      const half = top.measureText(label).width / 2;
      top.fillText(label, Math.min(x, width - half - 4), AXIS_HEIGHT - 10);
    }

    // Event markers: a line at the onset, light shading for the duration.
    top.textAlign = 'left';
    let labelEnd = GUTTER;
    for (const mark of annotations) {
      if (mark.onset > start + windowSec) break;
      if (mark.onset + mark.duration < start) continue;
      const tone = colour(`--mark-${(markColour.get(mark.text) % MARK_COLOURS) + 1}`);
      const x0 = Math.max(GUTTER, xOf(mark.onset));
      const x1 = Math.min(width, xOf(mark.onset + mark.duration));
      ctx.fillStyle = tone;
      if (x1 > x0) {
        ctx.globalAlpha = 0.08;
        ctx.fillRect(x0, 0, x1 - x0, height);
      }
      if (mark.onset >= start) {
        ctx.globalAlpha = 0.8;
        ctx.fillRect(Math.round(x0), 0, 1, height);
        if (x0 >= labelEnd) {
          top.fillStyle = tone;
          top.fillText(mark.text, x0 + 2, 10);
          labelEnd = x0 + top.measureText(mark.text).width + 10;
        }
      }
      ctx.globalAlpha = 1;
    }

    // Traces. Only the rows scrolled into view are drawn.
    const firstRow = Math.max(0, Math.floor(scroller.scrollTop / rowHeight) - 2);
    const lastRow = Math.min(rows - 1, Math.ceil((scroller.scrollTop + scroller.clientHeight) / rowHeight) + 2);
    ctx.save();
    ctx.beginPath();
    ctx.rect(GUTTER, 0, span, height);
    ctx.clip();
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    for (let row = firstRow; row <= lastRow; row++) {
      const c = series.get(visible[row].index);
      if (!c) continue;
      const base = (row + 0.5) * rowHeight;
      const perUnit = rowHeight / rowScale(visible[row]);
      const perSecond = span / windowSec;
      const x0 = GUTTER + (c.t0 - start) * perSecond;
      ctx.beginPath();
      if (c.mode === 'raw') {
        for (let k = 0; k < c.y.length; k++) {
          const x = x0 + k * c.dt * perSecond;
          const y = base - (c.y[k] - c.mean) * perUnit;
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      } else {
        for (let k = 0; k < c.min.length; k++) {
          const x = x0 + (k + 0.5) * c.dt * perSecond;
          const low = base - (c.min[k] - c.mean) * perUnit;
          const high = base - (c.max[k] - c.mean) * perUnit;
          if (k === 0) ctx.moveTo(x, low);
          else ctx.lineTo(x, low);
          ctx.lineTo(x, high);
        }
      }
      ctx.stroke();
    }
    ctx.restore();

    // Channel names.
    ctx.fillStyle = muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let row = firstRow; row <= lastRow; row++) {
      ctx.fillText(visible[row].label, GUTTER - 10, (row + 0.5) * rowHeight, GUTTER - 14);
    }

    updateScaleLabel();
  }

  function updateScaleLabel() {
    const counts = new Map();
    for (const s of visible) counts.set(s.unit, (counts.get(s.unit) || 0) + 1);
    const units = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    if (units.length === 0 || !baseScale.has(units[0][0])) {
      el('scale').textContent = '';
      return;
    }
    const [unit] = units[0];
    const value = `${formatNumber(baseScale.get(unit) / zoom)} ${unit || 'units'}`;
    el('scale').textContent = `${value} / row`;
    el('scale').title =
      units.length > 1
        ? 'Signal range that fits in one row (for the most common unit; other units are scaled separately)'
        : 'Signal range that fits in one row';
  }

  function describe() {
    const rates = [...new Set(header.signals.map((s) => s.sampleRate))].sort((a, b) => a - b);
    const rate =
      rates.length === 1
        ? `${formatNumber(rates[0])} Hz`
        : `${formatNumber(rates[0])}-${formatNumber(rates[rates.length - 1])} Hz`;
    const parts = [
      header.format,
      `${header.signals.length} signal${header.signals.length === 1 ? '' : 's'}`,
      rate,
      formatDuration(header.duration),
    ];
    if (annotations.length) parts.push(`${annotations.length} event markers`);
    if (header.startTime) parts.push(`recorded ${header.startTime}`);
    if (header.discontinuous) parts.push('recording has gaps, shown here as continuous');
    el('info').textContent = parts.join('  ·  ');
  }

  function showError(message) {
    el('error').textContent = message;
    el('error').hidden = false;
  }

  function hover(event) {
    if (!header || visible.length === 0) return;
    const box = plot.getBoundingClientRect();
    const x = event.clientX - box.left;
    const row = Math.floor((event.clientY - box.top) / rowHeight);
    if (x < GUTTER || row < 0 || row >= visible.length) {
      el('status').textContent = '';
      return;
    }
    const t = start + ((x - GUTTER) / plotWidth()) * windowSec;
    const signal = visible[row];
    const c = series.get(signal.index);
    let reading = '';
    if (c) {
      const k = Math.round((t - c.t0) / c.dt - (c.mode === 'raw' ? 0 : 0.5));
      const count = c.mode === 'raw' ? c.y.length : c.min.length;
      if (k >= 0 && k < count) {
        reading =
          c.mode === 'raw'
            ? `  ${formatNumber(c.y[k])} ${signal.unit}`
            : `  ${formatNumber(c.min[k])} to ${formatNumber(c.max[k])} ${signal.unit}`;
      }
    }
    el('status').textContent = `${formatTime(t, windowSec / 1000)}  ${signal.label}${reading}`;
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'error') {
      showError(msg.message);
    } else if (msg.type === 'init') {
      header = msg.header;
      // Some recordings pad short names with dots ("C3.."); drop the padding.
      for (const s of header.signals) s.label = s.label.replace(/\.+$/, '') || s.label;
      annotations = msg.annotations;
      for (const mark of annotations) {
        if (!markColour.has(mark.text)) markColour.set(mark.text, markColour.size);
      }
      if (header.signals.length === 0 || !(header.duration > 0)) {
        showError('This file contains no signal data to display.');
        return;
      }
      fillWindowOptions();
      filterInput.value = typeof saved.filter === 'string' ? saved.filter : '';
      zoom = saved.zoom > 0 ? saved.zoom : 1;
      start = saved.start >= 0 ? saved.start : 0;
      windowSec = Math.min(10, header.duration);
      applyFilter();
      describe();
      setWindow(saved.windowSec > 0 ? saved.windowSec : windowSec, 0);
    } else if (msg.type === 'data' && msg.id === requestId) {
      prepare(msg.channels);
      series = new Map(msg.channels.map((c) => [c.index, c]));
      draw();
    }
  });

  el('prev').addEventListener('click', () => pan(-0.5));
  el('next').addEventListener('click', () => pan(0.5));
  el('smaller').addEventListener('click', () => setZoom(1 / 1.5));
  el('larger').addEventListener('click', () => setZoom(1.5));
  windowSelect.addEventListener('change', () => setWindow(Number(windowSelect.value), 0.5));
  filterInput.addEventListener('input', () => {
    if (!header) return;
    applyFilter();
    scroller.scrollTop = 0;
    requestData();
  });

  document.addEventListener('keydown', (event) => {
    if (!header || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
    const actions = {
      ArrowLeft: () => pan(event.shiftKey ? -1 : -0.25),
      ArrowRight: () => pan(event.shiftKey ? 1 : 0.25),
      ArrowUp: () => setZoom(1.5),
      ArrowDown: () => setZoom(1 / 1.5),
      Home: () => pan(-Infinity),
      End: () => pan(Infinity),
      '+': () => stepWindow(-1, 0.5),
      '=': () => stepWindow(-1, 0.5),
      '-': () => stepWindow(1, 0.5),
    };
    const action = actions[event.key];
    if (action) {
      event.preventDefault();
      action();
    }
  });

  // Sideways scrolling (or Shift + wheel) moves through time; Ctrl/Cmd + wheel
  // changes how many seconds fit on screen; plain vertical scrolling moves
  // through the channel list.
  scroller.addEventListener(
    'wheel',
    (event) => {
      if (!header) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        wheelTravel += event.deltaY;
        if (Math.abs(wheelTravel) >= 60) {
          const box = plot.getBoundingClientRect();
          const anchor = Math.max(0, Math.min(1, (event.clientX - box.left - GUTTER) / plotWidth()));
          stepWindow(wheelTravel > 0 ? 1 : -1, anchor);
          wheelTravel = 0;
        }
      } else if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault();
        const delta = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
        start += (delta / plotWidth()) * windowSec;
        clampStart();
        requestData();
      }
    },
    { passive: false }
  );

  // Drag to move through time.
  let drag = null;
  scroller.addEventListener('pointerdown', (event) => {
    if (!header || event.button !== 0 || event.target !== plot) return;
    drag = { x: event.clientX, start };
    scroller.setPointerCapture(event.pointerId);
    scroller.classList.add('dragging');
  });
  scroller.addEventListener('pointermove', (event) => {
    if (drag) {
      start = drag.start - ((event.clientX - drag.x) / plotWidth()) * windowSec;
      clampStart();
      requestData();
    } else {
      hover(event);
    }
  });
  const endDrag = () => {
    drag = null;
    scroller.classList.remove('dragging');
  };
  scroller.addEventListener('pointerup', endDrag);
  scroller.addEventListener('pointercancel', endDrag);
  scroller.addEventListener('pointerleave', () => {
    el('status').textContent = '';
  });

  scroller.addEventListener('scroll', queueDraw);
  new ResizeObserver(() => requestData()).observe(scroller);
  // Redraw when the editor theme changes.
  new MutationObserver(queueDraw).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  vscode.postMessage({ type: 'ready' });
})();
