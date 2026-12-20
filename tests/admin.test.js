import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HealthPC, healthAdmin} from '../scripts/pc.mjs';
import {module} from '../view-back.module.mjs';

// A View Back module context with no DPAPI or Google behind it.
function fakeContext({connected = true} = {}) {
  return {name: 'health-view',
    google: {status: async () => ({connected}), accessToken: async () => { if (!connected) throw new Error('GOOGLE_LOGIN_REQUIRED'); return 'synthetic-access'; }}};
}

test('the Health View page checks the journal with View Back’s login and reports only a count', async () => {
  const opened = [];
  const service = new HealthPC(fakeContext(), {drive: token => ({load: async () => { opened.push(token); return new Map([['a', {}], ['b', {}]]); }, clear() {}}),
    counts: async ({token}) => { opened.push('counts ' + token); return {waiting: 2, proposed: 1, failed: 0}; }});
  const {inbox, ...rest} = await service.status();
  assert.deepEqual(rest, {google: true, check: null});
  assert.deepEqual([inbox.waiting, inbox.proposed, inbox.failed], [2, 1, 0]);
  await service.status();
  assert.deepEqual(opened, ['counts synthetic-access'], 'inbox counts are cached for a minute');
  opened.length = 0;
  const check = await service.verify();
  assert.deepEqual([check.ok, check.changes], [true, 2]);
  assert.deepEqual(opened, ['synthetic-access']);
  const offline = new HealthPC(fakeContext({connected: false}));
  assert.equal((await offline.verify()).error, 'GOOGLE_LOGIN_REQUIRED');
});

test('the page is described as data, and the PIN and viewer are declarations for View Back', async () => {
  const ctx = fakeContext();
  const admin = healthAdmin(ctx, new HealthPC(ctx, {drive: () => ({load: async () => new Map([['a', {}]]), clear() {}}),
    counts: async () => ({waiting: 3, failed: 1})}));
  assert.deepEqual(admin.page.sections.flatMap(section => (section.actions ?? []).map(action => action.id)), ['check', 'inbox-refresh']);
  await admin.action('check', {});
  const view = await admin.status();
  assert.equal(view.sections.check.result.text, 'Works: read 1 journal changes.');
  assert.deepEqual([view.sections.inbox.badge.text, view.sections.inbox.text], ['3 waiting', ['1 could not be read (try again from the website’s Inbox)']]);
  assert.equal(module.skills, true, 'inbox skills are kept by View Back');
  // The inbox is declared too: a daily run with a "run now" button, and the model as a setting.
  assert.deepEqual([module.schedule.daily, module.schedule.runLabel], ['21:00', 'Process inbox now']);
  assert.deepEqual([module.settings[0].id, module.settings[0].default, module.settings[0].options.map(o => o.value)], ['model', 'sonnet', ['sonnet', 'opus', 'haiku']]);
  assert.deepEqual(module.secrets.map(s => s.id), ['pin']);
  await assert.rejects(module.secrets[0].check('000000'), /WRONG_PIN/);
  assert.deepEqual(module.viewer.steps.map(s => Object.keys(s)[0]), ['fill', 'submit', 'wait', 'click']);
  assert.deepEqual([module.viewer.port, module.viewer.serve], [5188, ['src/']]);
});
