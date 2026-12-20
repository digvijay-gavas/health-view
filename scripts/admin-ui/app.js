const $ = id => document.getElementById(id);
const notice = (text, error = false) => { $('notice').textContent = text; $('notice').classList.toggle('error', error); $('notice').hidden = !text; };
const feedback = (id, text, failed = false, link = null) => {
  const el = $(id); el.hidden = !text; el.classList.toggle('failed', failed); el.textContent = text;
  if (link) { const a = document.createElement('a'); a.href = link.href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = link.text; el.append(' ', a); }
};
const MESSAGES = {PIN_FORMAT: 'Use the 4–12 digit PIN.', WRONG_PIN: 'That PIN does not open Health View. Try again.', PIN_REQUIRED: 'Save the PIN first.',
  GOOGLE_LOGIN_REQUIRED: 'Connect Google on View Back Admin first.', DESKTOP_CLIENT_REQUIRED: 'Save the view-back client and connect Google on View Back Admin first.',
  VIEWER_PORT_IN_USE: 'Port 5188 is in use. Stop the other local viewer (npm run dev:local) and try again.', ADMIN_SESSION_REQUIRED: 'This admin session expired. Reopen View Back Admin.'};
const explain = code => MESSAGES[code] ?? code;
const badge = (id, text, ready) => { $(id).textContent = text; $(id).classList.toggle('ready', ready); };

async function api(path, body) {
  const headers = {'X-View-Back': '1', ...(body ? {'Content-Type': 'application/json'} : {})};
  const response = await fetch(path, body ? {method: 'POST', headers, body: JSON.stringify(body)} : {headers, cache: 'no-store'});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'FAILED');
  return data;
}
const act = (action, data = {}) => api('api/action', {action, ...data}).then(r => r.result);

function render(state) {
  badge('google-state', state.google ? 'Connected' : 'Not connected', state.google);
  badge('pin-state', state.pin ? 'Saved' : 'Not saved', state.pin);
  badge('viewer-state', state.viewer ? 'Running' : 'Stopped', Boolean(state.viewer));
  $('forget-pin').disabled = !state.pin;
  $('check').disabled = !state.pin || !state.google;
  $('viewer').disabled = !state.pin || !state.google;
  $('stop-viewer').disabled = !state.viewer;
  if (state.check) feedback('check-result', state.check.ok ? 'Works: read ' + state.check.changes + ' journal changes.' : explain(state.check.error), !state.check.ok);
}
async function refresh() { const state = await api('api/status'); $('locked').hidden = true; $('workspace').hidden = false; render(state); }
async function run(button, work) {
  $(button).disabled = true;
  try { await work(); } catch (error) { notice(explain(error.message), true); } finally { await refresh().catch(() => {}); }
}

$('pin-form').addEventListener('submit', event => { event.preventDefault(); run('save-pin', async () => { await act('pin', {pin: $('pin').value}); $('pin').value = ''; feedback('pin-result', 'PIN saved.'); }); });
$('forget-pin').addEventListener('click', () => run('forget-pin', async () => { await act('forget-pin'); feedback('pin-result', 'PIN removed from this PC.'); }));
$('check').addEventListener('click', () => run('check', async () => { feedback('check-result', 'Checking…'); await act('check'); }));
$('viewer').addEventListener('click', () => run('viewer', async () => { const {url} = await act('viewer'); feedback('viewer-result', 'Running at', false, {href: url, text: url}); window.open(url, '_blank', 'noopener'); }));
$('stop-viewer').addEventListener('click', () => run('stop-viewer', async () => { await act('stop-viewer'); feedback('viewer-result', ''); }));

try {
  await refresh();
  notice('Health View settings for this PC.');
  setInterval(() => refresh().catch(error => notice(explain(error.message), true)), 5000);
} catch (error) {
  $('locked').hidden = false;
  notice(explain(error.message), true);
}
