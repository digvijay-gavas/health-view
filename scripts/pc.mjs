// Health View's page in View Back Admin (http://127.0.0.1:5186/m/health-view/): checks that the shared
// Google login can read the journal. The PIN and the developer viewer are declared in
// view-back.module.mjs; View Back draws their sections. Google is connected on View Back's own page.
import {pcAccount, pcDrive} from './publish.mjs';

const CODE = /^[A-Z][A-Z_]{1,70}$/;

// Injected pieces (drive) let tests run without Google.
export class HealthPC {
  constructor(ctx, {drive = pcDrive} = {}) {
    Object.assign(this, {ctx, drive});
    this.check = null;
  }

  async status() {
    const google = await this.ctx.google.status();
    return {google: google.connected, check: this.check};
  }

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
}

// The page, described as data: View Back draws it and answers its API (view-back lib/page.mjs).
export const PAGE = {
  title: 'Health View',
  notice: 'Health View settings for this PC.',
  messages: {WRONG_PIN: 'That PIN does not open Health View. Try again.', SECRET_FORMAT: 'Use the 4–12 digit PIN.', SECRET_REQUIRED: 'Save the PIN first.',
    VIEWER_PORT_IN_USE: 'Port 5188 is in use. Stop the other local viewer (npm run dev:local) and try again.', VIEWER_FAILED: 'The local viewer could not start.'},
  sections: [
    {id: 'check', eyebrow: 'Check', title: 'Can this PC read the journal?', wide: false,
      text: 'Reads the journal with View Back’s Google login, and reports only how many changes it found.',
      actions: [{id: 'check', label: 'Check account', working: 'Checking…'}]},
  ],
};

export async function pageStatus(service) {
  const state = await service.status(), check = state.check;
  return {
    sections: {check: {result: check && (check.ok ? {text: 'Works: read ' + check.changes + ' journal changes.'} : {text: PAGE.messages[check.error] ?? check.error, error: true})}},
    actions: {check: state.google},
  };
}

const ACTIONS = {check: async service => { await service.verify(); }};

export function healthAdmin(ctx, service = new HealthPC(ctx)) {
  return {page: PAGE, service, status: () => pageStatus(service), action: (id, input) => ACTIONS[id](service, input)};
}
