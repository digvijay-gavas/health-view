// One parameter's own graph (VB-012, VB-014), opened from the range lane: its readings over time
// with the range shaded and the lower and upper limits drawn, the chosen reading marked. Drag to
// pan, wheel or pinch to zoom (time only; values keep one scale), tap another reading to choose
// it. Built as SVG; no data leaves the page.
import {describeRange} from './ranges.js';
import {dateFromDay, positionOf} from './timeline.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attributes = {}, text) => {
  const element = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text !== undefined) element.textContent = text;
  return element;
};
const short = new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC'});
const full = new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'});
const number = value => String(Number(value.toPrecision(4)));
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export const describeDay = day => full.format(new Date(dateFromDay(day)));

const WIDTH = 340, HEIGHT = 240, LEFT = 44, RIGHT = 14, UPPER = 16, LOWER = 26;

// Draws the graph into `container` and keeps it interactive. onSelect(point) is called when the
// owner taps another reading. Returns {select, zoomIn, zoomOut, reset}.
export function mountParameterChart(container, series, selected, {onSelect} = {}) {
  const points = series.points.map(p => ({...p, day: positionOf(p.fact)})).filter(p => Number.isFinite(p.measurement.value));
  const range = selected.range, unit = selected.measurement.unit ?? '';
  const values = points.map(p => p.measurement.value);
  let top = Math.max(range.high ?? -Infinity, ...values), bottom = Math.min(range.low ?? Infinity, ...values);
  const pad = (top - bottom || Math.abs(top) || 1) * .12;
  top += pad; bottom -= pad;
  const first = Math.min(...points.map(p => p.day)), last = Math.max(...points.map(p => p.day));
  // The whole history, with a margin so the end readings are not on the edge.
  const margin = Math.max(3, (last - first) * .06);
  const whole = {from: first - margin, to: last + margin};
  let view = {...whole};
  let current = points.find(p => p.fact === selected.fact && p.measurement === selected.measurement) ?? selected;
  const minSpan = 4, maxSpan = Math.max(60, (whole.to - whole.from) * 4);

  const plotWidth = WIDTH - LEFT - RIGHT;
  const x = day => LEFT + (day - view.from) / (view.to - view.from) * plotWidth;
  const y = value => UPPER + (top - value) / (top - bottom) * (HEIGHT - UPPER - LOWER);
  const isCurrent = p => p.fact === current.fact && p.measurement === current.measurement;

  const chart = svg('svg', {viewBox: `0 0 ${WIDTH} ${HEIGHT}`, class: 'param-svg', role: 'group',
    'aria-label': series.name + ' over time; range ' + describeRange(range, unit) + '. Drag to move, pinch or wheel to zoom.'});
  container.replaceChildren(chart);
  let moved = false;

  function draw() {
    chart.replaceChildren();
    const defs = svg('defs'), clip = svg('clipPath', {id: 'param-clip'});
    clip.append(svg('rect', {x: LEFT, y: 0, width: plotWidth, height: HEIGHT}));
    defs.append(clip);
    chart.append(defs);
    const plot = svg('g', {'clip-path': 'url(#param-clip)'});
    // The range, shaded, between its lower and upper limit lines.
    if (range.low !== null || range.high !== null) {
      const yTop = y(range.high ?? top), yBottom = y(range.low ?? bottom);
      plot.append(svg('rect', {class: 'band', x: LEFT, y: yTop, width: plotWidth, height: Math.max(0, yBottom - yTop)}));
    }
    for (const [limit, name] of [[range.low, 'low'], [range.high, 'high']]) {
      if (limit === null) continue;
      chart.append(svg('line', {class: 'limit', x1: LEFT, x2: WIDTH - RIGHT, y1: y(limit), y2: y(limit)}),
        svg('text', {class: 'axis limit-value', x: LEFT - 6, y: y(limit) + 4, 'text-anchor': 'end'}, number(limit)),
        svg('text', {class: 'limit-name', x: WIDTH - RIGHT - 2, y: y(limit) + (name === 'high' ? -5 : 13), 'text-anchor': 'end'}, name + ' limit'));
    }
    chart.append(svg('text', {class: 'axis', x: LEFT - 6, y: UPPER + 4, 'text-anchor': 'end'}, unit.slice(0, 8)),
      svg('text', {class: 'axis', x: LEFT, y: HEIGHT - 8}, short.format(new Date(dateFromDay(view.from)))),
      svg('text', {class: 'axis', x: WIDTH - RIGHT, y: HEIGHT - 8, 'text-anchor': 'end'}, short.format(new Date(dateFromDay(view.to)))));
    // A guide at the chosen reading's date.
    const guideX = x(current.day ?? positionOf(current.fact));
    plot.append(svg('line', {class: 'guide', x1: guideX, x2: guideX, y1: UPPER, y2: HEIGHT - LOWER}));
    if (points.length > 1) plot.append(svg('polyline', {class: 'line', stroke: series.colour,
      points: points.map(p => x(p.day) + ',' + y(p.measurement.value)).join(' ')}));
    for (const p of points) {
      const chosen = isCurrent(p);
      plot.append(svg('circle', {cx: x(p.day), cy: y(p.measurement.value), r: chosen ? 6.5 : 4.5,
        fill: p.side ? series.colour : 'var(--panel)', stroke: series.colour, 'stroke-width': 2, ...(chosen ? {class: 'selected'} : {})}));
      // A larger invisible target, so a finger can choose a reading.
      const label = number(p.measurement.value) + (unit ? ' ' + unit : '') + ' · ' + describeDay(p.day);
      const target = svg('circle', {class: 'param-point', cx: x(p.day), cy: y(p.measurement.value), r: 13, tabindex: 0, role: 'button', 'aria-label': label});
      target.append(svg('title', {}, label));
      target.addEventListener('click', event => { event.stopPropagation(); if (!moved) choose(p); });
      target.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(p); } });
      plot.append(target);
    }
    chart.append(plot);
    // The chosen reading, labelled beside its dot.
    const cx = guideX, cy = y(current.measurement.value);
    if (cx >= LEFT && cx <= WIDTH - RIGHT) {
      const anchor = cx > WIDTH * .62 ? 'end' : 'start';
      chart.append(svg('text', {class: 'callout', x: cx + (anchor === 'end' ? -10 : 10), y: cy < UPPER + 18 ? cy + 18 : cy - 10, 'text-anchor': anchor},
        number(current.measurement.value) + (unit ? ' ' + unit : '')));
    }
  }
  function choose(p) {
    current = p;
    draw();
    onSelect?.(p);
  }
  // Zoom around a day, keeping that day where it is on screen.
  function zoomAround(base, factor, aroundDay) {
    const span = clamp((base.to - base.from) * factor, minSpan, maxSpan);
    const share = (aroundDay - base.from) / (base.to - base.from);
    view = {from: aroundDay - share * span, to: aroundDay - share * span + span};
    draw();
  }
  const dayAt = (clientX, base = view) => {
    const box = chart.getBoundingClientRect();
    return base.from + ((clientX - box.left) / box.width * WIDTH - LEFT) / plotWidth * (base.to - base.from);
  };

  // Drag with one pointer to move through time, pinch with two to zoom, wheel to zoom.
  const pointers = new Map();
  let start = null;
  const restart = () => { start = {view: {...view}, xs: new Map(pointers)}; };
  chart.addEventListener('pointerdown', event => { pointers.set(event.pointerId, event.clientX); moved = false; restart(); });
  chart.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, event.clientX);
    if (pointers.size === 1) {
      const dx = event.clientX - start.xs.get(event.pointerId);
      if (!moved && Math.abs(dx) < 5) return;
      if (!moved) chart.setPointerCapture?.(event.pointerId);
      moved = true;
      const perPixel = (start.view.to - start.view.from) / (chart.getBoundingClientRect().width * plotWidth / WIDTH);
      view = {from: start.view.from - dx * perPixel, to: start.view.to - dx * perPixel};
      draw();
    } else if (pointers.size === 2 && start.xs.size === 2) {
      const [a, b] = [...pointers.values()], [a0, b0] = [...start.xs.values()];
      if (Math.abs(b0 - a0) < 10 || Math.abs(b - a) < 10) return;
      moved = true;
      zoomAround(start.view, Math.abs(b0 - a0) / Math.abs(b - a), dayAt((a0 + b0) / 2, start.view));
    }
  });
  const end = event => {
    pointers.delete(event.pointerId);
    restart();
    // The click that ends a drag does not choose a reading.
    if (!pointers.size) setTimeout(() => { moved = false; }, 0);
  };
  chart.addEventListener('pointerup', end);
  chart.addEventListener('pointercancel', end);
  chart.addEventListener('wheel', event => {
    event.preventDefault();
    zoomAround(view, Math.exp(clamp(event.deltaY * .002, -.5, .5)), dayAt(event.clientX));
  }, {passive: false});

  draw();
  const day = () => current.day ?? positionOf(current.fact);
  return {
    select: choose,
    zoomIn: () => zoomAround(view, 1 / 1.6, day()),
    zoomOut: () => zoomAround(view, 1.6, day()),
    reset: () => { view = {...whole}; draw(); },
  };
}
