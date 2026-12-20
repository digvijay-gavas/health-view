import test from 'node:test';
import assert from 'node:assert/strict';
import {dateWindow, deltaSince, importedOperations, journal, materialize, readJournal, upsert} from '../src/journal.js';
import {dayNumber, describeGroup, episodeFor, markers} from '../src/timeline.js';
import {unlockClientId} from '../src/vault.js';
import {JournalDrive} from '../src/journal-drive.js';
import {publishJournal, pcDrive} from '../scripts/publish.mjs';
import {JournalCrypto} from '../src/vault.js';
import {parseMarkdown} from '../src/model.js';

const source = [
  '- 2026-11-01 | weight | 72.4 kg',
  '- 2026-11-02 | dose taken | Example tablet',
  '- 2026-11-04 | prescription | Example tablet',
  '- 2026-11-10 | exercise | Jog | Twenty minutes',
  '- 2026-11-10 | meal | Missed lunch',
  '- 2026-11-10 .. 2026-11-11 | fast | Overnight fast',
].join('\n');

test('imported facts deduplicate and preserve measurement, date ranges and treatment status', async () => {
  const options = {name: 'synthetic.md', text: true};
  const first = await importedOperations(source, options);
  const second = await importedOperations(source, options);
  assert.deepEqual(first.map(op => op.id), second.map(op => op.id));
  const facts = materialize(first);
  assert.equal(facts.find(f => f.type === 'weight').measurements[0].value, 72.4);
  assert.equal(facts.find(f => f.type === 'dose').status, 'Use reported');
  assert.equal(facts.find(f => f.type === 'prescription').status, 'Prescribed · use unconfirmed');
  assert.equal(facts.find(f => f.type === 'fast').precision, 'range');
  await assert.rejects(importedOperations('- 2026-02-30 | note | Invalid', options), /invalid/i);
});

test('nearby facts form named clusters using one continuous scale and separate when spacing permits', async () => {
  const facts = materialize(await importedOperations(source, {text: true}));
  const zoomIn = markers(facts, dayNumber('2026-11-01'), dayNumber('2026-11-12'), 650, false);
  assert.ok(zoomIn.some(group => group.label === 'Example tablet' && group.type === 'prescription'));
  assert.ok(zoomIn.some(group => group.items.some(f => f.type === 'meal') && group.items.length > 1));
  const zoomOut = markers(facts, dayNumber('2026-10-01'), dayNumber('2026-12-12'), 460, true);
  assert.ok(zoomOut.length < zoomIn.length);
  assert.equal(zoomOut.flatMap(group => group.items).length, facts.length);
  const medication = describeGroup(facts.filter(f => f.type === 'dose' || f.type === 'prescription'));
  assert.equal(medication.label, 'Example tablet');
  assert.match(medication.counts, /1 dose taken/);
  assert.match(medication.counts, /1 prescription/);
});

test('delta includes moves out of a selected range and deletions, and round-trips', async () => {
  const [original] = await importedOperations(source, {text: true});
  const first = {...original, changedAt: '2026-11-02T00:00:00.000Z'};
  const old = materialize([first])[0];
  const updated = upsert({...old, ...dateWindow('2026-11-05')}, old, new Date('2026-11-03'));
  const deletion = {id: 'delete-sample', factId: old.factId, previous: dateWindow('2026-11-05'),
    changedAt: '2026-11-04T00:00:00.000Z', fact: null};
  const delta = deltaSince([first, updated, deletion], first.changedAt, '2026-11-01', '2026-11-01');
  assert.deepEqual(delta.map(op => op.id), [updated.id]);
  const roundTrip = readJournal(journal([first, updated, deletion]));
  assert.equal(materialize(roundTrip).length, 0);
  assert.equal(materialize(roundTrip.slice(0, 2))[0].start, '2026-11-05');
});

test('Market View PIN unlocks its OAuth ID', async () => {
  const pin = '110234';
  const encoder = new TextEncoder();
  const b64 = value => Buffer.from(value).toString('base64');
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  const material = await crypto.subtle.importKey('raw', encoder.encode(pin), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000},
    material, {name: 'AES-GCM', length: 256}, false, ['encrypt']);
  const clientId = 'example.apps.googleusercontent.com';
  const ciphertext = b64(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, encoder.encode(clientId)));
  const config = {version: 1, iterations: 600000, salt: b64(salt), iv: b64(iv), ciphertext};
  assert.equal(await unlockClientId(config, pin), clientId);
  await assert.rejects(unlockClientId(config, '0000'), /PIN/);
});

