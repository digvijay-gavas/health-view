import {dateWindow, deltaSince, importedOperations, journal, materialize, overlaps,
  statusFor, types, upsert, validateFact, validateOperation} from './journal.js';
import {JournalDrive, scope} from './journal-drive.js';
import {InboxDrive, folderLink, isUploadId} from './inbox.js';
import {SkillDrive} from './skill-drive.js';
import {describeDay, mountParameterChart} from './param-chart.js';
import {validDate} from './model.js';
import {dateFromDay, dayLabel, dayNumber, describeGroup, positionOf, today} from './timeline.js';
import {TimelineView} from './timeline-view.js';
import {describeRange, deviation} from './ranges.js';
import {unlockClientId} from './vault.js';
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
let drive = null;
let inbox = null;
let skillDrive = null;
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
  onParameter: choices => showParameters(choices),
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
  showVerification(fact);
  byId('detail-measurements').replaceChildren(...fact.measurements.flatMap(measurement => [
    node('dt', measurement.metric), node('dd', [measurement.raw, measurement.unit].filter(Boolean).join(' ') + rangeNote(measurement)),
  ]));
  byId('fact-details').hidden = false;
}

// The range lane (VB-012): one reading opens its parameter's graph; several close together
// are offered as a list first, nearest first.
const reading = ({series, point}) => series.name + ' ' + [point.measurement.raw, point.measurement.unit].filter(Boolean).join(' ');
function showParameters(choices) {
  if (!choices.length) return;
  const list = byId('param-choices');
  list.hidden = choices.length === 1;
  byId('param-view').hidden = true;
  if (choices.length === 1) showParameter(choices[0]);
  else {
    byId('param-heading').textContent = 'Which parameter?';
    list.replaceChildren(...choices.map(choice => {
      const button = node('button');
      button.type = 'button';
      const swatch = node('span');
      swatch.className = 'swatch';
      swatch.style.background = choice.series.colour;
      button.append(swatch, node('span', reading(choice) + ' · ' + choice.point.side + ' · ' + describeDay(positionOf(choice.point.fact))));
      button.addEventListener('click', () => { list.hidden = true; showParameter(choice); });
      return button;
    }));
  }
  open('param-dialog');
}
function showParameter({series, point}) {
  byId('param-heading').textContent = series.name;
  // Tapping another reading in the graph makes it the chosen one: its summary and report follow.
  const describe = point => {
    byId('param-summary').textContent = reading({series, point}) + ' · ' + (point.side ? point.side : 'in range') + ' · '
      + describeDay(positionOf(point.fact)) + (point.calculated ? ' · calculated from weight and height' : '');
    byId('param-range').textContent = 'Range ' + describeRange(point.range, point.measurement.unit) + ' · ' + series.points.length
      + (series.points.length === 1 ? ' reading' : ' readings') + ' · drag to move, pinch to zoom, tap a reading to choose it';
    byId('param-open').onclick = () => { byId('param-dialog').close(); showGroup([point.fact], point.fact.title); };
  };
  describe(point);
  const chart = mountParameterChart(byId('param-chart'), series, point, {onSelect: describe});
  byId('param-zoom-in').onclick = chart.zoomIn;
  byId('param-zoom-out').onclick = chart.zoomOut;
  byId('param-zoom-all').onclick = chart.reset;
  byId('param-view').hidden = false;
}

// Light, dark or automatic (follows the device) for the whole app; remembered on this device.
const themes = ['auto', 'light', 'dark'];
const themeNames = {auto: 'Auto', light: 'Light', dark: 'Dark'};
function applyTheme(theme) {
  document.documentElement.style.colorScheme = theme === 'auto' ? '' : theme;
  document.documentElement.dataset.theme = theme;
  byId('theme').textContent = 'Theme: ' + themeNames[theme];
  byId('theme').setAttribute('aria-label', 'Theme: ' + themeNames[theme] + '. Change theme');
}
let theme = themes.includes(localStorage.getItem('health-view-theme')) ? localStorage.getItem('health-view-theme') : 'auto';
applyTheme(theme);
byId('theme').addEventListener('click', () => {
  theme = themes[(themes.indexOf(theme) + 1) % themes.length];
  // Only the theme is stored on the device, never health data; Auto stores nothing.
  if (theme === 'auto') localStorage.removeItem('health-view-theme');
  else localStorage.setItem('health-view-theme', theme);
  applyTheme(theme);
});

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

// Inbox facts (EP-4): how sure the PC was, the upload and its note, and one tap to verify or fix.
const verificationLabels = {trusted: 'From the inbox', unverified: 'Not checked yet', verified: 'Checked by you', corrected: 'Corrected'};
async function showVerification(fact) {
  const box = byId('detail-upload');
  box.hidden = !isUploadId(fact.upload);
  if (box.hidden) return;
  byId('detail-upload-link').href = folderLink(fact.upload);
  byId('detail-verification').textContent = verificationLabels[fact.verification] ?? 'From the inbox';
  byId('detail-verification').dataset.state = fact.verification ?? '';
  byId('verify-actions').hidden = !['trusted', 'unverified'].includes(fact.verification);
  byId('verify-status').textContent = '';
  const note = byId('detail-note');
  note.hidden = true;
  const data = inbox && await inbox.read(fact.upload).catch(() => null);
  if (viewed !== fact || !data?.note?.note) return;
  note.textContent = 'Your note: “' + data.note.note + '”';
  note.hidden = false;
}
// "Looks right" checks every fact from the same upload that is still unchecked: one tap per upload.
byId('verify-fact').addEventListener('click', () => {
  if (!viewed?.upload) return;
  const same = facts.filter(fact => fact.upload === viewed.upload && ['trusted', 'unverified'].includes(fact.verification));
  addOperations(same.map(fact => upsert(validateFact({...fact, verification: 'verified'}), fact)));
  byId('details-dialog').close();
  notice(same.length === 1 ? 'Checked.' : 'Checked ' + same.length + ' facts from this upload.');
});
byId('fix-fact').addEventListener('click', () => {
  byId('details-dialog').close();
  editFact(viewed);
});

