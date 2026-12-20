import {journal, readJournal} from './journal.js';
import {JournalCrypto} from './vault.js';

const files = 'https://www.googleapis.com/drive/v3/files';
const uploads = 'https://www.googleapis.com/upload/drive/v3/files';
const prefix = 'health-view-journal-v2-';
const legacyPrefix = 'health-view-journal-v1-';
const keyName = 'health-view-journal-key-v1.json';
const folderName = 'health-data';
const folderMime = 'application/vnd.google-apps.folder';
const driveId = /^[A-Za-z0-9_-]+$/;
// The journal is plain JSON in the health-data folder, like Market View's market-data (ARC-0003):
// protected by Google access to the owner's Drive, readable by the website and by the PC tools
// (View Back), which are separate Google apps. Full Drive access lets each see the other's files.
// Journals written before ARC-0003 were encrypted with the PIN and a key in the website's hidden
// app-data folder; only the website can open those, so on its next sign-in it rewrites them as
// plain batches and moves the encrypted ones to Drive trash. drive.appdata is asked only for that.
export const scope = 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.appdata';
const keyFormat = /^[A-Za-z0-9+/]{43}=$/;

export class JournalDrive {
  // pin: only to rewrite encrypted (pre-ARC-0003) batches, on the website. appData: false on the PC,
  // whose Google app cannot see the website's app-data folder or private tags.
  constructor(token, pin = null, fetcher = globalThis.fetch.bind(globalThis), {appData = true} = {}) {
    this.token = token;
    this.pin = pin;
    this.fetcher = fetcher;
    this.appData = appData;
    this.cache = new Map();
    this.vaults = new Map();
    this.folderId = null;
    this.folders = [];
  }

  clear() {
    this.token = null;
    this.pin = null;
    this.cache.clear();
    this.vaults.clear();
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
        fields: 'nextPageToken,incompleteSearch,files(id,name,size,createdTime,parents,properties,appProperties)',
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

  // A tag on a Drive file: its public property, or on the website its older private appProperty,
  // which is copied to a public property so the PC tools can see it too.
  async tag(file, key) {
    const value = file.properties?.[key];
    if (value !== undefined || !this.appData) return value;
    const old = file.appProperties?.[key];
    if (old !== undefined) {
      await this.request(files + '/' + encodeURIComponent(file.id), {fields: 'id'}, {
        method: 'PATCH', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({properties: {[key]: old}}),
      });
      file.properties = {...file.properties, [key]: old};
    }
    return old;
  }

  tags(values) {
    return {properties: values, ...(this.appData ? {appProperties: values} : {})};
  }

  // Every health-data folder in My Drive is read; new batches go to the oldest. Only the website
  // starts a journal, so the PC tools never make a second, empty folder.
  async ensureFolders() {
    const folders = await this.list('drive', `name = '${folderName}' and mimeType = '${folderMime}' and 'root' in parents and trashed = false`);
    if (!folders.length && !this.folderId) {
      if (!this.appData) throw new Error('Health View has no journal in Google Drive yet. Sign in to Health View on the website once, then try again.');
      const id = await this.generateId('drive');
      await this.post(files, {fields: 'id'}, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({id, name: folderName, mimeType: folderMime}),
      }, id);
      this.folderId = id;
    } else if (folders.length) {
      this.folderId = folders[0].id;
    }
    return this.folders = [...new Set([this.folderId, ...folders.map(folder => folder.id)])];
  }

  async putJSON(id, name, parent, value) {
    const boundary = 'health-' + crypto.randomUUID();
    const metadata = {id, name, parents: [parent], mimeType: 'application/json'};
    const body = [
      '--' + boundary, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(metadata),
      '--' + boundary, 'Content-Type: application/json', '', JSON.stringify(value), '--' + boundary + '--', '',
    ].join('\r\n');
    await this.post(uploads, {uploadType: 'multipart', fields: 'id'},
      {method: 'POST', headers: {'Content-Type': 'multipart/related; boundary=' + boundary}, body}, id);
  }

