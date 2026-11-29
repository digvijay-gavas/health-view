import {spawn} from 'node:child_process';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {JournalDrive, scope} from '../src/journal-drive.js';
import {importedOperations, materialize} from '../src/journal.js';
import {oauthConfig} from '../src/oauth-config.js';
import {unlockClientId} from '../src/vault.js';
import {privatePath} from './ingest.mjs';

const tokenUrl = 'https://oauth2.googleapis.com/token';
const clientIdPattern = /^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/;

export async function publishJournal(drive, operations) {
  const target = new Map(operations.map(op => [op.id, op]));
  const previous = await drive.sync(target);
  // Re-read through the same folder discovery and decryption used by the timeline.
  // Bypass the writer's batch cache to verify Drive actually returns the bytes.
  drive.cache.clear();
  for (let attempt = 0; attempt < 5; attempt++) {
    const remote = await drive.load();
    if ([...target.keys()].every(id => remote.has(id))) {
      return {verified: target.size, added: [...target.keys()].filter(id => !previous.has(id)).length};
    }
    await new Promise(resolve => setTimeout(resolve, 900 * (attempt + 1)));
  }
  throw new Error('Drive did not return every journal change after publishing. Retry safely to verify.');
}

function protect(operation, value) {
  if (process.platform !== 'win32') throw new Error('Remembered publisher credentials require Windows.');
  return new Promise((resolve, reject) => {
    const system = process.env.SystemRoot || 'C:/Windows';
    const exe = join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const helper = fileURLToPath(new URL('./publisher-vault.ps1', import.meta.url));
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-File', helper, operation],
      {windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; });
    const fail = () => reject(new Error('Windows could not unlock or save the Health View publisher credentials.'));
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.on('close', code => code === 0 ? resolve(output) : fail());
    child.stdin.end(value);
  });
}

// Shared by the publisher, the admin page and dev:local: one DPAPI-protected file per Windows user.
export const publisherHome = (home = process.env.HEALTH_PUBLISHER_HOME) =>
  privatePath(home ?? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'HealthView', 'publisher'));
export const credentialsFile = home => join(publisherHome(home), 'google.dpapi');

export async function saveCredentials(path, account) {
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  privatePath(await realpath(dirname(path)));
  const temp = path + '.' + randomBytes(8).toString('hex') + '.tmp';
  try {
    await writeFile(temp, await protect('protect', JSON.stringify(account)), {flag: 'wx', mode: 0o600});
    await rename(temp, path);
  } finally { await rm(temp, {force: true}); }
}

export async function readCredentials(path) {
  try {
    const data = await readFile(privatePath(await realpath(path)), 'utf8');
    return JSON.parse(await protect('unprotect', data));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Connect the Health View publisher once using --client with a Desktop OAuth client JSON.');
    throw error;
  }
}

export async function exchange(fields) {
  const response = await fetch(tokenUrl, {method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams(fields), signal: AbortSignal.timeout(20_000)});
  if (!response.ok) throw new Error('Google authorization failed. Reconnect using --client.');
  const data = await response.json();
  if (typeof data.access_token !== 'string') throw new Error('Google did not return an access token.');
  return data;
}

