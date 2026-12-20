// The health inbox end to end against a fake Drive, with synthetic files and a fake extractor:
// the website uploads, the PC proposes, the website reviews; facts link back to their upload.
import test from 'node:test';
import assert from 'node:assert/strict';
import {InboxDrive, validNote} from '../src/inbox.js';
import {materialize, upsert, validateFact} from '../src/journal.js';
import {findClaude, processInbox, inboxCounts} from '../scripts/inbox-pc.mjs';
import {runInbox} from '../scripts/pc.mjs';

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

test('an upload waits in health-data/inbox, the PC proposes facts with where and how it read them, and review keeps the original', async () => {
  const drive = fakeDrive();
  drive.files.set('health', {id: 'health', name: 'health-data', mimeType: folder, parents: ['root'], properties: {}, createdTime: 't0', content: null});

  // Website: open (creates inbox and done) and add a file with a note, and a note alone.
  const web = new InboxDrive('fake-token', drive.fetcher);
  assert.equal(await web.open('health'), true);
  await assert.rejects(web.add({note: '  '}), /Add a note or choose/);
  await assert.rejects(web.add({note: 'x', file: new File([pdf], 'r.exe', {type: 'application/x-msdownload'})}), /PDF, JPEG/);
  const reportId = await web.add({note: 'Synthetic lab visit', date: '2026-11-03', file: new File([pdf], 'synthetic-report.pdf', {type: 'application/pdf'}),
    now: new Date('2026-12-20T10:00:00Z')});
  const noteId = await web.add({note: 'Synthetic note only', now: new Date('2026-12-20T10:05:00Z')});
  assert.deepEqual((await web.items()).map(item => item.state), ['waiting', 'waiting']);
  const stored = [...drive.files.values()].find(f => f.name === 'synthetic-report.pdf');
  assert.deepEqual(stored.content, pdf, 'the original is kept byte for byte');
  assert.deepEqual(drive.files.get(reportId).parents, [web.inboxId]);
  assert.deepEqual(validNote([...drive.files.values()].find(f => f.name === 'note.json' && f.parents[0] === reportId).content),
    {version: 1, uploadedAt: '2026-12-20T10:00:00.000Z', note: 'Synthetic lab visit', date: '2026-11-03',
      file: {name: 'synthetic-report.pdf', mediaType: 'application/pdf', size: pdf.length}});
  assert.deepEqual(await inboxCounts({token: 'fake-token', fetcher: drive.fetcher}), {waiting: 2, proposed: 0, failed: 0});

  // PC: a fake extractor sees the note, the date and the original bytes; the note-only upload fails.
  const seen = [];
  const extract = async (body, options) => {
    seen.push({...body, attachment: body.attachment && {name: body.attachment.name, bytes: Buffer.from(body.attachment.content, 'base64')}, model: options.model});
    if (!body.attachment) throw new Error('Claude could not produce a valid fact extract.');
    return [validateFact({type: 'test', title: 'Synthetic panel', body: '', start: '2026-11-03', end: '2026-11-03', precision: 'day',
      dateLabel: '', status: 'Reported', origin: 'extraction', source: body.attachment.name,
      measurements: [{metric: 'Example', raw: '12', unit: 'U/L', value: 12, low: 5, high: 40}]})];
  };
  const counts = await processInbox({token: 'fake-token', fetcher: drive.fetcher, extract, model: 'sonnet', instructions: 'Synthetic rule', executable: 'C:/fake/claude.exe',
    pc: 'SYNTHETIC-PC', now: () => new Date('2026-12-20T21:00:00Z')});
  assert.deepEqual(counts, {waiting: 2, proposed: 1, failed: 1});
  assert.deepEqual(seen.map(s => [s.description, s.date, s.attachment?.name ?? null, s.model]),
    [['Synthetic lab visit', '2026-11-03', 'synthetic-report.pdf', 'sonnet'], ['Synthetic note only', null, null, 'sonnet']]);
  assert.deepEqual(seen[0].attachment.bytes, pdf);
  assert.deepEqual(seen.map(s => [s.instructions, /^\d{4}-\d\d-\d\d$/.test(s.uploaded)]), [['Synthetic rule', true], ['Synthetic rule', true]]);
  // Processed once: a second run finds nothing waiting.
  assert.deepEqual(await processInbox({token: 'fake-token', fetcher: drive.fetcher, extract, executable: 'C:/fake/claude.exe'}), {waiting: 0, proposed: 0, failed: 0});
  await assert.rejects(processInbox({token: 'fake-token', fetcher: drive.fetcher, extract, model: 'sonnet; rm'}), /INVALID_MODEL/);

  // Website: review. The proposal says where, when and by which model; the fact links to its upload.
  const items = await web.items();
  assert.deepEqual(items.map(item => item.state), ['proposed', 'failed']);
  const {note, proposal, original} = await web.read(reportId);
  assert.equal(note.note, 'Synthetic lab visit');
  assert.ok(original);
  assert.deepEqual([proposal.processedAt, proposal.model, proposal.pc], ['2026-12-20T21:00:00.000Z', 'sonnet', 'SYNTHETIC-PC']);
  const fact = validateFact({...proposal.facts[0], origin: 'extraction', source: note.file.name, upload: reportId});
  const [shown] = materialize([upsert(fact)]);
  assert.equal(shown.upload, reportId);
  await assert.rejects(Promise.resolve().then(() => validateFact({...fact, upload: '../x'})), /invalid/);
  assert.equal('upload' in validateFact({...fact, upload: undefined}), false, 'older facts stay unchanged');
  await web.finish(reportId, {added: 1});
  assert.deepEqual(drive.files.get(reportId).parents, [web.doneId]);
  assert.deepEqual(drive.files.get(reportId).properties, {healthViewInbox: 'done', healthViewAdded: '1'});
  assert.ok([...drive.files.values()].some(f => f.name === 'synthetic-report.pdf' && f.parents[0] === reportId), 'the original stays with it');

  // A failed upload can be sent back; its earlier proposal is kept under another name.
  assert.match((await web.read(noteId)).proposal.error, /valid fact extract/);
  await web.retry(noteId);
  assert.deepEqual((await web.items()).map(item => [item.id, item.state]), [[noteId, 'waiting']]);
  assert.ok([...drive.files.values()].some(f => f.parents[0] === noteId && f.name.startsWith('proposal-2026-12-20T21-00-00')));
  assert.equal((await web.read(noteId)).proposal, null);
});

