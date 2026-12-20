// Reference intervals for the out-of-range strip beside the timeline.
//
// A range reported by the lab with the reading (measurement.low/high) always wins. Otherwise the
// catalogue below gives typical adult intervals; where men and women differ it takes the wider
// of the two so the strip does not flag a value that is normal for either. Labs and methods vary:
// a catalogue match is a prompt to look, not a finding. A reading whose name or unit is not
// recognised gets no range at all rather than a guessed one.

// Units are compared after unitKey(); each map gives the factor into the entry's first unit.
const THOUSANDS = {'10^3/ul': 1, '10^9/l': 1, 'k/ul': 1, 'thou/ul': 1, 'thousand/ul': 1, '/ul': .001, 'cells/ul': .001};
const MILLIONS = {'10^6/ul': 1, '10^12/l': 1, 'million/ul': 1, 'mill/ul': 1, 'm/ul': 1};
const percent = {'%': 1};
const gdl = {'g/dl': 1, 'g/l': .1, 'gm/dl': 1, 'gm%': 1};
const ul = {'u/l': 1, 'iu/l': 1};
const mgdl = factor => ({'mg/dl': 1, 'mmol/l': factor, 'umol/l': factor / 1000});
const mmol = {'mmol/l': 1, 'meq/l': 1};

