import {test} from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {HealthPC, healthAdmin} from '../scripts/pc.mjs';
import {createDevServer} from '../scripts/dev-local.mjs';

const listen = server => new Promise(done => server.listen(0, '127.0.0.1', () => done(server.address().port)));
const close = server => { server.closeAllConnections(); return new Promise(done => server.close(done)); };
function call(port, path, {method = 'GET', headers = {}, body, host = '127.0.0.1:' + port} = {}) {
  return new Promise((done, fail) => {
    const req = request({host: '127.0.0.1', port, path, method, agent: false, headers: {Host: host, ...headers}}, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', c => { text += c; });
      res.on('end', () => done({status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text)}));
    });
    req.on('error', fail); req.end(body);
  });
}
const PIN = '135790';

// A View Back module context with no DPAPI, Google or real PIN behind it.
function fakeContext({connected = true} = {}) {
  let secret = null;
  return {name: 'health-view',
    secrets: {read: async () => secret, write: async value => { secret = value; }, remove: async () => { secret = null; }},
    google: {status: async () => ({connected}), accessToken: async () => { if (!connected) throw new Error('GOOGLE_LOGIN_REQUIRED'); return 'synthetic-access'; }}};
}

test('the Health View page checks the journal without a PIN or showing it, and saves only a PIN that opens Health View', async () => {
  const ctx = fakeContext();
  const opened = [];
  const service = new HealthPC(ctx, {unlock: async pin => { if (pin !== PIN) throw new Error('PIN'); },
    drive: token => ({load: async () => { opened.push(token); return new Map([['a', {}], ['b', {}]]); }, clear() {}}),
    viewer: async () => ({url: 'http://127.0.0.1:5188/', server: {close: done => done()}})});
  assert.deepEqual(await service.status(), {pin: false, google: true, check: null, viewer: null});
  await assert.rejects(service.openViewer(), /PIN_REQUIRED/);
  await assert.rejects(service.savePin({pin: '12'}), /PIN_FORMAT/);
  await assert.rejects(service.savePin({pin: '000000'}), /WRONG_PIN/);
  const check = await service.verify();
  assert.deepEqual([check.ok, check.changes], [true, 2]);
  assert.deepEqual(opened, ['synthetic-access']);
  await service.savePin({pin: PIN});
  assert.deepEqual(await ctx.secrets.read(), {pin: PIN});
  assert.equal((await service.openViewer()).url, 'http://127.0.0.1:5188/');
  await service.forgetPin();
  assert.deepEqual(await service.status(), {pin: false, google: true, check: null, viewer: null});
  const offline = new HealthPC(fakeContext({connected: false}), {unlock: async () => {}});
  assert.equal((await offline.verify()).error, 'GOOGLE_LOGIN_REQUIRED');
});

test('the page is described as data: every button maps to an action, and status never carries the PIN', async () => {
  const ctx = fakeContext();
  const admin = healthAdmin(ctx, new HealthPC(ctx, {unlock: async pin => { if (pin !== PIN) throw new Error('PIN'); },
    drive: () => ({load: async () => new Map([['a', {}]]), clear() {}})}));
  const buttons = admin.page.sections.flatMap(section => (section.actions ?? []).map(action => action.id));
  assert.deepEqual(buttons, ['check', 'pin', 'forget-pin', 'viewer', 'stop-viewer']);
  assert.equal(admin.ui, undefined);
  let view = await admin.status();
  assert.deepEqual([view.sections.pin.badge.text, view.actions.viewer, view.actions['forget-pin']], ['Not saved', false, false]);
  await assert.rejects(admin.action('pin', {pin: '000000'}), /WRONG_PIN/);
  assert.deepEqual(await admin.action('pin', {pin: PIN}), {message: 'PIN saved.'});
  await admin.action('check', {});
  view = await admin.status();
  assert.deepEqual([view.sections.pin.badge.text, view.sections.check.result.text, view.actions.viewer], ['Saved', 'Works: read 1 journal changes.', true]);
  assert.ok(!JSON.stringify(view).includes(PIN));
});

test('dev:local serves the bypass only to same-origin pages and sends Drive calls through the View Back proxy', async () => {
  const proxied = [];
  const proxy = async (req, res, path) => { proxied.push([req.method, path]); res.writeHead(200, {'Content-Type': 'application/json'}); res.end('{"files":[]}'); };
  const server = createDevServer({port: 0, pin: async () => PIN, proxy});
  const port = await listen(server);
  // createDevServer checks Host against its configured port; rebuild with the real one.
  await close(server);
  const live = createDevServer({port, pin: async () => PIN, proxy});
  await new Promise(done => live.listen(port, '127.0.0.1', done));
  const unset = createDevServer({port, pin: async () => { throw new Error('PIN_REQUIRED'); }, proxy});
  try {
    assert.equal((await call(port, '/', {host: 'rebind.test:' + port})).status, 421);
    const page = await call(port, '/');
    assert.match(page.text, /<head><script src="\/dev\/stub.js"><\/script>/);
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.equal((await call(port, '/dev/session')).status, 403);
    assert.equal((await call(port, '/dev/session', {headers: {'Sec-Fetch-Site': 'cross-site'}})).status, 403);
    assert.equal((await call(port, '/dev/session', {headers: {'Sec-Fetch-Site': 'same-origin'}})).json().pin, PIN);
    assert.equal((await call(port, '/scripts/pc.mjs')).status, 404);
    assert.equal((await call(port, '/src/../package.json')).status, 404);
    assert.equal((await call(port, '/src/app.js')).status, 200);
    assert.equal((await call(port, '/dev-drive/drive/v3/files?q=x', {headers: {'Sec-Fetch-Site': 'same-origin'}})).status, 200);
    assert.equal((await call(port, '/dev-drive/drive/v3/files', {headers: {'Sec-Fetch-Site': 'cross-site'}})).status, 403);
    assert.deepEqual(proxied, [['GET', 'drive/v3/files?q=x']]);
  } finally { await close(live); }
  await new Promise(done => unset.listen(port, '127.0.0.1', done));
  try {
    const missing = await call(port, '/dev/session', {headers: {'Sec-Fetch-Site': 'same-origin'}});
    assert.deepEqual([missing.status, missing.text], [503, 'Open View Back Admin: connect Google and save the Health View PIN first.']);
  } finally { await close(unset); }
});
