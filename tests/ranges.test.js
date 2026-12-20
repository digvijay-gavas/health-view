import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IN_RANGE, bmiReadings, catalogueSize, describeRange, deviation, lanePosition, oneADay, outOfRange, outsideStretches, rangeFor, rangeSeries} from '../src/ranges.js';
import {validateFact} from '../src/journal.js';

const reading = (metric, value, unit, extra = {}) => ({metric, value, unit, raw: String(value), ...extra});
const fact = (start, measurements) => ({factId: 'synthetic-' + start, start, end: start, type: 'test', measurements});

test('a range printed with the reading wins over the typical catalogue range', () => {
  assert.deepEqual(rangeFor(reading('Hemoglobin', 13, 'g/dL', {low: 13.5, high: 17})), {low: 13.5, high: 17, source: 'report'});
  assert.equal(rangeFor(reading('Haemoglobin (Hb)', 13, 'g/dL')).source, 'typical');
  assert.equal(deviation(reading('Hemoglobin', 13, 'g/dL', {low: 13.5, high: 17})).side, 'low');
  assert.equal(deviation(reading('Hemoglobin', 13, 'g/dL')).side, null);
});

test('names, aliases and units are matched loosely, converting the range into the reading unit', () => {
  assert.equal(rangeFor(reading('Serum Vitamin B12', 150, 'pg/mL')).low, 200);
  assert.ok(Math.abs(rangeFor(reading('Vitamin B12', 100, 'pmol/L')).low - 200 / 1.355) < 1e-9);
  assert.equal(rangeFor(reading('S. Ferritin', 8, 'ng/ml')).low, 15);
  assert.equal(rangeFor(reading('Platelet Count', 1.2, 'lakhs/cumm')).low, 1.5);
  assert.equal(rangeFor(reading('Total Leucocyte Count (TLC)', 6500, 'cells/cu.mm')).high, 11000);
  assert.equal(rangeFor(reading('25-OH Vitamin D', 40, 'nmol/L')).low, 75);
  assert.ok(catalogueSize >= 90);
});

test('an unknown name or unit gets no range instead of a guess', () => {
  assert.equal(rangeFor(reading('Synthetic marker', 3, 'mg/dL')), null);
  assert.equal(rangeFor(reading('Hemoglobin', 130, 'furlongs')), null);
  assert.equal(deviation(reading('Hemoglobin', null, 'g/dL')), null);
  assert.equal(rangeFor(reading('Weight', 70, 'kg')), null);
});

test('deviation uses one log2 scale for every parameter, and one-sided ranges flag one side only', () => {
  assert.equal(deviation(reading('Ferritin', 7.5, 'ng/mL')).amount, 1);
  assert.equal(deviation(reading('Vitamin B12', 1800, 'pg/mL')).amount, 1);
  assert.equal(deviation(reading('ALT', 2, 'U/L')).side, null);
  assert.equal(deviation(reading('ALT', 112, 'U/L')).side, 'high');
});

test('out-of-range readings collect per fact and side, largest first; in-range facts show nothing', () => {
  const flagged = outOfRange([
    fact('2026-01-05', [reading('Hemoglobin', 9, 'g/dL'), reading('Ferritin', 5, 'ng/mL'), reading('ESR', 40, 'mm/hr')]),
    fact('2026-02-05', [reading('Hemoglobin', 14, 'g/dL')]),
    {...fact('2026-03-05', [reading('Hemoglobin', 9, 'g/dL')]), start: null},
  ]);
  assert.deepEqual(flagged.map(({side, readings}) => [side, readings.map(r => r.measurement.metric)]),
    [['low', ['Ferritin', 'Hemoglobin']], ['high', ['ESR']]]);
  assert.equal(describeRange(rangeFor(reading('ESR', 40, 'mm/hr')), 'mm/hr'), '≤ 20 mm/hr · typical');
});

test('journal facts keep a printed reference range and stay unchanged without one', () => {
  const base = {start: '2026-01-05', end: '2026-01-05', precision: 'day', type: 'test', title: 'Synthetic report', body: '',
    status: '', dateLabel: '', source: 'Synthetic', origin: 'manual'};
  const kept = validateFact({...base, measurements: [reading('Hemoglobin', 9, 'g/dL', {low: 12, high: null})]});
  assert.deepEqual(kept.measurements[0], {metric: 'Hemoglobin', raw: '9', unit: 'g/dL', value: 9, low: 12});
  assert.deepEqual(Object.keys(validateFact({...base, measurements: [reading('Hemoglobin', 9, 'g/dL')]}).measurements[0]),
    ['metric', 'raw', 'unit', 'value']);
  assert.throws(() => validateFact({...base, measurements: [reading('Hemoglobin', 9, 'g/dL', {low: 'twelve'})]}));
});

// Synthetic readings only.
const dated = (start, metric, value, unit) => ({start, end: start, precision: 'day', type: 'test', title: metric, body: '', status: '',
  dateLabel: '', source: '', origin: 'manual', measurements: [{metric, raw: String(value), unit, value}]});

