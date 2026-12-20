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
  const service = new HealthPC(fakeContext(), {drive: token => ({load: async () => { opened.push(token); return new Map([['a', {}], ['b', {}]]); }, clear() {}})});
  assert.deepEqual(await service.status(), {google: true, check: null});
  const check = await service.verify();
  assert.deepEqual([check.ok, check.changes], [true, 2]);
  assert.deepEqual(opened, ['synthetic-access']);
  const offline = new HealthPC(fakeContext({connected: false}));
  assert.equal((await offline.verify()).error, 'GOOGLE_LOGIN_REQUIRED');
});

test('the page is described as data, and the PIN and viewer are declarations for View Back', async () => {
  const ctx = fakeContext();
  const admin = healthAdmin(ctx, new HealthPC(ctx, {drive: () => ({load: async () => new Map([['a', {}]]), clear() {}})}));
  assert.deepEqual(admin.page.sections.flatMap(section => (section.actions ?? []).map(action => action.id)), ['check']);
  await admin.action('check', {});
  assert.equal((await admin.status()).sections.check.result.text, 'Works: read 1 journal changes.');
  assert.deepEqual(module.secrets.map(s => s.id), ['pin']);
  await assert.rejects(module.secrets[0].check('000000'), /WRONG_PIN/);
  assert.deepEqual(module.viewer.steps.map(s => Object.keys(s)[0]), ['fill', 'submit', 'wait', 'click']);
  assert.deepEqual([module.viewer.port, module.viewer.serve], [5188, ['src/']]);
});
