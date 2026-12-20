// The health inbox end to end against a fake Drive, with synthetic files and a fake extractor:
// the website uploads, the PC proposes, the website reviews; facts link back to their upload.
import test from 'node:test';
import assert from 'node:assert/strict';
import {InboxDrive, validNote} from '../src/inbox.js';
import {materialize, upsert, validateFact} from '../src/journal.js';
import {JournalDrive} from '../src/journal-drive.js';
import {SkillDrive} from '../src/skill-drive.js';
import {checkFact, findClaude, processInbox, inboxCounts, sameDayFact} from '../scripts/inbox-pc.mjs';
import {runInbox} from '../scripts/pc.mjs';
import {resolve as resolvePath} from 'node:path';
// An absolute path on any system; never run (a fake runner or extractor stands in).
const FAKE_CLAUDE = resolvePath('fake-claude.exe');

// A small Drive: folders and files with public properties, multipart uploads (binary kept as bytes),
// PATCH of properties, parents and names, and the list queries the inbox uses.
function fakeDrive() {
  const files = new Map(), log = [];
  let ids = 0, clock = 0;
  const put = (metadata, content = null) => {
    files.set(metadata.id, {...metadata, parents: metadata.parents ?? ['root'], properties: {...metadata.properties},
      createdTime: new Date(++clock * 1000).toISOString(), content});
    return Response.json({id: metadata.id});
  };
  const fetcher = async (url, options = {}) => {
    log.push((options.method ?? 'GET') + ' ' + url.pathname);
    assert.equal(options.headers.Authorization, 'Bearer fake-token');
    if (url.pathname.endsWith('/generateIds')) return Response.json({ids: ['id-' + ++ids]});
    if (options.method === 'POST' && url.pathname === '/drive/v3/files') return put(JSON.parse(options.body));
    if (options.method === 'POST') {
      const body = Buffer.from(await new Response(options.body).arrayBuffer());
      const boundary = '--' + /boundary=(.+)$/.exec(options.headers['Content-Type'])[1];
      const parts = [];
      for (let at = body.indexOf(boundary); at !== -1;) {
        const next = body.indexOf(boundary, at + boundary.length);
        if (next === -1) break;
        const part = body.subarray(at + boundary.length + 2, next - 2);
        parts.push(part.subarray(part.indexOf('\r\n\r\n') + 4));
        at = next;
      }
      const metadata = JSON.parse(parts[0].toString());
      if (files.has(metadata.id)) return new Response('{}', {status: 409});
      return put(metadata, metadata.mimeType === 'application/json' ? JSON.parse(parts[1].toString()) : Buffer.from(parts[1]));
    }
    const id = url.pathname.split('/').at(-1);
    if (options.method === 'PATCH') {
      const file = files.get(id), body = JSON.parse(options.body);
      if (body.properties) Object.assign(file.properties, body.properties);
      if (body.name) file.name = body.name;
      if (body.trashed) file.trashed = true;
      const add = url.searchParams.get('addParents'), remove = url.searchParams.get('removeParents');
      if (add) file.parents = [...file.parents.filter(p => p !== remove), add];
      return Response.json({id});
    }
    if (url.pathname !== '/drive/v3/files') {
      const file = files.get(id);
      if (!file) return new Response('{}', {status: 404});
      return Buffer.isBuffer(file.content) ? new Response(file.content) : Response.json(file.content);
    }
    const q = url.searchParams.get('q');
    const name = /name = '([^']+)'/.exec(q)?.[1], contains = /name contains '([^']+)'/.exec(q)?.[1];
    const parent = /'([^']+)' in parents/.exec(q)?.[1], mime = /mimeType = '([^']+)'/.exec(q)?.[1];
    const found = [...files.values()].filter(f => !f.trashed && (!name || f.name === name) && (!contains || f.name.includes(contains))
      && (!parent || f.parents.includes(parent)) && (!mime || f.mimeType === mime));
    return Response.json({files: found.map(({content, ...meta}) => ({...meta, size: String(content?.length ?? 0)}))});
  };
  return {files, log, fetcher};
}

const folder = 'application/vnd.google-apps.folder';
const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([0, 255, 128, 10]), Buffer.from('synthetic report')]);