  // The key of an encrypted batch: a record in health-data (written for a few hours on 2026-12-20)
  // or, as almost always, the website's app-data file. Website only.
  async legacyVault(keyId) {
    if (!driveId.test(keyId ?? '')) throw new Error('The journal has an invalid encryption key reference.');
    if (this.vaults.has(keyId)) return this.vaults.get(keyId);
    const records = (await this.list('drive', `name = '${keyName}' and trashed = false`)).filter(file => Number(file.size ?? 0) <= 1000
      && this.folders.includes(file.parents?.[0]) && (file.properties?.healthViewKeyFor ?? file.appProperties?.healthViewKeyFor) === keyId);
    let fileId = records[0]?.id;
    if (!fileId) {
      const metadata = await this.request(files + '/' + keyId, {fields: 'name,spaces,size'});
      if (metadata.name !== keyName || !metadata.spaces?.includes('appDataFolder') || Number(metadata.size) > 1000) {
        throw new Error('The journal encryption key is unavailable.');
      }
      fileId = keyId;
    }
    const key = await this.request(files + '/' + encodeURIComponent(fileId), {alt: 'media'});
    if (key.version !== 1 || !keyFormat.test(key.secret)) throw new Error('The journal encryption key is invalid.');
    this.vaults.set(keyId, new JournalCrypto(this.pin + ':' + key.secret));
    return this.vaults.get(keyId);
  }

  // An encrypted batch becomes a plain one with the same changes; the encrypted file goes to trash
  // only after the plain one is written.
  async rewriteLegacy(entry, folderId) {
    if (!this.appData || !this.pin) {
      throw new Error('Part of the journal is still encrypted. Sign in to Health View on the website once, then try again.');
    }
    const encrypted = await this.request(files + '/' + encodeURIComponent(entry.id), {alt: 'media'});
    const keyId = entry.properties?.healthViewKey ?? entry.appProperties?.healthViewKey;
    const operations = readJournal(await (await this.legacyVault(keyId)).decrypt(encrypted));
    const id = await this.generateId('drive');
    await this.putJSON(id, prefix + id + '.json', folderId, journal(operations));
    await this.request(files + '/' + encodeURIComponent(entry.id), {fields: 'id'}, {
      method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({trashed: true}),
    });
    this.cache.set(id, operations);
    return operations;
  }

  async load() {
    const operations = new Map();
    const folders = await this.ensureFolders();
    for (const folderId of folders) {
      if (!driveId.test(folderId ?? '')) throw new Error('The Google Drive journal folder is invalid.');
      const entries = await this.list('drive', `'${folderId}' in parents and name contains 'health-view-journal-v' and trashed = false`);
      for (const entry of entries) {
        const plain = entry.name.startsWith(prefix);
        if (!plain && !entry.name.startsWith(legacyPrefix)) continue;
        if (Number(entry.size) > 11_000_000) throw new Error('A Drive journal batch exceeds the size limit.');
        let batch = this.cache.get(entry.id);
        if (!batch && plain) {
          batch = readJournal(await this.request(files + '/' + encodeURIComponent(entry.id), {alt: 'media'}));
          this.cache.set(entry.id, batch);
        }
        if (!batch) batch = await this.rewriteLegacy(entry, folderId);
        for (const op of batch) {
          const existing = operations.get(op.id);
          if (existing && existing.factId !== op.factId) throw new Error('Drive contains conflicting journal changes.');
          if (!existing || op.changedAt < existing.changedAt) operations.set(op.id, op);
        }
      }
    }
    return operations;
  }

  async put(batch) {
    if (!this.folders.length) await this.ensureFolders();
    const id = await this.generateId('drive');
    await this.putJSON(id, prefix + id + '.json', this.folderId, journal(batch));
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
