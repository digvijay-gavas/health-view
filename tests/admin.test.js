import {test} from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAdminServer, AdminService} from '../scripts/admin.mjs';
import {createDevServer} from '../scripts/dev-local.mjs';

const listen = server => new Promise(done => server.listen(0, '127.0.0.1', () => done(server.address().port)));
const close = server => { server.closeAllConnections(); return new Promise(done => server.close(done)); };
function call(port, path, {method = 'GET', headers = {}, body, host = '127.0.0.1:' + port} = {}) {
  return new Promise((done, fail) => {
    const req = request({host: '127.0.0.1', port, path, method, headers: {Host: host, ...headers}}, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', c => { text += c; });
      res.on('end', () => done({status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text)}));
    });
    req.on('error', fail); req.end(body);
  });
}
const synthetic = {client: {client_id: '1-synthetic.apps.googleusercontent.com', client_secret: 'synthetic'}, pin: '135790', refreshToken: 'synthetic-refresh',
  keys: {'synthetic-key': 'A'.repeat(43) + '='}};

function fakeService(home) {
  const files = new Map();
  let shared = null;
  return new AdminService({home, shared: {read: async () => shared, save: async client => { shared = client; }},
    store: {save: async (path, value) => files.set(path, value), read: async path => files.get(path), remove: async path => files.delete(path), exists: async path => files.has(path)},
    auth: async (client, onReady) => { onReady('http://127.0.0.1:1/setup/synthetic'); return {pin: synthetic.pin, remember: true, credentials: {...synthetic, client}}; },
    drive: async saved => ({load: async () => new Map([['a', {}], ['b', {}]]), clear() {}, saved}),
    viewer: {start: async () => ({close: done => done()})}});
}

