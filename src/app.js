import {dateWindow, deltaSince, importedOperations, journal, materialize, overlaps,
  statusFor, types, upsert, validateFact, validateOperation} from './journal.js';
import {JournalDrive, scope} from './journal-drive.js';
import {validDate} from './model.js';
import {dateFromDay, dayLabel, dayNumber, describeGroup, positionOf, today} from './timeline.js';
import {TimelineView} from './timeline-view.js';
import {describeRange, deviation} from './ranges.js';
import {JournalCrypto, unlockClientId} from './vault.js';
import {oauthConfig} from './oauth-config.js';

const byId = id => document.getElementById(id);
const open = id => byId(id).showModal();
const node = (tag, text) => {
  const value = document.createElement(tag);
  if (text !== undefined) value.textContent = text;
  return value;
};

const pending = new Map();
let stored = new Map();
let facts = [];
let editable = null;
let viewed = null;
let extracted = [];
let drive = null;
let syncTimer;
let syncing = false;
const lastExported = new Set();
let identityScript;
let unlocked = null;
const previewKey = location.hash.slice(1);
if (previewKey) history.replaceState(null, '', location.pathname + location.search);

const timeline = new TimelineView({
  stage: byId('timeline'), output: byId('viewport'),
  onGroup: group => showGroup(group.items, group.label, group.counts, group.episodes),
});
const notice = text => { byId('notice').textContent = text; };
const authStatus = text => { byId('auth-status').textContent = text; };

function allOperations() { return new Map([...stored, ...pending]); }

function refresh(fit = false) {
  facts = materialize(allOperations().values());
  timeline.setFacts(facts, fit);
  const undated = facts.filter(fact => !fact.start);
  byId('undated').hidden = !undated.length;
  byId('undated').textContent = undated.length + ' undated';
  byId('undated').title = byId('undated').ariaLabel = 'Undated facts (' + undated.length + ')';
  byId('export-open').disabled = !stored.size && !pending.size;
}

function addOperations(operations, fit = false) {
  let added = 0;
  for (const op of operations) {
    if (stored.has(op.id) || pending.has(op.id)) continue;
    pending.set(op.id, op);
    added++;
  }
  if (added) {
    refresh(fit);
    scheduleSync();
  }
  return added;
}

const rangeNote = measurement => {
  const result = deviation(measurement);
  return result?.side ? ' · ' + result.side + ' (range ' + describeRange(result.range, measurement.unit) + ')' : '';
};

const dateDescription = fact => {
  if (!fact.start) return 'Date unknown';
  const dates = fact.start === fact.end ? dayLabel(dayNumber(fact.start))
    : dayLabel(dayNumber(fact.start)) + ' – ' + dayLabel(dayNumber(fact.end));
  return fact.precision === 'approximate' ? 'Approximate · ' + dates : dates;
};

function showGroup(items, title, counts = '', episodes = []) {
  // An episode's own summary comes first; the episode is also listed so it can be opened and edited.
  byId('group-summary').hidden = !episodes?.length;
  byId('group-summary').replaceChildren(...(episodes ?? []).map(episode => node('p', episode.body || episode.title)));
  const grouped = items;
  items = [...(episodes ?? []), ...items];
  byId('details-heading').textContent = items.length === 1 ? types[items[0].type] : title;
  const days = items.filter(fact => fact.start);
  const dateText = days.length ? dateDescription(dateWindow(days.map(fact => fact.start).sort()[0],
    days.map(fact => fact.end).sort().at(-1))) : 'Dates unknown';
  byId('details-period').textContent = items.length === 1 ? '' : [dateText, counts].filter(Boolean).join('\n');
  byId('group-facts').replaceChildren(...(items.length > 1 ? items.map(fact => {
    const button = node('button', fact.title.length > 90 ? fact.title.slice(0, 87) + '…' : fact.title);
    button.type = 'button';
    button.addEventListener('click', () => {
      showFact(fact);
      byId('detail-title').scrollIntoView({block: 'nearest'});
    });
    return button;
  }) : []));
  const positions = grouped.filter(fact => fact.start).map(positionOf);
  const first = Math.min(...positions);
  const last = Math.max(...positions);
  const zoomGroup = byId('zoom-group');
  zoomGroup.hidden = grouped.length < 2 || last <= first;
  zoomGroup.onclick = () => {
    byId('details-dialog').close();
    timeline.move((first + last) / 2, Math.min(timeline.span * .7, Math.max(1, (last - first) * 1.45)));
  };
  byId('fact-details').hidden = items.length > 1;
  if (items.length === 1) showFact(items[0]);
  open('details-dialog');
}

