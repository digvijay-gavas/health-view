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

const ACTIONS = {pin: 'savePin', 'forget-pin': 'forgetPin', check: 'verify', viewer: 'openViewer', 'stop-viewer': 'closeViewer'};

export function healthAdmin(ctx, service = new HealthPC(ctx)) {
  return {
    ui: new URL('./admin-ui/', import.meta.url),
    service,
    async handle(req, res, {path, send, body}) {
      try {
        if (req.method === 'GET' && path === '/api/status') return send(200, await service.status());
        if (req.method === 'POST' && path === '/api/action') {
          const input = await body(16384);
          if (!Object.hasOwn(ACTIONS, input.action)) return send(400, {error: 'UNKNOWN_ACTION'});
          return send(200, {ok: true, result: await service[ACTIONS[input.action]](input) ?? null});
        }
        return send(404, {error: 'NOT_FOUND'});
      } catch (error) {
        return send(error.status || 400, {error: CODE.test(error.message) ? error.message : 'FAILED'});
      }
    },
    close: () => service.closeViewer(),
  };
}
