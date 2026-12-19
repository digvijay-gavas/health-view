// Local developer mode: the real viewer (live from src/, no build) with the PIN and Google sign-in bypassed.
// Drive calls go through this server using the publisher credentials saved by the admin page
// (%LOCALAPPDATA%\HealthView\publisher\google.dpapi), so no OAuth popup or typed PIN is needed.
// Bound to 127.0.0.1 only. Never deployed: build.mjs copies index.html and src/ only.
//
//   npm run dev:local                   http://127.0.0.1:5188/
//   HV_DEV_WRITE=1 npm run dev:local    allow journal writes to Drive (off by default: dev code
//                                       must not change the real journal)
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve, extname, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {credentialsFile, readCredentials, exchange} from './publish.mjs';

export const DEV_PORT = 5188;
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8'};
const HEADERS = {'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"};
const DRIVE_PATH = /^(upload\/)?drive\/v3\/files(\/[A-Za-z0-9_-]+)?(\/generateIds)?$/;
const MAX_UPLOAD = 8 * 1048576;
const KEY_NAME = 'health-view-journal-key-v1.json';

// Runs before app.js: a stand-in for Google Identity Services and a fetch shim that sends
// googleapis.com calls to this server, then fills the saved PIN and presses sign-in.
// The browser never holds a real Google token.
const stub = write => `(()=>{
 window.google={accounts:{oauth2:{
  initTokenClient:o=>({requestAccessToken:()=>setTimeout(()=>o.callback({access_token:'local-dev'}))}),
  hasGrantedAllScopes:()=>true
 }}};
 const real=window.fetch.bind(window);
 window.fetch=(input,init)=>{const url=String(input instanceof Request?input.url:input);
  return real(url.startsWith('https://www.googleapis.com/')?'/dev-drive/'+url.slice(27):input,init);};
 const wait=test=>new Promise((done,fail)=>{let n=0;const t=setInterval(()=>{if(test()){clearInterval(t);done();}else if(++n>200){clearInterval(t);fail();}},50);});
 document.addEventListener('DOMContentLoaded',async()=>{
  document.body.insertAdjacentHTML('beforeend','<p class="dev-banner" role="note">Local dev · sign-in bypassed · ${write ? 'Drive writes ON' : 'read-only'}</p>');
  const response=await real('/dev/session',{cache:'no-store'});
  if(!response.ok){document.querySelector('.dev-banner').textContent='Local dev · '+await response.text();return;}
  const {pin}=await response.json(),input=document.getElementById('app-pin');
  input.value=pin;document.getElementById('pin-form').requestSubmit();
  await wait(()=>!document.getElementById('google-panel').hidden);
  document.getElementById('google-sign-in').click();
 });
})();`;
const banner = '.dev-banner{position:fixed;left:8px;bottom:8px;z-index:99;margin:0;padding:3px 8px;border-radius:12px;background:#7a3b12;color:#fff;font:600 11px/1.4 system-ui,sans-serif;pointer-events:none;opacity:.85}';

const refreshToken = saved => exchange({...saved.client, refresh_token: saved.refreshToken, grant_type: 'refresh_token'});

export function createDevServer({account, write = false, port = DEV_PORT, fetcher = globalThis.fetch, refresh = refreshToken}) {
  const hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
  let token = null;
  const driveToken = async force => {
    if (token && !force && Date.now() < token.expiresAt) return token.value;
    const saved = await account();
    const fresh = await refresh(saved);
    token = {value: fresh.access_token, expiresAt: Date.now() + 45 * 60000};
    return token.value;
  };
  const send = (res, status, body, type = 'text/plain; charset=utf-8') => { res.writeHead(status, {...HEADERS, 'Content-Type': type}); res.end(body); };

  async function proxyDrive(req, res, path, search) {
    const writing = req.method !== 'GET';
    if (!DRIVE_PATH.test(path) || !['GET', 'POST', 'PATCH'].includes(req.method)) return send(res, 403, '{"error":"local dev proxy: not allowed"}', 'application/json');
    // generateIds is a GET in Drive v3; every other write needs HV_DEV_WRITE=1.
    if (writing && !write) return send(res, 403, '{"error":"local dev proxy: read-only"}', 'application/json');
    // The PC's Google app cannot open the website's hidden app-data folder, so the key copied to
    // this PC stands in for it: the viewer code runs unchanged.
    const params = new URLSearchParams(search);
    const keys = (await account()).keys ?? {};
    const named = path.match(/^drive\/v3\/files\/([A-Za-z0-9_-]+)$/)?.[1];
    const keyId = named && Object.hasOwn(keys, named) ? named : null;
    if (params.get('spaces') === 'appDataFolder' || params.get('space') === 'appDataFolder' || keyId) {
      if (writing || path !== 'drive/v3/files' && !keyId) return send(res, 403, '{"error":"local dev proxy: the key is read-only here"}', 'application/json');
      const json = value => send(res, 200, JSON.stringify(value), 'application/json');
      if (!keyId) return json({files: Object.keys(keys).map((id, i) => ({id, name: KEY_NAME, size: '80', createdTime: new Date(i * 1000).toISOString()}))});
      return json(params.get('alt') === 'media' ? {version: 1, secret: keys[keyId]} : {name: KEY_NAME, parents: ['appDataFolder'], spaces: ['appDataFolder'], size: '80'});
    }
    let body;
    if (writing) {
      const parts = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > MAX_UPLOAD) return send(res, 413, 'Too large'); parts.push(chunk); }
      body = Buffer.concat(parts);
    }
    const call = async force => fetcher('https://www.googleapis.com/' + path + search, {method: req.method, body,
      headers: {Authorization: 'Bearer ' + await driveToken(force), ...(req.headers['content-type'] ? {'Content-Type': req.headers['content-type']} : {})}});
    let response = await call(false);
    if (response.status === 401) response = await call(true);
    send(res, response.status, Buffer.from(await response.arrayBuffer()), response.headers.get('content-type') || 'application/json');
  }

  return createServer(async (req, res) => {
    try {
      // Only same-machine pages addressed to this server (blocks DNS-rebinding pages from using the proxy).
      if (!hosts.has(req.headers.host)) return send(res, 421, 'Wrong host');
      const url = new URL(req.url, 'http://' + req.headers.host);
      const path = decodeURIComponent(url.pathname);
      if (path.startsWith('/dev-drive/')) {
        if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return send(res, 403, 'Same-origin access required.');
        return await proxyDrive(req, res, url.pathname.slice(11), url.search);
      }
      if (path === '/dev/session') {
        if (req.headers['sec-fetch-site'] !== 'same-origin') return send(res, 403, 'Same-origin access required.');
        return send(res, 200, JSON.stringify({pin: (await account()).pin}), 'application/json');
      }
      if (path === '/dev/stub.js') return send(res, 200, stub(write), TYPES['.js']);
      if (path === '/dev/banner.css') return send(res, 200, banner, TYPES['.css']);
      if (path === '/' || path === '/index.html') {
        const html = (await readFile(resolve(ROOT, 'index.html'), 'utf8')).replace('<head>',
          '<head><script src="/dev/stub.js"></script><link rel="stylesheet" href="/dev/banner.css">');
        return send(res, 200, html, TYPES['.html']);
      }
      const file = resolve(ROOT, '.' + path);
      if (!file.startsWith(ROOT + sep + 'src' + sep) || !TYPES[extname(file)]) return send(res, 404, 'Not found');
      return send(res, 200, await readFile(file), TYPES[extname(file)]);
    } catch (error) {
      if (res.headersSent) return res.end();
      const login = error.code === 'ENOENT' && /dpapi/.test(error.path ?? '') || /Connect the Health View publisher|authorization|unlock/i.test(error.message);
      send(res, login ? 503 : 404, login ? 'Google not connected: open Health View Admin and connect Google first.' : 'Not found');
    }
  });
}

export async function startDevLocal({port = DEV_PORT, write = process.env.HV_DEV_WRITE === '1', home} = {}) {
  let saved = null;
  const server = createDevServer({port, write, account: async () => saved ??= await readCredentials(credentialsFile(home))});
  await new Promise((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
  console.log('Health View local dev (sign-in bypassed): http://127.0.0.1:' + port + '/' + (write ? ' · Drive writes ON' : ' · read-only'));
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  startDevLocal().catch(error => { console.error(error.code === 'EADDRINUSE' ? 'Port ' + DEV_PORT + ' is in use.' : error.message); process.exitCode = 1; });
}
