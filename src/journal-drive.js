import {journal, readJournal} from './journal.js';
import {JournalCrypto} from './vault.js';

const files = 'https://www.googleapis.com/drive/v3/files';
const uploads = 'https://www.googleapis.com/upload/drive/v3/files';
const prefix = 'health-view-journal-v1-';
const keyName = 'health-view-journal-key-v1.json';
const folderName = 'health-data';
const folderMime = 'application/vnd.google-apps.folder';
const folderTag = "appProperties has { key='healthViewJournal' and value='1' }";
const driveId = /^[A-Za-z0-9_-]+$/;
// The website and the PC tools are separate Google apps (ARC-0002). Drive's per-app limits would
// hide each one's files from the other, so both ask for full Drive access. Only the website's app
// can open its hidden app-data folder, so the PC holds a copy of the key material instead.
export const scope = 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.appdata';
export const pcScope = 'https://www.googleapis.com/auth/drive';
const keyFormat = /^[A-Za-z0-9+/]{43}=$/;

export class JournalDrive {
  // keys: {keyId: secret} copied to the PC. When given, the hidden app-data folder is never used.
  constructor(token, pin, fetcher = globalThis.fetch.bind(globalThis), {keys = null} = {}) {
    this.token = token;
    this.pin = pin;
    this.fetcher = fetcher;
    this.keys = keys;
    this.cache = new Map();
    this.vaults = new Map();
    this.folderId = null;
    this.writeKeyId = null;
  }

