// Health View's page in View Back Admin (http://127.0.0.1:5186/m/health-view/): check that the shared
// Google login can read the journal, and, for the developer, save the PIN the local viewer types
// into the website's PIN screen and start that viewer. Google is connected on View Back's own page.
import {DEV_PORT, startDevLocal} from './dev-local.mjs';
import {pcAccount, pcDrive} from './publish.mjs';
import {oauthConfig} from '../src/oauth-config.js';
import {unlockClientId} from '../src/vault.js';

const fail = (code, status = 400) => Object.assign(new Error(code), {status});
const CODE = /^[A-Z][A-Z_]{1,70}$/;

export function startViewer(ctx, {write = false, port = DEV_PORT} = {}) {
  const pin = async () => { const value = (await ctx.secrets.read())?.pin; if (!value) throw new Error('PIN_REQUIRED'); return value; };
  const proxy = ctx.dev.googleProxy({token: options => ctx.google.accessToken(options), write});
  return startDevLocal({pin, proxy, write, port}).then(server => ({server, url: 'http://127.0.0.1:' + port + '/'}));
}

// Injected pieces (unlock, drive, viewer) let tests run without Google, DPAPI or a real PIN.
export class HealthPC {
  constructor(ctx, {unlock = pin => unlockClientId(oauthConfig, pin), drive = pcDrive, viewer = () => startViewer(ctx)} = {}) {
    Object.assign(this, {ctx, unlock, drive, viewer});
    this.check = null;
    this.devServer = null;
  }

  async status() {
    const [saved, google] = await Promise.all([this.ctx.secrets.read().catch(() => null), this.ctx.google.status()]);
    return {pin: Boolean(saved?.pin), google: google.connected, check: this.check, viewer: this.devServer?.url ?? null};
  }

  // The PIN must still open Health View's own configuration, so a mistyped PIN fails here, not later.
  async savePin({pin}) {
    if (typeof pin !== 'string' || !/^[0-9]{4,12}$/.test(pin)) throw fail('PIN_FORMAT');
    try { await this.unlock(pin); } catch { throw fail('WRONG_PIN'); }
    await this.ctx.secrets.write({...await this.ctx.secrets.read().catch(() => null), pin});
    this.check = null;
  }

  async forgetPin() { await this.closeViewer(); await this.ctx.secrets.remove(); this.check = null; }

  // Proves Google and Drive together, without reporting any journal content.
  async verify() {
    const at = new Date().toISOString();
    try {
      const {token} = await pcAccount(this.ctx);
      const drive = this.drive(token);
      const changes = await drive.load();
      drive.clear();
      this.check = {ok: true, at, changes: changes.size};
    } catch (error) {
      this.check = {ok: false, at, error: CODE.test(error.message) ? error.message : error.message.slice(0, 200)};
    }
    return this.check;
  }

  async openViewer() {
    if (!(await this.ctx.secrets.read())?.pin) throw fail('PIN_REQUIRED', 409);
    this.devServer ??= await this.viewer().catch(error => { throw fail(error.code === 'EADDRINUSE' ? 'VIEWER_PORT_IN_USE' : 'VIEWER_FAILED', 409); });
    return {url: this.devServer.url};
  }

  async closeViewer() {
    const dev = this.devServer; this.devServer = null;
    if (dev) { dev.server.closeAllConnections?.(); await new Promise(done => dev.server.close(done)); }
  }
}

// The page, described as data: View Back draws it and answers its API (view-back lib/page.mjs).
export const PAGE = {
  title: 'Health View',
  notice: 'Health View settings for this PC.',
  messages: {
    PIN_FORMAT: 'Use the 4–12 digit PIN.', WRONG_PIN: 'That PIN does not open Health View. Try again.', PIN_REQUIRED: 'Save the PIN first.',
    VIEWER_PORT_IN_USE: 'Port 5188 is in use. Stop the other local viewer (npm run dev:local) and try again.', VIEWER_FAILED: 'The local viewer could not start.',
  },
  sections: [
    {id: 'check', eyebrow: 'Check', title: 'Can this PC read the journal?',
      text: 'Reads the journal with View Back’s Google login, and reports only how many changes it found.',
      actions: [{id: 'check', label: 'Check account', working: 'Checking…'}]},
    {id: 'pin', eyebrow: 'PIN', title: 'PIN for the local viewer',
      text: 'The Market View PIN unlocks the website’s sign-in settings. Save it once so the local viewer below can get past the PIN screen for you. The journal itself needs no PIN. It is sealed for this Windows user.',
      fields: [{id: 'pin', label: 'PIN', type: 'password', pattern: '[0-9]{4,12}', maxlength: 12, inputmode: 'numeric'}],
      actions: [{id: 'pin', label: 'Save PIN', submit: true}, {id: 'forget-pin', label: 'Forget PIN', secondary: true}]},
    {id: 'viewer', eyebrow: 'Local viewer', title: 'Open your timeline (developer)',
      text: 'Opens the viewer from src/ on this PC with the PIN and Google sign-in done for you, read-only. For developing Health View; not part of what is shipped.',
      actions: [{id: 'viewer', label: 'Open local viewer'}, {id: 'stop-viewer', label: 'Stop', secondary: true}]},
  ],
};

// The page's view of HealthPC's state: badges, results and which buttons can be used.
export async function pageStatus(service) {
  const state = await service.status(), check = state.check;
  return {
    sections: {
      check: {result: check && (check.ok ? {text: 'Works: read ' + check.changes + ' journal changes.'} : {text: PAGE.messages[check.error] ?? check.error, error: true})},
      pin: {badge: state.pin ? {text: 'Saved', tone: 'ready'} : {text: 'Not saved'}},
      viewer: {badge: state.viewer ? {text: 'Running', tone: 'ready'} : {text: 'Stopped'}, result: state.viewer ? {text: 'Running at', href: state.viewer} : null},
    },
    actions: {check: state.google, 'forget-pin': state.pin, viewer: state.pin && state.google, 'stop-viewer': Boolean(state.viewer)},
  };
}

const ACTIONS = {
  check: async service => { await service.verify(); },
  pin: async (service, input) => { await service.savePin(input); return {message: 'PIN saved.'}; },
  'forget-pin': async service => { await service.forgetPin(); return {message: 'PIN removed from this PC.'}; },
  viewer: async service => ({open: (await service.openViewer()).url}),
  'stop-viewer': async service => { await service.closeViewer(); },
};

export function healthAdmin(ctx, service = new HealthPC(ctx)) {
  return {
    page: PAGE,
    service,
    status: () => pageStatus(service),
    action: (id, input) => ACTIONS[id](service, input),
    close: () => service.closeViewer(),
  };
}