// An in-memory skill store with the same calls as View Back's (synthetic skills only).
function fakeSkills(initial = []) {
  const skills = new Map(initial.map(s => [s.name, {version: 1, accepted: 0, recognise: '', ...s}]));
  const changes = [], log = [];
  let n = 0;
  return {skills, changes, log,
    async list() { return [...skills.values()].map(s => ({...s})); },
    async pending() { return changes.filter(c => c.status === 'proposed').map(c => ({...c})); },
    async propose(change) { const id = '20261220-2100' + String(++n).padStart(2, '0') + '-abcd'; changes.push({...change, id, status: 'proposed'}); log.push('propose ' + change.skill); return {id}; },
    async decide(skill, id, decision) {
      const c = changes.find(x => x.skill === skill && x.id === id);
      c.status = decision; log.push(decision + ' ' + skill);
      if (decision === 'approved') skills.set(skill, {name: skill, title: c.title, recognise: c.recognise, text: c.text, version: (skills.get(skill)?.version ?? 0) + 1, trusted: false, accepted: skills.get(skill)?.accepted ?? 0});
      return {decision};
    },
    async outcome(name, {accepted}) { const s = skills.get(name); s.trusted = accepted; if (accepted) s.accepted++; log.push((accepted ? 'accepted ' : 'corrected ') + name); },
  };
}
const memoryState = () => { let value = null; return {read: async () => value, write: async v => { value = structuredClone(v); }}; };
const weightFact = (start, kg, over = {}) => ({type: 'weight', title: 'Weight ' + kg + ' kg', body: '', start, end: start, precision: 'day', dateLabel: '', status: '',
  origin: 'extraction', source: 'board.png', unclear: false, measurements: [{metric: 'Weight', raw: String(kg), unit: 'kg', value: kg}], ...over});
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const loadFacts = async drive => materialize((await new JournalDrive('fake-token', null, drive.fetcher, {appData: false}).load()).values());

