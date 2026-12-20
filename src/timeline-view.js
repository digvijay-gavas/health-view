import {ROUTINE, dateFromDay, dayNumber, markers, positionOf, relativeLabel, today} from './timeline.js';
import {IN_RANGE, describeRange, outsideStretches, rangeSeries} from './ranges.js';

const inset = 22;
const dateRange = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'});
const minSpan = 1;
const maxSpan = 54_750;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const tickSteps = [1, 2, 3, 7, 14, 21, 30, 60, 90, 180, 365, 730, 1825, 3650, 7300, 18250];
// A colour per parameter, in a fixed order, so a parameter keeps its colour while panning.
const RANGE_COLOURS = ['#c0392b', '#2a6fb0', '#7b3fa0', '#c77700', '#2f7a4f', '#b03a78', '#0e7c86', '#6b5a2a', '#283593', '#9e9d24', '#455a64', '#d81b60'];
const svgNode = (tag, attributes = {}, text) => {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text !== undefined) element.textContent = text;
  return element;
};
const make = (tag, className, text) => {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};

export class TimelineView {
  constructor({stage, output, onGroup, onParameter}) {
    this.stage = stage;
    this.output = output;
    this.onGroup = onGroup;
    this.onParameter = onParameter;
    this.orientation = matchMedia('(orientation: portrait)');
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)');
    this.center = today() - 27;
    this.span = 60;
    this.facts = [];
    this.nodes = new Map();
    this.groups = [];
    this.pointers = new Map();
    this.animation = 0;
    this.bind();
    new ResizeObserver(() => this.draw()).observe(stage);
    this.orientation.addEventListener('change', () => this.draw());
    this.draw();
  }

  get bounds() {
    return [this.center - this.span / 2, this.center + this.span / 2];
  }

  get vertical() { return this.orientation.matches; }
  get length() { return Math.max(1, (this.vertical ? this.stage.clientHeight : this.stage.clientWidth) - inset * 2); }

  setFacts(facts, fit = false) {
    this.facts = facts;
    this.series = null;
    if (fit) this.fit(false);
    else this.draw();
  }

  fit(animate = true) {
    const dated = this.facts.filter(fact => fact.start);
    if (!dated.length) return this.move(today() - 27, 60, animate);
    const from = Math.min(...dated.map(fact => dayNumber(fact.start)));
    const to = Math.max(...dated.map(fact => dayNumber(fact.end)));
    this.move((from + to) / 2, Math.max(7, (to - from + 2) * 1.18), animate);
  }

  goToday() { this.move(today() - this.span * .4, this.span); }

  pan(direction) { this.move(this.center + this.span * direction, this.span); }

  move(center, span, animate = true) {
    cancelAnimationFrame(this.animation);
    const target = clamp(span, minSpan, maxSpan);
    const goal = clamp(center, dayNumber('0001-01-01') + target / 2, dayNumber('9999-12-31') - target / 2);
    if (!animate || this.reduced.matches) {
      this.center = goal;
      this.span = target;
      this.draw();
      return;
    }
    const initialCenter = this.center;
    const initialSpan = this.span;
    const started = performance.now();
    const step = time => {
      const progress = clamp((time - started) / 200, 0, 1);
      const ease = 1 - Math.pow(1 - progress, 3);
      this.center = initialCenter + (goal - initialCenter) * ease;
      this.span = initialSpan * Math.pow(target / initialSpan, ease);
      this.draw();
      if (progress < 1) this.animation = requestAnimationFrame(step);
    };
    this.animation = requestAnimationFrame(step);
  }

  zoom(span, fraction = .5, animate = true) {
    const target = clamp(span, minSpan, maxSpan);
    const anchor = this.center + (fraction - .5) * this.span;
    this.move(anchor - (fraction - .5) * target, target, animate);
  }

  fraction(x, y) {
    const rect = this.stage.getBoundingClientRect();
    return clamp(((this.vertical ? y - rect.top : x - rect.left) - inset) / this.length, 0, 1);
  }

  draw() {
    const [start, end] = this.bounds;
    const length = this.length;
    const vertical = this.vertical;
    document.body.dataset.orientation = vertical ? 'vertical' : 'horizontal';
    this.output.textContent = dateRange.formatRange(new Date(dateFromDay(start)), new Date(dateFromDay(end)));
    this.drawTicks(start, end, length);
    const future = (today() + 1 - start) / this.span * length + inset;
    this.stage.style.setProperty('--today', Math.max(0, future) + 'px');
    document.getElementById('future').hidden = future > length + inset * 2;
    this.groups = markers(this.facts, start, end, length, vertical);
    this.drawBands(start, end, length);
    this.drawMarkers(length, vertical);
    this.drawRanges(start, end, length);
    const empty = document.getElementById('empty');
    const hasDated = this.facts.some(fact => fact.start);
    empty.hidden = this.groups.length > 0;
    empty.textContent = hasDated ? 'No facts in this part of the timeline.' : 'Add a fact or import a record to start your timeline.';
  }

  drawTicks(start, end, length) {
    const wanted = this.span / Math.max(2, Math.floor(length / (this.vertical ? 78 : 142)));
    const step = tickSteps.find(candidate => candidate >= wanted) ?? tickSteps.at(-1);
    const base = today();
    const ticks = [];
    let previous = '';
    for (let day = base + Math.ceil((start - base) / step) * step; day <= end; day += step) {
      const offset = (day - start) / this.span * length + inset;
      const margin = this.vertical ? 14 : 48;
      const label = relativeLabel(day, base);
      if (label === previous || offset < margin || offset > length + inset * 2 - margin) continue;
      const tick = make('span', 'tick', label);
      tick.style.setProperty('--offset', offset + 'px');
      ticks.push(tick);
      previous = label;
    }
    document.getElementById('ticks').replaceChildren(...ticks);
  }

  drawBands(start, end, length) {
    const bands = this.facts.filter(fact => fact.type === 'episode' && fact.start && dayNumber(fact.end) + 1 > start && dayNumber(fact.start) < end)
      .map(episode => {
        const from = Math.max(start, dayNumber(episode.start)), to = Math.min(end, dayNumber(episode.end) + 1);
        const band = make('span', 'band');
        // A 1 px gap at each end keeps back-to-back episodes visibly separate.
        band.style.setProperty('--from', ((from - start) / this.span * length + inset + 1) + 'px');
        band.style.setProperty('--size', Math.max(3, (to - from) / this.span * length - 2) + 'px');
        return band;
      });
    document.getElementById('bands').replaceChildren(...bands);
  }

  // The range lane (VB-011, VB-012): a filled band between two bound lines stands for every
  // parameter's range. A parameter is drawn only while it is outside: its line is cut where it
  // crosses a bound and restarts when it leaves again, and a last reading still outside is held
  // level up to today. So at any moment only the parameters out of range at that time show.
  // Tapping a reading opens that parameter's graph; readings close together offer a choice.
  drawRanges(start, end, length) {
    const lane = document.getElementById('ranges');
    const vertical = this.vertical;
    const across = vertical ? lane.clientWidth : lane.clientHeight;
    if (!across) return;
    this.series ??= rangeSeries(this.facts).map((series, index) => ({...series, colour: RANGE_COLOURS[index % RANGE_COLOURS.length]}));
    const along = day => (day - start) / this.span * length;
    // Low readings to the left (upright) or bottom (wide), high ones to the right or top.
    const cross = position => vertical ? (position + 1) / 2 * across : (1 - position) / 2 * across;
    const point = (a, c) => vertical ? [c, a] : [a, c];
    const svg = svgNode('svg', {class: 'range-lines', width: vertical ? across : length, height: vertical ? length : across});
    const [b1, b2] = [cross(-IN_RANGE), cross(IN_RANGE)];
    const [bx, by] = point(-inset, Math.min(b1, b2)), [bw, bh] = vertical ? [Math.abs(b2 - b1), length + inset * 2] : [length + inset * 2, Math.abs(b2 - b1)];
    svg.append(svgNode('rect', {class: 'range-band', x: bx, y: by, width: bw, height: bh}));
    for (const c of [b1, b2]) {
      const [x1, y1] = point(-inset, c), [x2, y2] = point(length + inset, c);
      svg.append(svgNode('line', {class: 'range-bound', x1, y1, x2, y2}));
    }
    const now = today() + 1, hits = [], lineTargets = [];
    for (const series of this.series) {
      const points = series.points.map(p => ({...p, day: positionOf(p.fact)}));
      for (const stretch of outsideStretches(points, now)) {
        if (stretch.at(-1).day < start || stretch[0].day > end) continue;
        const drawn = stretch.map(v => point(along(v.day), cross(v.position)).join(',')).join(' ');
        svg.append(svgNode('polyline', {class: 'range-line', stroke: series.colour, points: drawn}));
        // A wide invisible copy, so a finger on the line opens it too (VB-014).
        lineTargets.push({series, points, drawn});
      }
      for (const p of points) {
        if (!p.side || p.day < start || p.day > end) continue;
        const [x, y] = point(along(p.day), cross(p.position));
        svg.append(svgNode('circle', {class: 'range-dot', cx: x, cy: y, r: 3.5, fill: series.colour}));
        hits.push({x, y, p, series});
      }
    }
    // A line opens its parameter at the reading nearest the tap, or offers a choice when other
    // readings are within reach there.
    const svgPoint = event => {
      const box = svg.getBoundingClientRect();
      return [event.clientX - box.left, event.clientY - box.top];
    };
    const near = ([x, y]) => hits.filter(h => Math.hypot(h.x - x, h.y - y) <= 22).sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
    for (const {series, points, drawn} of lineTargets) {
      const target = svgNode('polyline', {class: 'range-line-target', points: drawn, role: 'button', tabindex: -1,
        'aria-label': series.name + ' line'});
      target.addEventListener('click', event => {
        if (this.blockClick) return;
        const at = svgPoint(event);
        const reachable = near(at);
        // Readings of this line, nearest to the tap along time.
        const along_ = vertical ? at[1] : at[0];
        const own = points.filter(p => p.side).map(p => ({p, d: Math.abs(along(p.day) - along_)})).sort((a, b) => a.d - b.d)[0]?.p;
        const seen = new Set([series]), choices = own ? [{series, point: own}] : [];
        for (const h of reachable) if (!seen.has(h.series)) { seen.add(h.series); choices.push({series: h.series, point: h.p}); }
        this.onParameter?.(choices);
      });
      svg.append(target);
    }
    for (const hit of hits) {
      const {p, series} = hit, m = p.measurement;
      const text = series.name + ' ' + [m.raw, m.unit].filter(Boolean).join(' ') + ' · ' + p.side + ' (range ' + describeRange(p.range, m.unit) + ')'
        + (p.calculated ? ' · calculated' : '');
      const target = svgNode('circle', {class: 'range-point', cx: hit.x, cy: hit.y, r: 12, tabindex: 0, role: 'button',
        'aria-label': text + ' · ' + relativeLabel(p.day)});
      target.append(svgNode('title', {}, text));
      const open = () => {
        if (this.blockClick) return;
        // Readings within a finger's reach of this one, nearest first: one opens its graph, several offer a choice.
        const near = hits.filter(other => Math.hypot(other.x - hit.x, other.y - hit.y) <= 22)
          .sort((a, b) => Math.hypot(a.x - hit.x, a.y - hit.y) - Math.hypot(b.x - hit.x, b.y - hit.y));
        // One entry per parameter, at its reading nearest the tap.
        const seen = new Set(), choices = [];
        for (const {p, series} of near) if (!seen.has(series)) { seen.add(series); choices.push({series, point: p}); }
        this.onParameter?.(choices);
      };
      target.addEventListener('click', open);
      target.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
      svg.append(target);
    }
    lane.replaceChildren(svg);
  }

  drawMarkers(length, vertical) {
    const retained = new Set();
    const gap = vertical ? 61 : 141;
    const used = [];
    const fits = center => used.every(other => Math.abs(other - center) >= gap);
    // Events claim label space first; daily dots get a label only where one still fits.
    const order = [...this.groups.filter(group => !group.daily), ...this.groups.filter(group => group.daily)];
    for (const group of order) {
      const key = (group.daily ? 'd:' : '') + group.items.map(fact => fact.factId).join('|');
      const offset = group.offset + inset;
      retained.add(key);
      let button = this.nodes.get(key);
      if (!button) {
        button = make('button', 'marker');
        button.type = 'button';
        button.append(make('span', 'marker-dot'), make('span', 'marker-label'));
        button.addEventListener('click', () => {
          if (!this.blockClick) this.onGroup(button.group);
        });
        this.nodes.set(key, button);
        document.getElementById('markers').append(button);
        if (!this.reduced.matches) button.animate([{opacity: .35}, {opacity: 1}], {duration: 100});
      }
      // The circle counts events only; daily readings that joined the marker are not counted.
      const events = group.items.filter(fact => !ROUTINE.has(fact.type));
      const cluster = !group.daily && events.length > 1;
      const period = relativeLabel(group.day);
      button.classList.toggle('cluster', cluster);
      button.classList.toggle('daily', Boolean(group.daily));
      button.classList.toggle('approximate', !cluster && !group.daily && (events[0] ?? group.items[0]).precision !== 'day');
      // An inbox reading the PC was not sure of (EP-4): a hollow dot until the owner checks it.
      button.classList.toggle('unverified', group.items.some(fact => fact.verification === 'unverified'));
      button.dataset.kind = group.type;
      button.group = group;
      button.setAttribute('aria-label', [group.label, group.counts !== group.label ? group.counts : '', period].filter(Boolean).join(' · '));
      button.style.setProperty('--offset', offset + 'px');
      button.firstElementChild.textContent = cluster ? String(events.length) : '';
      const label = button.lastElementChild;
      const labelCenter = vertical ? offset : clamp(offset, 68, length + inset * 2 - 68);
      label.hidden = !fits(labelCenter) || vertical && (offset < 28 || offset > length + inset * 2 - 28);
      if (label.hidden) continue;
      used.push(labelCenter);
      label.style.setProperty('--label-shift', (labelCenter - offset) + 'px');
      const cut = group.label.lastIndexOf(' ', 70);
      const title = group.label.length > 72 ? group.label.slice(0, cut > 40 ? cut : 69).replace(/[\s,;:.→-]+$/, '') + '…' : group.label;
      if (label.dataset.title !== title || label.dataset.period !== period) {
        label.replaceChildren(document.createTextNode(title), make('small', '', period));
        label.dataset.title = title;
        label.dataset.period = period;
      }
    }
    for (const [key, button] of this.nodes) {
      if (retained.has(key)) continue;
      this.nodes.delete(key);
      button.remove();
    }
  }

  bind() {
    const stage = this.stage;
    stage.addEventListener('wheel', event => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.length : 1;
      const delta = (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * unit;
      if (event.ctrlKey || event.metaKey) this.zoom(this.span * Math.exp(clamp(delta * .005, -2, 2)),
        this.fraction(event.clientX, event.clientY), false);
      else this.move(this.center + delta * this.span / this.length, this.span, false);
    }, {passive: false});
    stage.addEventListener('keydown', event => {
      const earlier = this.vertical ? 'ArrowUp' : 'ArrowLeft';
      const later = this.vertical ? 'ArrowDown' : 'ArrowRight';
      if (event.key === earlier || event.key === later) this.pan(event.key === earlier ? -.25 : .25);
      else if (event.key === '+' || event.key === '=') this.zoom(this.span * .65);
      else if (event.key === '-') this.zoom(this.span / .65);
      else return;
      event.preventDefault();
    });
    stage.addEventListener('pointerdown', event => this.pointerDown(event));
    stage.addEventListener('pointermove', event => this.pointerMove(event));
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      stage.addEventListener(name, event => this.pointerUp(event));
    }
    stage.addEventListener('pointerleave', event => {
      if (!stage.hasPointerCapture(event.pointerId)) this.pointerUp(event);
    });
  }

  pointerDown(event) {
    if (event.button !== 0 || this.pointers.size >= 2) return;
    cancelAnimationFrame(this.animation);
    const point = {x: event.clientX, y: event.clientY};
    this.pointers.set(event.pointerId, point);
    if (this.pointers.size === 1) {
      this.blockClick = false;
      this.drag = {point, center: this.center};
      if (!event.target.closest('.marker, .range-point, .range-line-target')) this.stage.setPointerCapture(event.pointerId);
      return;
    }
    this.blockClick = true;
    for (const id of this.pointers.keys()) this.stage.setPointerCapture(id);
    const {distance, fraction} = this.pinchGeometry();
    this.pinch = {distance, span: this.span, day: this.center + (fraction - .5) * this.span};
    this.drag = null;
  }

  pinchGeometry() {
    const [first, second] = [...this.pointers.values()];
    return {
      distance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
      fraction: this.fraction((first.x + second.x) / 2, (first.y + second.y) / 2),
    };
  }

  pointerMove(event) {
    if (!this.pointers.has(event.pointerId)) return;
    const point = {x: event.clientX, y: event.clientY};
    this.pointers.set(event.pointerId, point);
    if (this.pinch && this.pointers.size === 2) {
      const {distance, fraction} = this.pinchGeometry();
      const span = clamp(this.pinch.span * this.pinch.distance / distance, minSpan, maxSpan);
      this.move(this.pinch.day - (fraction - .5) * span, span, false);
      return;
    }
    if (!this.drag) return;
    const shift = this.vertical ? point.y - this.drag.point.y : point.x - this.drag.point.x;
    if (!this.blockClick && Math.abs(shift) < 5) return;
    this.blockClick = true;
    if (!this.stage.hasPointerCapture(event.pointerId)) this.stage.setPointerCapture(event.pointerId);
    this.stage.classList.add('dragging');
    this.move(this.drag.center - shift / this.length * this.span, this.span, false);
  }

  pointerUp(event) {
    if (!this.pointers.delete(event.pointerId)) return;
    this.pinch = null;
    const [remaining] = this.pointers.values();
    this.drag = remaining ? {point: remaining, center: this.center} : null;
    if (!this.pointers.size) {
      this.stage.classList.remove('dragging');
      setTimeout(() => { if (!this.pointers.size) this.blockClick = false; }, 0);
    }
  }
}
