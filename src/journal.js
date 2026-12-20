import {parseMarkdown, validDate, validateSnapshot} from './model.js';

export const types = {
  symptom: 'Symptom', test: 'Test', weight: 'Weight', exercise: 'Exercise',
  dose: 'Dose taken', prescription: 'Prescription', treatment: 'Treatment',
  meal: 'Meal', fast: 'Fast', consultation: 'Consultation', followup: 'Follow-up', context: 'Note',
  episode: 'Episode summary',
};

const typeSet = new Set(Object.keys(types));
const precisions = ['day', 'range', 'approximate', 'undated'];
// An inbox fact (EP-4): trusted (read with a trusted skill, checks passed), unverified (new kind,
// a failed check or an unclear reading), verified ("Looks right"), corrected (edited or fixed by a note).
export const verifications = ['trusted', 'unverified', 'verified', 'corrected'];
const operationId = /^[a-zA-Z0-9_-]{1,128}$/;
const isoTime = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const requiredText = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
const optionalText = (value, limit) => typeof value === 'string' && value.length <= limit;

export function dateWindow(start = null, end = start, precision = start ? start === end ? 'day' : 'range' : 'undated') {
  return {start, end, precision};
}

function validWindow({start, end, precision}) {
  return precisions.includes(precision) && (precision === 'undated'
    ? start === null && end === null
    : validDate(start) && validDate(end) && start <= end && (precision !== 'day' || start === end));
}

export function validateFact(fact) {
  if (!fact || !validWindow(fact) || !typeSet.has(fact.type) || !requiredText(fact.title, 240) ||
      !optionalText(fact.body, 100_000) || !optionalText(fact.status, 160) || !optionalText(fact.dateLabel, 240) ||
      !optionalText(fact.source, 300) || !['manual', 'markdown', 'snapshot', 'extraction'].includes(fact.origin) ||
      !Array.isArray(fact.measurements) || fact.measurements.length > 250 ||
      (fact.upload !== undefined && fact.upload !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(fact.upload)) ||
      (fact.verification !== undefined && fact.verification !== null && !verifications.includes(fact.verification)) ||
      (fact.skill !== undefined && fact.skill !== null && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(fact.skill))) {
    throw new Error('A fact has an invalid date, category or description.');
  }
  for (const m of fact.measurements) {
    if (!m || !requiredText(m.metric, 180) || !requiredText(m.raw, 160) || !optionalText(m.unit, 100) ||
        (m.value !== null && !Number.isFinite(m.value)) ||
        [m.low, m.high].some(bound => bound !== undefined && bound !== null && !Number.isFinite(bound))) throw new Error('A measurement is invalid.');
  }
  const {start, end, precision, type, title, body, status, dateLabel, source, origin, measurements, upload, verification, skill} = fact;
  return {start, end, precision, type, title, body, status, dateLabel, source, origin,
    // The inbox upload a fact was made from (its Drive folder id), kept only when present.
    ...(upload && {upload}),
    // How sure an inbox fact is (EP-4) and which skill read it; both only when present.
    ...(verification && {verification}), ...(skill && {skill}),
    // A reference range printed with the result is kept only when present, so older facts are unchanged.
    measurements: measurements.map(({metric, raw, unit, value, low = null, high = null}) => ({metric, raw, unit, value,
      ...(Number.isFinite(low) && {low}), ...(Number.isFinite(high) && {high})}))};
}

export function validateOperation(op) {
  if (!op || !operationId.test(op.id ?? '') || !operationId.test(op.factId ?? '') || !isoTime(op.changedAt)) {
    throw new Error('A journal change is invalid.');
  }
  const {id, factId, changedAt} = op;
  const previous = op.previous === null ? null : op.previous;
  if (previous !== null && (!previous || !validWindow(previous))) throw new Error('Invalid previous date.');
  if (op.fact === null && previous === null) throw new Error('A deletion needs its previous date.');
  return {id, factId, changedAt, previous: previous && dateWindow(previous.start, previous.end, previous.precision),
    fact: op.fact === null ? null : validateFact(op.fact)};
}

export function upsert(fact, old = null, now = new Date()) {
  // An edit always comes after the change it replaces, even when another device's clock ran ahead.
  const after = Date.parse(old?.operation?.changedAt ?? '');
  const at = Number.isFinite(after) && after >= now.getTime() ? new Date(after + 1) : now;
  return validateOperation({
    id: crypto.randomUUID(), factId: old?.factId ?? crypto.randomUUID(), changedAt: at.toISOString(),
    previous: old ? dateWindow(old.start, old.end, old.precision) : null, fact,
  });
}

