const iterations = 600_000;
const clientPattern = /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

function encode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

const decode = string => Uint8Array.from(atob(string), char => char.charCodeAt(0));

async function derive(secret, salt) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name: 'PBKDF2', hash: 'SHA-256', salt, iterations},
    material, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
}

function envelope(value) {
  if (value?.version !== 1 || value.iterations !== iterations || typeof value.ciphertext !== 'string' ||
      typeof value.salt !== 'string' || typeof value.iv !== 'string' || value.ciphertext.length > 11_000_000) {
    throw new Error('Invalid encrypted data.');
  }
  const salt = decode(value.salt);
  const iv = decode(value.iv);
  if (salt.length !== 16 || iv.length !== 12) throw new Error('Invalid encrypted data.');
  return {salt, iv, bytes: decode(value.ciphertext)};
}

export async function unlockClientId(config, pin) {
  try {
    if (!/^\d{4,12}$/.test(pin)) throw new Error();
    const {salt, iv, bytes} = envelope(config);
    const key = await derive(pin, salt);
    const value = decoder.decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv}, key, bytes));
    if (!clientPattern.test(value)) throw new Error();
    return value;
  } catch {
    throw new Error('The PIN could not unlock the Market View configuration.');
  }
}

const journalContext = encoder.encode('health.journal.drive.v1');

export class JournalCrypto {
  constructor(passphrase) {
    if (typeof passphrase !== 'string' || passphrase.length < 12 || passphrase.length > 1024) {
      throw new Error('Invalid journal encryption secret.');
    }
    this.passphrase = passphrase;
    this.keys = new Map();
    this.writeSalt = null;
  }

  key(salt) {
    const id = encode(salt);
    if (!this.keys.has(id)) this.keys.set(id, derive(this.passphrase, salt));
    return this.keys.get(id);
  }

  async encrypt(value) {
    const salt = this.writeSalt ??= crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: journalContext},
      await this.key(salt), encoder.encode(JSON.stringify(value)));
    return {version: 1, iterations, salt: encode(salt), iv: encode(iv), ciphertext: encode(new Uint8Array(bytes))};
  }

  async decrypt(value) {
    try {
      const {salt, iv, bytes} = envelope(value);
      const decoded = await crypto.subtle.decrypt({name: 'AES-GCM', iv, additionalData: journalContext}, await this.key(salt), bytes);
      const document = JSON.parse(decoder.decode(decoded));
      this.writeSalt ??= salt;
      return document;
    } catch {
      throw new Error('Could not decrypt the Drive journal for this account and PIN.');
    }
  }
}