const equal = (a, b) => typeof a === 'string' && a.length === b.length &&
  /^[A-Za-z0-9_-]+$/.test(a) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function authorize(client, onReady = url => console.log('Open this local setup page: ' + url)) {
  const nonce = randomBytes(24).toString('base64url');
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  let pin;
  let remember = false;
  let busy = false;
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const redirect = origin + '/callback';
  const setup = '/setup/' + nonce;
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Publisher setup timed out.')), 300_000);
      const finish = (error, account) => {
        clearTimeout(timer);
        if (error) reject(error); else resolve(account);
      };
      server.on('request', async (req, res) => {
        const reply = (status, body, contentType = 'text/plain') => {
          res.writeHead(status, {'Content-Type': contentType + '; charset=utf-8', 'Cache-Control': 'no-store',
            'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; form-action 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'none'"});
          res.end(body);
        };
        try {
          if (req.headers.host !== new URL(origin).host) return reply(403, 'Local access required.');
          const url = new URL(req.url, origin);
          if (url.pathname.startsWith('/setup/') && equal(url.pathname.slice(7), nonce)) {
            if (req.method === 'GET') {
              return reply(200, '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Health View publisher</title><h1>Health View publisher</h1><p>Enter your Market View PIN, then choose the Google account you use for Health View. The publisher will upload the encrypted journal to health-data.</p><form method="post"><label>Market View PIN <input type="password" name="pin" inputmode="numeric" pattern="[0-9]{4,12}" maxlength="12" autocomplete="off" required></label><p><label><input type="checkbox" name="remember" value="yes"> Remember this publisher on this Windows account</label></p><button>Continue to Google</button></form>', 'text/html');
            }
            const originMatches = req.headers.origin === origin;
            const originOmitted = [undefined, 'null'].includes(req.headers.origin);
            const samePage = req.headers['sec-fetch-site'] === 'same-origin';
            if (req.method !== 'POST' || !(originMatches || originOmitted && samePage)) {
              return reply(403, 'Open the publisher setup link directly in this browser and submit again.');
            }
            if (busy) return reply(409, 'Publisher setup is processing the previous submission.');
            if (pin) return reply(409, 'Google authorization has already started. Finish the Google sign-in or restart the publisher.');
            busy = true;
            try {
              let body = '';
              for await (const chunk of req.iterator({destroyOnReturn: false})) {
                body += chunk;
                if (body.length > 512) return reply(413, 'Setup request is too large.');
              }
              const form = new URLSearchParams(body);
              const candidate = form.get('pin');
              let webId;
              try { webId = await unlockClientId(oauthConfig, candidate); }
              catch { return reply(400, 'The PIN could not unlock Health View. Go back and try again.'); }
              if (webId.split('-')[0] !== client.client_id.split('-')[0]) {
                return reply(400, 'Use a Desktop OAuth client from the same Google Cloud project as Health View.');
              }
              pin = candidate;
              remember = form.get('remember') === 'yes';
              const consent = new URL('https://accounts.google.com/o/oauth2/v2/auth');
              consent.search = new URLSearchParams({client_id: client.client_id, redirect_uri: redirect,
                response_type: 'code', scope, access_type: 'offline', prompt: 'select_account consent', state,
                code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'});
              res.writeHead(303, {Location: consent.href, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store'});
              res.end();
            } finally { busy = false; }
            return;
          }
          if (req.method !== 'GET' || url.pathname !== '/callback' || !pin || busy || !equal(url.searchParams.get('state'), state)) {
            return reply(404, 'Publisher setup page unavailable.');
          }
          busy = true;
          const code = url.searchParams.get('code');
          if (!code) {
            reply(400, 'Google authorization was not completed.');
            return finish(new Error('Google authorization was not completed.'));
          }
          const tokens = await exchange({...client, code, redirect_uri: redirect, code_verifier: verifier, grant_type: 'authorization_code'});
          const granted = new Set((tokens.scope ?? '').split(' '));
          if (!scope.split(' ').every(item => granted.has(item)) || remember && typeof tokens.refresh_token !== 'string') {
            throw new Error('Grant both Health View Drive permissions and offline access when remembering the publisher.');
          }
          reply(200, 'Google authorized Health View. Return to the original chat or terminal for upload status.');
          finish(null, {pin, remember, token: tokens.access_token, credentials: {client, pin, refreshToken: tokens.refresh_token}});
        } catch (error) {
          reply(400, 'Publisher authorization could not finish. See the terminal status.');
          finish(error);
        }
      });
      onReady(origin + setup);
    });
  } finally { server.close(); }
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    client: {type: 'string'}, home: {type: 'string'}, 'dry-run': {type: 'boolean'}, help: {type: 'boolean'},
  }});
  if (values.help || positionals.length !== 1) {
    console.log('Usage: npm run publish -- PRIVATE_HISTORY.md [--client DESKTOP_OAUTH.json] [--dry-run]');
    if (!values.help) process.exitCode = 1;
    return;
  }
  const input = privatePath(await realpath(privatePath(positionals[0])));
  const operations = await importedOperations(await readFile(input, 'utf8'), {name: basename(input), text: true});
  const facts = materialize(operations);
  const summary = facts.length + ' facts and ' + facts.reduce((count, fact) => count + fact.measurements.length, 0) + ' measurements';
  console.log('Validated ' + summary + '.');
  if (values['dry-run']) return;

  const credentialsPath = credentialsFile(values.home);
  let account;
  if (values.client) {
    const file = privatePath(await realpath(privatePath(values.client)));
    const client = JSON.parse(await readFile(file, 'utf8')).installed;
    if (!clientIdPattern.test(client?.client_id ?? '') || typeof client.client_secret !== 'string') {
      throw new Error('Choose a Google Desktop OAuth client JSON.');
    }
    account = await authorize({client_id: client.client_id, client_secret: client.client_secret});
    if (account.remember) await saveCredentials(credentialsPath, account.credentials);
  } else {
    const saved = await readCredentials(credentialsPath);
    const token = await exchange({...saved.client, refresh_token: saved.refreshToken, grant_type: 'refresh_token'});
    account = {pin: saved.pin, token: token.access_token};
  }
  const result = await publishJournal(new JournalDrive(account.token, account.pin, (url, options) =>
    fetch(url, {...options, signal: AbortSignal.timeout(30_000)})), operations);
  console.log('Verified ' + result.verified + ' journal changes in health-data (' + result.added + ' new).');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
