// Health View's page in View Back Admin (http://127.0.0.1:5186/m/health-view/): checks that the shared
// Google login can read the journal, and shows how many inbox uploads wait (counts only). The PIN and the developer viewer are declared in
// view-back.module.mjs; View Back draws their sections. Google is connected on View Back's own page.
import {tmpdir} from 'node:os';
import {pcAccount, pcDrive} from './publish.mjs';
import {inboxCounts, processInbox} from './inbox-pc.mjs';

const CODE = /^[A-Z][A-Z_]{1,70}$/;

// Injected pieces (drive) let tests run without Google.
export class HealthPC {
  constructor(ctx, {drive = pcDrive, counts = inboxCounts} = {}) {
    Object.assign(this, {ctx, drive, counts});
    this.check = null;
    this.inbox = null;
  }

  // How many uploads wait in the inbox (counts only), refreshed at most once a minute.
  async inboxState() {
    if (this.inbox && Date.now() - this.inbox.read < 60_000) return this.inbox;
    try {
      const {token} = await pcAccount(this.ctx);
      this.inbox = {read: Date.now(), ...await this.counts({token})};
    } catch (error) {
      this.inbox = {read: Date.now(), error: CODE.test(error.message) ? error.message : error.message.slice(0, 200)};
    }
    return this.inbox;
  }

  async status() {
    const google = await this.ctx.google.status();
    return {google: google.connected, check: this.check, inbox: google.connected ? await this.inboxState() : null};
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
    CLAUDE_NOT_FOUND: 'Claude Code was not found on this PC. Install it, or set HEALTH_CLAUDE_EXECUTABLE.', ALREADY_RUNNING: 'The inbox is being processed already.',
    VIEWER_PORT_IN_USE: 'Port 5188 is in use. Stop the other local viewer (npm run dev:local) and try again.', VIEWER_FAILED: 'The local viewer could not start.'},
  sections: [
    {id: 'check', eyebrow: 'Check', title: 'Can this PC read the journal?', wide: false,
      text: 'Reads the journal with View Back’s Google login, and reports only how many changes it found.',
      actions: [{id: 'check', label: 'Check account', working: 'Checking…'}]},
    {id: 'inbox', eyebrow: 'Inbox', title: 'Uploads from the website', wide: false,
      text: 'Photos, PDFs and notes added on the website wait here for this PC. Counts refresh every minute.',
      actions: [{id: 'inbox-refresh', label: 'Refresh', secondary: true}]},
  ],
};

export async function pageStatus(service) {
  const state = await service.status(), check = state.check;
  return {
    sections: {check: {result: check && (check.ok ? {text: 'Works: read ' + check.changes + ' journal changes.'} : {text: PAGE.messages[check.error] ?? check.error, error: true})},
      inbox: inboxView(state.inbox)},
    actions: {check: state.google},
  };
}

function inboxView(inbox) {
  if (!inbox) return {badge: {text: 'Google not connected'}};
  if (inbox.error) return {result: {text: inbox.error, error: true}};
  const {waiting = 0, failed = 0} = inbox;
  return {badge: waiting ? {text: waiting + ' waiting', tone: 'warn'} : {text: 'Nothing waiting', tone: 'ready'},
    text: failed ? [failed + ' could not be read (try again from the website’s Inbox)'] : []};
}

const ACTIONS = {
  check: async service => { await service.verify(); },
  'inbox-refresh': async service => { service.inbox = null; },
};

// The daily run and "Process inbox now" (declared in view-back.module.mjs). Returns counts only.
export async function runInbox(ctx, {process = processInbox} = {}) {
  const {token} = await pcAccount(ctx);
  const {model, instructions} = await ctx.settings.read();
  return process({token, model, instructions, skills: ctx.skills ?? null, state: ctx.state ?? null, cwd: tmpdir()});
}

export function healthAdmin(ctx, service = new HealthPC(ctx)) {
  return {page: PAGE, service, status: () => pageStatus(service), action: (id, input) => ACTIONS[id](service, input)};
}
