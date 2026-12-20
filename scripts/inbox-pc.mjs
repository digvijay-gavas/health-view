// The PC half of the health inbox (VB-002): each waiting upload in health-data/inbox is read by
// Claude Code (claude -p, no tools, schema-checked output) and a proposal.json is written beside
// it, with where, when and by which model it was read. Nothing is added to the journal here: the
// owner reviews the proposal on the website (VB-003).
import {existsSync} from 'node:fs';
import {hostname} from 'node:os';
import {join} from 'node:path';
import {InboxDrive, isUploadId, maxUpload} from '../src/inbox.js';
import {JournalDrive} from '../src/journal-drive.js';
import {extractFacts, isModel} from './extract.mjs';

export const models = [
  {value: 'sonnet', label: 'Sonnet (default)'},
  {value: 'opus', label: 'Opus'},
  {value: 'haiku', label: 'Haiku'},
];
export const defaultModel = 'sonnet';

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

// Reads every waiting upload once. Returns counts only (no health content).
// The day part of an ISO time, or null.
const validDay = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d/.test(value) ? value.slice(0, 10) : null;

export async function processInbox({token, model = defaultModel, instructions = '', executable, cwd, fetcher, extract = extractFacts,
  pc = hostname(), now = () => new Date(), signal} = {}) {
  if (!isModel(model)) throw new Error('INVALID_MODEL');
  const journal = new JournalDrive(token, null, fetcher, {appData: false});
  const [folderId] = await journal.ensureFolders();
  const inbox = new InboxDrive(token, fetcher);
  if (!await inbox.open(folderId, {create: false})) return {waiting: 0, proposed: 0, failed: 0};
  const waiting = (await inbox.items()).filter(item => item.state === 'waiting');
  const counts = {waiting: waiting.length, proposed: 0, failed: 0};
  for (const item of waiting) {
    if (signal?.aborted) break;
    const base = {version: 1, processedAt: null, model, pc};
    try {
      if (!isUploadId(item.id)) throw new Error('The inbox item is invalid.');
      const {note, original} = await inbox.read(item.id);
      let attachment = null;
      if (note.file) {
        if (!original || original.size > maxUpload) throw new Error('The uploaded file is missing or too large.');
        attachment = {name: note.file.name, content: base64(await inbox.bytes(original.id))};
      }
      const facts = await extract({description: note.note, date: note.date, uploaded: validDay(note.uploadedAt), instructions, attachment}, {executable: executable ?? findClaude(), cwd, model, signal});
      await inbox.propose(item.id, {...base, processedAt: now().toISOString(), facts});
      counts.proposed++;
    } catch (error) {
      if (signal?.aborted) break;
      await inbox.propose(item.id, {...base, processedAt: now().toISOString(), error: safeError(error)});
      counts.failed++;
    }
  }
  return counts;
}

// How many uploads wait or wait for review, for the admin page. Counts only.
export async function inboxCounts({token, fetcher}) {
  const journal = new JournalDrive(token, null, fetcher, {appData: false});
  const [folderId] = await journal.ensureFolders();
  const inbox = new InboxDrive(token, fetcher);
  if (!await inbox.open(folderId, {create: false})) return {waiting: 0, proposed: 0, failed: 0};
  const counts = {waiting: 0, proposed: 0, failed: 0};
  for (const item of await inbox.items()) counts[item.state] = (counts[item.state] ?? 0) + 1;
  return counts;
}
