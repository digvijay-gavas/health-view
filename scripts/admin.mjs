// Health View Admin: a page on this PC only for connecting Google once (saved in the publisher's
// DPAPI vault), checking that the saved account can read the journal, and opening the local viewer
// with that account. Same shape as Market View's collector admin; never deployed.
//
//   npm run admin            http://127.0.0.1:5189/#<session key>   (or double-click Health View Admin.vbs)
import {createServer} from 'node:http';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {readFile, rm, stat, writeFile, mkdir} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {authorize, publisherHome, credentialsFile, readCredentials, saveCredentials, exchange, parseDesktopClient,
  readSharedClient, saveSharedClient, readKeyFile, pcDrive} from './publish.mjs';
import {DEV_PORT, startDevLocal} from './dev-local.mjs';

export const ADMIN_PORT = 5189;
const MAX_BODY = 16384;
const ASSETS = new Map([['/', ['index.html', 'text/html; charset=utf-8']], ['/app.js', ['app.js', 'text/javascript; charset=utf-8']], ['/style.css', ['style.css', 'text/css; charset=utf-8']]]);
const HEADERS = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"};
const equal = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fail = (code, status = 400) => Object.assign(new Error(code), {status});

async function bodyJSON(req) {
  const parts = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY) throw fail('REQUEST_TOO_LARGE', 413); parts.push(chunk); }
  try { const data = JSON.parse(Buffer.concat(parts).toString('utf8')); if (data && typeof data === 'object' && !Array.isArray(data)) return data; } catch {}
  throw fail('INVALID_JSON');
}

// Owns the saved account. Injected pieces (authorize, store, drive, viewer) let tests run without Google or DPAPI.
export class AdminService {
  constructor({home, auth = authorize, store = {save: saveCredentials, read: readCredentials, remove: path => rm(path, {force: true}), exists: path => stat(path).then(() => true, () => false)},
    shared = {read: readSharedClient, save: saveSharedClient},
    drive = async saved => pcDrive(saved, (await exchange({...saved.client, refresh_token: saved.refreshToken, grant_type: 'refresh_token'})).access_token),
    viewer = {start: () => startDevLocal({home})}} = {}) {
    Object.assign(this, {path: credentialsFile(home), auth, store, shared, drive, viewer});
    this.setup = null;
    this.check = null;
    this.devServer = null;
  }

  async status() {
    const connected = await this.store.exists(this.path);
    const saved = connected ? await this.store.read(this.path).catch(() => null) : null;
    return {connected, hasKey: Boolean(saved && Object.keys(saved.keys ?? {}).length),
      sharedClient: Boolean(await this.shared.read().catch(() => null)), setup: this.setup && {state: this.setup.state, url: this.setup.url, error: this.setup.error},
      check: this.check, viewer: this.devServer ? 'http://127.0.0.1:' + DEV_PORT + '/' : null};
  }

  // Starts the publisher's own PIN + Google consent page; the admin UI links to it and polls status.
  // Uses the shared *-view Desktop client saved on this PC; a client file given here replaces it.
  async connect({client}) {
    if (this.setup?.state === 'waiting') return {url: this.setup.url};
    let parsed;
    if (client) {
      try { parsed = parseDesktopClient(client); } catch { throw fail('DESKTOP_CLIENT_REQUIRED'); }
      await this.shared.save(parsed);
    } else {
      parsed = await this.shared.read().catch(() => null);
      if (!parsed) throw fail('DESKTOP_CLIENT_REQUIRED');
    }
    const setup = this.setup = {state: 'starting', url: null, error: null};
    const ready = new Promise(done => {
      this.auth(parsed, url => { setup.url = url; setup.state = 'waiting'; done(); })
        .then(async account => {
          if (typeof account.credentials.refreshToken !== 'string') throw new Error('Google did not grant offline access. Connect again and allow it.');
          // Reconnecting keeps a key already copied to this PC.
          const previous = await this.store.exists(this.path) ? await this.store.read(this.path).catch(() => null) : null;
          await this.store.save(this.path, {...account.credentials, keys: previous?.keys ?? account.credentials.keys ?? {}});
          setup.state = 'connected'; this.check = null;
        })
        .catch(error => { setup.state = 'failed'; setup.error = error.message; done(); });
    });
    await ready;
    if (setup.state === 'failed') throw fail(setup.error);
    return {url: setup.url};
  }

  async importKey({file}) {
    if (!await this.store.exists(this.path)) throw fail('GOOGLE_NOT_CONNECTED', 409);
    if (typeof file !== 'string') throw fail('KEY_FILE_REQUIRED');
    const saved = await this.store.read(this.path);
    let keys;
    try { keys = await readKeyFile(file, saved.pin); } catch (error) { throw fail(error.message); }
    await this.store.save(this.path, {...saved, keys: {...saved.keys, ...keys}});
    this.check = null;
    return {keys: Object.keys(keys).length};
  }

  // Proves the saved refresh token, Drive access and PIN still work, without reporting any journal content.
  async verify() {
    const started = new Date().toISOString();
    try {
      const drive = await this.drive(await this.store.read(this.path));
      const changes = await drive.load();
      drive.clear();
      this.check = {ok: true, at: started, changes: changes.size};
    } catch (error) {
      this.check = {ok: false, at: started, error: error.message};
    }
    return this.check;
  }

