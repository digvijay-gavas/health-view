import {journal, readJournal} from './journal.js';
import {JournalCrypto} from './vault.js';

const files = 'https://www.googleapis.com/drive/v3/files';
const uploads = 'https://www.googleapis.com/upload/drive/v3/files';
const prefix = 'health-view-journal-v1-';
const keyName = 'health-view-journal-key-v1.json';
const folderName = 'health-data';
const folderMime = 'application/vnd.google-apps.folder';
const driveId = /^[A-Za-z0-9_-]+$/;
// The website and the PC tools (View Back) are separate Google apps (ARC-0002), so both use full
// Drive access, the key record lives in health-data, and the tags that find the folder, keys and
// batches are public file `properties`: `appProperties` are private to the Google app that set them.
// A key is useless without the PIN. The website also reads what it made before this change (keys in
// its hidden app-data folder, tags in appProperties) and moves them over on its next sign-in.
export const scope = 'https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/drive.appdata';
const keyFormat = /^[A-Za-z0-9+/]{43}=$/;

export class JournalDrive {
  // appData: false on the PC, whose Google app cannot see the website's hidden app-data folder or
  // its appProperties.
  constructor(token, pin, fetcher = globalThis.fetch.bind(globalThis), {appData = true} = {}) {
    this.token = token;
    this.pin = pin;
    this.fetcher = fetcher;
    this.appData = appData;
    this.cache = new Map();
    this.vaults = new Map();
    this.folderId = null;
    this.folders = [];
    this.writeKeyId = null;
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

  async ensureFolders() {
    const found = await this.list('drive', `name = '${folderName}' and mimeType = '${folderMime}' and 'root' in parents and trashed = false`);
    const folders = [];
    for (const folder of found) if (await this.tag(folder, 'healthViewJournal') === '1') folders.push(folder);
    if (!folders.length && !this.folderId) {
      // Only the website starts a journal; the PC tools never make a second, empty one.
      if (!this.appData) throw new Error('Health View has no journal in Google Drive yet. Sign in to Health View on the website once, then try again.');
      const id = await this.generateId('drive');
      await this.post(files, {fields: 'id'}, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({id, name: folderName, mimeType: folderMime, ...this.tags({healthViewJournal: '1'})}),
      }, id);
      this.folderId = id;
    } else if (folders.length) {
      this.folderId = folders[0].id;
    }
    return this.folders = [...new Set([this.folderId, ...folders.map(folder => folder.id)])];
  }

  async putJSON(id, name, parent, value, tags) {
    const boundary = 'health-' + crypto.randomUUID();
    const metadata = {id, name, parents: [parent], mimeType: 'application/json', ...(tags ? this.tags(tags) : {})};
    const body = [
      '--' + boundary, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(metadata),
      '--' + boundary, 'Content-Type: application/json', '', JSON.stringify(value), '--' + boundary + '--', '',
    ].join('\r\n');
    await this.post(uploads, {uploadType: 'multipart', fields: 'id'},
      {method: 'POST', headers: {'Content-Type': 'multipart/related; boundary=' + boundary}, body}, id);
  }

  // Key records in health-data name the key they hold (`healthViewKeyFor`): the id that journal
  // batches reference, which for keys made before ARC-0002 is their old app-data file id.
  async folderKeys(query = '') {
    const found = await this.list('drive', `name = '${keyName}' and trashed = false${query}`), keys = [];
    for (const file of found) {
      if (Number(file.size ?? 0) > 1000 || !this.folders.includes(file.parents?.[0] ?? this.folderId)) continue;
      const keyId = await this.tag(file, 'healthViewKeyFor');
      if (driveId.test(keyId ?? '')) keys.push({id: file.id, keyId});
    }
    return keys;
  }

  async readSecret(fileId) {
    const key = await this.request(files + '/' + encodeURIComponent(fileId), {alt: 'media'});
    if (key.version !== 1 || !keyFormat.test(key.secret)) throw new Error('The journal encryption key is invalid.');
    return key.secret;
  }

  async putKey(keyId, secret) {
    const id = await this.generateId('drive');
    await this.putJSON(id, keyName, this.folderId, {version: 1, secret}, {healthViewKeyFor: keyId});
  }

  async ensureWriteKey() {
    if (this.writeKeyId) return this.writeKeyId;
    if (!this.folders.length) await this.ensureFolders();
    const [existing] = await this.folderKeys(` and '${this.folderId}' in parents`);
    if (existing) return this.writeKeyId = existing.keyId;
    const [old] = this.appData ? await this.list('appDataFolder', `name = '${keyName}'`) : [];
    if (old) {
      await this.vault(old.id);
      return this.writeKeyId = old.id;
    }
    const id = await this.generateId('drive');
    const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    await this.putJSON(id, keyName, this.folderId, {version: 1, secret}, {healthViewKeyFor: id});
    this.vaults.set(id, new JournalCrypto(this.pin + ':' + secret));
    return this.writeKeyId = id;
  }

  async vault(keyId) {
    if (!driveId.test(keyId ?? '')) throw new Error('The journal has an invalid encryption key reference.');
    if (this.vaults.has(keyId)) return this.vaults.get(keyId);
    if (!this.folders.length) await this.ensureFolders();
    const record = (await this.folderKeys()).find(key => key.keyId === keyId);
    let secret;
    if (record) {
      secret = await this.readSecret(record.id);
    } else if (this.appData) {
      // A key made before ARC-0002: only app-data records created as Health View keys qualify.
      const metadata = await this.request(files + '/' + keyId, {fields: 'name,parents,spaces,size'});
      if (metadata.name !== keyName || !metadata.spaces?.includes('appDataFolder') || Number(metadata.size) > 1000) {
        throw new Error('The journal encryption key is unavailable.');
      }
      secret = await this.readSecret(keyId);
      await this.putKey(keyId, secret);
    } else {
      throw new Error('The journal key is not in health-data yet. Sign in to Health View on the website once, then try again.');
    }
    this.vaults.set(keyId, new JournalCrypto(this.pin + ':' + secret));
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
          const vault = await this.vault(await this.tag(entry, 'healthViewKey'));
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