test('a new kind of upload is added unverified and drafts a skill; approved from the phone, it reads the next upload, trusted after one accepted', async () => {
  const drive = fakeDrive();
  drive.files.set('health', {id: 'health', name: 'health-data', mimeType: folder, parents: ['root'], properties: {healthViewJournal: '1'}, createdTime: 't0', content: null});
  const web = new InboxDrive('fake-token', drive.fetcher);
  await web.open('health');
  await assert.rejects(web.add({note: '  '}), /Add a note or choose/);
  await assert.rejects(web.add({note: 'x', file: new File([pdf], 'r.exe', {type: 'application/x-msdownload'})}), /PDF, JPEG/);
  const first = await web.add({file: new File([png], 'board.png', {type: 'image/png'}), now: new Date('2026-12-20T10:00:00Z')});
  assert.deepEqual(validNote([...drive.files.values()].find(f => f.name === 'note.json' && f.parents[0] === first).content).date, null, 'no date is asked');
  assert.deepEqual(await inboxCounts({token: 'fake-token', fetcher: drive.fetcher}), {waiting: 1, failed: 0});

  const skills = fakeSkills(), state = memoryState(), seen = [];
  const classify = async (body, options) => { seen.push({step: 'classify', skills: options.skills.map(s => s.name), model: options.model}); return options.skills[0]?.name ?? 'new'; };
  let next = [];
  const read = async (body, options) => { seen.push({step: 'read', skill: body.skill?.name ?? null, bytes: body.attachment && Buffer.from(body.attachment.content, 'base64'), recent: body.recent.length, model: options.model}); return next.shift(); };
  let clock = Date.parse('2026-12-20T21:00:00Z');
  const run = () => processInbox({token: 'fake-token', fetcher: drive.fetcher, skills, state, classify, read, model: 'sonnet', executable: FAKE_CLAUDE,
    pc: 'SYNTHETIC-PC', now: () => new Date(clock += 1000)});

  next = [{facts: [weightFact('2026-12-01', 70.2), weightFact('2026-12-02', 70.0)], corrections: [],
    skillChange: {skill: 'demo-board', title: 'Demo board', recognise: 'A synthetic board of weights', text: 'Synthetic rule: read each row.', reason: 'New kind'}}];
  const counts = await run();
  assert.deepEqual([counts.waiting, counts.added, counts.unverified, counts.proposed], [1, 0, 2, 1]);
  assert.deepEqual(seen.slice(0, 2).map(s => [s.step, s.model]), [['classify', 'haiku'], ['read', 'sonnet']]);
  assert.deepEqual(seen[1].bytes, png, 'the original bytes are read');
  let facts = await loadFacts(drive);
  assert.deepEqual(facts.map(f => [f.start, f.verification, f.upload, f.skill ?? null]).sort(), [['2026-12-01', 'unverified', first, null], ['2026-12-02', 'unverified', first, null]]);
  assert.deepEqual(drive.files.get(first).properties, {healthViewInbox: 'done', healthViewAdded: '2'});
  const record = (await web.read(first)).proposal;
  assert.deepEqual([record.kind, record.model, record.pc, record.skill, record.facts.length], ['new', 'sonnet', 'SYNTHETIC-PC', null, 2]);

  // The phone sees the drafted skill in the Drive cache and approves it with one tap.
  const phone = new SkillDrive('fake-token', drive.fetcher);
  await phone.openSkills('health');
  const [cached] = await phone.cached();
  assert.deepEqual([cached.state, cached.change.skill, cached.change.text], ['proposed', 'demo-board', 'Synthetic rule: read each row.']);
  await phone.answer(cached.fileId, 'approved');

  // Next upload: the answer is applied to the store, the skill is used, but it is not trusted yet.
  const second = await web.add({file: new File([png], 'board-2.png', {type: 'image/png'}), now: new Date('2026-12-21T10:00:00Z')});
  next = [{facts: [weightFact('2026-12-03', 69.9)], corrections: [], skillChange: null}];
  const again = await run();
  assert.deepEqual([again.decided, again.unverified, again.added], [1, 1, 0]);
  assert.equal(seen.at(-1).skill, 'demo-board');
  assert.deepEqual(await phone.cached(), [], 'the answered change left the cache');

  // The owner taps "Looks right" on the second upload's fact: the next run trusts the skill.
  facts = await loadFacts(drive);
  const ops = facts.filter(f => f.upload === second).map(f => upsert(validateFact({...f, verification: 'verified'}), f, new Date('2026-12-21T12:00:00Z')));
  await new JournalDrive('fake-token', null, drive.fetcher, {appData: false}).sync(new Map(ops.map(op => [op.id, op])));
  const third = await web.add({file: new File([png], 'board-3.png', {type: 'image/png'}), now: new Date('2026-12-22T10:00:00Z')});
  next = [{facts: [weightFact('2026-12-04', 69.8), weightFact('2026-12-05', 69.7, {unclear: true}), weightFact('2026-12-06', 99)], corrections: [], skillChange: null}];
  const trusted = await run();
  assert.equal(trusted.learned, 1);
  assert.equal(skills.skills.get('demo-board').trusted, true);
  facts = await loadFacts(drive);
  assert.deepEqual(facts.filter(f => f.upload === third).map(f => [f.start, f.verification]).sort(),
    [['2026-12-04', 'trusted'], ['2026-12-05', 'unverified'], ['2026-12-06', 'unverified']], 'unclear and implausible values stay unverified');

  // A note on a later upload says an earlier reading was wrong: it is corrected (history kept) and trust drops.
  const wrong = facts.find(f => f.start === '2026-12-04');
  await web.add({note: 'The 4 Dec weight was 68.8, not 69.8', now: new Date('2026-12-23T10:00:00Z')});
  next = [{facts: [], corrections: [{factId: wrong.factId, reason: 'owner note', fact: weightFact('2026-12-04', 68.8)}], skillChange: null}];
  const fixed = await run();
  assert.equal(fixed.corrected, 1);
  facts = await loadFacts(drive);
  const now = facts.find(f => f.factId === wrong.factId);
  assert.deepEqual([now.measurements[0].value, now.verification, now.upload, now.skill], [68.8, 'corrected', third, 'demo-board']);
  const history = [...(await new JournalDrive('fake-token', null, drive.fetcher, {appData: false}).load()).values()].filter(op => op.factId === wrong.factId);
  assert.equal(history.length, 2, 'the earlier value stays in the journal');
  assert.equal(skills.skills.get('demo-board').trusted, false);
  assert.ok(skills.log.includes('corrected demo-board'));

  // A failed upload can be sent back; its earlier record is kept under another name.
  const broken = await web.add({note: 'Synthetic note', now: new Date('2026-12-24T10:00:00Z')});
  next = [Promise.reject(new Error('Claude could not produce a valid fact extract.'))];
  next[0].catch(() => {});
  assert.equal((await run()).failed, 1);
  assert.match((await web.read(broken)).proposal.error, /valid fact extract/);
  await web.retry(broken);
  assert.deepEqual((await web.items()).map(item => [item.id, item.state]), [[broken, 'waiting']]);
  assert.ok([...drive.files.values()].some(f => f.parents[0] === broken && f.name.startsWith('proposal-2026-12-20T21-')));
  await assert.rejects(processInbox({token: 'fake-token', fetcher: drive.fetcher, model: 'sonnet; rm'}), /INVALID_MODEL/);
});

