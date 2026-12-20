// Local developer mode: the real viewer (live from src/, no build) with the PIN and Google sign-in
// bypassed, for the developer only. Drive calls go through this server with View Back's Google
// login (ctx.dev.googleProxy) and the PIN saved in View Back Admin, so the browser never holds a
// real Google token and no PIN is typed. Bound to 127.0.0.1. Never deployed: build.mjs copies
// index.html and src/ only.
//
//   npm run dev:local                   http://127.0.0.1:5188/  (view-back dev health-view)
//   npm run dev:local -- --write        allow journal writes to Drive (off by default: dev code
//                                       must not change the real journal)
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve, extname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

export const DEV_PORT = 5188;
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8'};
const HEADERS = {'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"};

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

// pin(): the saved PIN. proxy(req, res, path): View Back's Google proxy (read-only unless `write`).
export function createDevServer({pin, proxy, write = false, port = DEV_PORT}) {
  const hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
  const send = (res, status, body, type = 'text/plain; charset=utf-8') => { res.writeHead(status, {...HEADERS, 'Content-Type': type}); res.end(body); };

  return createServer(async (req, res) => {
    try {
      // Only same-machine pages addressed to this server (blocks DNS-rebinding pages from using the proxy).
      if (!hosts.has(req.headers.host)) return send(res, 421, 'Wrong host');
      const url = new URL(req.url, 'http://' + req.headers.host);
      const path = decodeURIComponent(url.pathname);
      if (path.startsWith('/dev-drive/')) {
        if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return send(res, 403, 'Same-origin access required.');
        return await proxy(req, res, url.pathname.slice(11) + url.search);
      }
      if (path === '/dev/session') {
        if (req.headers['sec-fetch-site'] !== 'same-origin') return send(res, 403, 'Same-origin access required.');
        return send(res, 200, JSON.stringify({pin: await pin()}), 'application/json');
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
      const setup = /PIN_REQUIRED|GOOGLE_LOGIN_REQUIRED|DESKTOP_CLIENT_REQUIRED/.test(error.message);
      send(res, setup ? 503 : 404, setup ? 'Open View Back Admin: connect Google and save the Health View PIN first.' : 'Not found');
    }
  });
}

export async function startDevLocal({pin, proxy, write = false, port = DEV_PORT}) {
  const server = createDevServer({pin, proxy, write, port});
  await new Promise((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
  return server;
}
