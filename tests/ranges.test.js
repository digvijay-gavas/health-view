import {test} from 'node:test';
import assert from 'node:assert/strict';
import {catalogueSize, describeRange, deviation, outOfRange, rangeFor} from '../src/ranges.js';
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