// [name, aliases, low, high, units]. low or high may be null when only one side matters.
const CATALOGUE = [
  // Blood count
  ['Hemoglobin', ['haemoglobin', 'hb', 'hgb'], 12, 17.5, {...gdl, 'mmol/l': 1.611}],
  ['Hematocrit', ['haematocrit', 'hct', 'pcv', 'packed cell volume'], 36, 52, {'%': 1, 'l/l': 100}],
  ['Red blood cells', ['rbc', 'rbc count', 'red cell count', 'erythrocytes', 'total rbc count', 'red blood cell count'], 3.8, 5.9, MILLIONS],
  ['MCV', ['mean corpuscular volume', 'mean cell volume'], 80, 100, {'fl': 1}],
  ['MCH', ['mean corpuscular hemoglobin', 'mean corpuscular haemoglobin', 'mean cell hemoglobin'], 27, 33, {'pg': 1}],
  ['MCHC', ['mean corpuscular hemoglobin concentration', 'mean corpuscular haemoglobin concentration'], 32, 36, gdl],
  ['RDW', ['rdw cv', 'red cell distribution width'], 11.5, 14.5, percent],
  ['White blood cells', ['wbc', 'wbc count', 'tlc', 'total leucocyte count', 'total leukocyte count', 'total wbc count', 'leukocytes', 'leucocytes', 'white cell count'], 4, 11, THOUSANDS],
  ['Neutrophils', ['neutrophil', 'polymorphs', 'segmented neutrophils'], 40, 75, percent],
  ['Lymphocytes', ['lymphocyte'], 20, 45, percent],
  ['Monocytes', ['monocyte'], 2, 10, percent],
  ['Eosinophils', ['eosinophil'], 1, 6, percent],
  ['Basophils', ['basophil'], 0, 2, percent],
  ['Neutrophils', ['absolute neutrophil count', 'anc', 'neutrophils absolute'], 2, 7.5, THOUSANDS],
  ['Lymphocytes', ['absolute lymphocyte count', 'alc', 'lymphocytes absolute'], 1, 4, THOUSANDS],
  ['Monocytes', ['absolute monocyte count', 'monocytes absolute'], .2, 1, THOUSANDS],
  ['Eosinophils', ['absolute eosinophil count', 'aec', 'eosinophils absolute'], .02, .5, THOUSANDS],
  ['Platelets', ['platelet', 'platelet count', 'plt', 'thrombocytes'], 150, 450, {...THOUSANDS, 'lakh/ul': 100, 'lakhs/ul': 100}],
  ['MPV', ['mean platelet volume'], 7.5, 11.5, {'fl': 1}],
  ['ESR', ['erythrocyte sedimentation rate'], null, 20, {'mm/hr': 1, 'mm/h': 1, 'mm/1sthr': 1}],
  ['Reticulocytes', ['reticulocyte count', 'retic'], .5, 2.5, percent],
  // Iron and vitamins
  ['Ferritin', [], 15, 300, {'ng/ml': 1, 'ug/l': 1}],
  ['Iron', ['serum iron', 'fe'], 50, 175, {'ug/dl': 1, 'umol/l': 5.585}],
  ['TIBC', ['total iron binding capacity'], 250, 450, {'ug/dl': 1, 'umol/l': 5.585}],
  ['UIBC', ['unsaturated iron binding capacity'], 110, 370, {'ug/dl': 1, 'umol/l': 5.585}],
  ['Transferrin saturation', ['tsat', 'iron saturation', '% saturation', 'transferrin saturation %'], 20, 50, percent],
  ['Transferrin', [], 200, 360, {'mg/dl': 1, 'g/l': 100}],
  ['Vitamin B12', ['b12', 'cobalamin', 'cyanocobalamin', 'vit b12'], 200, 900, {'pg/ml': 1, 'ng/l': 1, 'pmol/l': 1.355}],
  ['Active B12', ['holotranscobalamin', 'holotc'], 35, null, {'pmol/l': 1}],
  ['Folate', ['folic acid', 'vitamin b9', 'serum folate'], 4, 20, {'ng/ml': 1, 'nmol/l': .441, 'ug/l': 1}],
  ['Vitamin D', ['25 oh vitamin d', '25 hydroxy vitamin d', '25 hydroxyvitamin d', 'vitamin d3', 'vitamin d total', 'vit d', '25 oh d'], 30, 100, {'ng/ml': 1, 'nmol/l': .4}],
  ['Vitamin B1', ['thiamine', 'thiamin'], 70, 180, {'nmol/l': 1}],
  ['Vitamin B6', ['pyridoxine', 'pyridoxal phosphate', 'plp'], 5, 50, {'ug/l': 1, 'ng/ml': 1}],
  ['Homocysteine', [], 5, 15, {'umol/l': 1}],
  ['Methylmalonic acid', ['mma'], null, 270, {'nmol/l': 1}],
  ['Zinc', [], 60, 120, {'ug/dl': 1, 'umol/l': 6.54}],
  ['Copper', [], 70, 140, {'ug/dl': 1, 'umol/l': 6.355}],
  ['Ceruloplasmin', [], 20, 40, {'mg/dl': 1, 'g/l': 100}],
  // Sugar and kidney
  ['Fasting glucose', ['fasting blood sugar', 'fbs', 'fasting plasma glucose', 'fpg', 'glucose fasting', 'blood sugar fasting'], 70, 100, mgdl(18.016)],
  ['Post-meal glucose', ['ppbs', 'post prandial blood sugar', 'postprandial glucose', 'glucose pp', 'blood sugar pp', 'post prandial glucose'], 70, 140, mgdl(18.016)],
  ['Random glucose', ['random blood sugar', 'rbs', 'glucose random', 'glucose'], 70, 140, mgdl(18.016)],
  ['HbA1c', ['glycated hemoglobin', 'glycosylated hemoglobin', 'a1c', 'hemoglobin a1c'], 4, 5.6, percent],
  ['Fasting insulin', ['insulin fasting', 'insulin'], 2, 25, {'uiu/ml': 1, 'miu/l': 1, 'pmol/l': 1 / 6}],
  ['Urea', ['blood urea', 'serum urea'], 15, 45, mgdl(6.006)],
  ['BUN', ['blood urea nitrogen', 'urea nitrogen'], 7, 20, mgdl(2.8)],
  ['Creatinine', ['serum creatinine', 'creat'], .6, 1.3, {'mg/dl': 1, 'umol/l': .0113}],
  ['eGFR', ['estimated gfr', 'gfr'], 60, null, {'ml/min/1.73m2': 1, 'ml/min/1.73m^2': 1, 'ml/min': 1}],
  ['Uric acid', ['urate'], 3.5, 7.2, {'mg/dl': 1, 'umol/l': .0168, 'mmol/l': 16.8}],
  ['Sodium', ['na'], 135, 145, mmol],
  ['Potassium', ['k'], 3.5, 5.1, mmol],
  ['Chloride', ['cl'], 98, 107, mmol],
  ['Bicarbonate', ['hco3', 'co2', 'total co2'], 22, 29, mmol],
  ['Calcium', ['total calcium', 'ca'], 8.6, 10.3, {'mg/dl': 1, 'mmol/l': 4.008}],
  ['Ionised calcium', ['ionized calcium', 'ica'], 1.12, 1.32, {'mmol/l': 1}],
  ['Magnesium', ['mg'], 1.7, 2.4, {'mg/dl': 1, 'mmol/l': 2.431}],
  ['Phosphorus', ['phosphate', 'inorganic phosphorus'], 2.5, 4.5, {'mg/dl': 1, 'mmol/l': 3.097}],
  ['Urine albumin/creatinine', ['uacr', 'acr', 'microalbumin creatinine ratio', 'urine acr'], null, 30, {'mg/g': 1, 'ug/mg': 1, 'mg/mmol': 8.84}],
  // Liver and proteins
  ['Bilirubin', ['total bilirubin', 'bilirubin total', 't bil'], .2, 1.2, {'mg/dl': 1, 'umol/l': .0585}],
  ['Direct bilirubin', ['bilirubin direct', 'conjugated bilirubin', 'd bil'], null, .3, {'mg/dl': 1, 'umol/l': .0585}],
  ['Indirect bilirubin', ['bilirubin indirect', 'unconjugated bilirubin'], .1, 1, {'mg/dl': 1, 'umol/l': .0585}],
  ['ALT', ['sgpt', 'alanine aminotransferase', 'alanine transaminase', 'alt sgpt', 'sgpt alt'], null, 56, ul],
  ['AST', ['sgot', 'aspartate aminotransferase', 'aspartate transaminase', 'ast sgot', 'sgot ast'], null, 40, ul],
  ['ALP', ['alkaline phosphatase'], 40, 130, ul],
  ['GGT', ['gamma gt', 'ggtp', 'gamma glutamyl transferase', 'gamma glutamyl transpeptidase'], null, 60, ul],
  ['Total protein', ['protein total', 'serum protein'], 6, 8.3, gdl],
  ['Albumin', ['serum albumin'], 3.5, 5, gdl],
  ['Globulin', [], 2, 3.5, gdl],
  ['A/G ratio', ['albumin globulin ratio', 'a g ratio'], 1, 2.2, {'': 1, 'ratio': 1}],
  ['LDH', ['lactate dehydrogenase'], 140, 280, ul],
  ['CK', ['cpk', 'creatine kinase', 'creatine phosphokinase'], 30, 200, ul],
  ['Amylase', [], 30, 110, ul],
  ['Lipase', [], 10, 140, ul],
  // Lipids
  ['Total cholesterol', ['cholesterol', 'cholesterol total', 'serum cholesterol'], null, 200, mgdl(38.67)],
  ['LDL cholesterol', ['ldl', 'ldl c', 'ldl direct'], null, 130, mgdl(38.67)],
  ['HDL cholesterol', ['hdl', 'hdl c'], 40, null, mgdl(38.67)],
  ['Triglycerides', ['tg', 'triglyceride'], null, 150, mgdl(88.57)],
  ['VLDL cholesterol', ['vldl'], 5, 40, mgdl(38.67)],
  ['Non-HDL cholesterol', ['non hdl', 'non hdl c'], null, 160, mgdl(38.67)],
  ['Cholesterol/HDL ratio', ['total cholesterol hdl ratio', 'tc hdl ratio', 'chol hdl ratio'], null, 5, {'': 1, 'ratio': 1}],
  // Hormones
  ['TSH', ['thyroid stimulating hormone', 'thyrotropin'], .4, 4.5, {'uiu/ml': 1, 'miu/l': 1, 'mu/l': 1}],
  ['Free T4', ['ft4', 'free thyroxine'], .8, 1.8, {'ng/dl': 1, 'pmol/l': .0777}],
  ['Free T3', ['ft3', 'free triiodothyronine'], 2.3, 4.2, {'pg/ml': 1, 'pmol/l': .651}],
  ['T4', ['total t4', 'thyroxine'], 5, 12, {'ug/dl': 1, 'nmol/l': .0777}],
  ['T3', ['total t3', 'triiodothyronine'], 80, 200, {'ng/dl': 1, 'nmol/l': 65.1}],
  ['Anti-TPO', ['tpo antibodies', 'anti thyroid peroxidase', 'thyroid peroxidase antibodies'], null, 35, {'iu/ml': 1, 'u/ml': 1}],
  ['Cortisol', ['morning cortisol', 'serum cortisol'], 6, 23, {'ug/dl': 1, 'nmol/l': .0362}],
  ['Prolactin', [], 2, 29, {'ng/ml': 1, 'ug/l': 1}],
  ['PSA', ['prostate specific antigen', 'total psa'], null, 4, {'ng/ml': 1}],
  // Inflammation and clotting
  ['CRP', ['c reactive protein'], null, 5, {'mg/l': 1, 'mg/dl': 10}],
  ['hs-CRP', ['hscrp', 'high sensitivity crp', 'high sensitivity c reactive protein'], null, 3, {'mg/l': 1, 'mg/dl': 10}],
  ['D-dimer', ['d dimer'], null, .5, {'ug/ml': 1, 'mg/l': 1, 'ng/ml': .001}],
  ['Fibrinogen', [], 200, 400, {'mg/dl': 1, 'g/l': 100}],
  ['Prothrombin time', ['pt'], 11, 13.5, {'s': 1, 'sec': 1, 'seconds': 1}],
  ['INR', ['pt inr'], .8, 1.2, {'': 1}],
  ['aPTT', ['activated partial thromboplastin time', 'ptt'], 25, 35, {'s': 1, 'sec': 1, 'seconds': 1}],
  // Vital signs
  ['Systolic blood pressure', ['systolic', 'sbp', 'bp systolic'], 90, 130, {'mmhg': 1}],
  ['Diastolic blood pressure', ['diastolic', 'dbp', 'bp diastolic'], 60, 85, {'mmhg': 1}],
  ['Pulse', ['heart rate', 'pulse rate', 'hr', 'resting heart rate'], 60, 100, {'bpm': 1, '/min': 1, 'beats/min': 1}],
  ['Oxygen saturation', ['spo2', 'sp o2', 'o2 saturation'], 95, null, percent],
  ['Temperature', ['body temperature', 'temp'], 36.1, 37.5, {'c': 1, 'degc': 1, '°c': 1}],
  ['Respiratory rate', ['breathing rate', 'rr'], 12, 20, {'/min': 1, 'breaths/min': 1}],
  ['BMI', ['body mass index'], 18.5, 25, {'kg/m2': 1, 'kg/m^2': 1, '': 1}],
];

