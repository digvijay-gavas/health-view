// The PC half of the health inbox (VB-002, EP-4). Each run:
//   1. applies the owner's answers to skill changes (from the website's Drive cache) to the skill
//      store in view-back, and mirrors the changes still waiting;
//   2. learns from the owner's reviews: an upload whose facts were all marked "Looks right" makes its
//      skill trusted; a fix drops trust and may draft a better skill (committed as proposed);
//   3. reads every waiting upload with Claude Code (claude -p, no tools, schema-checked output):
//      first which kind it is (a skill, or new), then its facts, any corrections its note asks for,
//      and maybe a skill change. Facts go on the timeline at once, trusted or unverified; the upload
//      moves to inbox/done with proposal.json (what was read, with which skill and model, where, when).
// Returns counts only (no health content).
import {existsSync} from 'node:fs';
import {hostname} from 'node:os';
import {join} from 'node:path';
import {InboxDrive, isUploadId, maxUpload} from '../src/inbox.js';
import {SkillDrive} from '../src/skill-drive.js';
import {JournalDrive} from '../src/journal-drive.js';
import {materialize, upsert, validateFact} from '../src/journal.js';
import {classifyUpload, isModel, learnFromCorrection, readUpload} from './extract.mjs';
import {publishJournal} from './publish.mjs';

export const models = [
  {value: 'sonnet', label: 'Sonnet (default)'},
  {value: 'opus', label: 'Opus'},
  {value: 'haiku', label: 'Haiku'},
];
export const defaultModel = 'sonnet';
// Naming the kind of an upload is a short choice from a list: the cheapest model is enough.
export const classifyModel = 'haiku';

// The Claude Code CLI: HEALTH_CLAUDE_EXECUTABLE, else the usual install places on Windows.
export function findClaude(env = process.env, exists = existsSync) {
  const candidates = [env.HEALTH_CLAUDE_EXECUTABLE,
    env.APPDATA && join(env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    env.USERPROFILE && join(env.USERPROFILE, '.local', 'bin', 'claude.exe'),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'claude', 'claude.exe')].filter(Boolean);
  const found = candidates.find(path => exists(path));
  if (!found) throw new Error('CLAUDE_NOT_FOUND');
  return found;
}

const base64 = bytes => Buffer.from(bytes).toString('base64');
const safeError = error => String(error?.message ?? error).slice(0, 300);
// The day part of an ISO time, or null.
const validDay = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d/.test(value) ? value.slice(0, 10) : null;
const strip = ({unclear, factId, operation, ...fact}) => fact;
const reviewed = fact => fact.verification === 'verified' || fact.verification === 'corrected';

// The checks a fact from a trusted skill must pass to be added as trusted (PL-08). Anything else is
// added as unverified: the owner sees it with its own dot and can verify or fix it.
export function checkFact(fact, facts, {unclear = false, replacing = null} = {}) {
  if (unclear) return 'unclear';
  if (!fact.start || fact.precision === 'undated') return 'no date';
  for (const m of fact.measurements) {
    if (m.value === null || m.value === undefined) continue;
    if (!m.unit?.trim()) return 'no unit';
    const key = m.metric.trim().toLowerCase();
    const earlier = facts.filter(f => f !== replacing && f.start && f.start <= fact.start).flatMap(f => f.measurements
      .filter(x => x.metric.trim().toLowerCase() === key && x.unit === m.unit && Number.isFinite(x.value)).map(x => ({day: f.start, value: x.value})))
      .sort((a, b) => a.day.localeCompare(b.day));
    if (earlier.some(x => x.day === fact.start)) return 'same day already';
    const last = earlier.at(-1);
    if (last && last.value > 0 && (m.value / last.value > 1.3 || m.value / last.value < 1 / 1.3)) return 'far from the last value';
  }
  return null;
}

