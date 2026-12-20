// Skill changes waiting for approval, mirrored to Drive so the website (phone) can approve them
// (EP-4, VB-008). The repo in view-back is the source of truth; this folder is only a cache:
//
//   health-data/skills/<skill>--<change>.json   {version, skill, id, title, recognise, reason, from, at, text}
//
// The file's public property healthViewSkill is its state: proposed, or the owner's answer
// (approved / rejected). The PC applies answers to the repo and then trashes the file.
import {InboxDrive, isUploadId} from './inbox.js';

const folderMime = 'application/vnd.google-apps.folder';
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const CHANGE = /^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/;
export const answers = ['approved', 'rejected'];
const fileName = change => change.skill + '--' + change.id + '.json';

export function validChange(value) {
  if (!value || value.version !== 1 || !NAME.test(value.skill ?? '') || !CHANGE.test(value.id ?? '') ||
      typeof value.text !== 'string' || value.text.length > 20_000) throw new Error('A skill change is invalid.');
  const line = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  return {version: 1, skill: value.skill, id: value.id, title: line(value.title, 120) || value.skill, recognise: line(value.recognise, 300),
    reason: line(value.reason, 300), from: line(value.from, 200), at: line(value.at, 40), text: value.text};
}

export class SkillDrive extends InboxDrive {
  async openSkills(healthFolderId, {create = false} = {}) {
    if (!isUploadId(healthFolderId)) throw new Error('The Google Drive journal folder is invalid.');
    this.skillsId = await this.folder('skills', healthFolderId, create);
    return Boolean(this.skillsId);
  }

  // Every cached change: {fileId, state, change}.
  async cached() {
    if (!this.skillsId) return [];
    const files = await this.list(`'${this.skillsId}' in parents and mimeType != '${folderMime}' and trashed = false`);
    const out = [];
    for (const file of files) {
      const state = file.properties?.healthViewSkill;
      if (!['proposed', ...answers].includes(state)) continue;
      try { out.push({fileId: file.id, state, change: validChange(await this.json(file.id))}); } catch { /* skip a damaged file */ }
    }
    return out;
  }

  // Website: the owner's answer, one tap.
  async answer(fileId, decision) {
    if (!isUploadId(fileId) || !answers.includes(decision)) throw new Error('Choose approve or reject.');
    await this.request('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId), {fields: 'id'}, {
      method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({properties: {healthViewSkill: decision}}),
    });
  }

  // PC: mirror the store's pending changes; return the owner's answers to apply.
  async mirror(pending) {
    const cached = await this.cached();
    const answered = cached.filter(c => answers.includes(c.state));
    const have = new Set(cached.map(c => c.change.skill + '/' + c.change.id));
    for (const change of pending) {
      if (have.has(change.skill + '/' + change.id)) continue;
      const id = await this.putJSON(fileName(change), this.skillsId, validChange({version: 1, ...change}));
      await this.request('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id), {fields: 'id'}, {
        method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({properties: {healthViewSkill: 'proposed'}}),
      });
    }
    // A change decided elsewhere (on the PC page) leaves the cache.
    const open = new Set(pending.map(c => c.skill + '/' + c.id));
    for (const c of cached) if (c.state === 'proposed' && !open.has(c.change.skill + '/' + c.change.id)) await this.drop(c.fileId);
    return answered;
  }

  async drop(fileId) {
    await this.request('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId), {fields: 'id'}, {
      method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({trashed: true}),
    });
  }
}