// A small stand-in for Drive: files with parents, public `properties` and per-app private
// `appProperties` (as in Drive, each Google app sees only its own) in two spaces, and the query
// forms the journal uses. `fetcher` is the website's Google app, `pcFetcher` View Back's. `log`
// records every request so tests can prove the PC never touches app data.
function fakeDrive() {
  const files = new Map(), log = [];
  let ids = 0, clock = 0;
  const add = (space, {appProperties, ...metadata}, content, app = 'web') => {
    const file = {metadata: {...metadata, spaces: [space], size: String(JSON.stringify(content ?? {}).length), createdTime: new Date(++clock * 1000).toISOString()}, content, private: {[app]: appProperties}};
    files.set(metadata.id, file);
    return file;
  };
  const view = (file, app) => ({...file.metadata, ...(file.private[app] ? {appProperties: file.private[app]} : {})});
  const as = app => async (url, options = {}) => {
    log.push(String(url));
    assert.equal(options.headers.Authorization, 'Bearer fake-token');
    const space = url.searchParams.get('spaces') ?? url.searchParams.get('space');
    if (url.pathname.endsWith('/generateIds')) return Response.json({ids: [(space === 'appDataFolder' ? 'app-' : 'id-') + ++ids]});
    if (options.method === 'POST' && url.pathname === '/drive/v3/files') {
      const body = JSON.parse(options.body);
      add('drive', {...body, parents: ['root']}, null, app);
      return Response.json({id: body.id});
    }
    if (options.method === 'POST') {
      assert.doesNotMatch(options.body, /72\.4 kg|Example tablet|Synthetic PC entry/);
      const sections = options.body.split('\r\n');
      const metadata = JSON.parse(sections[3]);
      add(metadata.parents[0] === 'appDataFolder' ? 'appDataFolder' : 'drive', metadata, JSON.parse(sections[7]), app);
      return Response.json({id: metadata.id});
    }
    if (options.method === 'PATCH') {
      const file = files.get(url.pathname.split('/').at(-1)), body = JSON.parse(options.body);
      assert.deepEqual(Object.keys(body), ['properties']);
      file.metadata.properties = {...file.metadata.properties, ...body.properties};
      return Response.json({id: file.metadata.id});
    }
    if (url.pathname !== '/drive/v3/files') {
      const entry = files.get(url.pathname.split('/').at(-1));
      if (!entry || (app !== 'web' && entry.metadata.spaces.includes('appDataFolder'))) return new Response('{}', {status: 404});
      return Response.json(url.searchParams.get('alt') === 'media' ? entry.content : view(entry, app));
    }
    const q = url.searchParams.get('q');
    const name = /name = '([^']+)'/.exec(q)?.[1], contains = /name contains '([^']+)'/.exec(q)?.[1];
    const parent = /'([^']+)' in parents/.exec(q)?.[1];
    assert.doesNotMatch(q, /appProperties has/);
    const found = [...files.values()].filter(f => f.metadata.spaces.includes(space) && (app === 'web' || space !== 'appDataFolder')
      && (!name || f.metadata.name === name) && (!contains || f.metadata.name.includes(contains)) && (!parent || f.metadata.parents?.includes(parent)));
    return Response.json({files: found.map(f => view(f, app))});
  };
  return {files, log, fetcher: as('web'), pcFetcher: as('pc'), add, inSpace: space => [...files.values()].filter(f => f.metadata.spaces.includes(space))};
}
const KEY = 'health-view-journal-key-v1.json';

test('the journal key lives in health-data, so the website and the PC read the same journal', async () => {
  const pin = '110234';
  const drive = fakeDrive();
  const operations = await importedOperations(source, {text: true});
  const local = new Map(operations.map(op => [op.id, op]));
  // The PC never starts a journal of its own.
  await assert.rejects(pcDrive('fake-token', pin, drive.pcFetcher).load(), /no journal in Google Drive yet/);
  assert.equal(drive.files.size, 0);
  const web = new JournalDrive('fake-token', pin, drive.fetcher);
  await web.sync(new Map());
  assert.equal(drive.inSpace('drive').filter(f => f.metadata.name === 'health-data').length, 1);
  assert.deepEqual(await publishJournal(web, operations), {verified: operations.length, added: operations.length});
  const keys = drive.inSpace('drive').filter(f => f.metadata.name === KEY);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].metadata.properties.healthViewKeyFor, keys[0].metadata.id);
  assert.equal(Buffer.from(keys[0].content.secret, 'base64').length, 32);
  assert.equal(drive.inSpace('appDataFolder').length, 0);
  const batch = drive.inSpace('drive').find(f => f.metadata.name.startsWith('health-view-journal-v1-'));
  assert.equal(batch.metadata.properties.healthViewKey, keys[0].metadata.id);
  assert.equal(batch.content.secret, undefined);

  const another = new JournalDrive('fake-token', pin, drive.fetcher);
  assert.deepEqual([...await another.sync(local)].map(([id]) => id), operations.map(op => op.id));
  assert.deepEqual(await publishJournal(another, operations), {verified: operations.length, added: 0});
  await assert.rejects(new JournalDrive('fake-token', '100234', drive.fetcher).sync(local), /decrypt/);

  const extra = await importedOperations('- 2026-11-05 | note | Synthetic PC entry', {text: true});
  drive.log.length = 0;
  const pc = pcDrive('fake-token', pin, drive.pcFetcher);
  assert.deepEqual(await publishJournal(pc, [...operations, ...extra]), {verified: operations.length + 1, added: 1});
  assert.ok(drive.log.every(url => !url.includes('appDataFolder')));
  assert.equal(drive.inSpace('drive').filter(f => f.metadata.name === KEY).length, 1);
  assert.ok((await new JournalDrive('fake-token', pin, drive.fetcher).load()).has(extra[0].id));
});