export function materialize(operations) {
  const latest = new Map();
  for (const op of operations) {
    const prior = latest.get(op.factId);
    if (!prior || op.changedAt > prior.changedAt || op.changedAt === prior.changedAt && op.id > prior.id) {
      latest.set(op.factId, op);
    }
  }
  return [...latest.values()].filter(op => op.fact).map(op => ({...op.fact, factId: op.factId, operation: op}));
}

export function journal(operations, mode = 'delta') {
  if (!['range', 'visible', 'delta', 'journal'].includes(mode)) throw new Error('Unknown export type.');
  return {version: 1, kind: 'health.journal', mode, operations: [...operations]};
}

export function readJournal(doc) {
  if (doc?.version !== 1 || doc.kind !== 'health.journal' || !Array.isArray(doc.operations) || doc.operations.length > 100_000) {
    throw new Error('Choose a Health View export.');
  }
  const unique = new Map();
  for (const value of doc.operations) {
    const op = validateOperation(value);
    if (unique.has(op.id) && JSON.stringify(unique.get(op.id)) !== JSON.stringify(op)) throw new Error('Conflicting change IDs.');
    unique.set(op.id, op);
  }
  return [...unique.values()];
}

export function overlaps(window, from, to) {
  return Boolean(window?.start && window.end >= from && window.start <= to);
}

export function deltaSince(ops, since, from, to) {
  return ops.filter(op => op.changedAt > since && (!from || overlaps(op.fact, from, to) || overlaps(op.previous, from, to)));
}

const dash = /^[-*]\s+/;
const datedFact = /^[-*]\s+(\d{4}-\d{2}-\d{2})(?:\s*\.\.\s*(\d{4}-\d{2}-\d{2}))?\s*\|\s*([^|]+)\|\s*([^|]+?)(?:\s*\|\s*(.*))?$/;
const typeName = name => name.trim().toLowerCase().replace(/\s+/g, '-');

function simpleFacts(text, source) {
  const lines = text.split(/\r?\n/);
  if (!lines.some(line => /^[-*]\s+\d{4}-\d{2}-\d{2}\s*[|.]/.test(line))) return null;
  return lines.filter(line => dash.test(line)).map(line => {
    const match = line.match(datedFact);
    if (!match) throw new Error('Use “- YYYY-MM-DD | category | title | notes” for each dated fact.');
    const [, start, end = start, kind, title, body = ''] = match;
    const name = typeName(kind);
    const type = ({note: 'context', 'dose-taken': 'dose'})[name] ?? name;
    const value = type === 'weight' && title.trim().match(/^(\d+(?:\.\d+)?)\s*(kg|lb)$/i);
    return validateFact({...dateWindow(start, end), type, title: title.trim(), body, dateLabel: '',
      source, origin: 'markdown', status: statusFor(type),
      measurements: value ? [{metric: 'Weight', value: Number(value[1]), raw: value[1], unit: value[2].toLowerCase()}] : []});
  });
}

export const statusFor = type => ({
  prescription: 'Prescribed · use unconfirmed', dose: 'Use reported',
  test: 'Source-reported', meal: 'Meal recorded', fast: 'Fast recorded', episode: 'Summary',
})[type] ?? 'Reported';

function legacyType(event) {
  if (event.type !== 'treatment') return event.type;
  if (/^Use reported$/i.test(event.status)) return 'dose';
  if (/prescribed/i.test(event.status) || /prescri/i.test(event.section) && event.status === 'Unconfirmed') return 'prescription';
  return 'treatment';
}

async function fingerprint(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function importedOperations(input, {name = 'Imported record', text = false} = {}) {
  if (text && typeof input !== 'string') throw new Error('Choose a text file.');
  if (text && input.length > 4_000_000) throw new Error('Choose a text file under 4 MB.');
  if (!text && input?.kind === 'health.journal') return readJournal(input);
  const parsed = text ? simpleFacts(input, name) : null;
  const doc = parsed ? null : text ? parseMarkdown(input, {name}) : validateSnapshot(input);
  const facts = parsed ?? doc.events.map(event => validateFact({...event, type: legacyType(event),
    start: event.start ?? null, end: event.end ?? null, origin: event.source === name && text ? 'markdown' : 'snapshot',
    dateLabel: event.dateLabel ?? '', measurements: (event.measurements ?? []).map(({metric, raw, unit, value}) =>
      ({metric, raw, unit, value: Number.isFinite(value) ? value : null})),
  }));
  const unique = new Map();
  for (const fact of facts) {
    const identity = {...fact, origin: undefined};
    const id = await fingerprint(JSON.stringify(identity));
    unique.set(id, {id, factId: id, changedAt: new Date().toISOString(), previous: null, fact});
  }
  return [...unique.values()];
}
