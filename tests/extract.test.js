import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classifyUpload, extractFacts, ExtractionInputError, learnFromCorrection, readUpload, validSkillChange} from '../scripts/extract.mjs';
import {resolve as resolvePath} from 'node:path';
// An absolute path on any system; never run (a fake runner or extractor stands in).
const FAKE_CLAUDE = resolvePath('fake-claude.exe');

// A synthetic Claude CLI: checks what it is given and answers one fact. No real model is called.
test('extraction sends the note, date and report to a tool-less Claude run with the chosen model, and returns reviewable facts', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'health-extract-test-'));
  const cli = join(temp, 'synthetic-claude.mjs');
  await writeFile(cli, [
    "import assert from 'node:assert/strict';",
    "let input = ''; for await (const chunk of process.stdin) input += chunk;",
    "const {message} = JSON.parse(input);",
    "assert.deepEqual(message.content.map(block => block.type), ['text', 'document']);",
    "assert.deepEqual(JSON.parse(message.content[0].text), {description: 'Synthetic source', date: '2026-11-03', uploaded: '2026-12-20', ownerInstructions: 'Synthetic rule: values are in kg.'});",
    "assert.equal(message.content[1].source.media_type, 'application/pdf');",
    "assert.ok(process.argv.includes('--no-session-persistence'));",
    "assert.equal(process.argv[process.argv.indexOf('--tools') + 1], '');",
    "assert.equal(process.argv[process.argv.indexOf('--model') + 1], 'sonnet');",
    "const fact = {type:'test', title:'Synthetic test', body:'Recorded value', start:null, end:null,",
    "  precision:'undated', dateLabel:'', status:'Reported', measurements:[{metric:'Example', raw:'<5', unit:'mg', value:null, low:null, high:null}]};",
    "console.log(JSON.stringify({type:'result', subtype:'success', structured_output:{facts:[fact]}}));",
  ].join('\n'));
  try {
    const body = {description: 'Synthetic source', date: '2026-11-03', uploaded: '2026-12-20', instructions: '  Synthetic rule: values are in kg. ', attachment: {
      name: 'synthetic.pdf', content: Buffer.from('%PDF-1.7\nexample').toString('base64')}};
    const [fact] = await extractFacts(body, {executable: cli, cwd: temp, model: 'sonnet'});
    assert.equal(fact.origin, 'extraction');
    assert.equal(fact.source, 'synthetic.pdf');
    assert.equal(fact.measurements[0].value, null);
    assert.equal(fact.precision, 'undated');
    const single = await extractFacts({description: 'x'}, {executable: cli, runner: async () => ({facts: [{type: 'weight', title: 'Synthetic weight', body: '',
      start: '2026-11-03', end: null, precision: 'day', dateLabel: '', status: '', measurements: [{metric: 'weight', raw: '70.0', unit: 'kg', value: 70}]}]})});
    assert.deepEqual([single[0].start, single[0].end], ['2026-11-03', '2026-11-03']);
    await assert.rejects(extractFacts({description: ''}, {executable: cli}), ExtractionInputError);
    await assert.rejects(extractFacts({description: 'x', date: 'soon'}, {executable: cli}), ExtractionInputError);
    await assert.rejects(extractFacts({description: 'x', uploaded: 'today'}, {executable: cli}), ExtractionInputError);
    await assert.rejects(extractFacts({description: 'x', instructions: 'x'.repeat(4001)}, {executable: cli}), ExtractionInputError);
    await assert.rejects(extractFacts({description: 'x'}, {executable: cli, model: '--dangerous'}), /valid Claude model/);
    await assert.rejects(extractFacts({description: 'x', attachment: {name: 'a.exe', content: Buffer.from('MZ..').toString('base64')}}, {executable: cli}), ExtractionInputError);
  } finally {
    await rm(temp, {recursive: true, force: true});
  }
});

// Skills (EP-4), with a fake runner: what each step is sent and what comes back is checked.
const synthetic = (over = {}) => ({type: 'weight', title: 'Synthetic weight', body: '', start: '2026-11-03', end: '2026-11-03', precision: 'day',
  dateLabel: '', status: '', unclear: false, measurements: [{metric: 'Weight', raw: '70.0', unit: 'kg', value: 70, low: null, high: null}], ...over});

test('classify picks a known skill or "new", and skips Claude when there are no skills', async () => {
  const cli = FAKE_CLAUDE, calls = [];
  const runner = async (exe, input, cwd, signal, model, options) => { calls.push({text: JSON.parse(input[0].text), schema: options.schema}); return {kind: calls.length === 1 ? 'demo-board' : 'other'}; };
  const skills = [{name: 'demo-board', title: 'Demo board', recognise: 'A synthetic board', text: 'secret rule'}];
  assert.equal(await classifyUpload({description: 'x'}, {executable: cli, skills, runner}), 'demo-board');
  assert.equal(await classifyUpload({description: 'x'}, {executable: cli, skills, runner}), 'new', 'an unknown answer is "new"');
  assert.equal(await classifyUpload({description: 'x'}, {executable: cli, skills: [], runner}), 'new');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].text.skills, [{name: 'demo-board', title: 'Demo board', recognise: 'A synthetic board'}], 'only names and how to recognise them');
});

test('reading passes the skill and recent facts, keeps unclear, and only corrects facts it was shown', async () => {
  let sent;
  const runner = async (exe, input) => { sent = JSON.parse(input[0].text); return {facts: [synthetic({unclear: true})],
    corrections: [{factId: 'f-1', reason: 'Owner says the day was wrong', fact: synthetic({start: '2026-11-04', end: '2026-11-04'})},
      {factId: 'not-shown', reason: 'x', fact: synthetic()}],
    skillChange: {skill: 'Demo Board', title: 'Demo board', recognise: 'r', text: 'Better rule.', reason: 'why'}}; };
  const out = await readUpload({description: 'note', skill: {name: 'demo-board', title: 'Demo board', text: 'Rule.'},
    recent: [{factId: 'f-1', start: '2026-11-03', type: 'weight', title: 'Synthetic weight', measurements: []}]}, {executable: FAKE_CLAUDE, runner});
  assert.deepEqual(sent.skill, {name: 'demo-board', title: 'Demo board', text: 'Rule.'});
  assert.equal(sent.recent.length, 1);
  assert.equal(out.facts[0].unclear, true);
  assert.deepEqual(out.corrections.map(c => [c.factId, c.fact.start]), [['f-1', '2026-11-04']]);
  assert.equal(out.skillChange, null, 'an invalid skill name is dropped');
  assert.deepEqual(validSkillChange({skill: 'demo-board', title: '', text: ' Rule ', reason: 'a\nb'}), {skill: 'demo-board', title: 'demo-board', recognise: '', text: 'Rule', reason: 'a b'});
});

test('learning returns an improved skill for the same name, or null', async () => {
  const skill = {name: 'demo-board', title: 'Demo board', text: 'Rule.'};
  const change = await learnFromCorrection({skill, proposed: [synthetic()], kept: [synthetic({start: '2026-11-04'})]},
    {executable: FAKE_CLAUDE, runner: async () => ({skillChange: {skill: 'other', title: 'Demo board', recognise: '', text: 'Better.', reason: 'Dates were one day early'}})});
  assert.deepEqual([change.skill, change.text], ['demo-board', 'Better.']);
  assert.equal(await learnFromCorrection({skill, proposed: [], kept: []}, {executable: FAKE_CLAUDE, runner: async () => ({skillChange: null})}), null);
});
