// One parameter's own graph (VB-012), opened from the range lane: its readings over time with
// the range shaded, and the chosen reading marked and labelled. Values are on the parameter's
// own scale (its unit); time runs across. Built as SVG; no data leaves the page.
import {describeRange} from './ranges.js';
import {dateFromDay, positionOf} from './timeline.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attributes = {}, text) => {
  const element = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text !== undefined) element.textContent = text;
  return element;
};
const short = new Intl.DateTimeFormat(undefined, {month: 'short', year: '2-digit', timeZone: 'UTC'});
const full = new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'});
const number = value => String(Number(value.toPrecision(4)));

export const describeDay = day => full.format(new Date(dateFromDay(day)));

export function parameterChart(series, selected, {width = 340, height = 240} = {}) {
  const points = series.points.map(p => ({...p, day: positionOf(p.fact)})).filter(p => Number.isFinite(p.measurement.value));
  const unit = selected.measurement.unit ?? '';
  const range = selected.range;
  const values = points.map(p => p.measurement.value);
  const low = range.low ?? Math.min(...values), high = range.high ?? Math.max(...values);
  let top = Math.max(high, ...values), bottom = Math.min(low, ...values);
  const pad = (top - bottom || Math.abs(top) || 1) * .12;
  top += pad; bottom -= pad;
  const left = 44, right = 14, upper = 16, lower = 26;
  const first = Math.min(...points.map(p => p.day)), last = Math.max(...points.map(p => p.day));
  const spanDays = Math.max(1, last - first);
  const x = day => points.length === 1 ? (left + width - right) / 2 : left + (day - first) / spanDays * (width - left - right);
  const y = value => upper + (top - value) / (top - bottom) * (height - upper - lower);
  const chart = svg('svg', {viewBox: `0 0 ${width} ${height}`, role: 'img',
    'aria-label': series.name + ' over time; range ' + describeRange(range, unit)});
  // The range, shaded, with its limits.
  if (range.low !== null || range.high !== null) {
    const yTop = y(range.high ?? top), yBottom = y(range.low ?? bottom);
    chart.append(svg('rect', {class: 'band', x: left, y: yTop, width: width - left - right, height: Math.max(0, yBottom - yTop)}));
    // Lower and upper limit lines, each with its value on the left and its name on the right.
    for (const [limit, name] of [[range.low, 'low'], [range.high, 'high']]) {
      if (limit === null) continue;
      chart.append(svg('line', {class: 'limit', x1: left, x2: width - right, y1: y(limit), y2: y(limit)}),
        svg('text', {class: 'axis limit-value', x: left - 6, y: y(limit) + 4, 'text-anchor': 'end'}, number(limit)),
        svg('text', {class: 'limit-name', x: width - right - 2, y: y(limit) + (name === 'high' ? -5 : 13), 'text-anchor': 'end'}, name + ' limit'));
    }
  }
  chart.append(svg('text', {class: 'axis', x: left - 6, y: upper + 4, 'text-anchor': 'end'}, unit.slice(0, 8)));
  // Dates of the first and last reading.
  chart.append(svg('text', {class: 'axis', x: left, y: height - 8}, short.format(new Date(dateFromDay(first)))));
  if (points.length > 1) chart.append(svg('text', {class: 'axis', x: width - right, y: height - 8, 'text-anchor': 'end'}, short.format(new Date(dateFromDay(last)))));
  // A guide at the chosen reading's date, under the line.
  const guideX = x(positionOf(selected.fact));
  chart.append(svg('line', {class: 'guide', x1: guideX, x2: guideX, y1: upper, y2: height - lower}));
  // Readings joined in date order; the outside ones in the parameter's colour, inside ones hollow.
  if (points.length > 1) chart.append(svg('polyline', {class: 'line', stroke: series.colour, points: points.map(p => x(p.day) + ',' + y(p.measurement.value)).join(' ')}));
  for (const p of points) {
    const chosen = p.fact === selected.fact && p.measurement === selected.measurement;
    chart.append(svg('circle', {cx: x(p.day), cy: y(p.measurement.value), r: chosen ? 6.5 : 4,
      fill: p.side ? series.colour : 'var(--canvas, #fff)', stroke: series.colour, 'stroke-width': 2, ...(chosen ? {class: 'selected'} : {})}));
  }
  // The chosen reading, labelled beside its dot.
  const cx = x(positionOf(selected.fact)), cy = y(selected.measurement.value);
  const label = number(selected.measurement.value) + (unit ? ' ' + unit : '');
  const anchor = cx > width * .62 ? 'end' : 'start';
  chart.append(svg('text', {class: 'callout', x: cx + (anchor === 'end' ? -10 : 10), y: cy < upper + 18 ? cy + 18 : cy - 10, 'text-anchor': anchor}, label));
  return chart;
}