function showFact(fact) {
  viewed = fact;
  byId('detail-title').textContent = fact.title;
  byId('detail-status').textContent = [dateDescription(fact), fact.status].filter(Boolean).join(' · ');
  byId('detail-body').textContent = fact.body;
  byId('detail-source').textContent = fact.source ? 'Source · ' + fact.source : '';
  byId('detail-measurements').replaceChildren(...fact.measurements.flatMap(measurement => [
    node('dt', measurement.metric), node('dd', [measurement.raw, measurement.unit].filter(Boolean).join(' ') + rangeNote(measurement)),
  ]));
  byId('fact-details').hidden = false;
}

const factForm = byId('fact-form');
const factField = name => factForm.elements.namedItem(name);
const factStatus = text => { factForm.querySelector('.form-status').textContent = text; };
const numericFields = {weight: ['Weight', 'kg'], exercise: ['Duration', 'min'], fast: ['Duration', 'h']};

function showMeasurement(type, setUnit = true) {
  const spec = numericFields[type];
  byId('measurement-fields').hidden = !spec;
  factField('value').required = type === 'weight';
  factField('unit').required = type === 'weight';
  factField('value').min = type === 'weight' ? '0.000001' : '0';
  if (spec) {
    byId('measurement-label').textContent = spec[0];
    if (setUnit) factField('unit').value = spec[1];
  }
}

function editFact(fact = null) {
  editable = fact;
  factForm.reset();
  factStatus('');
  byId('fact-heading').textContent = fact ? 'Edit fact' : 'Add a fact';
  byId('delete-fact').hidden = !fact;
  factField('type').value = fact?.type ?? 'context';
  factField('start').value = fact ? fact.start ?? '' : dateFromDay(today());
  factField('end').value = fact?.end && fact.end !== fact.start ? fact.end : '';
  factField('approximate').checked = fact?.precision === 'approximate';
  factField('title').value = fact?.title ?? '';
  factField('body').value = fact?.body ?? '';
  showMeasurement(factField('type').value);
  const measurement = fact?.measurements.find(m => m.metric === numericFields[fact.type]?.[0]);
  if (measurement) {
    factField('value').value = measurement.value ?? '';
    factField('unit').value = measurement.unit;
  }
  open('fact-dialog');
}

