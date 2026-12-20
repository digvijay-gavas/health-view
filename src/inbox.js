// The health inbox (VB-001..003, EP-4): a photo, PDF or note added on the website waits in Google
// Drive until the PC reads it; its facts go on the timeline at once (trusted or unverified) and the
// owner verifies or fixes them from the fact itself.
//
//   health-data/inbox/<upload>/          one folder per upload; its Drive id is the upload id
//     note.json                          {version, uploadedAt, note, date, file: {name, mediaType, size}}
//     <original file>                    kept as uploaded, so every fact can be traced to it
//     proposal.json                      what the PC read: {version, processedAt, model, pc, kind, skill, facts, corrections, skillChange} or {..., error}
//   health-data/inbox/done/<upload>/     read uploads, kept with all of the above
//
// The folder's public property healthViewInbox is its state: waiting, failed or done.
// The website and the PC are separate Google apps, so only public properties are used.
const files = 'https://www.googleapis.com/drive/v3/files';
const uploads = 'https://www.googleapis.com/upload/drive/v3/files';
const folderMime = 'application/vnd.google-apps.folder';
const driveId = /^[A-Za-z0-9_-]{1,128}$/;
export const states = ['waiting', 'failed', 'done'];
export const maxUpload = 8_000_000;
export const mediaTypes = {pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp'};
export const isUploadId = value => typeof value === 'string' && driveId.test(value);
export const folderLink = id => 'https://drive.google.com/drive/folders/' + encodeURIComponent(id);

export function validNote(note) {
  const date = note?.date ?? null;
  if (!note || note.version !== 1 || typeof note.uploadedAt !== 'string' || !Number.isFinite(Date.parse(note.uploadedAt)) ||
      typeof note.note !== 'string' || note.note.length > 12_000 ||
      (date !== null && !/^\d{4}-\d\d-\d\d$/.test(date)) ||
      (note.file !== null && (typeof note.file?.name !== 'string' || note.file.name.length > 300 ||
        !Object.values(mediaTypes).includes(note.file.mediaType) || !(note.file.size > 0 && note.file.size <= maxUpload)))) {
    throw new Error('An inbox note is invalid.');
  }
  return {version: 1, uploadedAt: note.uploadedAt, note: note.note, date, file: note.file && {...note.file}};
}

export function mediaTypeOf(name) {
  return mediaTypes[String(name).split('.').pop().toLowerCase()] ?? null;
}

export class InboxDrive {
  constructor(token, fetcher = globalThis.fetch.bind(globalThis)) {
    this.token = token;
    this.fetcher = fetcher;
    this.inboxId = null;
    this.doneId = null;
  }

  async request(base, query, options = {}, as = 'json') {
    const url = new URL(base);
    url.search = new URLSearchParams(query);
    const response = await this.fetcher(url, {
      ...options,
      headers: {...options.headers, Authorization: 'Bearer ' + this.token},
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    if (response.status === 409 && options.method === 'POST') return null;
    if (!response.ok) {
      if (response.status === 401) throw new Error('Google access expired. Reconnect to continue.');
      if (response.status === 403) throw new Error('Google denied access to the inbox. Check consent and Drive API setup.');
      throw new Error('Google Drive could not complete the inbox request.');
    }
    return as === 'bytes' ? new Uint8Array(await response.arrayBuffer()) : response.json();
  }

  async list(query) {
    const results = [];
    let pageToken;
    do {
      const page = await this.request(files, {spaces: 'drive', pageSize: 1000, q: query,
        fields: 'nextPageToken,incompleteSearch,files(id,name,size,mimeType,createdTime,parents,properties)',
        ...(pageToken ? {pageToken} : {})});
      if (page.incompleteSearch) throw new Error('Google Drive returned an incomplete inbox listing.');
      results.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return results.sort((a, b) => (a.createdTime ?? '').localeCompare(b.createdTime ?? '') || a.id.localeCompare(b.id));
  }

  async newId() {
    const {ids: [id]} = await this.request(files + '/generateIds', {space: 'drive', count: 1});
    if (!isUploadId(id)) throw new Error('Google Drive could not allocate a file ID.');
    return id;
  }

  // A create with a pre-allocated id: a retried request answers 409 and is treated as done.
  async create(metadata) {
    const id = metadata.id ?? await this.newId();
    const response = await this.request(files, {fields: 'id'}, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({...metadata, id}),
    });
    if (response && response.id !== id) throw new Error('Unexpected Google Drive response.');
    return id;
  }

  async folder(name, parent, create) {
    const found = await this.list(`name = '${name}' and mimeType = '${folderMime}' and '${parent}' in parents and trashed = false`);
    if (found.length || !create) return found[0]?.id ?? null;
    return this.create({name, mimeType: folderMime, parents: [parent]});
  }

  // The inbox and its done folder inside health-data. create: false on the PC, which never starts one.
  async open(healthFolderId, {create = true} = {}) {
    if (!isUploadId(healthFolderId)) throw new Error('The Google Drive journal folder is invalid.');
    this.inboxId = await this.folder('inbox', healthFolderId, create);
    this.doneId = this.inboxId && await this.folder('done', this.inboxId, create);
    return Boolean(this.inboxId);
  }

  async upload(name, parent, mediaType, bytes) {
    const id = await this.newId();
    const boundary = 'health-' + crypto.randomUUID();
    const head = ['--' + boundary, 'Content-Type: application/json; charset=UTF-8', '',
      JSON.stringify({id, name, parents: [parent], mimeType: mediaType}), '--' + boundary, 'Content-Type: ' + mediaType, '', ''].join('\r\n');
    const body = new Blob([head, bytes, '\r\n--' + boundary + '--\r\n']);
    const response = await this.request(uploads, {uploadType: 'multipart', fields: 'id'},
      {method: 'POST', headers: {'Content-Type': 'multipart/related; boundary=' + boundary}, body});
    if (response && response.id !== id) throw new Error('Unexpected Google Drive upload response.');
    return id;
  }

  putJSON(name, parent, value) {
    return this.upload(name, parent, 'application/json', JSON.stringify(value));
  }

  async setState(uploadId, state, extra = {}) {
    if (!states.includes(state)) throw new Error('Unknown inbox state.');
    await this.request(files + '/' + encodeURIComponent(uploadId), {fields: 'id', ...extra.move}, {
      method: 'PATCH', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({properties: {healthViewInbox: state, ...extra.properties}}),
    });
  }

  // Website: add a note and/or a file. Returns the upload id.
  async add({note = '', date = null, file = null, now = new Date()}) {
    if (!this.inboxId) throw new Error('Open the inbox first.');
    if (!note.trim() && !file) throw new Error('Add a note or choose a report or photo.');
    const mediaType = file && (file.type || mediaTypeOf(file.name));
    if (file && (!Object.values(mediaTypes).includes(mediaType) || !(file.size > 0 && file.size <= maxUpload))) {
      throw new Error('Choose a PDF, JPEG, PNG or WebP file under 8 MB.');
    }
    const meta = validNote({version: 1, uploadedAt: now.toISOString(), note: note.trim(), date: date || null,
      file: file && {name: file.name.split(/[\\/]/).at(-1).slice(0, 300), mediaType, size: file.size}});
    const title = (meta.file?.name ?? meta.note.slice(0, 40)).replace(/[\r\n'\\]/g, ' ');
    const uploadId = await this.create({name: meta.uploadedAt.slice(0, 10) + ' ' + title, mimeType: folderMime,
      parents: [this.inboxId], properties: {healthViewInbox: 'uploading'}});
    if (file) await this.upload(meta.file.name, uploadId, mediaType, file);
    await this.putJSON('note.json', uploadId, meta);
    await this.setState(uploadId, 'waiting');
    return uploadId;
  }

  // Every upload not yet reviewed, oldest first: {id, name, state}.
  async items() {
    if (!this.inboxId) return [];
    return (await this.list(`'${this.inboxId}' in parents and mimeType = '${folderMime}' and trashed = false`))
      .filter(folder => folder.id !== this.doneId && states.includes(folder.properties?.healthViewInbox))
      .map(folder => ({id: folder.id, name: folder.name, state: folder.properties.healthViewInbox}));
  }

  async json(fileId) {
    return this.request(files + '/' + encodeURIComponent(fileId), {alt: 'media'});
  }

  // An upload's note, original file (metadata only) and proposal, if any.
  async read(uploadId) {
    if (!isUploadId(uploadId)) throw new Error('The inbox item is invalid.');
    const children = await this.list(`'${uploadId}' in parents and trashed = false`);
    const noteFile = children.find(file => file.name === 'note.json');
    const proposalFile = children.find(file => file.name === 'proposal.json');
    if (!noteFile) throw new Error('This inbox item is still uploading.');
    const note = validNote(await this.json(noteFile.id));
    const original = note.file ? children.find(file => file.name === note.file.name && file.id !== noteFile.id) : null;
    return {id: uploadId, note, original: original ? {id: original.id, size: Number(original.size)} : null,
      proposal: proposalFile ? await this.json(proposalFile.id) : null};
  }

  async bytes(fileId) {
    return this.request(files + '/' + encodeURIComponent(fileId), {alt: 'media'}, {}, 'bytes');
  }

  // PC: the upload could not be read; the website shows why and can send it back.
  async fail(uploadId, record) {
    await this.putJSON('proposal.json', uploadId, record);
    await this.setState(uploadId, 'failed');
  }

  // PC: read and added — the upload moves to inbox/done with everything in it.
  async complete(uploadId, record, {added = 0} = {}) {
    if (!this.doneId) throw new Error('Open the inbox first.');
    await this.putJSON('proposal.json', uploadId, record);
    await this.setState(uploadId, 'done', {move: {addParents: this.doneId, removeParents: this.inboxId},
      properties: {healthViewAdded: String(added)}});
  }

  // Website: send a failed upload back to the PC, keeping the earlier proposal file as history.
  async retry(uploadId) {
    const {proposal} = await this.read(uploadId);
    const children = await this.list(`'${uploadId}' in parents and name = 'proposal.json' and trashed = false`);
    for (const file of children) {
      await this.request(files + '/' + encodeURIComponent(file.id), {fields: 'id'}, {
        method: 'PATCH', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({name: 'proposal-' + (proposal?.processedAt ?? 'earlier').replace(/[:.]/g, '-') + '.json'}),
      });
    }
    await this.setState(uploadId, 'waiting');
  }
}
