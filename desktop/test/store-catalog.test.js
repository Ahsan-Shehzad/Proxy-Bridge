const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { SettingsStore, validateSettings } = require('../store');
const { Catalog, validateLocations, validateEndpoint, providerUrl } = require('../catalog');

async function directory(context) {
  const root = path.resolve(os.tmpdir());
  const folder = await fs.mkdtemp(path.join(root, 'proxy-bridge-test-'));
  context.after(async () => {
    if (!path.resolve(folder).startsWith(root + path.sep)) throw new Error('Unsafe test cleanup path.');
    await fs.rm(folder, { recursive: true, force: true });
  });
  return folder;
}

function encryption() {
  const key = crypto.randomBytes(32);
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => {
      const nonce = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), body]);
    },
    decryptStringAsync: async encrypted => {
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12));
      cipher.setAuthTag(encrypted.subarray(12, 28));
      return { result: Buffer.concat([cipher.update(encrypted.subarray(28)), cipher.final()]).toString('utf8'), shouldReEncrypt: false };
    }
  };
}

const locations = [{ alias: 'us3', country: 'us', continent: 'North America', location: 'US West', pacfile: 'https://cachezone.net/us3.json' }];
const endpoint = { config: { mode: 'fixed_servers', rules: { singleProxy: { host: 'us3.cachezone.net', port: 443, scheme: 'https' } } } };

test('credential persistence is encrypted and public settings never return the password', async context => {
  const folder = await directory(context);
  const codec = encryption();
  const store = new SettingsStore(folder, codec);
  await store.load();
  await store.save({ username: 'test-user', password: 'private-test-password', manual: true, manualHost: 'proxy.example' });
  assert.equal((await store.credentials()).password, 'private-test-password');
  const disk = await fs.readFile(store.filename, 'utf8');
  assert.equal(disk.includes('private-test-password'), false);
  assert.equal(Object.hasOwn(store.publicSettings(), 'password'), false);
  const reopened = new SettingsStore(folder, codec);
  await reopened.load();
  assert.equal((await reopened.credentials()).password, 'private-test-password');
  await reopened.save({ localPort: 2080, password: '' });
  assert.equal((await reopened.credentials()).password, 'private-test-password');
  await reopened.save({ forgetPassword: true });
  assert.equal(reopened.publicSettings().hasPassword, false);
});

test('unavailable encryption and decryption failures are actionable and preserve storage', async context => {
  const store = new SettingsStore(await directory(context), encryption());
  await store.save({ username: 'test', password: 'saved' });
  const previous = await fs.readFile(store.filename, 'utf8');
  store.encryption.isAsyncEncryptionAvailable = async () => false;
  await assert.rejects(store.save({ password: 'replacement' }), /not saved/);
  assert.equal(await fs.readFile(store.filename, 'utf8'), previous);
  store.encryption.isAsyncEncryptionAvailable = async () => true;
  store.encryption.decryptStringAsync = async () => { throw new Error('wrong account'); };
  await assert.rejects(store.credentials(), /Enter it again/);
});

test('settings validate ports, booleans, and raw hostnames', () => {
  assert.throws(() => validateSettings({ localPort: 80 }), /Local port/);
  assert.throws(() => validateSettings({ autoConnect: 'yes' }), /Invalid/);
  assert.throws(() => validateSettings({ manualHost: 'https://user:pass@host/path' }), /hostname/);
});

test('catalogue uses China fallback, caches for 24 hours, and resolves a validated endpoint', async context => {
  const calls = [];
  const catalog = new Catalog(await directory(context), async address => {
    calls.push(address);
    if (address === 'https://cachezone.net/locations-zones.json') throw new Error('unreachable');
    return address.includes('locations-zones') ? locations : endpoint;
  });
  await catalog.load();
  await catalog.refresh();
  assert.equal(calls.length, 2);
  assert.equal(catalog.view().locations[0].alias, 'us3');
  assert.equal(Object.hasOwn(catalog.view().locations[0], 'pacfile'), false);
  await catalog.refresh();
  assert.equal(calls.length, 2);
  assert.equal((await catalog.resolve({ manual: false, location: 'us3' })).host, 'us3.cachezone.net');
  const offline = new Catalog(path.dirname(catalog.filename), async () => { throw new Error('offline'); });
  await offline.load();
  await offline.refresh(true);
  assert.match(offline.view().warning, /saved catalogue/);
  assert.equal((await offline.resolve({ location: 'us3' })).port, 443);
});

test('provider data cannot execute PAC or redirect credentials to another domain', () => {
  assert.throws(() => providerUrl('http://cachezone.net/us3.json'), /Untrusted/);
  assert.throws(() => providerUrl('https://cachezone.net.evil.example/us3.json'), /Untrusted/);
  assert.throws(() => validateLocations([{ ...locations[0], pacfile: 'https://evil.example/config.json' }]), /Untrusted/);
  assert.throws(() => validateLocations([...locations, ...locations]), /duplicate/);
  assert.throws(() => validateEndpoint({ config: { mode: 'pac_script', data: 'execute()' } }), /valid fixed/);
  assert.throws(() => validateEndpoint({ config: { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'https', host: 'evil.example', port: 443 } } } }), /outside/);
});

test('manual HTTPS endpoints work without a catalogue and reject local recursion', async context => {
  const catalog = new Catalog(await directory(context));
  assert.deepEqual(await catalog.resolve({ manual: true, manualHost: 'private.example', manualPort: 8443 }),
    { host: 'private.example', port: 8443, scheme: 'https' });
  await assert.rejects(catalog.resolve({ manual: true, manualHost: '127.0.0.1', manualPort: 1080 }), /remote/);
});

test('malformed provider configuration falls back to a validated cached endpoint', async context => {
  const catalog = new Catalog(await directory(context), async address => address.includes('locations-zones') ? locations : endpoint);
  await catalog.refresh();
  await catalog.resolve({ location: 'us3' });
  catalog.fetcher = async () => ({ config: { mode: 'pac_script' } });
  assert.equal((await catalog.resolve({ location: 'us3' })).host, 'us3.cachezone.net');
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(catalog.resolve({ location: 'us3' }, abort.signal), /cancelled/);
});

test('catalogue fallback works from either provider domain and rejects an unrelated cached URL', async context => {
  const folder = await directory(context);
  const calls = [];
  const catalog = new Catalog(folder, async address => {
    calls.push(address);
    if (address.includes('locations-zones')) return [{ ...locations[0], pacfile: 'https://cn.cachezone.net/us3.json' }];
    if (address.startsWith('https://cn.')) throw new Error('offline');
    return endpoint;
  });
  await catalog.refresh();
  assert.equal((await catalog.resolve({ location: 'us3' }, undefined, true)).cached, false);
  assert.ok(calls.includes('https://cachezone.net/us3.json'));
  catalog.locations[0].pacfile = 'https://cachezone.net/changed.json';
  catalog.fetcher = async () => { throw new Error('offline'); };
  await assert.rejects(catalog.resolve({ location: 'us3' }), /Cannot load/);
});