  async disconnect() {
    await this.closeViewer();
    await this.store.remove(this.path);
    this.check = null;
    if (this.setup?.state !== 'waiting') this.setup = null;
  }

  async openViewer() {
    if (!await this.store.exists(this.path)) throw fail('GOOGLE_NOT_CONNECTED', 409);
    this.devServer ??= await this.viewer.start().catch(error => { throw fail(error.code === 'EADDRINUSE' ? 'VIEWER_PORT_IN_USE' : 'VIEWER_FAILED', 409); });
    return {url: 'http://127.0.0.1:' + DEV_PORT + '/'};
  }

  async closeViewer() {
    const server = this.devServer; this.devServer = null;
    if (server) { server.closeAllConnections?.(); await new Promise(done => server.close(done)); }
  }
}

export function createAdminServer({service, key = randomBytes(32).toString('base64url')}) {
  const session = randomBytes(32).toString('base64url');
  const server = createServer(async (req, res) => {
    const send = (status, data) => { res.writeHead(status, {...HEADERS, 'Content-Type': 'application/json; charset=utf-8'}); res.end(JSON.stringify(data)); };
    try {
      const port = server.address().port, origin = 'http://127.0.0.1:' + port;
      if (req.headers.host !== '127.0.0.1:' + port) return send(403, {error: 'LOCAL_HOST_REQUIRED'});
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && ASSETS.has(url.pathname)) {
        const [file, type] = ASSETS.get(url.pathname);
        res.writeHead(200, {...HEADERS, 'Content-Type': type});
        return res.end(await readFile(new URL('admin-ui/' + file, import.meta.url)));
      }
      if (req.method === 'POST' && req.headers.origin !== origin) return send(403, {error: 'LOCAL_ORIGIN_REQUIRED'});
      if (req.method === 'GET' && url.pathname === '/api/alive') return send(equal(req.headers['x-admin-key'], key) ? 200 : 403, {ready: equal(req.headers['x-admin-key'], key)});
      // The launcher opens /#key; the page trades it for an HttpOnly cookie so the key leaves the URL.
      if (req.method === 'POST' && url.pathname === '/api/session') {
        if (!equal(req.headers['x-admin-key'], key)) return send(403, {error: 'ADMIN_SESSION_REQUIRED'});
        res.setHeader('Set-Cookie', 'health_view_admin=' + session + '; HttpOnly; SameSite=Strict; Path=/');
        return send(200, {ready: true});
      }
      const cookie = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('health_view_admin='))?.slice(18);
      if (!equal(cookie, session) || req.headers['x-health-admin'] !== '1') return send(403, {error: 'ADMIN_SESSION_REQUIRED'});
      if (req.method === 'GET' && url.pathname === '/api/status') return send(200, await service.status());
      if (req.method === 'POST' && url.pathname === '/api/action') {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415, {error: 'JSON_REQUIRED'});
        const input = await bodyJSON(req);
        const actions = {connect: 'connect', 'import-key': 'importKey', check: 'verify', disconnect: 'disconnect', viewer: 'openViewer', 'stop-viewer': 'closeViewer'};
        if (!Object.hasOwn(actions, input.action)) return send(400, {error: 'UNKNOWN_ACTION'});
        return send(200, {ok: true, result: await service[actions[input.action]](input) ?? null});
      }
      return send(404, {error: 'NOT_FOUND'});
    } catch (error) {
      return send(error.status || 400, {error: error.message || 'FAILED'});
    }
  });
  server.requestTimeout = 120000;
  return {server, key, async close() { await service.closeViewer?.(); server.closeAllConnections(); await new Promise(done => server.close(done)); }};
}

const openBrowser = url => { if (process.platform === 'win32') execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], {windowsHide: true}, () => {}); };

export async function startAdmin({port = ADMIN_PORT, open = true, home} = {}) {
  const dir = publisherHome(home), instance = join(dir, 'admin-instance.json');
  const app = createAdminServer({service: new AdminService({home})});
  try {
    await new Promise((done, failed) => { app.server.once('error', failed); app.server.listen(port, '127.0.0.1', done); });
  } catch (error) {
    // Already running: reopen it with its own session key instead of failing.
    if (error.code !== 'EADDRINUSE') throw error;
    const existing = JSON.parse(await readFile(instance, 'utf8').catch(() => 'null'));
    const alive = existing?.port === port && await fetch('http://127.0.0.1:' + port + '/api/alive', {headers: {'X-Admin-Key': existing.key}, signal: AbortSignal.timeout(3000)}).then(r => r.ok, () => false);
    if (!alive) throw error;
    if (open) openBrowser('http://127.0.0.1:' + port + '/#' + existing.key);
    return null;
  }
  await mkdir(dir, {recursive: true, mode: 0o700});
  await writeFile(instance, JSON.stringify({port, key: app.key, pid: process.pid}), {mode: 0o600});
  const url = 'http://127.0.0.1:' + port + '/#' + app.key;
  console.log('Health View Admin: http://127.0.0.1:' + port + '/');
  if (open) openBrowser(url);
  const shutdown = () => app.close().then(() => rm(instance, {force: true})).finally(() => process.exit(0));
  process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
  return app;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  startAdmin({open: !process.argv.includes('--no-open')}).catch(error => {
    console.error(error.code === 'EADDRINUSE' ? 'Port ' + ADMIN_PORT + ' is in use: Health View Admin may already be running.' : error.message);
    process.exitCode = 1;
  });
}