test('the PC never starts an inbox, and the daily run uses the chosen model and View Back\'s login', async () => {
  const drive = fakeDrive();
  drive.files.set('health', {id: 'health', name: 'health-data', mimeType: folder, parents: ['root'], properties: {}, createdTime: 't0', content: null});
  assert.deepEqual(await processInbox({token: 'fake-token', fetcher: drive.fetcher, extract: async () => [], executable: 'C:/fake/claude.exe'}), {waiting: 0, proposed: 0, failed: 0});
  assert.equal(drive.files.size, 1, 'nothing was created');
  assert.ok(!drive.log.some(line => line.startsWith('POST')));

  const calls = [];
  const ctx = {google: {accessToken: async () => 'fake-token'}, settings: {read: async () => ({model: 'opus'})}};
  assert.deepEqual(await runInbox(ctx, {process: async options => { calls.push(options); return {waiting: 0}; }}), {waiting: 0});
  assert.deepEqual([calls[0].token, calls[0].model], ['fake-token', 'opus']);
});

test('Claude Code is found from the setting or the usual install places', () => {
  const env = {APPDATA: 'C:/Users/x/AppData/Roaming', USERPROFILE: 'C:/Users/x'};
  const npm = 'C:/Users/x/AppData/Roaming/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe'.replaceAll('/', '\\');
  assert.equal(findClaude(env, path => path.replaceAll('/', '\\') === npm).replaceAll('/', '\\'), npm);
  assert.equal(findClaude({...env, HEALTH_CLAUDE_EXECUTABLE: 'D:/tools/claude.exe'}, path => path === 'D:/tools/claude.exe'), 'D:/tools/claude.exe');
  assert.throws(() => findClaude(env, () => false), /CLAUDE_NOT_FOUND/);
});
