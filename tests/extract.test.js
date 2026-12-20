import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {extractFacts, ExtractionInputError} from '../scripts/extract.mjs';

// A synthetic Claude CLI: checks what it is given and answers one fact. No real model is called.
test('extraction sends the note, date and report to a tool-less Claude run with the chosen model, and returns reviewable facts', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'health-extract-test-'));
  const cli = join(temp, 'synthetic-claude.mjs');
  await writeFile(cli, [
    "import assert from 'node:assert/strict';",
    "let input = ''; for await (const chunk of process.stdin) input += chunk;",
    "const {message} = JSON.parse(input);",
    "assert.deepEqual(message.content.map(block => block.type), ['text', 'document']);",
    "assert.deepEqual(JSON.parse(message.content[0].text), {description: 'Synthetic source', date: '2026-11-03'});",
    "assert.equal(message.content[1].source.media_type, 'application/pdf');",
    "assert.ok(process.argv.includes('--no-session-persistence'));",
    "assert.equal(process.argv[process.argv.indexOf('--tools') + 1], '');",
    "assert.equal(process.argv[process.argv.indexOf('--model') + 1], 'sonnet');",
    "const fact = {type:'test', title:'Synthetic test', body:'Recorded value', start:null, end:null,",
    "  precision:'undated', dateLabel:'', status:'Reported', measurements:[{metric:'Example', raw:'<5', unit:'mg', value:null, low:null, high:null}]};",
    "console.log(JSON.stringify({type:'result', subtype:'success', structured_output:{facts:[fact]}}));",
  ].join('\n'));
  try {
    const body = {description: 'Synthetic source', date: '2026-11-03', attachment: {
      name: 'synthetic.pdf', content: Buffer.from('%PDF-1.7\nexample').toString('base64')}};
    const [fact] = await extractFacts(body, {executable: cli, cwd: temp, model: 'sonnet'});
    assert.equal(fact.origin, 'extraction');
    assert.equal(fact.source, 'synthetic.pdf');
    assert.equal(fact.measurements[0].value, null);
    assert.equal(fact.precision, 'undated');
    await assert.rejects(extractFacts({description: ''}, {executable: cli}), ExtractionInputError);
    await assert.rejects(extractFacts({description: 'x', date: 'soon'}, {executable: cli}), ExtractionInputError);
    await assert.rejects(extractFacts({description: 'x'}, {executable: cli, model: '--dangerous'}), /valid Claude model/);
    await assert.rejects(extractFacts({description: 'x', attachment: {name: 'a.exe', content: Buffer.from('MZ..').toString('base64')}}, {executable: cli}), ExtractionInputError);
  } finally {
    await rm(temp, {recursive: true, force: true});
  }
});