test('a journal made before ARC-0002 (app-data key, private tags) moves over on the website, and only then opens on the PC', async () => {
  const pin = '110234';
  const drive = fakeDrive();
  const operations = await importedOperations(source, {text: true});
  // The journal as the website left it: folder, a key in app data, one batch that names it.
  drive.add('drive', {id: 'folder-1', name: 'health-data', mimeType: 'application/vnd.google-apps.folder', parents: ['root'], appProperties: {healthViewJournal: '1'}});
  const secret = Buffer.alloc(32, 7).toString('base64');
  drive.add('appDataFolder', {id: 'app-legacy', name: KEY, parents: ['appDataFolder']}, {version: 1, secret});
  const encrypted = await new JournalCrypto(pin + ':' + secret).encrypt(journal(operations));
  drive.add('drive', {id: 'batch-1', name: 'health-view-journal-v1-batch-1.json', parents: ['folder-1'], appProperties: {healthViewKey: 'app-legacy'}}, encrypted);

  await assert.rejects(pcDrive('fake-token', pin, drive.pcFetcher).load(), /no journal in Google Drive yet/);
  assert.equal(drive.files.size, 3);
  assert.equal((await new JournalDrive('fake-token', pin, drive.fetcher).load()).size, operations.length);
  const moved = drive.inSpace('drive').filter(f => f.metadata.name === KEY);
  assert.deepEqual(moved.map(f => [f.metadata.parents[0], f.metadata.properties.healthViewKeyFor, f.content.secret]), [['folder-1', 'app-legacy', secret]]);
  assert.equal(drive.files.get('folder-1').metadata.properties.healthViewJournal, '1');
  assert.equal(drive.files.get('batch-1').metadata.properties.healthViewKey, 'app-legacy');

  drive.log.length = 0;
  const pc = pcDrive('fake-token', pin, drive.pcFetcher);
  assert.equal((await pc.load()).size, operations.length);
  const extra = await importedOperations('- 2026-11-05 | note | Synthetic PC entry', {text: true});
  await publishJournal(pc, [...operations, ...extra]);
  assert.ok(drive.log.every(url => !url.includes('appDataFolder')));
  // The PC writes with the moved key: no second key is created.
  assert.equal(drive.inSpace('drive').filter(f => f.metadata.name === KEY).length, 1);
  assert.equal(drive.inSpace('drive').filter(f => f.metadata.properties?.healthViewKey === 'app-legacy').length, 2);
  // A key record outside the journal folder is never trusted.
  drive.files.get(moved[0].metadata.id).metadata.parents = ['elsewhere'];
  await assert.rejects(pcDrive('fake-token', pin, drive.pcFetcher).load(), /journal key is not in health-data yet/);
});

test('legacy version-1 snapshots migrate without dropping approximate or undated facts', async () => {
  const markdown = '# Example\n**Compiled 29 November 2026**\n## October\n- Symptom detail\n## Background\n- Undated context';
  const snapshot = parseMarkdown(markdown, {name: 'legacy.md'});
  const facts = materialize(await importedOperations(snapshot));
  assert.deepEqual(facts.map(fact => fact.precision), ['approximate', 'undated']);
  assert.equal(facts[0].source, 'legacy.md');
});

test('cluster labels name the combined items and fold routine readings in briefly', () => {
  const fact = (type, ...titles) => titles.map((title, i) => ({type, title, factId: type + i,
    measurements: type === 'weight' ? [{value: Number(title.split(' ')[0]), unit: 'kg'}] : []}));
  const group = describeGroup([...fact('symptom', 'Sore throat', 'Headache', 'Sore throat'), ...fact('test', 'Complete blood count panel results'),
    ...fact('dose', 'Paracetamol'), ...fact('weight', '52.2 kg')]);
  assert.equal(group.label, 'Sore throat, Complete blood… +2 more · 52.2 kg');
  assert.equal(group.type, 'mixed');
  assert.match(group.counts, /3 symptoms · 1 dose taken · 1 test · 1 weigh-in/);
  assert.equal(describeGroup(fact('weight', '51.7 kg', '52.4 kg', '52.0 kg')).label, '3 weigh-ins 51.7–52.4 kg');
  assert.equal(describeGroup(fact('symptom', 'Cough', 'Fever')).label, 'Cough, Fever');
  assert.equal(describeGroup([...fact('symptom', 'Example symptom, with a longer description'), ...fact('weight', '52 kg', '53 kg')]).label, 'Example symptom… · 2 weigh-ins');
});

