import {createServer} from 'node:http';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {join, resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {parseMarkdown} from '../src/model.js';
import {privatePath} from './ingest.mjs';
import {extractFacts, ExtractionInputError} from './extract.mjs';

const args = process.argv.slice(2);
const port = Number(process.env.PORT || 5187);
const root = resolve(fileURLToPath(new URL('../dist', import.meta.url)));
const history = args.includes('--history') ? privatePath(args[args.indexOf('--history') + 1]) : null;
const key = randomBytes(32).toString('hex');
const privateHome = process.env.HEALTH_HOME ? privatePath(process.env.HEALTH_HOME)
  : join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'HealthView');
const executable = process.env.HEALTH_CLAUDE_EXECUTABLE;
await mkdir(privateHome, {recursive: true, mode: 0o700});

const json = 'application/json; charset=utf-8';
const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' https://accounts.google.com; style-src 'self' https://accounts.google.com; connect-src 'self' https://www.googleapis.com https://accounts.google.com; frame-src https://accounts.google.com; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};
const hosts = ['127.0.0.1:' + port, 'localhost:' + port];
let busy = false;

async function extract(req, res, send) {
  const error = (status, message) => send(status, JSON.stringify({error: message}), json);
  if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host) return error(403, 'Same-origin access required.');
  if (!executable) return error(503, 'Claude extraction is disabled on this server.');
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return error(415, 'Choose a supported report.');
  if (busy) return error(429, 'An extraction is in progress. Try again when it finishes.');
  const max = 10_750_000;
  if (Number(req.headers['content-length']) > max) return error(413, 'The attachment is too large.');
  busy = true;
  const abort = new AbortController();
  const stop = () => { if (!res.writableEnded) abort.abort(); };
  res.once('close', stop);
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({destroyOnReturn: false})) {
      size += chunk.length;
      if (size > max) {
        req.resume();
        return error(413, 'The attachment is too large.');
      }
      chunks.push(chunk);
    }
    let input;
    try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { return error(400, 'The report request is invalid.'); }
    const facts = await extractFacts(input, {executable, cwd: privateHome,
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(105_000)])});
    return send(200, JSON.stringify({facts}), json);
  } catch (problem) {
    if (abort.signal.aborted) return;
    if (problem instanceof ExtractionInputError) return error(400, problem.message);
    return error(502, 'Claude could not extract facts. Check the server’s CLI setup and try again.');
  } finally {
    busy = false;
    res.removeListener('close', stop);
  }
}

const server = createServer(async (req, res) => {
  const send = (status, text, type = 'text/plain; charset=utf-8') => {
    res.writeHead(status, {...headers, 'Content-Type': type});
    res.end(text);
  };
  try {
    if (!hosts.includes(req.headers.host)) return send(403, 'Local host required.');
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (path === '/api/extract') return await extract(req, res, send);
    if (req.method !== 'GET') return send(405, 'Method unavailable.');
    if (path === '/api/local-history') {
      const supplied = req.headers['x-health-preview'];
      if (!history || typeof supplied !== 'string' || !/^[0-9a-f]{64}$/.test(supplied) ||
          !timingSafeEqual(Buffer.from(supplied), Buffer.from(key))) return send(403, 'Private preview link required.');
      const text = await readFile(history, 'utf8');
      return send(200, JSON.stringify(parseMarkdown(text, {name: history.split(/[\\/]/).at(-1)})), json);
    }
    if (path !== '/' && path !== '/index.html' && !/^\/src\/[a-z-]+\.(js|css)$/.test(path)) return send(404, 'Not found.');
    const file = join(root, path === '/' ? 'index.html' : path.slice(1));
    const contentType = path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'text/html';
    send(200, await readFile(file), contentType + '; charset=utf-8');
  } catch {
    if (!res.headersSent) send(404, 'Resource unavailable.');
  }
});
server.requestTimeout = 45_000;
server.listen(port, '127.0.0.1', async () => {
  await writeFile(join(privateHome, 'preview-instance.json'), JSON.stringify({port, pid: process.pid, key: history ? key : null}), {mode: 0o600});
  console.log('Health View: http://127.0.0.1:' + port + '/');
});