  clear() {
    this.token = null;
    this.pin = null;
    this.keys = null;
    this.cache.clear();
    this.vaults.clear();
    this.secrets?.clear();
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

  async list(space, query) {
    const results = [];
    let pageToken;
    do {
      const page = await this.request(files, {spaces: space, pageSize: 1000, q: query,
        fields: 'nextPageToken,incompleteSearch,files(id,name,size,createdTime,appProperties)',
        ...(pageToken ? {pageToken} : {})});
      if (page.incompleteSearch) throw new Error('Google Drive returned an incomplete journal listing.');
      results.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return results.sort((a, b) => (a.createdTime ?? '').localeCompare(b.createdTime ?? '') || a.id.localeCompare(b.id));
  }

  async generateId(space) {
    const {ids: [id]} = await this.request(files + '/generateIds', {space, count: 1});
    if (!driveId.test(id ?? '')) throw new Error('Google Drive could not allocate a file ID.');
    return id;
  }

  async post(base, query, options, id) {
    const response = await this.request(base, query, options).catch(error => error instanceof TypeError
      ? this.request(base, query, options) : Promise.reject(error));
    if (response && response.id !== id) throw new Error('Unexpected Google Drive upload response.');
  }

  async ensureFolders() {
    const folders = await this.list('drive', `name = '${folderName}' and mimeType = '${folderMime}' and 'root' in parents and trashed = false and ${folderTag}`);
    if (!folders.length && !this.folderId) {
      const id = await this.generateId('drive');
      await this.post(files, {fields: 'id'}, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({id, name: folderName, mimeType: folderMime, appProperties: {healthViewJournal: '1'}}),
      }, id);
      this.folderId = id;
    } else if (folders.length) {
      this.folderId = folders[0].id;
    }
    return [...new Set([this.folderId, ...folders.map(folder => folder.id)])];
  }

  async putJSON(id, name, parent, value, appProperties) {
    const boundary = 'health-' + crypto.randomUUID();
    const metadata = {id, name, parents: [parent], mimeType: 'application/json', ...(appProperties ? {appProperties} : {})};
    const body = [
      '--' + boundary, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(metadata),
      '--' + boundary, 'Content-Type: application/json', '', JSON.stringify(value), '--' + boundary + '--', '',
    ].join('\r\n');
    await this.post(uploads, {uploadType: 'multipart', fields: 'id'},
      {method: 'POST', headers: {'Content-Type': 'multipart/related; boundary=' + boundary}, body}, id);
  }

  // Every key in the app-data folder, oldest first, for copying to a PC (encrypted with the PIN by the caller).
  async exportKeys() {
    const keys = {};
    for (const {id} of await this.list('appDataFolder', `name = '${keyName}'`)) {
      await this.vault(id);
      keys[id] = this.secrets.get(id);
    }
    return keys;
  }

  async ensureWriteKey() {
    if (this.writeKeyId) return this.writeKeyId;
    if (this.keys) {
      const [id] = Object.keys(this.keys);
      if (!id) throw new Error('Copy the Health View key to this PC first.');
      return this.writeKeyId = id;
    }
    const keys = await this.list('appDataFolder', `name = '${keyName}'`);
    if (keys.length) {
      this.writeKeyId = keys[0].id;
    } else {
      const id = await this.generateId('appDataFolder');
      const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
      await this.putJSON(id, keyName, 'appDataFolder', {version: 1, secret});
      (this.secrets ??= new Map()).set(id, secret);
      this.vaults.set(id, new JournalCrypto(this.pin + ':' + secret));
      this.writeKeyId = id;
    }
    return this.writeKeyId;
  }

  async vault(keyId) {
    if (!driveId.test(keyId ?? '')) throw new Error('The journal has an invalid encryption key reference.');
    if (!this.vaults.has(keyId) && this.keys) {
      const secret = this.keys[keyId];
      if (!keyFormat.test(secret ?? '')) throw new Error('This PC does not have the journal key. Copy the Health View key to this PC again.');
      this.vaults.set(keyId, new JournalCrypto(this.pin + ':' + secret));
    }
    if (!this.vaults.has(keyId)) {
      // Only app-data records created as Health View keys can supply key material.
      const metadata = await this.request(files + '/' + keyId, {fields: 'name,parents,spaces,size'});
      if (metadata.name !== keyName || !metadata.spaces?.includes('appDataFolder') || Number(metadata.size) > 1000) {
        throw new Error('The journal encryption key is unavailable.');
      }
      const key = await this.request(files + '/' + keyId, {alt: 'media'});
      if (key.version !== 1 || !keyFormat.test(key.secret)) {
        throw new Error('The journal encryption key is invalid.');
      }
      (this.secrets ??= new Map()).set(keyId, key.secret);
      this.vaults.set(keyId, new JournalCrypto(this.pin + ':' + key.secret));
    }
    return this.vaults.get(keyId);
  }

  async load() {
    const operations = new Map();
    const folders = await this.ensureFolders();
    for (const folderId of folders) {
      if (!driveId.test(folderId ?? '')) throw new Error('The Google Drive journal folder is invalid.');
      const entries = await this.list('drive', `'${folderId}' in parents and name contains '${prefix}' and trashed = false`);
      for (const entry of entries) {
        if (!entry.name.startsWith(prefix)) continue;
        if (Number(entry.size) > 11_000_000) throw new Error('A Drive journal batch exceeds the size limit.');
        if (!this.cache.has(entry.id)) {
          const encrypted = await this.request(files + '/' + encodeURIComponent(entry.id), {alt: 'media'});
          const vault = await this.vault(entry.appProperties?.healthViewKey);
          this.cache.set(entry.id, readJournal(await vault.decrypt(encrypted)));
        }
        for (const op of this.cache.get(entry.id)) {
          const existing = operations.get(op.id);
          if (existing && existing.factId !== op.factId) throw new Error('Drive contains conflicting journal changes.');
          if (!existing || op.changedAt < existing.changedAt) operations.set(op.id, op);
        }
      }
    }
    return operations;
  }

  async put(batch) {
    const keyId = await this.ensureWriteKey();
    const encrypted = await (await this.vault(keyId)).encrypt(journal(batch));
    const id = await this.generateId('drive');
    await this.putJSON(id, prefix + id + '.json', this.folderId, encrypted, {healthViewKey: keyId});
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
