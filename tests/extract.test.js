import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

test('loopback extraction validates origin, forwards a report, and returns reviewable facts', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'health-extract-test-'));
  const portProbe = createServer();
  portProbe.listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const cli = join(temp, 'synthetic-claude.mjs');
  await writeFile(cli, [
    "import assert from 'node:assert/strict';",
    "let input = ''; for await (const chunk of process.stdin) input += chunk;",
    "const {message} = JSON.parse(input);",
    "assert.deepEqual(message.content.map(block => block.type), ['text', 'document']);",
    "assert.match(message.content[0].text, /Synthetic source/);",
    "assert.equal(message.content[1].source.media_type, 'application/pdf');",
    "assert.ok(process.argv.includes('--no-session-persistence'));",
    "assert.equal(process.argv[process.argv.indexOf('--tools') + 1], '');",
    "const fact = {type:'test', title:'Synthetic test', body:'Recorded value', start:null, end:null,",
    "  precision:'undated', dateLabel:'', status:'Reported', measurements:[{metric:'Example', raw:'<5', unit:'mg', value:null}]};",
    "console.log(JSON.stringify({type:'result', subtype:'success', structured_output:{facts:[fact]}}));",
  ].join('\n'));
  const runtime = join(temp, 'runtime');
  const child = spawn(process.execPath, ['scripts/serve.mjs'], {stdio: 'ignore',
    env: {...process.env, PORT: String(port), HEALTH_HOME: runtime, HEALTH_CLAUDE_EXECUTABLE: cli}});
  const terminated = once(child, 'exit');
  try {
    let active = false;
    for (let attempt = 0; attempt < 100 && !active; attempt++) {
      active = await readFile(join(runtime, 'preview-instance.json')).then(() => true, () => false);
      if (!active) await delay(40);
    }
    assert.ok(active);
    const origin = 'http://127.0.0.1:' + port;
    const body = JSON.stringify({description: 'Synthetic source', attachment: {
      name: 'synthetic.pdf', content: Buffer.from('%PDF-1.7\nexample').toString('base64'),
    }});
    const post = (headers, data) => fetch(origin + '/api/extract', {method: 'POST',
      headers: {'Content-Type': 'application/json', ...headers}, body: data});
    assert.equal((await post({Origin: 'http://untrusted.example'}, body)).status, 403);
    assert.equal((await post({Origin: origin}, '{"description":"","attachment":{"name":"x","content":"dGVzdA=="}}')).status, 400);
    const response = await post({Origin: origin}, body);
    assert.equal(response.status, 200);
    const {facts: [fact]} = await response.json();
    assert.equal(fact.origin, 'extraction');
    assert.equal(fact.source, 'synthetic.pdf');
    assert.equal(fact.measurements[0].value, null);
    assert.equal(fact.precision, 'undated');
  } finally {
    child.kill();
    await terminated;
    await rm(temp, {recursive: true, force: true});
  }
});