test('admin requires its launch key, then connects, checks and disconnects a synthetic account', async () => {
  const home = await mkdtemp(join(tmpdir(), 'health-admin-'));
  const app = createAdminServer({service: fakeService(home), key: 'synthetic-key'});
  const port = await listen(app.server);
  const origin = 'http://127.0.0.1:' + port;
  try {
    assert.equal((await call(port, '/api/status', {host: 'evil.test:' + port})).status, 403);
    assert.equal((await call(port, '/api/status', {headers: {'X-Health-Admin': '1'}})).status, 403);
    assert.equal((await call(port, '/api/session', {method: 'POST', headers: {Origin: origin, 'X-Admin-Key': 'wrong'}})).status, 403);
    const session = await call(port, '/api/session', {method: 'POST', headers: {Origin: origin, 'X-Admin-Key': 'synthetic-key'}});
    assert.equal(session.status, 200);
    const cookie = session.headers['set-cookie'][0].split(';')[0];
    assert.match(session.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
    const headers = {Cookie: cookie, 'X-Health-Admin': '1'};
    const action = body => call(port, '/api/action', {method: 'POST', headers: {...headers, Origin: origin, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});

    assert.equal((await call(port, '/api/status', {headers})).json().connected, false);
    assert.equal((await action({action: 'viewer'})).json().error, 'GOOGLE_NOT_CONNECTED');
    assert.equal((await action({action: 'connect', client: '{"web":{}}'})).json().error, 'DESKTOP_CLIENT_REQUIRED');
    assert.equal((await action({action: 'connect', client: null})).json().error, 'DESKTOP_CLIENT_REQUIRED');
    assert.equal((await action({action: 'run-anything'})).status, 400);
    assert.equal((await call(port, '/api/action', {method: 'POST', headers: {...headers, Origin: 'http://evil.test', 'Content-Type': 'application/json'}, body: '{"action":"disconnect"}'})).status, 403);

    const connected = await action({action: 'connect', client: JSON.stringify({installed: synthetic.client})});
    assert.equal(connected.json().result.url, 'http://127.0.0.1:1/setup/synthetic');
    await new Promise(done => setTimeout(done, 10));
    assert.equal((await call(port, '/api/status', {headers})).json().connected, true);

    let status = (await call(port, '/api/status', {headers})).json();
    assert.deepEqual([status.sharedClient, status.hasKey], [true, true]);
    // Reconnecting uses the saved shared client without a file.
    assert.equal((await action({action: 'connect', client: null})).status, 200);
    assert.equal((await action({action: 'import-key', file: '{"kind":"other"}'})).json().error, 'KEY_FILE_REQUIRED');

    const check = (await action({action: 'check'})).json().result;
    assert.deepEqual([check.ok, check.changes], [true, 2]);
    assert.equal((await action({action: 'viewer'})).json().result.url, 'http://127.0.0.1:5188/');
    await action({action: 'disconnect'});
    const after = (await call(port, '/api/status', {headers})).json();
    assert.deepEqual([after.connected, after.viewer, after.check], [false, null, null]);
  } finally {
    await app.close();
    await rm(home, {recursive: true, force: true});
  }
});

test('dev:local serves the bypass only to same-origin pages and keeps Drive read-only by default', async () => {
  const drive = [];
  const fetcher = async (url, options) => { drive.push({url, auth: options.headers.Authorization, method: options.method}); return Response.json({files: []}); };
  let refreshes = 0;
  const server = createDevServer({port: 0, account: async () => synthetic, fetcher, refresh: async () => ({access_token: 'synthetic-access-' + ++refreshes})});
  const port = await listen(server);
  // createDevServer checks Host against its configured port; rebuild with the real one.
  await close(server);
  const live = createDevServer({port, account: async () => synthetic, fetcher, refresh: async () => ({access_token: 'synthetic-access-' + ++refreshes})});
  await new Promise(done => live.listen(port, '127.0.0.1', done));
  try {
    assert.equal((await call(port, '/', {host: 'rebind.test:' + port})).status, 421);
    const page = await call(port, '/');
    assert.match(page.text, /<head><script src="\/dev\/stub.js"><\/script>/);
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.equal((await call(port, '/dev/session')).status, 403);
    assert.equal((await call(port, '/dev/session', {headers: {'Sec-Fetch-Site': 'cross-site'}})).status, 403);
    assert.equal((await call(port, '/dev/session', {headers: {'Sec-Fetch-Site': 'same-origin'}})).json().pin, synthetic.pin);
    assert.equal((await call(port, '/scripts/admin.mjs')).status, 404);
    assert.equal((await call(port, '/src/../package.json')).status, 404);
    assert.equal((await call(port, '/src/app.js')).status, 200);

    const list = await call(port, '/dev-drive/drive/v3/files?q=x', {headers: {'Sec-Fetch-Site': 'same-origin'}});
    assert.equal(list.status, 200);
    assert.deepEqual(drive, [{url: 'https://www.googleapis.com/drive/v3/files?q=x', auth: 'Bearer synthetic-access-1', method: 'GET'}]);
    assert.equal((await call(port, '/dev-drive/upload/drive/v3/files?uploadType=multipart', {method: 'POST', headers: {'Sec-Fetch-Site': 'same-origin'}, body: 'x'})).status, 403);
    assert.equal((await call(port, '/dev-drive/oauth2/v2/userinfo', {headers: {'Sec-Fetch-Site': 'same-origin'}})).status, 403);
    assert.equal((await call(port, '/dev-drive/drive/v3/files', {headers: {'Sec-Fetch-Site': 'cross-site'}})).status, 403);
    assert.equal(drive.length, 1);
    // The key copied to the PC stands in for the website's app-data folder; nothing reaches Google.
    const keyed = await call(port, '/dev-drive/drive/v3/files?spaces=appDataFolder&q=x', {headers: {'Sec-Fetch-Site': 'same-origin'}});
    assert.deepEqual(keyed.json().files.map(file => file.id), ['synthetic-key']);
    const secret = await call(port, '/dev-drive/drive/v3/files/synthetic-key?alt=media', {headers: {'Sec-Fetch-Site': 'same-origin'}});
    assert.deepEqual(secret.json(), {version: 1, secret: synthetic.keys['synthetic-key']});
    assert.equal((await call(port, '/dev-drive/drive/v3/files/generateIds?space=appDataFolder', {headers: {'Sec-Fetch-Site': 'same-origin'}})).status, 403);
    assert.equal(drive.length, 1);
  } finally { await close(live); }
});