export const FILLER = /\b(serum|plasma|blood|whole|level|levels|s|conc|concentration|value)\b/g;
export const nameKey = text => text.toLowerCase().replace(/[‐-―]/g, '-').replace(/[^a-z0-9%/]+/g, ' ').replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
export const unitKey = text => text.toLowerCase().replace(/[µμ]/g, 'u').replace(/mcg/g, 'ug').replace(/[³]/g, '^3').replace(/[²]/g, '2')
  .replace(/\s+/g, '').replace(/^[x×*]/, '').replace(/10e(\d)/g, '10^$1').replace(/(cu\.?mm|mm\^?3|cmm|ul)$/, 'ul')
  .replace(/^(millions?|mill)\/ul$/, 'million/ul').replace(/lakhs?\/ul$/, 'lakh/ul');

const index = new Map();
for (const [name, aliases, low, high, units] of CATALOGUE) {
  const entry = {name, low, high, units};
  for (const alias of [name, ...aliases]) {
    const key = nameKey(alias);
    index.set(key, [...(index.get(key) ?? []), entry]);
  }
}
export const catalogueSize = CATALOGUE.length;

const candidates = metric => {
  const keys = [nameKey(metric), nameKey(metric.replace(/\([^)]*\)/g, ' '))];
  for (const inner of metric.matchAll(/\(([^)]*)\)/g)) keys.push(nameKey(inner[1]));
  return keys.flatMap(key => index.get(key) ?? []);
};

