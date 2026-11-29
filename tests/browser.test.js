import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

test('timeline imports, zooms and exports facts on desktop and portrait', {
  skip: !process.env.HEALTH_BROWSER_TESTS, timeout: 60000,
}, async () => {
  const {chromium} = await import('playwright');
  const browser = await chromium.launch({channel: process.env.HEALTH_TEST_BROWSER || 'chromium', headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 900}, hasTouch: true, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://127.0.0.1:5187/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path !== '/' && !/^\/src\/[a-z-]+\.(js|css)$/.test(path)) return route.fulfill({status: 404, body: 'Not found'});
      const file = resolve(path === '/' ? 'index.html' : path.slice(1));
      await route.fulfill({
        contentType: path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html',
        body: await readFile(file),
      });
    });
    await page.goto('http://127.0.0.1:5187/');
    await page.getByRole('button', {name: 'Google Drive'}).click();
    const connection = page.getByRole('dialog', {name: 'Google Drive'});
    assert.equal(await connection.locator('input').count(), 1);
    assert.equal(await connection.getByLabel('Market View PIN').getAttribute('type'), 'password');
    await connection.getByRole('button', {name: 'Close', exact: true}).click();
    await page.getByRole('button', {name: 'Import', exact: true}).click();
    const source = '- 2026-11-01 | weight | 72.4 kg\n- 2026-11-04 | dose taken | Example taken\n' +
      '- 2026-11-05 | prescription | Example prescription\n- 2026-11-26 | exercise | Jog';
    await page.locator('#import').setInputFiles({name: 'synthetic.md', mimeType: 'text/markdown', buffer: Buffer.from(source)});
    await page.getByRole('button', {name: 'Import file'}).click();
    await page.getByText('Imported 4 journal changes.').waitFor();
    await page.getByRole('button', {name: 'Close', exact: true}).click();
    assert.equal(await page.locator('body').getAttribute('data-orientation'), 'horizontal');
    const slider = page.getByRole('slider', {name: 'Zoom'});
    const initial = Number(await slider.inputValue());
    await slider.fill(String(initial - 180));
    await page.locator('.marker.cluster').filter({hasText: '3'}).first().waitFor();
    await slider.fill(String(initial + 35));
    await page.getByRole('button', {name: /Example prescription/}).click();
    await page.getByText(/Prescribed · use unconfirmed/).waitFor();
    assert.equal(await page.locator('.marker.cluster').count(), 0);
    await page.getByRole('button', {name: 'Close', exact: true}).click();
    await page.locator('#timeline').hover();
    const beforeWheel = Number(await slider.inputValue());
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -42);
    await page.keyboard.up('Control');
    await page.waitForFunction(before => Number(document.querySelector('#zoom').value) > before, beforeWheel);
    await page.setViewportSize({width: 390, height: 844});
    await page.waitForFunction(() => document.body.dataset.orientation === 'vertical');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByRole('button', {name: '+ Add fact'}).click();
    await page.getByLabel('Category').selectOption('fast');
    await page.getByLabel('Title').fill('Overnight fast');
    await page.getByLabel('Date', {exact: true}).fill('2026-11-08');
    await page.getByLabel('Duration').fill('16');
    await page.getByRole('button', {name: 'Save fact'}).click();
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
    const stage = await page.locator('#timeline').boundingBox();
    const x = Math.round(stage.x + stage.width - 28);
    const y = Math.round(stage.y + stage.height / 2);
    const beforePinch = Number(await slider.inputValue());
    const points = gap => [{id: 1, x, y: y - gap}, {id: 2, x, y: y + gap}];
    await touch.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: points(35)});
    await touch.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: points(100)});
    await touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    assert.ok(Number(await slider.inputValue()) > beforePinch);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