// One value per parameter per day (VB-013). Readings are day by day, not continuous monitoring:
// a new fact whose readings are already in the journal for that day is the same as one there.
// Returns the fact it repeats or replaces (same day, same parameters), whether its values are
// all the same, or null when it is new for that day.
const metricKey = m => m.metric.trim().toLowerCase();
export function sameDayFact(fact, facts) {
  const keys = new Set(fact.measurements.filter(m => Number.isFinite(m.value)).map(metricKey));
  if (!fact.start || !keys.size) return null;
  const old = facts.filter(f => f.start === fact.start && f.type === fact.type).find(f => {
    const theirs = new Set(f.measurements.filter(m => Number.isFinite(m.value)).map(metricKey));
    return theirs.size === keys.size && [...keys].every(k => theirs.has(k));
  });
  if (!old) return null;
  const same = fact.measurements.every(m => !Number.isFinite(m.value)
    || old.measurements.some(x => metricKey(x) === metricKey(m) && x.value === m.value && (x.unit ?? '') === (m.unit ?? '')));
  return {old, same};
}

// Earlier inbox facts a note may correct: the latest 60 from uploads, most recent first.
const recentInbox = facts => facts.filter(f => isUploadId(f.upload)).sort((a, b) => (b.operation?.changedAt ?? '').localeCompare(a.operation?.changedAt ?? ''))
  .slice(0, 60).map(f => ({factId: f.factId, start: f.start, type: f.type, title: f.title,
    measurements: f.measurements.map(({metric, raw, unit}) => ({metric, raw, unit}))}));

// What the PC remembers between runs (View Back's sealed state): uploads whose review it already learned from.
async function readState(state) { return {learned: [], ...(await state?.read().catch(() => null) ?? {})}; }

