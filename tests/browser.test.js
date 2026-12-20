import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

async function fixtureOAuth(pin) {
  const enc = new TextEncoder();
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  const iterations = 600000;
  const material = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({name: 'PBKDF2', hash: 'SHA-256', salt, iterations},
    material, {name: 'AES-GCM', length: 256}, false, ['encrypt']);
  const ciphertext = await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, enc.encode('fixture.apps.googleusercontent.com'));
  const b64 = bytes => Buffer.from(bytes).toString('base64');
  return {version: 1, iterations, salt: b64(salt), iv: b64(iv), ciphertext: b64(ciphertext)};
}

test('PIN and Google gate the compact timeline, which supports gestures, exports and sign-out', {
  skip: !process.env.HEALTH_BROWSER_TESTS, timeout: 60000,
}, async () => {
  const {chromium} = await import('playwright');
  const browser = await chromium.launch({channel: process.env.HEALTH_TEST_BROWSER || 'chromium', headless: true});
  try {
    const pin = '246810';
    const config = await fixtureOAuth(pin);
    const page = await browser.newPage({viewport: {width: 1440, height: 900}, hasTouch: true, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://accounts.google.com/gsi/client', route => route.fulfill({
      contentType: 'text/javascript',
      body: `
        let attempts = 0;
        window.google = {accounts: {oauth2: {
          initTokenClient: config => ({requestAccessToken() {
            if (config.client_id !== 'fixture.apps.googleusercontent.com') throw Error('wrong client ID');
            if (++attempts === 1) config.error_callback();
            else config.callback({access_token: 'fake-token'});
          }}),
          hasGrantedAllScopes: () => true,
        }}};
      `,
    }));
    let driveRequests = 0;
    let fileId = 0;
    const store = new Map();
    await page.route('https://www.googleapis.com/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const headers = {'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type'};
      if (request.method() === 'OPTIONS') return route.fulfill({status: 204, headers});
      assert.equal(request.headers().authorization, 'Bearer fake-token');
      driveRequests++;
      // A small Drive: what the page creates is kept, so the inbox can be listed and reviewed.
      let response;
      const id = url.pathname.split('/').at(-1);
      if (url.pathname.endsWith('/generateIds')) {
        response = {ids: ['fixture-' + ++fileId]};
      } else if (request.method() === 'POST') {
        const body = request.postDataBuffer().toString('latin1');
        const parts = body.startsWith('{') ? [body] : body.split(/\r\n--health-[^\r]+/).map(part => part.slice(part.indexOf('\r\n\r\n') + 4));
        const metadata = JSON.parse(parts[0]);
        store.set(metadata.id, {...metadata, parents: metadata.parents ?? ['root'], properties: {...metadata.properties},
          content: metadata.mimeType === 'application/json' ? JSON.parse(parts[1]) : null});
        response = {id: metadata.id};
      } else if (request.method() === 'PATCH') {
        const file = store.get(id), body = JSON.parse(request.postData());
        Object.assign(file.properties, body.properties ?? {});
        if (url.searchParams.get('addParents')) file.parents = [url.searchParams.get('addParents')];
        response = {id};
      } else if (url.searchParams.get('alt') === 'media') {
        response = store.get(id).content;
      } else {
        const query = url.searchParams.get('q');
        const name = /name = '([^']+)'/.exec(query)?.[1], contains = /name contains '([^']+)'/.exec(query)?.[1], parent = /'([^']+)' in parents/.exec(query)?.[1];
        response = {files: name === 'health-data' ? [{id: 'fixture', name: 'health-data', properties: {healthViewJournal: '1'}}]
          : [...store.values()].filter(f => (!name || f.name === name) && (!contains || f.name.includes(contains)) && (!parent || f.parents.includes(parent)))
            .map(({content, ...file}) => ({...file, size: '100'}))};
      }
      return route.fulfill({json: response, headers});
    });
    await page.route('http://127.0.0.1:5187/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/src/oauth-config.js') return route.fulfill({
        contentType: 'text/javascript', body: 'export const oauthConfig = ' + JSON.stringify(config),
      });
      if (path !== '/' && !/^\/src\/[a-z-]+\.(js|css)$/.test(path)) return route.fulfill({status: 404, body: 'Not found'});
      const file = resolve(path === '/' ? 'index.html' : path.slice(1));
      await route.fulfill({
        contentType: path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html',
        body: await readFile(file),
      });
    });
    await page.goto('http://127.0.0.1:5187/');
    const timeline = page.getByRole('group', {name: 'Timeline', exact: true});
    const pinInput = page.getByLabel('Market View PIN');
    const enterPin = page.getByRole('button', {name: 'Continue'});
    const signIn = page.getByRole('button', {name: 'Sign in with Google'});
    await pinInput.waitFor();
    assert.equal(await timeline.isVisible(), false);
    assert.equal(await signIn.isVisible(), false);
    await pinInput.fill('0000');
    await enterPin.click();
    await page.getByText('The PIN could not unlock the Market View configuration.').waitFor();
    await pinInput.fill(pin);
    await enterPin.click();
    await signIn.waitFor();
    assert.equal(await timeline.isVisible(), false);
    await signIn.click();
    await page.getByText('Google sign-in could not open or was closed.').waitFor();
    assert.equal(await timeline.isVisible(), false);
    await signIn.click();
    await timeline.waitFor({timeout: 10_000});
    assert.ok(driveRequests >= 2, 'the browser reached Drive and loaded the timeline');

    const menu = page.locator('#app-menu > summary');
    await menu.click();
    await page.getByRole('button', {name: 'Import', exact: true}).click();
    const source = '- 2026-11-01 | weight | 72.4 kg\n- 2026-11-04 | dose taken | Example taken\n' +
      '- 2026-11-05 | prescription | Example prescription\n- 2026-11-26 | exercise | Jog';
    await page.locator('#import').setInputFiles({name: 'synthetic.md', mimeType: 'text/markdown', buffer: Buffer.from(source)});
    await page.getByRole('button', {name: 'Import file'}).click();
    await page.getByText('Imported 4 journal changes.').waitFor();
    await page.getByRole('button', {name: 'Close', exact: true}).click();

    // Inbox: a note goes to Drive and waits; the PC's proposal (written here as the PC would) is
    // reviewed, and the added fact links back to its upload, which moves to inbox/done.
    await menu.click();
    await page.getByRole('button', {name: 'Inbox', exact: true}).click();
    await page.getByLabel('Note (optional with a file)').fill('Synthetic clinic note');
    await page.getByRole('button', {name: 'Add to inbox'}).click();
    await page.getByText('Added to the inbox. Your PC will read it.').waitFor();
    await page.getByText('Waiting for the PC').waitFor();
    const upload = [...store.values()].find(f => f.properties?.healthViewInbox === 'waiting');
    assert.equal([...store.values()].find(f => f.name === 'note.json' && f.parents[0] === upload.id).content.note, 'Synthetic clinic note');
    store.set('proposal-1', {id: 'proposal-1', name: 'proposal.json', parents: [upload.id], properties: {}, content: {version: 1,
      processedAt: '2026-12-20T21:00:00.000Z', model: 'sonnet', pc: 'SYNTHETIC-PC', facts: [{type: 'consultation', title: 'Synthetic clinic visit',
        body: '', start: '2026-11-10', end: '2026-11-10', precision: 'day', dateLabel: '', status: 'Reported', measurements: []}]}});
    upload.properties.healthViewInbox = 'proposed';
    await page.getByRole('button', {name: 'Close', exact: true}).click();
    await menu.click();
    await page.getByRole('button', {name: 'Inbox', exact: true}).click();
    await page.getByRole('button', {name: 'Review', exact: true}).click();
    await page.getByText(/by sonnet on SYNTHETIC-PC/).waitFor();
    await page.getByRole('button', {name: 'Add checked facts'}).click();
    await page.getByText('Added 1 facts. The upload is kept in inbox/done.').waitFor();
    assert.equal(upload.properties.healthViewInbox, 'done');
    assert.notEqual(upload.parents[0], [...store.values()].find(f => f.name === 'inbox').parents[0]);
    await page.getByRole('button', {name: 'Close', exact: true}).click();
    await page.getByRole('button', {name: /Synthetic clinic visit/}).click();
    assert.match(await page.locator('#detail-upload-link').getAttribute('href'), new RegExp('/folders/' + upload.id + '$'));
    await page.getByRole('button', {name: 'Close', exact: true}).click();
    assert.equal(await page.locator('body').getAttribute('data-orientation'), 'horizontal');
    await timeline.focus();
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await page.locator('.marker.cluster').first().waitFor();
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await page.getByRole('button', {name: /Example prescription/}).click();
    await page.getByText(/Prescribed · use unconfirmed/).waitFor();
    assert.equal(await page.locator('.marker.cluster').count(), 0);
    await page.getByRole('button', {name: 'Close', exact: true}).click();
    await timeline.hover();
    const range = page.locator('#viewport');
    const beforeWheel = await range.innerText();
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -42);
    await page.keyboard.up('Control');
    await page.waitForFunction(before => document.getElementById('viewport').textContent !== before, beforeWheel);

    await page.setViewportSize({width: 390, height: 844});
    await page.waitForFunction(() => document.body.dataset.orientation === 'vertical');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.ok((await timeline.boundingBox()).y < 100, 'timeline starts below one compact header');
    assert.equal(await page.getByRole('slider').count(), 0);
    assert.equal(await page.getByRole('button', {name: 'Earlier dates'}).count(), 0);
    await page.getByRole('button', {name: 'Add fact'}).click();
    await page.getByLabel('Category').selectOption('fast');
    await page.getByLabel('Title').fill('Overnight fast');
    await page.getByLabel('Date', {exact: true}).fill('2026-11-08');
    await page.getByLabel('Duration').fill('16');
    await page.getByRole('button', {name: 'Save fact'}).click();
    await menu.click();
    await page.getByRole('button', {name: 'Export', exact: true}).click();
    await page.getByLabel('Include').selectOption('range');
    await page.getByLabel('From', {exact: true}).fill('2026-11-08');
    await page.getByLabel('Through').fill('2026-11-08');
    const download = page.waitForEvent('download');
    await page.getByRole('button', {name: 'Download JSON'}).click();
    const data = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    assert.deepEqual(data.operations.map(op => op.fact.title), ['Overnight fast']);
    assert.equal(data.operations[0].fact.measurements[0].value, 16);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    await page.getByRole('button', {name: 'Close', exact: true}).click();

    const touch = await page.context().newCDPSession(page);
    const stage = await timeline.boundingBox();
    const x = Math.round(stage.x + stage.width - 28);
    const y = Math.round(stage.y + stage.height / 2);
    const beforePinch = await range.innerText();
    const points = gap => [{id: 1, x, y: y - gap}, {id: 2, x, y: y + gap}];
    await touch.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: points(35)});
    await touch.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: points(100)});
    await touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    assert.notEqual(await range.innerText(), beforePinch);

    await page.getByText('Google Drive synced.').waitFor();
    await menu.click();
    await page.getByRole('button', {name: 'Sign out'}).click();
    await pinInput.waitFor();
    assert.equal(await timeline.isVisible(), false);
    assert.equal(await page.locator('.marker').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