// The range that applies to one measurement, in the measurement's own unit, or null.
export function rangeFor(measurement) {
  const {low = null, high = null} = measurement;
  if (Number.isFinite(low) || Number.isFinite(high)) {
    return {low: Number.isFinite(low) ? low : null, high: Number.isFinite(high) ? high : null, source: 'report'};
  }
  const unit = unitKey(measurement.unit ?? '');
  for (const entry of candidates(measurement.metric ?? '')) {
    const factor = entry.units[unit];
    if (factor === undefined) continue;
    // The catalogue is in the entry's first unit; convert its bounds into the reading's unit.
    return {low: entry.low === null ? null : entry.low / factor, high: entry.high === null ? null : entry.high / factor,
      source: 'typical', name: entry.name};
  }
  return null;
}

// How far a reading lies outside its range, on a scale shared by every parameter: log2 of the
// ratio to the crossed bound, so half the lower bound and double the upper bound both read 1.
export function deviation(measurement) {
  const value = measurement.value;
  const range = Number.isFinite(value) ? rangeFor(measurement) : null;
  if (!range) return null;
  if (range.high !== null && value > range.high) {
    return {side: 'high', amount: range.high > 0 ? Math.log2(value / range.high) : 1, range};
  }
  if (range.low !== null && value < range.low) {
    return {side: 'low', amount: value > 0 ? Math.log2(range.low / value) : 1, range};
  }
  return {side: null, amount: 0, range};
}

