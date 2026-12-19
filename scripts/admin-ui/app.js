const $ = id => document.getElementById(id);
const notice = (text, error = false) => { $('notice').textContent = text; $('notice').classList.toggle('error', error); $('notice').hidden = !text; };
const feedback = (id, text, failed = false, link = null) => {
  const el = $(id); el.hidden = !text; el.classList.toggle('failed', failed); el.textContent = text;
  if (link) { const a = document.createElement('a'); a.href = link.href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = link.text; el.append(' ', a); }
};
const MESSAGES = {GOOGLE_NOT_CONNECTED: 'Connect Google first.', DESKTOP_CLIENT_REQUIRED: 'Choose the shared Google Desktop OAuth client JSON file.',
  KEY_FILE_REQUIRED: 'Choose the health-view-pc-key.json file downloaded from the website.', KEY_FILE_WRONG_PIN: 'This key file was made with a different PIN or account.',
  VIEWER_PORT_IN_USE: 'Port 5188 is in use. Stop the other local viewer (npm run dev:local) and try again.', ADMIN_SESSION_REQUIRED: 'This admin session expired. Reopen Health View Admin.'};
const explain = code => MESSAGES[code] ?? code;

async function api(path, body) {
  const response = await fetch(path, body ? {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Health-Admin': '1'}, body: JSON.stringify(body)}
    : {headers: {'X-Health-Admin': '1'}, cache: 'no-store'});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(explain(data.error ?? 'FAILED'));
  return data;
}

let polling = null;
function render(status) {
  const state = $('google-state');
  state.textContent = status.connected ? 'Connected' : status.setup?.state === 'waiting' ? 'Waiting for Google' : 'Not connected';
  state.className = 'badge ' + (status.connected ? 'ready' : status.setup?.state === 'waiting' ? 'attention' : '');
  $('check').disabled = $('disconnect').disabled = $('viewer').disabled = $('import-key').disabled = !status.connected;
  $('client').required = !status.sharedClient;
  $('client-hint').textContent = status.sharedClient ? 'The shared PC Google app is saved on this PC. Choose a file only to replace it.'
    : 'The PC tools of every *-view app use one published Desktop client. Choose its file once; it is saved encrypted on this PC for the other apps too.';
  $('key-state').textContent = status.hasKey ? 'On this PC' : 'Missing';
  $('key-state').className = 'badge ' + (status.hasKey ? 'ready' : status.connected ? 'attention' : '');
  if (status.setup?.state === 'waiting') feedback('setup', 'Finish setup on the Google page: enter your PIN, tick Remember, then choose your account.', false, {href: status.setup.url, text: 'Open setup page'});
  else if (status.setup?.state === 'failed') feedback('setup', status.setup.error, true);
  else if (status.setup?.state === 'connected') feedback('setup', 'Google connected and saved on this PC.');
  else feedback('setup', '');
  if (status.check) feedback('check-result', status.check.ok
    ? 'Account works: read ' + status.check.changes + ' journal changes (checked ' + new Date(status.check.at).toLocaleTimeString() + ').'
    : 'Check failed: ' + status.check.error, !status.check.ok);
  else feedback('check-result', '');
  $('viewer-state').textContent = status.viewer ? 'Running' : 'Stopped';
  $('viewer-state').className = 'badge ' + (status.viewer ? 'ready' : '');
  $('stop-viewer').hidden = !status.viewer;
  if (status.viewer) feedback('viewer-result', 'Running on this PC.', false, {href: status.viewer, text: status.viewer});
  else feedback('viewer-result', '');
  clearTimeout(polling);
  if (status.setup?.state === 'waiting') polling = setTimeout(refresh, 2000);
}
const refresh = () => api('/api/status').then(render).catch(error => notice(error.message, true));

async function run(button, body, after) {
  button.disabled = true; button.setAttribute('aria-busy', 'true');
  try { const data = await api('/api/action', body); await refresh(); after?.(data.result); notice(''); }
  catch (error) { notice(error.message, true); await refresh(); }
  finally { button.removeAttribute('aria-busy'); button.disabled = false; await refresh(); }
}

$('connect-form').addEventListener('submit', async event => {
  event.preventDefault();
  const file = $('client').files[0];
  if (file && file.size > 8192) return notice(explain('DESKTOP_CLIENT_REQUIRED'), true);
  await run($('connect'), {action: 'connect', client: file ? await file.text() : null}, result => {
    if (result?.url) window.open(result.url, '_blank', 'noopener');
  });
});
$('key-form').addEventListener('submit', async event => {
  event.preventDefault();
  const file = $('key-file').files[0];
  if (!file || file.size > 8192) return notice(explain('KEY_FILE_REQUIRED'), true);
  await run($('import-key'), {action: 'import-key', file: await file.text()}, result => {
    $('key-form').reset();
    feedback('key-result', 'Imported ' + result.keys + ' key' + (result.keys === 1 ? '' : 's') + '. Delete the downloaded file now.');
  });
});
$('check').addEventListener('click', () => { feedback('check-result', 'Checking the saved account…'); run($('check'), {action: 'check'}); });
$('disconnect').addEventListener('click', () => {
  if (confirm('Remove the saved Google account and PIN from this PC? The journal in Drive is not changed.')) run($('disconnect'), {action: 'disconnect'});
});
$('viewer').addEventListener('click', () => run($('viewer'), {action: 'viewer'}, result => { if (result?.url) window.open(result.url, '_blank', 'noopener'); }));
$('stop-viewer').addEventListener('click', () => run($('stop-viewer'), {action: 'stop-viewer'}));

(async () => {
  const key = location.hash.slice(1);
  history.replaceState(null, '', '/');
  if (key) {
    const response = await fetch('/api/session', {method: 'POST', headers: {'X-Admin-Key': key}});
    if (!response.ok) { notice(''); $('locked').hidden = false; return; }
  }
  try { render(await api('/api/status')); notice(''); $('workspace').hidden = false; }
  catch { notice(''); $('locked').hidden = false; }
})();