for (const [id, name] of Object.entries(types)) byId('fact-type').add(new Option(name, id));
byId('fact-type').addEventListener('change', event => {
  factField('value').value = '';
  showMeasurement(event.target.value);
});
factForm.addEventListener('submit', event => {
  event.preventDefault();
  try {
    const type = factField('type').value;
    const start = factField('start').value || null;
    const end = factField('end').value || start;
    const precision = factField('approximate').checked && start ? 'approximate' : undefined;
    const title = factField('title').value.trim();
    const body = factField('body').value.trim();
    const raw = factField('value').value;
    const [metric] = numericFields[type] ?? [];
    if (metric && raw && !factField('unit').value.trim()) throw new Error('Enter a unit for the value.');
    const previousMetric = numericFields[editable?.type]?.[0];
    const measurements = editable?.measurements.filter(m => m.metric !== metric && m.metric !== previousMetric) ?? [];
    if (metric && raw) measurements.push({metric, raw, value: Number(raw), unit: factField('unit').value.trim()});
    const fact = validateFact({...dateWindow(start, end, precision), type, title, body, measurements,
      status: editable?.type === type ? editable.status : statusFor(type), dateLabel: '',
      origin: editable?.origin ?? 'manual', source: editable?.source ?? '',
    });
    addOperations([upsert(fact, editable)]);
    byId('fact-dialog').close();
    if (fact.start) {
      const date = positionOf(fact);
      const [from, to] = timeline.bounds;
      if (date < from || date > to) timeline.move(date, timeline.span);
    }
    notice('Fact saved.');
  } catch (error) { factStatus(error.message); }
});
byId('delete-fact').addEventListener('click', () => {
  if (!editable || !confirm('Delete this fact?')) return;
  addOperations([validateOperation({id: crypto.randomUUID(), factId: editable.factId, changedAt: new Date().toISOString(),
    previous: dateWindow(editable.start, editable.end, editable.precision), fact: null})]);
  byId('fact-dialog').close();
  notice('Fact deleted.');
});
byId('add').addEventListener('click', () => editFact());
byId('edit-fact').addEventListener('click', () => {
  byId('details-dialog').close();
  editFact(viewed);
});
byId('undated').addEventListener('click', () => {
  const items = facts.filter(fact => !fact.start);
  showGroup(items, 'Undated facts', describeGroup(items).counts);
});
byId('fit').addEventListener('click', () => timeline.fit());
byId('today').addEventListener('click', () => timeline.goToday());
for (const button of document.querySelectorAll('button[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}

byId('import-open').addEventListener('click', () => open('import-dialog'));
const importStatus = text => { byId('import-status').textContent = text; };
async function importFile(file) {
  if (!file || file.size > 15_000_000) throw new Error('Choose a file under 15 MB.');
  const session = drive;
  const content = await file.text();
  const isJSON = /\.json$/i.test(file.name);
  const operations = await importedOperations(isJSON ? JSON.parse(content) : content, {name: file.name, text: !isJSON});
  if (!session || session !== drive) return;
  const added = addOperations(operations, true);
  importStatus(added ? 'Imported ' + added + ' journal changes.' : 'This record has already been imported.');
}
byId('import-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  try { await importFile(byId('import').files[0]); form.reset(); }
  catch (error) { importStatus(error.message); }
  finally { button.disabled = false; }
});

const extractionForm = byId('extract-form');
function resetExtraction() {
  extracted = [];
  byId('extraction-results').replaceChildren();
  byId('add-extracted').hidden = true;
}
async function fileBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
extractionForm.addEventListener('submit', async event => {
  event.preventDefault();
  const session = drive;
  const button = extractionForm.querySelector('button[type="submit"]');
  const data = new FormData(extractionForm);
  const description = String(data.get('description')).trim();
  const file = data.get('attachment');
  if (!description && !file.size) return importStatus('Add a description or choose a report or photo.');
  if (file.size > 8_000_000) return importStatus('Choose an attachment under 8 MB.');
  resetExtraction();
  button.disabled = true;
  importStatus('Extracting facts…');
  try {
    const attachment = file.size ? {name: file.name, content: await fileBase64(file)} : null;
    const response = await fetch('./api/extract', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({description, attachment}), signal: AbortSignal.timeout(120_000),
    });
    const data = await response.json().catch(() => null);
    if (!session || session !== drive) return;
    if (!response.ok || !Array.isArray(data?.facts)) throw new Error(data?.error || 'The extraction server is unavailable.');
    extracted = data.facts.map(validateFact);
    byId('extraction-results').append(...extracted.map((fact, i) => {
      const label = node('label');
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.value = i;
      const measurements = fact.measurements.map(m => m.metric + ' ' + m.raw + ' ' + m.unit).join(' · ');
      label.append(checkbox, node('span', [fact.title, dateDescription(fact), fact.status, fact.body, measurements].filter(Boolean).join(' · ')));
      return label;
    }));
    byId('add-extracted').hidden = !extracted.length;
    importStatus(extracted.length ? 'Review the dates and values, then check the facts to add.' : 'No facts were extracted.');
  } catch (error) { importStatus(error.message); }
  finally { button.disabled = false; }
});
byId('add-extracted').addEventListener('click', () => {
  const items = [...byId('extraction-results').querySelectorAll('input:checked')].map(input => extracted[Number(input.value)]);
  if (!items.length) return importStatus('Check at least one fact.');
  addOperations(items.map(fact => upsert(fact)), true);
  extractionForm.reset();
  resetExtraction();
  importStatus('Added ' + items.length + ' reviewed facts.');
});