test('routine readings become daily dots unless they share an event marker', () => {
  const at = (date, type, title) => ({factId: date + type, type, title, start: date, end: date, precision: 'day',
    measurements: type === 'weight' ? [{value: Number(title.split(' ')[0]), unit: 'kg'}] : []});
  const facts = [at('2026-11-10', 'weight', '52.0 kg'), at('2026-11-11', 'weight', '52.1 kg'), at('2026-11-12', 'symptom', 'Cough'),
    at('2026-11-12', 'weight', '52.3 kg'), at('2026-11-20', 'weight', '52.5 kg')];
  const near = markers(facts, dayNumber('2026-11-08'), dayNumber('2026-11-22'), 700, true);
  const event = near.find(group => !group.daily);
  assert.deepEqual(event.items.map(f => f.title), ['Cough', '52.3 kg']);
  assert.equal(event.label, 'Cough · 52.3 kg');
  assert.deepEqual(near.filter(group => group.daily).map(group => group.label), ['52.0 kg', '52.1 kg', '52.5 kg']);
  const far = markers(facts, dayNumber('2026-01-01'), dayNumber('2026-12-31'), 300, true);
  assert.equal(far.flatMap(group => group.items).length, facts.length);
  assert.ok(far.filter(group => group.daily).length <= 2, 'daily dots merge when closer than a few pixels');
});

test('groups inside a written episode take its title; episodes are never markers and weigh-ins never count', () => {
  const at = (start, type, title, end = start) => ({factId: start + type + title, type, title, start, end,
    precision: start === end ? 'day' : 'range', measurements: []});
  const overview = at('2026-03-01', 'episode', 'Example condition: found and treated', '2026-04-30');
  const found = at('2026-03-01', 'episode', 'Example deficiency found', '2026-03-10');
  const treated = at('2026-03-11', 'episode', 'Example treatment course', '2026-04-30');
  const facts = [overview, found, treated, at('2026-03-02', 'test', 'Example panel'), at('2026-03-05', 'symptom', 'Example ache'),
    at('2026-03-05', 'weight', '60 kg'), at('2026-03-20', 'dose', 'Example injection'), at('2026-03-24', 'dose', 'Example injection')];
  const wide = markers(facts, dayNumber('2026-02-01'), dayNumber('2026-06-01'), 300, true);
  assert.ok(wide.every(group => group.items.every(fact => fact.type !== 'episode')));
  assert.ok(wide.some(group => group.label === 'Example condition: found and treated'));
  const close = markers(facts, dayNumber('2026-02-25'), dayNumber('2026-04-05'), 400, true);
  const first = close.find(group => group.items.some(fact => fact.title === 'Example panel'));
  assert.equal(first.label, 'Example deficiency found');
  assert.deepEqual(first.episodes.map(e => e.title), ['Example deficiency found']);
  assert.equal(first.items.filter(fact => fact.type !== 'weight').length, 2, 'the circle counts events only');
  const events = facts.filter(fact => ['test', 'dose'].includes(fact.type));
  assert.equal(episodeFor(events, [found, treated]).title, 'Example deficiency found → Example treatment course');
  assert.equal(episodeFor([at('2026-08-01', 'symptom', 'Later')], [found, treated]), null);
});

test('two narrow episodes describe a group better than a much broader overview', () => {
  const at = (start, type, title, end = start) => ({factId: start + title, type, title, start, end, precision: start === end ? 'day' : 'range', measurements: []});
  const overview = at('2026-01-01', 'episode', 'Whole example story', '2026-06-30');
  const a = at('2026-03-01', 'episode', 'Example chapter A', '2026-03-05');
  const b = at('2026-03-06', 'episode', 'Example chapter B', '2026-03-10');
  const items = [at('2026-03-02', 'symptom', 'One'), at('2026-03-04', 'symptom', 'Two'), at('2026-03-08', 'test', 'Three')];
  assert.equal(episodeFor(items, [overview, a, b]).title, 'Example chapter A → Example chapter B');
  assert.equal(episodeFor([...items, at('2026-05-01', 'test', 'Far'), at('2026-05-02', 'test', 'Farther')], [overview, a, b]).title, 'Whole example story');
});