test('the lane scale is fixed: limits sit on the bound lines and small departures take more room than large ones', () => {
  const range = {low: 12, high: 16};
  assert.equal(lanePosition(12, range), -IN_RANGE);
  assert.equal(lanePosition(16, range), IN_RANGE);
  assert.ok(Math.abs(lanePosition(Math.sqrt(12 * 16), range)) < 1e-9, 'the log middle of the range is the centre');
  assert.ok(Math.abs(lanePosition(32, range) - (IN_RANGE + (1 - IN_RANGE) * 0.75)) < 1e-9, 'double the upper limit is 3/4 of the way out');
  assert.ok(lanePosition(6, range) === -lanePosition(32, range), 'half the lower limit mirrors double the upper one');
  const first = lanePosition(17.6, range) - IN_RANGE, second = lanePosition(19.2, range) - lanePosition(17.6, range);
  assert.ok(first > second, 'the first 10% past the limit takes more room than the next 10%');
  assert.ok(lanePosition(1e6, range) < 1 && lanePosition(0, range) === -1);
  assert.equal(lanePosition(15, {low: null, high: 15}), IN_RANGE);
  assert.equal(lanePosition(Number.NaN, range), null);
});

test('range series keep one line per parameter that leaves its range, in date order, and skip those that never do', () => {
  const facts = [dated('2026-03-01', 'Haemoglobin', 11, 'g/dL'), dated('2026-01-01', 'Hb', 13.5, 'g/dL'),
    dated('2026-02-01', 'Platelets', 250, 'x10^3/uL'), dated('2026-05-01', 'Haemoglobin', 14, 'g/dL'),
    {...dated('2026-04-01', 'Unknown thing', 5, 'zz')}, {...dated('2026-04-02', 'Haemoglobin', 9, 'g/dL'), start: null, end: null, precision: 'undated'}];
  const series = rangeSeries(facts);
  assert.deepEqual(series.map(s => s.name), ['Hemoglobin'], 'Hb and Haemoglobin are one parameter');
  assert.deepEqual(series[0].points.map(p => [p.day, p.side]), [['2026-01-01', null], ['2026-03-01', 'low'], ['2026-05-01', null]]);
  assert.ok(series[0].points[1].position < -IN_RANGE);
});

test('BMI comes from each weight and the latest height on or before it, and joins the lines when out of range', () => {
  const weight = (start, kg) => ({...dated(start, 'Weight', kg, 'kg'), type: 'weight'});
  const height = dated('2021-12-20', 'Height', 172, 'cm');
  assert.deepEqual(bmiReadings([weight('2026-01-01', 80)]), [], 'no height, no BMI');
  const bmi = bmiReadings([weight('2020-01-01', 70), height, weight('2026-01-01', 80), weight('2026-02-01', 70)]);
  assert.deepEqual(bmi.map(r => [r.fact.start, r.measurement.value]), [['2026-01-01', 27], ['2026-02-01', 23.7]]);
  const series = rangeSeries([height, weight('2026-01-01', 80), weight('2026-02-01', 70)]);
  assert.deepEqual(series.map(s => [s.name, s.points.map(p => p.side)]), [['BMI', ['high', null]]]);
  assert.equal(series[0].points[0].calculated, true);
});

test('lines are drawn only while out of range: cut at the bound, restarted when it leaves again, held level to today', () => {
  const B = IN_RANGE, p = (day, position) => ({day, position});
  const round = list => list.map(s => s.map(v => [Math.round(v.day * 100) / 100, Math.round(v.position * 1000) / 1000]));
  // in → out → out → in → in → out (last): two stretches, the last held to day 100.
  const s = outsideStretches([p(0, 0), p(10, 0.5), p(20, 0.6), p(30, 0), p(40, 0.1), p(50, 0.4)], 100);
  assert.deepEqual(round(s), [
    [[0 + 10 * (B - 0) / 0.5, B], [10, 0.5], [20, 0.6], [20 + 10 * (B - 0.6) / (0 - 0.6), B]],
    [[40 + 10 * (B - 0.1) / (0.4 - 0.1), B], [50, 0.4], [100, 0.4]],
  ].map(x => x.map(([d, q]) => [Math.round(d * 100) / 100, Math.round(q * 1000) / 1000])));
  // High straight to low: two stretches, the band itself never drawn.
  const across = outsideStretches([p(0, 0.5), p(10, -0.5)], 10);
  assert.equal(across.length, 2);
  assert.ok(across.every(stretch => stretch.every(v => Math.abs(v.position) >= B - 1e-9)));
  // Always inside: nothing.
  assert.deepEqual(outsideStretches([p(0, 0), p(5, 0.1)], 10), []);
});

test('one reading per parameter per day: the most recently changed wins, BMI included', () => {
  const at = (day, kg, changedAt) => ({type: 'weight', title: 'W', start: day, end: day, operation: {changedAt},
    measurements: [{metric: 'Weight', value: kg, raw: String(kg), unit: 'kg'}]});
  const height = {type: 'context', title: 'H', start: '2021-01-01', end: '2021-01-01', measurements: [{metric: 'Height', value: 172, raw: '172', unit: 'cm'}]};
  const facts = [height, at('2026-11-12', 52, '2026-11-12T08:00:00Z'), at('2026-11-12', 51, '2026-12-20T21:00:00Z'), at('2026-11-13', 52, '')];
  const bmi = rangeSeries(facts).find(s => s.name === 'BMI');
  assert.deepEqual(bmi.points.map(p => [p.day, p.measurement.value]), [['2026-11-12', 17.2], ['2026-11-13', 17.6]]);
  // Without change times, the later one in the journal wins.
  const p = (day, v) => ({day, fact: {}, v});
  assert.deepEqual(oneADay([p('a', 1), p('a', 2), p('b', 3)]).map(x => x.v), [2, 3]);
});
