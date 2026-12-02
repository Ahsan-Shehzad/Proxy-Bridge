const fs = require('node:fs/promises');
const path = require('node:path');
const { defaultExclusions, normalizeExclusions } = require('./exclusions');

const DEFAULTS = { username: '', localPort: 1080, autoConfigure: true, location: '',
  manual: false, manualHost: '', manualPort: 443, launchAtLogin: false, autoConnect: false,
  winhttpAutoConfigure: false, winhttpSyncExclusions: true, winhttpRestoreOnDisconnect: true, winhttpCustomBypass: '',
  exclusions: defaultExclusions() };

function normalizeWinhttpBypass(value) {
  if (typeof value !== 'string' || value.length > 1000) {
    throw new Error('WinHTTP custom bypass list must be under 1000 characters.');
  }
  const items = value.split(';').map(item => item.trim()).filter(Boolean);
  for (const item of items) {
    if (/[\x00-\x1f\x7f"=`\s]/.test(item)) {
      throw new Error('WinHTTP custom bypass entries cannot contain spaces, quotes, or control characters.');
    }
  }
  return [...new Set(items)].join(';');
}

function validateSettings(input, previous = DEFAULTS) {
  if (!input || typeof input !== 'object') throw new Error('Invalid settings.');
  const next = { ...previous };
  for (const key of Object.keys(DEFAULTS)) if (Object.hasOwn(input, key)) next[key] = input[key];
  next.exclusions = normalizeExclusions(next.exclusions);
  for (const key of ['autoConfigure', 'manual', 'launchAtLogin', 'autoConnect', 'winhttpAutoConfigure', 'winhttpSyncExclusions', 'winhttpRestoreOnDisconnect']) {
    if (typeof next[key] !== 'boolean') throw new Error(`Invalid ${key} setting.`);
  }
  next.winhttpCustomBypass = normalizeWinhttpBypass(next.winhttpCustomBypass);
  for (const key of ['username', 'location', 'manualHost']) {
    if (typeof next[key] !== 'string' || next[key].length > 255) throw new Error(`Invalid ${key}.`);
    next[key] = next[key].trim();
  }
  if (!Number.isInteger(next.localPort) || next.localPort < 1025 || next.localPort > 65535) {
    throw new Error('Local port must be between 1025 and 65535.');
  }
  if (!Number.isInteger(next.manualPort) || next.manualPort < 1 || next.manualPort > 65535) {
    throw new Error('Upstream port must be between 1 and 65535.');
  }
  if (next.manualHost && !/^(?=.{1,253}$)[a-z\d](?:[a-z\d.-]*[a-z\d])?$/i.test(next.manualHost)) {
    throw new Error('Enter a hostname or IPv4 address, without https://, a path, or credentials.');
  }
  return next;
}

async function atomicJson(filename, value) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  await fs.rename(temporary, filename);
}

class SettingsStore {
  constructor(directory, encryption) {
    this.filename = path.join(directory, 'settings.json');
    this.encryption = encryption;
    this.settings = { ...DEFAULTS };
    this.encryptedPassword = null;
  }

  async load() {
    try {
      const data = JSON.parse(await fs.readFile(this.filename, 'utf8'));
      if (data.version !== 1) throw new Error('Unsupported settings version.');
      this.settings = validateSettings(data.settings);
      if (data.encryptedPassword !== null && typeof data.encryptedPassword !== 'string') throw new Error('Invalid credential storage.');
      this.encryptedPassword = data.encryptedPassword;
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Cannot read saved settings: ${error.message}`);
    }
    return this.publicSettings();
  }

  publicSettings() {
    return { ...this.settings, hasPassword: !!this.encryptedPassword };
  }

  async save(input) {
    const settings = validateSettings(input, this.settings);
    let encryptedPassword = this.encryptedPassword;
    if (Object.hasOwn(input, 'password')) {
      if (typeof input.password !== 'string' || input.password.length > 4096) throw new Error('Invalid password.');
      if (input.password) {
        if (!await this.encryption.isAsyncEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable. Your password was not saved.');
        encryptedPassword = (await this.encryption.encryptStringAsync(input.password)).toString('base64');
      }
    }
    if (input.forgetPassword === true) encryptedPassword = null;
    await atomicJson(this.filename, { version: 1, settings, encryptedPassword });
    this.settings = settings;
    this.encryptedPassword = encryptedPassword;
    return this.publicSettings();
  }

  async credentials() {
    if (!this.settings.username || !this.encryptedPassword) throw new Error('Save your VPN service username and password first.');
    if (!await this.encryption.isAsyncEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable.');
    try {
      const decrypted = await this.encryption.decryptStringAsync(Buffer.from(this.encryptedPassword, 'base64'));
      if (!decrypted.result) throw new Error('The stored password is empty.');
      if (decrypted.shouldReEncrypt) {
        await this.save({ password: decrypted.result });
      }
      return { username: this.settings.username, password: decrypted.result };
    } catch {
      throw new Error('Windows could not decrypt the saved password. Enter it again in Settings.');
    }
  }
}

module.exports = { SettingsStore, DEFAULTS, validateSettings, atomicJson };