test('a fix by the owner drops trust and may draft a better skill', async () => {
  const drive = fakeDrive();
  drive.files.set('health', {id: 'health', name: 'health-data', mimeType: folder, parents: ['root'], properties: {healthViewJournal: '1'}, createdTime: 't0', content: null});
  const web = new InboxDrive('fake-token', drive.fetcher);
  await web.open('health');
  const skills = fakeSkills([{name: 'demo-board', title: 'Demo board', text: 'Rule.', trusted: true, accepted: 1}]), state = memoryState();
  const upload = await web.add({file: new File([png], 'board.png', {type: 'image/png'})});
  let learned = null;
  const options = {token: 'fake-token', fetcher: drive.fetcher, skills, state, executable: FAKE_CLAUDE, classify: async () => 'demo-board',
    read: async () => ({facts: [weightFact('2026-12-01', 70.2)], corrections: [], skillChange: null}),
    learn: async input => { learned = input; return {skill: 'demo-board', title: 'Demo board', recognise: '', text: 'Better rule.', reason: 'Owner fixed a value'}; }};
  assert.equal((await processInbox(options)).added, 1);
  const [fact] = await loadFacts(drive);
  assert.equal(fact.verification, 'trusted');
  const fix = upsert(validateFact({...fact, measurements: [{metric: 'Weight', raw: '71.2', unit: 'kg', value: 71.2}], verification: 'corrected'}), fact);
  await new JournalDrive('fake-token', null, drive.fetcher, {appData: false}).sync(new Map([[fix.id, fix]]));
  const counts = await processInbox(options);
  assert.deepEqual([counts.learned, counts.proposed], [1, 1]);
  assert.equal(skills.skills.get('demo-board').trusted, false);
  assert.equal(learned.kept[0].measurements[0].value, 71.2);
  assert.equal(learned.proposed[0].measurements[0].value, 70.2);
  assert.deepEqual(skills.changes.map(c => [c.skill, c.status, c.text]), [['demo-board', 'proposed', 'Better rule.']]);
  assert.equal((await processInbox(options)).learned, 0, 'each review is learned from once');
  assert.ok(upload);
});

test('the PC never starts an inbox, and the daily run uses the chosen model and View Back\'s login', async () => {
  const drive = fakeDrive();
  drive.files.set('health', {id: 'health', name: 'health-data', mimeType: folder, parents: ['root'], properties: {}, createdTime: 't0', content: null});
  const none = await processInbox({token: 'fake-token', fetcher: drive.fetcher, executable: FAKE_CLAUDE});
  assert.equal(none.waiting, 0);
  assert.equal(drive.files.size, 1, 'nothing was created');
  assert.ok(!drive.log.some(line => line.startsWith('POST')));

  const calls = [];
  const ctx = {google: {accessToken: async () => 'fake-token'}, settings: {read: async () => ({model: 'opus'})}};
  assert.deepEqual(await runInbox(ctx, {process: async options => { calls.push(options); return {waiting: 0}; }}), {waiting: 0});
  assert.deepEqual([calls[0].token, calls[0].model, calls[0].skills, calls[0].state], ['fake-token', 'opus', null, null]);
});

test('Claude Code is found from the setting or the usual install places', () => {
  const env = {APPDATA: 'C:/Users/x/AppData/Roaming', USERPROFILE: 'C:/Users/x'};
  const npm = 'C:/Users/x/AppData/Roaming/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'.replaceAll('/', '\\');
  assert.equal(findClaude(env, path => path.replaceAll('/', '\\') === npm).replaceAll('/', '\\'), npm);
  assert.equal(findClaude({...env, HEALTH_CLAUDE_EXECUTABLE: 'D:/tools/claude.exe'}, path => path === 'D:/tools/claude.exe'), 'D:/tools/claude.exe');
  assert.throws(() => findClaude(env, () => false), /CLAUDE_NOT_FOUND/);
});

test('one value per parameter per day: a same-day reading repeats or replaces, never adds a second', () => {
  const w = (start, kg, type = 'weight') => ({type, start, measurements: [{metric: 'Weight', value: kg, raw: String(kg), unit: 'kg'}]});
  const journal = [w('2026-11-12', 52.2), w('2026-11-13', 52.4)];
  assert.equal(sameDayFact(w('2026-11-14', 52), journal), null, 'a new day');
  assert.deepEqual(sameDayFact(w('2026-11-12', 52.2), journal), {old: journal[0], same: true}, 'the same reading again');
  assert.deepEqual(sameDayFact(w('2026-11-12', 51.9), journal), {old: journal[0], same: false}, 'a different reading that day');
  assert.equal(sameDayFact(w('2026-11-12', 51.9, 'test'), journal), null, 'another kind of fact');
  // The day being replaced does not count against the new reading.
  assert.equal(checkFact(w('2026-11-12', 51.9), journal), 'same day already');
  assert.equal(checkFact(w('2026-11-12', 51.9), journal, {replacing: journal[0]}), null);
});
