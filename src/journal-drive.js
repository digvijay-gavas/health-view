import {journal, readJournal} from './journal.js';

const files = 'https://www.googleapis.com/drive/v3/files';
const uploads = 'https://www.googleapis.com/upload/drive/v3/files';
const prefix = 'health-view-journal-v1-';
export const scope = 'https://www.googleapis.com/auth/drive.appdata';

export class JournalDrive {
  constructor(token, vault, fetcher = fetch) {
    this.token = token;
    this.vault = vault;
    this.fetcher = fetcher;
    this.cache = new Map();
  }

  async request(base, query, options = {}) {
    const url = new URL(base);
    url.search = new URLSearchParams(query);
    const response = await this.fetcher(url, {
      ...options,
      headers: {...options.headers, Authorization: 'Bearer ' + this.token},
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    if (response.status === 409 && options.method === 'POST') return null;
    if (!response.ok) {
      if (response.status === 401) throw new Error('Google access expired. Reconnect to continue syncing.');
      if (response.status === 403) throw new Error('Google denied journal access. Check consent and Drive API setup.');
      throw new Error('Google Drive could not complete the journal sync.');
    }
    return response.json();
  }

  async load() {
    const operations = new Map();
    let pageToken;
    do {
      const page = await this.request(files, {spaces: 'appDataFolder', pageSize: 1000,
        q: "name contains '" + prefix + "' and trashed = false",
        fields: 'nextPageToken,incompleteSearch,files(id,name,size)', ...(pageToken ? {pageToken} : {})});
      if (page.incompleteSearch) throw new Error('Google Drive returned an incomplete journal listing.');
      for (const entry of page.files ?? []) {
        if (!entry.name.startsWith(prefix)) continue;
        if (Number(entry.size) > 11_000_000) throw new Error('A Drive journal batch exceeds the size limit.');
        if (!this.cache.has(entry.id)) {
          const encrypted = await this.request(files + '/' + encodeURIComponent(entry.id), {alt: 'media'});
          this.cache.set(entry.id, readJournal(await this.vault.decrypt(encrypted)));
        }
        for (const op of this.cache.get(entry.id)) {
          const existing = operations.get(op.id);
          if (existing && existing.factId !== op.factId) throw new Error('Drive contains conflicting journal changes.');
          if (!existing || op.changedAt < existing.changedAt) operations.set(op.id, op);
        }
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    return operations;
  }

  async put(batch) {
    const encrypted = await this.vault.encrypt(journal(batch));
    const {ids: [id]} = await this.request(files + '/generateIds', {space: 'appDataFolder', count: 1});
    const boundary = 'health-' + crypto.randomUUID();
    const metadata = {id, name: prefix + id + '.json', parents: ['appDataFolder'], mimeType: 'application/json'};
    const body = [
      '--' + boundary, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(metadata),
      '--' + boundary, 'Content-Type: application/json', '', JSON.stringify(encrypted), '--' + boundary + '--', '',
    ].join('\r\n');
    const options = {method: 'POST', headers: {'Content-Type': 'multipart/related; boundary=' + boundary}, body};
    const response = await this.request(uploads, {uploadType: 'multipart', fields: 'id'}, options)
      .catch(error => error instanceof TypeError
        ? this.request(uploads, {uploadType: 'multipart', fields: 'id'}, options)
        : Promise.reject(error));
    if (response && response.id !== id) throw new Error('Unexpected Google Drive upload response.');
    this.cache.set(id, batch);
  }

  async sync(local) {
    const remote = await this.load();
    let batch = [];
    let size = 0;
    for (const op of local.values()) {
      if (remote.has(op.id)) continue;
      const bytes = new TextEncoder().encode(JSON.stringify(op)).byteLength;
      if (batch.length && size + bytes > 3_000_000) {
        await this.put(batch);
        batch = [];
        size = 0;
      }
      batch.push(op);
      size += bytes;
    }
    if (batch.length) await this.put(batch);
    return remote;
  }
}