function editFact(fact) {
  if (!fact) return;
  editable = fact;
  factForm.reset();
  factStatus('');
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
      origin: editable?.origin ?? 'manual', source: editable?.source ?? '', upload: editable?.upload, skill: editable?.skill,
      // An owner's edit of an inbox fact is a correction: the PC learns from it (EP-4).
      verification: editable?.upload ? 'corrected' : editable?.verification,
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
byId('add').addEventListener('click', () => openInbox());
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

// Inbox (VB-001, EP-4): uploads wait in Drive for the PC, which puts their facts on the timeline.
const inboxForm = byId('inbox-form');
const inboxStatus = text => { inboxForm.querySelector('.form-status').textContent = text; };
const stateLabels = {waiting: 'Waiting for the PC', failed: 'Could not be read'};
function inboxChip(items, changes = 0) {
  const chip = byId('inbox-chip');
  const failed = items.filter(item => item.state === 'failed').length;
  const waiting = items.length - failed;
  chip.hidden = !items.length && !changes;
  chip.textContent = [waiting && waiting + ' waiting', failed && failed + ' not read', changes && changes + ' to approve'].filter(Boolean).join(' · ');
  chip.title = chip.ariaLabel = 'Inbox: ' + chip.textContent;
}
async function loadInbox() {
  if (!inbox) return [];
  const session = inbox;
  // The PC makes the skills folder with its first drafted change, possibly after sign-in.
  if (skillDrive && !skillDrive.skillsId && drive?.folderId) await skillDrive.openSkills(drive.folderId).catch(() => {});
  const [items, changes] = await Promise.all([inbox.items(), skillDrive ? skillDrive.cached().catch(() => []) : []]);
  if (session !== inbox) return [];
  const open = changes.filter(c => c.state === 'proposed');
  inboxChip(items, open.length);
  byId('inbox-items').replaceChildren(...items.map(item => {
    const row = node('li');
    const state = node('span', stateLabels[item.state] ?? item.state);
    state.className = 'inbox-state inbox-' + item.state;
    row.append(node('span', item.name), state);
    if (item.state === 'failed') {
      const retry = node('button', 'Try again');
      retry.type = 'button';
      inbox.read(item.id).then(data => { if (data.proposal?.error) row.title = 'The PC could not read this upload: ' + data.proposal.error; }).catch(() => {});
      retry.addEventListener('click', async () => {
        retry.disabled = true;
        try { await inbox.retry(item.id); await loadInbox(); } catch (error) { inboxStatus(error.message); retry.disabled = false; }
      });
      row.append(retry);
    }
    return row;
  }));
  if (!items.length) byId('inbox-items').append(node('li', 'Nothing waiting.'));
  // Skill changes the PC drafted (EP-4): one tap to approve or reject; the PC applies the answer.
  byId('skill-changes').hidden = !changes.length;
  byId('skill-change-list').replaceChildren(...changes.map(({fileId, state, change}) => {
    const row = node('li');
    row.className = 'skill-change';
    const head = node('strong', change.title);
    const why = node('p', change.reason || 'A new way of reading this kind of upload.');
    why.className = 'muted';
    const details = node('details');
    details.append(node('summary', 'What it says'), node('p', change.text));
    row.append(head, why, details);
    if (state !== 'proposed') {
      row.append(node('p', state === 'approved' ? 'Approved · your PC applies it at its next run.' : 'Rejected.'));
      return row;
    }
    const actions = node('div');
    actions.className = 'actions';
    for (const [decision, label] of [['approved', 'Approve'], ['rejected', 'Reject']]) {
      const button = node('button', label);
      button.type = 'button';
      if (decision === 'approved') button.className = 'primary';
      button.addEventListener('click', async () => {
        for (const b of actions.querySelectorAll('button')) b.disabled = true;
        try { await skillDrive.answer(fileId, decision); await loadInbox(); }
        catch (error) { inboxStatus(error.message); for (const b of actions.querySelectorAll('button')) b.disabled = false; }
      });
      actions.append(button);
    }
    row.append(actions);
    return row;
  }));
  return items;
}
async function openInbox() {
  open('inbox-dialog');
  await loadInbox().catch(error => inboxStatus(error.message));
}
byId('inbox-open').addEventListener('click', openInbox);
byId('inbox-chip').addEventListener('click', openInbox);
inboxForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!inbox) return;
  const button = inboxForm.querySelector('button[type="submit"]');
  const data = new FormData(inboxForm);
  const file = data.get('file');
  button.disabled = true;
  inboxStatus('Saving to Google Drive…');
  try {
    await inbox.add({note: String(data.get('note')), file: file?.size ? file : null});
    inboxForm.reset();
    inboxStatus('Sent. Your PC will read it.');
    await loadInbox();
  } catch (error) { inboxStatus(error.message); }
  finally { button.disabled = false; }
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
    loadInbox().catch(() => {});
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
    inbox = new InboxDrive(token);
    skillDrive = new SkillDrive(token);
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
    Promise.all([inbox.open(connection.folderId), skillDrive.openSkills(connection.folderId)]).then(loadInbox).catch(error => notice(error.message));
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
  inbox = skillDrive = null;
  inboxChip([]);
  byId('inbox-items').replaceChildren();
  byId('skill-change-list').replaceChildren();
  inboxForm.reset();
  inboxStatus('');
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
  byId('import-form').reset();
  byId('export-form').reset();
  factForm.reset();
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