// Per fact and side, the readings outside their range; the largest sets how far the spike reaches.
export function outOfRange(facts) {
  const flagged = [];
  for (const fact of facts) {
    if (!fact.start || !fact.measurements?.length) continue;
    for (const side of ['low', 'high']) {
      const readings = fact.measurements.map(measurement => ({measurement, ...deviation(measurement)}))
        .filter(reading => reading.side === side).sort((a, b) => b.amount - a.amount);
      if (readings.length) flagged.push({fact, side, amount: readings[0].amount, readings});
    }
  }
  return flagged;
}

export function describeRange(range, unit = '') {
  if (!range) return '';
  const number = value => String(Number(value.toPrecision(3)));
  const span = range.low === null ? '≤ ' + number(range.high) : range.high === null ? '≥ ' + number(range.low)
    : number(range.low) + '–' + number(range.high);
  return span + (unit ? ' ' + unit : '') + (range.source === 'typical' ? ' · typical' : '');
}

// ---- Range lines (VB-011): one line per parameter that leaves its range, on a fixed scale.

// Where a reading sits across the lane, from -1 (far below) to 1 (far above). The range itself
// is the band between -IN_RANGE and IN_RANGE (log-spaced when both limits are known). Outside,
// the distance past the crossed limit saturates: half the lower limit or double the upper one
// reaches 3/4 of the way out, so small departures take more room than large ones. The scale
// never depends on the part of the timeline shown.
export const IN_RANGE = 0.16;
const outside = amount => IN_RANGE + (1 - IN_RANGE) * (1 - 2 ** (-amount / 0.5));
export function lanePosition(value, range) {
  if (!Number.isFinite(value) || !range) return null;
  const {low, high} = range;
  if (high !== null && value > high) return high > 0 ? outside(Math.log2(value / high)) : 1;
  if (low !== null && value < low) return value > 0 ? -outside(Math.log2(low / value)) : -1;
  if (low !== null && high !== null && low > 0 && high > low) {
    const t = value > 0 ? Math.log(value / low) / Math.log(high / low) : 0;
    return -IN_RANGE + 2 * IN_RANGE * Math.max(0, Math.min(1, t));
  }
  // One-sided range: a value at its limit sits on that line, half or double of it on the other.
  if (high !== null) return value > 0 && high > 0 ? IN_RANGE - 2 * IN_RANGE * Math.min(1, Math.log2(high / value)) : -IN_RANGE;
  if (low !== null) return value > 0 && low > 0 ? -IN_RANGE + 2 * IN_RANGE * Math.min(1, Math.log2(value / low)) : IN_RANGE;
  return 0;
}

const isWeight = m => /^(body\s*)?weight$/i.test((m.metric ?? '').trim()) && /^kg$/i.test((m.unit ?? '').trim());
const isHeight = m => /^(body\s*)?height$/i.test((m.metric ?? '').trim()) && /^cm$/i.test((m.unit ?? '').trim());