export async function processInbox({token, model = defaultModel, instructions = '', skills = null, state = null, executable, cwd, fetcher,
  classify = classifyUpload, read = readUpload, learn = learnFromCorrection, publish = publishJournal,
  pc = hostname(), now = () => new Date(), signal} = {}) {
  if (!isModel(model)) throw new Error('INVALID_MODEL');
  const journal = new JournalDrive(token, null, fetcher, {appData: false});
  const [folderId] = await journal.ensureFolders();
  const counts = {waiting: 0, added: 0, unverified: 0, corrected: 0, replaced: 0, repeated: 0, failed: 0, learned: 0, proposed: 0, decided: 0};
  const claude = () => executable ?? findClaude();
  let facts = materialize((await journal.load()).values());
  const memory = await readState(state);

  // 1. The owner's answers from the phone, applied to the repo; the cache then shows what still waits.
  const cache = skills ? new SkillDrive(token, fetcher) : null;
  if (cache) {
    await cache.openSkills(folderId, {create: true});
    for (const {fileId, state: answer, change} of await cache.mirror(await skills.pending())) {
      await skills.decide(change.skill, change.id, answer).catch(error => { if (!/ALREADY_DECIDED|UNKNOWN_CHANGE/.test(error.message)) throw error; });
      await cache.drop(fileId);
      counts.decided++;
    }
  }

  // 2. Learn from reviews: per upload read with a skill, once every fact from it has been reviewed.
  const inbox = new InboxDrive(token, fetcher);
  const opened = await inbox.open(folderId, {create: false});
  if (skills) {
    const byName = new Map((await skills.list()).map(s => [s.name, s]));
    const groups = new Map();
    for (const fact of facts) if (fact.skill && isUploadId(fact.upload)) groups.set(fact.upload, [...(groups.get(fact.upload) ?? []), fact]);
    for (const [upload, group] of groups) {
      if (memory.learned.includes(upload) || !group.every(reviewed)) continue;
      const skill = byName.get(group[0].skill);
      memory.learned.push(upload);
      if (!skill) continue;
      const corrected = group.filter(f => f.verification === 'corrected');
      await skills.outcome(skill.name, {accepted: !corrected.length, upload});
      counts.learned++;
      if (!corrected.length || !opened) continue;
      const proposal = (await inbox.read(upload).catch(() => null))?.proposal;
      const change = await learn({skill, proposed: (proposal?.facts ?? []).slice(0, 60), kept: corrected.map(strip).slice(0, 60)},
        {executable: claude(), cwd, model, signal}).catch(() => null);
      if (change) { await skills.propose({...change, from: 'review of upload ' + upload}); counts.proposed++; }
    }
    memory.learned = memory.learned.slice(-500);
    await state?.write(memory);
  }

  // 3. Waiting uploads.
  const waiting = opened ? (await inbox.items()).filter(item => item.state === 'waiting') : [];
  counts.waiting = waiting.length;
  for (const item of waiting) {
    if (signal?.aborted) break;
    const record = {version: 2, processedAt: null, model, pc};
    try {
      if (!isUploadId(item.id)) throw new Error('The inbox item is invalid.');
      const {note, original} = await inbox.read(item.id);
      let attachment = null;
      if (note.file) {
        if (!original || original.size > maxUpload) throw new Error('The uploaded file is missing or too large.');
        attachment = {name: note.file.name, content: base64(await inbox.bytes(original.id))};
      }
      const body = {description: note.note, date: note.date, uploaded: validDay(note.uploadedAt), instructions, attachment};
      const current = skills ? await skills.list() : [];
      const kind = await classify(body, {skills: current, executable: claude(), cwd, model: classifyModel, signal});
      const skill = current.find(s => s.name === kind) ?? null;
      const result = await read({...body, skill, recent: recentInbox(facts)}, {executable: claude(), cwd, model, signal});

      const operations = [], added = [];
      for (const raw of result.facts) {
        // Already there for that day with the same values: nothing to add. Different values: the
        // new reading replaces the old one (kept in the journal's history), one value per day.
        const repeat = sameDayFact(raw, [...facts, ...added]);
        if (repeat?.same) { counts.repeated++; continue; }
        const replacing = repeat?.old ?? null;
        const problem = skill?.trusted ? checkFact(raw, [...facts, ...added], {unclear: raw.unclear, replacing}) : 'new kind';
        const fact = validateFact({...strip(raw), upload: item.id, ...(skill ? {skill: skill.name} : {}), verification: problem ? 'unverified' : 'trusted'});
        if (replacing && added.includes(replacing)) {
          // Two readings of the same day in this upload: the later one stands.
          const at = added.indexOf(replacing);
          added[at] = fact;
          operations[operations.findIndex(op => op.fact === replacing)] = upsert(fact, null, now());
        } else {
          added.push(fact);
          operations.push(upsert(fact, replacing, now()));
        }
        counts[problem ? 'unverified' : 'added']++;
        if (replacing) counts.replaced++;
      }
      // A note that says an earlier reading was wrong fixes it; the old value stays in the journal's history.
      const touched = new Set();
      for (const {factId, fact: raw} of result.corrections) {
        const old = facts.find(f => f.factId === factId);
        if (!old) continue;
        const fact = validateFact({...strip(raw), origin: old.origin, source: old.source, upload: old.upload, skill: old.skill, verification: 'corrected'});
        operations.push(upsert(fact, old, now()));
        counts.corrected++;
        if (old.skill) touched.add(old.skill);
        if (old.upload && !memory.learned.includes(old.upload)) memory.learned.push(old.upload);
      }
      if (operations.length) await publish(journal, operations);
      for (const name of touched) await skills?.outcome(name, {accepted: false, upload: item.id}).catch(() => {});
      if (touched.size) await state?.write(memory);
      let changeId = null;
      if (skills && result.skillChange) {
        const change = skill ? {...result.skillChange, skill: skill.name, title: skill.title} : result.skillChange;
        changeId = (await skills.propose({...change, from: 'upload ' + item.id})).id;
        counts.proposed++;
      }
      facts = materialize((await journal.load()).values());
      await inbox.complete(item.id, {...record, processedAt: now().toISOString(), kind,
        skill: skill && {name: skill.name, version: skill.version, trusted: skill.trusted},
        facts: result.facts, corrections: result.corrections.map(c => ({factId: c.factId, reason: c.reason})), skillChange: changeId}, {added: added.length});
    } catch (error) {
      if (signal?.aborted) break;
      await inbox.fail(item.id, {...record, processedAt: now().toISOString(), error: safeError(error)});
      counts.failed++;
    }
  }
  if (cache) await cache.mirror(await skills.pending());
  return counts;
}

// How many uploads wait or could not be read, for the admin page. Counts only.
export async function inboxCounts({token, fetcher}) {
  const journal = new JournalDrive(token, null, fetcher, {appData: false});
  const [folderId] = await journal.ensureFolders();
  const inbox = new InboxDrive(token, fetcher);
  if (!await inbox.open(folderId, {create: false})) return {waiting: 0, failed: 0};
  const counts = {waiting: 0, failed: 0};
  for (const item of await inbox.items()) counts[item.state] = (counts[item.state] ?? 0) + 1;
  return counts;
}