const exportForm = byId('export-form');
const exportField = name => exportForm.elements.namedItem(name);
const exportStatus = text => { exportForm.querySelector('.form-status').textContent = text; };
function exportOptions() {
  const mode = exportField('mode').value;
  byId('export-range').hidden = !['range', 'delta'].includes(mode);
  byId('export-since').hidden = mode !== 'delta';
  byId('export-copy').textContent = ({
    visible: 'Includes the facts represented by the dots and clusters currently on screen.',
    range: 'Includes dated facts that overlap the selected range.',
    delta: 'Includes additions, edits and deletions. Leave both dates blank to include undated changes.',
  })[mode] + ' The downloaded JSON is unencrypted.';
  exportStatus('');
}
byId('export-open').addEventListener('click', () => {
  const [from, to] = timeline.bounds.map(dateFromDay);
  const delta = exportField('mode').value === 'delta';
  exportField('from').value = delta ? '' : from;
  exportField('to').value = delta ? '' : to;
  exportOptions();
  open('export-dialog');
});
byId('export-mode').addEventListener('change', () => {
  const delta = exportField('mode').value === 'delta';
  const [from, to] = timeline.bounds.map(dateFromDay);
  exportField('from').value = delta ? '' : from;
  exportField('to').value = delta ? '' : to;
  exportOptions();
});
exportForm.addEventListener('submit', event => {
  event.preventDefault();
  try {
    const mode = exportField('mode').value;
    const from = exportField('from').value;
    const to = exportField('to').value;
    if ((mode === 'range' || mode === 'delta' && (from || to)) && (!validDate(from) || !validDate(to) || from > to)) {
      throw new Error('Choose a valid start and end date.');
    }
    const since = exportField('since').value;
    const selectedOperations = mode === 'visible'
      ? [...new Set(timeline.groups.flatMap(group => [...group.items, ...(group.episodes ?? [])]).map(fact => fact.operation))]
      : mode === 'range' ? facts.filter(fact => overlaps(fact, from, to)).map(fact => fact.operation)
        : deltaSince([...allOperations().values()], since ? new Date(since).toISOString() : '', from, to);
    const operations = mode === 'delta' ? selectedOperations : selectedOperations.map(op => ({...op, previous: null}));
    if (!operations.length) return exportStatus('No matching facts or changes.');
    const blob = new Blob([JSON.stringify(journal(operations, mode), null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const link = node('a');
    link.href = url;
    link.download = 'health-view-' + mode + '-' + dateFromDay(today()) + '.json';
    link.click();
    for (const op of operations) lastExported.add(op.id);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    exportStatus('Exported ' + operations.length + ' entries.');
  } catch (error) { exportStatus(error.message); }
});

function loadIdentity() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!identityScript) identityScript = new Promise((resolve, reject) => {
    const script = node('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.onload = resolve;
    script.onerror = () => {
      identityScript = null;
      script.remove();
      reject(new Error('Google sign-in could not load.'));
    };
    document.head.append(script);
  });
  return identityScript;
}

function googleToken(clientId) {
  return new Promise((resolve, reject) => {
    const oauth = window.google.accounts.oauth2;
    const client = oauth.initTokenClient({
      client_id: clientId, scope, include_granted_scopes: false,
      callback: response => {
        if (!response.access_token || !oauth.hasGrantedAllScopes(response, ...scope.split(' '))) {
          reject(new Error('Grant both requested Google Drive permissions to connect.'));
          return;
        }
        resolve(response.access_token);
      },
      error_callback: () => reject(new Error('Google sign-in could not open or was closed.')),
    });
    client.requestAccessToken({prompt: 'select_account'});
  });
}

async function sync() {
  if (!drive || syncing) return;
  const connection = drive;
  const initial = new Map(pending);
  syncing = true;
  byId('sync').disabled = byId('disconnect').disabled = true;
  notice('Syncing…');
  try {
    const remote = await connection.sync(initial);
    const folder = byId('drive-folder');
    folder.href = 'https://drive.google.com/drive/folders/' + encodeURIComponent(connection.folderId);
    folder.hidden = false;
    const fit = !stored.size && !facts.some(fact => fact.start) && remote.size > 0;
    stored = new Map([...stored, ...initial, ...remote]);
    for (const id of initial.keys()) pending.delete(id);
    refresh(fit);
    notice('Google Drive synced.');
    if (pending.size) scheduleSync();
  } catch (error) {
    notice(error.message);
  } finally {
    syncing = false;
    byId('sync').disabled = byId('disconnect').disabled = false;
  }
}
function scheduleSync() {
  if (!drive) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, 650);
}

const menu = byId('app-menu');
const menuButton = menu.querySelector('summary');
menu.querySelector('.menu-items').addEventListener('click', event => {
  if (!event.target.closest('button, a')) return;
  menu.open = false;
  menuButton.focus();
}, {capture: true});
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) menu.open = false;
});
menu.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !menu.open) return;
  event.preventDefault();
  menu.open = false;
  menuButton.focus();
});

const pinForm = byId('pin-form');
const pinInput = byId('app-pin');
const signIn = byId('google-sign-in');
const back = byId('back-to-pin');

function showPin(message = '') {
  unlocked = null;
  pinForm.reset();
  byId('pin-panel').hidden = false;
  byId('google-panel').hidden = true;
  authStatus(message);
  pinInput.focus();
}

pinForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = pinForm.querySelector('button');
  const pin = pinInput.value;
  submit.disabled = pinInput.disabled = true;
  authStatus('');
  try {
    const clientId = await unlockClientId(oauthConfig, pin);
    unlocked = {clientId, pin};
    pinForm.reset();
    byId('pin-panel').hidden = true;
    byId('google-panel').hidden = false;
    byId('google-heading').focus();
    loadIdentity().catch(() => {});
  } catch (error) {
    pinForm.reset();
    authStatus(error.message);
  } finally {
    submit.disabled = pinInput.disabled = false;
    if (!unlocked) pinInput.focus();
  }
});
// The PC tools sign in as a separate Google app that cannot open this app's hidden key folder.
// This file carries the key material to Health View Admin, encrypted with the PIN, and is
// imported there once; it should be deleted afterwards.
byId('pc-key').addEventListener('click', async () => {
  if (!drive) return;
  try {
    const keys = await drive.exportKeys();
    if (!Object.keys(keys).length) return notice('Save a fact first: the journal has no key yet.');
    const sealed = await new JournalCrypto(drive.pin + ':health.pc-key').encrypt({version: 1, kind: 'health.pc-key', keys});
    const url = URL.createObjectURL(new Blob([JSON.stringify({kind: 'health.pc-key', sealed})], {type: 'application/json'}));
    const link = node('a');
    link.href = url;
    link.download = 'health-view-pc-key.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice('Downloaded health-view-pc-key.json. Import it in Health View Admin, then delete the file.');
  } catch (error) {
    notice(error.message);
  }
});

back.addEventListener('click', () => showPin());

signIn.addEventListener('click', async () => {
  if (!unlocked) return;
  signIn.disabled = back.disabled = true;
  authStatus('Opening Google sign-in…');
  try {
    await loadIdentity();
    const token = await googleToken(unlocked.clientId);
    const connection = new JournalDrive(token, unlocked.pin);
    authStatus('Loading your timeline…');
    const remote = await connection.sync(new Map());
    drive = connection;
    unlocked = null;
    stored = remote;
    const folder = byId('drive-folder');
    folder.href = 'https://drive.google.com/drive/folders/' + encodeURIComponent(connection.folderId);
    folder.hidden = false;
    authStatus('');
    byId('auth').hidden = true;
    byId('journal').hidden = false;
    refresh(true);
    byId('timeline-title').focus();
  } catch (error) {
    authStatus(error.message);
  } finally {
    signIn.disabled = back.disabled = false;
  }
});

byId('sync').addEventListener('click', sync);
byId('disconnect').addEventListener('click', () => {
  if ([...pending.keys()].some(id => !lastExported.has(id)) &&
      !confirm('Sign out and discard unsynced changes from this session?')) return;
  clearTimeout(syncTimer);
  if (drive) drive.clear();
  drive = null;
  stored.clear();
  pending.clear();
  lastExported.clear();
  viewed = editable = null;
  for (const id of ['details-heading', 'details-period', 'detail-body', 'detail-title', 'detail-source', 'detail-status']) {
    byId(id).textContent = '';
  }
  byId('detail-measurements').replaceChildren();
  byId('group-facts').replaceChildren();
  byId('drive-folder').hidden = true;
  byId('drive-folder').removeAttribute('href');
  byId('extract-form').reset();
  byId('import-form').reset();
  byId('export-form').reset();
  factForm.reset();
  resetExtraction();
  importStatus('');
  notice('');
  refresh(true);
  byId('journal').hidden = true;
  byId('auth').hidden = false;
  showPin('Signed out.');
});
window.addEventListener('beforeunload', event => {
  if ([...pending.keys()].some(id => !lastExported.has(id))) {
    event.preventDefault();
    event.returnValue = '';
  }
});
refresh();
if (previewKey) {
  const preview = byId('import-preview');
  preview.hidden = false;
  preview.addEventListener('click', async () => {
    const session = drive;
    preview.disabled = true;
    try {
      const response = await fetch('./api/local-history', {headers: {'X-Health-Preview': previewKey}});
      if (!response.ok) throw new Error('The private preview link has expired.');
      const operations = await importedOperations(await response.json());
      if (!session || session !== drive) return;
      const added = addOperations(operations, true);
      notice(added ? 'Imported local preview.' : 'This record has already been imported.');
    } catch (error) {
      if (session === drive) notice(error.message);
    } finally {
      preview.disabled = false;
    }
  });
}