// BMI for each weight in kg, from the latest height in cm on or before that weight's date.
export function bmiReadings(facts) {
  const heights = facts.filter(fact => fact.start).flatMap(fact => (fact.measurements ?? []).filter(m => isHeight(m) && m.value > 0)
    .map(m => ({day: fact.start, cm: m.value}))).sort((a, b) => a.day.localeCompare(b.day));
  if (!heights.length) return [];
  const readings = [];
  for (const fact of facts) {
    if (!fact.start) continue;
    for (const m of fact.measurements ?? []) {
      if (!isWeight(m) || !(m.value > 0)) continue;
      const height = heights.filter(h => h.day <= fact.start).at(-1);
      if (!height) continue;
      const value = Math.round(m.value / (height.cm / 100) ** 2 * 10) / 10;
      readings.push({fact, measurement: {metric: 'BMI', raw: String(value), unit: 'kg/m²', value}, calculated: true});
    }
  }
  return readings;
}

// One reading per parameter per day (VB-013): readings here are day by day, not continuous
// monitoring, so a second reading on the same day (a re-read photo, two weigh-ins) replaces the
// first. The most recently changed one wins; without a change time, the later one in the journal.
export function oneADay(points) {
  const changed = p => p.fact.operation?.changedAt ?? '';
  const byDay = new Map();
  points.forEach((p, order) => {
    const kept = byDay.get(p.day);
    if (!kept || changed(p) > changed(kept.p) || (changed(p) === changed(kept.p) && order > kept.order)) byDay.set(p.day, {p, order});
  });
  return [...byDay.values()].map(({p}) => p).sort((a, b) => a.day.localeCompare(b.day));
}

// One series per parameter that has a range: its readings in date order, each with its lane
// position and side. Only parameters outside their range at least once are kept.
export function rangeSeries(facts) {
  const series = new Map();
  const add = (fact, measurement, calculated = false) => {
    const range = rangeFor(measurement.metric === 'BMI' && calculated ? {...measurement, unit: 'kg/m2'} : measurement);
    const position = range && lanePosition(measurement.value, range);
    if (position === null || position === undefined) return;
    const key = range.name ? nameKey(range.name) : nameKey(measurement.metric);
    if (!series.has(key)) series.set(key, {key, name: range.name ?? measurement.metric, points: []});
    const side = measurement.value > (range.high ?? Infinity) ? 'high' : measurement.value < (range.low ?? -Infinity) ? 'low' : null;
    series.get(key).points.push({day: fact.start, fact, measurement, range, position, side, calculated});
  };
  for (const fact of facts) {
    if (!fact.start) continue;
    for (const measurement of fact.measurements ?? []) add(fact, measurement);
  }
  for (const {fact, measurement} of bmiReadings(facts)) add(fact, measurement, true);
  return [...series.values()].map(s => ({...s, points: oneADay(s.points)})).filter(s => s.points.some(p => p.side))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// The out-of-range stretches of one series, as polylines of {day, position} (VB-012). A line is
// drawn only while the parameter is outside its range: between two readings it is cut where it
// crosses a bound, so it stops when the value comes back in and starts again when it leaves.
// After the last reading, a value still outside stays drawn, level, up to `until` (today).
// points: [{day, position, …}] in date order; returns [[{day, position}, …], …].
export function outsideStretches(points, until) {
  const stretches = [];
  let open = null;
  const outside = position => Math.abs(position) > IN_RANGE;
  const push = vertex => { open ??= []; open.push(vertex); };
  const close = () => { if (open?.length) stretches.push(open); open = null; };
  // Where the straight line from a to b crosses the bound at `level`.
  const cross = (a, b, level) => ({day: a.day + (b.day - a.day) * (level - a.position) / (b.position - a.position), position: level});
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[i + 1];
    if (outside(a.position)) push({day: a.day, position: a.position});
    if (!b) break;
    const levels = [];
    // Leaving a's side, then entering b's side, in order along the line.
    if (outside(a.position)) levels.push(Math.sign(a.position) * IN_RANGE);
    if (outside(b.position)) levels.push(Math.sign(b.position) * IN_RANGE);
    if (outside(a.position) && outside(b.position) && Math.sign(a.position) === Math.sign(b.position)) continue; // stays out: one stretch
    if (outside(a.position)) { push(cross(a, b, levels[0])); close(); }
    if (outside(b.position)) push(cross(a, b, levels.at(-1)));
  }
  const last = points.at(-1);
  if (open && last && outside(last.position) && until > last.day) push({day: until, position: last.position});
  close();
  return stretches;
}
