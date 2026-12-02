'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { Catalog, CATALOG_URLS, providerUrl, alternateUrls, validateLocations, validateEndpoint, fetchJson, MAX_BYTES } = require('../lib/catalog');
const { buildProfile, credentialField } = require('../lib/profile');
const { readTerminalLine } = require('../lib/prompt');
const { atomicWrite } = require('../lib/files');
const { exportProfile, parseArguments } = require('../export-shadowrocket');

const india = { alias: 'in1', location: 'India - Bangalore', country: 'in', continent: 'Asia', pacfile: 'https://cachezone.net/india.json' };
const usa = { alias: 'us1', location: 'US West', country: 'us', continent: 'America', pacfile: 'https://cachezone.net/usa.json' };
const locations = [usa, india];
const endpoint = alias => ({ scheme: 'https', host: `${alias}.cachezone.net`, port: 443 });
const document = alias => ({ config: { mode: 'fixed_servers', rules: { singleProxy: endpoint(alias) } } });
const entries = () => locations.map(item => ({ ...item, ...endpoint(item.alias) }));
const credentials = () => ({ username: 'fixture-user', password: 'fixture-Pass!$%&@:=+?/()_-42' });
const cli = path.resolve(__dirname, '..', 'export-shadowrocket.js');

async function directory(t) {
  const root = path.resolve(os.tmpdir());
  const folder = await fs.mkdtemp(path.join(root, 'proxy-bridge-ios-test-'));
  t.after(async () => {
    const resolved = path.resolve(folder);
    if (!resolved.startsWith(root + path.sep)) throw new Error('Unsafe cleanup path.');
    await fs.rm(resolved, { recursive: true, force: true });
  });
  return folder;
}

function fetcher(address) {
  if (address.includes('locations-zones')) return Promise.resolve(locations);
  return Promise.resolve(document(address.includes('india') ? 'in1' : 'us1'));
}

test('provider URL validation rejects other domains, redirects-as-input, credentials and executable formats', () => {
  for (const url of ['http://cachezone.net/x.json', 'https://cachezone.net.evil.test/x.json', 'https://evil.test/x.json',
    'https://user:pass@cachezone.net/x.json', 'https://cachezone.net:444/x.json', 'https://cachezone.net/x.pac',
    'https://cachezone.net/x.json?redirect=evil', 'https://cachezone.net/x.json#fragment', 'invalid']) {
    assert.throws(() => providerUrl(url));
  }
  assert.deepEqual(alternateUrls('https://cn.cachezone.net/india.json'),
    ['https://cn.cachezone.net/india.json', 'https://cachezone.net/india.json']);
});

test('catalogue validation rejects malformed lists and case-insensitive duplicate aliases', () => {
  for (const input of [null, [], {}, [null], [{ ...india, pacfile: 'https://evil.test/x.json' }],
    [{ ...india, location: 'India\n[Rule]' }], [india, { ...india, alias: 'IN1' }]]) assert.throws(() => validateLocations(input));
  assert.equal(validateLocations([{ ...india, alias: 'IN1' }])[0].alias, 'in1');
});

test('endpoints require a well-formed provider hostname, HTTPS and a valid port', () => {
  for (const patch of [{ host: 'localhost' }, { host: '127.0.0.1' }, { host: 'cachezone.net' },
    { host: 'evilcachezone.net' }, { host: 'us.cachezone.net.evil.test' }, { host: 'us..cachezone.net' },
    { host: '-us.cachezone.net' }, { host: 'user@us.cachezone.net' }, { port: 0 }, { port: 65536 },
    { port: '443' }, { scheme: 'http' }]) {
    const data = document('in1'); Object.assign(data.config.rules.singleProxy, patch);
    assert.throws(() => validateEndpoint(data));
  }
  assert.throws(() => validateEndpoint({ config: { mode: 'pac_script', data: 'execute()' } }));
  assert.deepEqual(validateEndpoint(document('in1')), endpoint('in1'));
});

test('live catalogue fallback is attempted even when a recent cache exists; retired locations disappear', async t => {
  const folder = await directory(t);
  const warm = new Catalog(folder, { fetcher });
  await warm.refresh(); await warm.resolveAll(); await warm.persist();
  const calls = [];
  const fresh = new Catalog(folder, { fetcher: async address => {
    calls.push(address);
    if (address === CATALOG_URLS[0]) throw new Error('blocked');
    return [india];
  } });
  await fresh.load(); await fresh.refresh();
  assert.deepEqual(calls, CATALOG_URLS);
  assert.deepEqual(fresh.locations.map(item => item.alias), ['in1']);
  await fresh.persist();
  const saved = JSON.parse(await fs.readFile(fresh.filename, 'utf8'));
  assert.deepEqual(Object.keys(saved.endpoints), ['in1']);
});

test('offline export uses only validated cache entries and reports their age', async t => {
  const folder = await directory(t);
  const warm = new Catalog(folder, { fetcher });
  await warm.refresh(); await warm.resolveAll(); await warm.persist();
  const offline = new Catalog(folder, { fetcher: async () => { throw new Error('offline'); } });
  await offline.load(); await offline.refresh();
  const resolved = await offline.resolveAll();
  assert.equal(resolved.length, 2);
  assert.ok(resolved.every(entry => entry.cached));
  assert.equal(offline.warnings.length, 3);
  assert.match(offline.warnings.join(' '), /retired locations/);
});

test('endpoint fallback and changed configuration URLs cannot reuse unrelated cached endpoints', async t => {
  const catalog = new Catalog(await directory(t), { fetcher: async address => {
    if (address.startsWith('https://cachezone.net/')) throw new Error('blocked');
    return document('in1');
  } });
  assert.equal((await catalog.resolve(india)).host, 'in1.cachezone.net');
  catalog.fetcher = async () => { throw new Error('offline'); };
  await assert.rejects(catalog.resolve({ ...india, pacfile: 'https://cachezone.net/india-new.json' }), /Cannot resolve/);
});

test('invalid cached endpoints are discarded without trusting cached hostile fields', async t => {
  const folder = await directory(t);
  await fs.writeFile(path.join(folder, 'catalog.json'), JSON.stringify({ version: 1, updatedAt: 1,
    locations: [india], endpoints: { in1: { ...endpoint('in1'), host: 'evil.test', configUrl: india.pacfile, resolvedAt: 1 } } }));
  const catalog = new Catalog(folder, { fetcher: async () => { throw new Error('offline'); } });
  await catalog.load(); await catalog.refresh();
  await assert.rejects(catalog.resolveAll(), /Incomplete export/);
  assert.match(catalog.warnings.join(' '), /invalid cached endpoint/);
});

test('unreadable, unsupported and oversized caches cannot become a partial trusted catalogue', async t => {
  const folder = await directory(t);
  const filename = path.join(folder, 'catalog.json');
  for (const contents of ['{', JSON.stringify({ version: 99, locations }), 'x'.repeat(MAX_BYTES + 1)]) {
    await fs.writeFile(filename, contents);
    const catalog = new Catalog(folder, { fetcher: async () => { throw new Error('offline'); } });
    await catalog.load();
    assert.equal(catalog.locations.length, 0);
    await assert.rejects(catalog.refresh(), /no validated cache/);
  }
});

test('all locations use actual resolved ports, verified HTTPS, a complete selection group and India default', () => {
  const source = entries(); source[0].port = 8443;
  const result = buildProfile(source, credentials(), { now: new Date('2026-10-31T00:00:00Z') });
  const sections = Object.fromEntries(result.text.split(/\n\[([^\]]+)\]\n/).slice(1).reduce((pairs, value, i, array) => {
    if (i % 2 === 0) pairs.push([value, array[i + 1]]); return pairs;
  }, []));
  const proxies = sections.Proxy.trim().split('\n');
  assert.equal(proxies.length, source.length);
  for (const line of proxies) {
    const fields = line.split(' = ')[1].split(', ');
    assert.equal(fields[0], 'https');
    assert.equal(fields[3], credentials().username);
    assert.equal(fields[4], credentials().password);
    assert.equal(fields[5], 'skip-common-name-verify=false');
    assert.ok(sections['Proxy Group'].includes(line.split(' = ')[0]));
  }
  assert.match(sections.Proxy, /us1.cachezone.net, 8443/);
  assert.equal(result.selected, '🇮🇳 India - Bangalore (in1)');
  assert.match(sections['Proxy Group'], /^VPNAC = select, 🇮🇳 India - Bangalore \(in1\),/);
  assert.match(sections['Proxy Group'], /policy-select-name=🇮🇳 India - Bangalore \(in1\)/);
  assert.match(sections.Rule, /FINAL,VPNAC/);
  assert.match(sections.Rule, /AND,\(\(PROTOCOL,UDP\),\(DST-PORT,443\)\),REJECT-NO-DROP/);
  assert.match(sections.General, /https:\/\/1\.1\.1\.1\/dns-query#proxy=VPNAC/);
  assert.match(sections.General, /fallback-dns-server = https:\/\/1\.0\.0\.1\/dns-query#proxy=VPNAC/);
  assert.match(sections.General, /dns-fallback-system = false/);
  assert.match(sections.General, /udp-policy-not-supported-behaviour = REJECT/);
  assert.match(sections.General, /ipv6 = true/);
  assert.equal(sections.MITM.trim(), 'enable = false');
  assert.equal(/\bDIRECT\b/.test(sections.Rule + sections['Proxy Group']), false);
});

test('duplicate display names remain unique; provider display text cannot inject configuration', () => {
  const source = entries().map(entry => ({ ...entry, location: 'Same, name = # [Rule]' }));
  const result = buildProfile(source, credentials());
  assert.match(result.text, /Same name Rule \(in1\) = https/);
  assert.match(result.text, /Same name Rule \(us1\) = https/);
  assert.equal((result.text.match(/\[Rule\]/g) || []).length, 1);
  assert.throws(() => buildProfile([source[0], source[0]], credentials()), /duplicate/);
  assert.doesNotThrow(() => buildProfile([source[0]], credentials()));
});

test('credentials preserve safe punctuation exactly and reject ambiguous escaping or injection without printing values', () => {
  const good = credentials();
  assert.equal(credentialField(good.password, 'password'), good.password);
  for (const password of ['', 'with,comma', '"quoted"', "'quoted'", 'slash\\test', 'line\n[Rule]',
    'hash#comment', 'semi;comment', ' padded', 'padded ', 'white space', '\x1b[31m', 'line\u2028break']) {
    assert.throws(() => buildProfile(entries(), { ...good, password }), error => {
      assert.match(error.message, /cannot be represented safely/);
      if (password.length > 5) assert.equal(error.message.includes(password), false);
      return true;
    });
  }
  assert.throws(() => credentialField('name:extra', 'username'));
});

test('template mode emits explicit placeholders and no provided credential', () => {
  const result = buildProfile(entries(), credentials(), { template: true });
  assert.match(result.text, /TEMPLATE ONLY/);
  assert.match(result.text, /YOUR_VPN_USERNAME, YOUR_VPN_PASSWORD/);
  assert.equal(result.text.includes(credentials().password), false);
  assert.equal(result.text.includes(credentials().username), false);
});

test('incomplete export preserves old bytes, caches public successes and never requests credentials', async t => {
  const folder = await directory(t);
  const output = path.join(folder, 'private.conf');
  await fs.writeFile(output, 'previous-private-export');
  let requested = false;
  const catalog = new Catalog(path.join(folder, 'cache'), { fetcher: async address => {
    if (address.includes('locations-zones')) return locations;
    if (address.includes('india')) return document('in1');
    throw new Error('offline');
  } });
  await assert.rejects(exportProfile({ catalog, output, getCredentials: async () => { requested = true; return credentials(); } }), /us1/);
  assert.equal(await fs.readFile(output, 'utf8'), 'previous-private-export');
  assert.equal(requested, false);
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(catalog.filename, 'utf8')).endpoints), ['in1']);
});

test('complete export puts credentials only in private output, not cache, result or progress', async t => {
  const folder = await directory(t);
  const output = path.join(folder, 'private.conf');
  const progress = [];
  const catalog = new Catalog(path.join(folder, 'cache'), { fetcher });
  const result = await exportProfile({ catalog, output, getCredentials: async () => credentials(),
    progress: (...args) => progress.push(args) });
  assert.equal(result.count, 2);
  const exported = await fs.readFile(output, 'utf8');
  assert.ok(exported.includes(credentials().password));
  const publicData = await fs.readFile(catalog.filename, 'utf8') + JSON.stringify({ result, progress });
  assert.equal(publicData.includes(credentials().password), false);
  assert.equal(publicData.includes(credentials().username), false);
  assert.deepEqual((await fs.readdir(folder)).sort(), ['cache', 'private.conf']);
});

test('unsafe credentials and cancellation after prompt leave the previous export intact', async t => {
  const folder = await directory(t);
  const output = path.join(folder, 'private.conf');
  await fs.writeFile(output, 'old');
  await assert.rejects(exportProfile({ catalog: new Catalog(path.join(folder, 'cache'), { fetcher }), output,
    getCredentials: async () => ({ username: 'user', password: 'x,y' }) }), /safely/);
  const controller = new AbortController();
  await assert.rejects(exportProfile({ catalog: new Catalog(path.join(folder, 'cache'), { fetcher }), output,
    signal: controller.signal, getCredentials: async () => { controller.abort(); return credentials(); } }), /cancelled/);
  assert.equal(await fs.readFile(output, 'utf8'), 'old');
});

test('cancellation waits for active catalogue workers and never falls back to cached endpoints', async t => {
  const controller = new AbortController();
  const catalog = new Catalog(await directory(t), { fetcher: async () => { controller.abort(); throw new Error('cancel'); } });
  catalog.locations = locations;
  await assert.rejects(catalog.resolveAll({ signal: controller.signal }), /cancelled/);
});

test('atomic file replacement keeps previous bytes on rename failure and removes the private temporary file', async t => {
  const folder = await directory(t);
  const output = path.join(folder, 'private.conf');
  await fs.writeFile(output, 'old');
  const io = { ...fs, rename: async () => { throw Object.assign(new Error('locked'), { code: 'EPERM' }); } };
  await assert.rejects(atomicWrite(output, 'new-secret', io), /locked/);
  assert.equal(await fs.readFile(output, 'utf8'), 'old');
  assert.deepEqual(await fs.readdir(folder), ['private.conf']);
  await atomicWrite(output, 'complete-new-file');
  assert.equal(await fs.readFile(output, 'utf8'), 'complete-new-file');
});

function transport(status, chunks, { neverEnd = false, interrupted = false } = {}) {
  let observed;
  const get = (address, options, callback) => {
    observed = { address, options };
    const request = new EventEmitter();
    request.destroy = () => {};
    process.nextTick(() => {
      const response = new EventEmitter();
      response.statusCode = status;
      response.resume = () => {};
      callback(response);
      for (const chunk of chunks) response.emit('data', Buffer.from(chunk));
      if (interrupted) response.emit('aborted');
      else if (!neverEnd) response.emit('end');
    });
    return request;
  };
  return { get, observed: () => observed };
}

test('HTTP transport enforces TLS verification and rejects redirects, bad JSON, oversize, truncation and deadlines', async () => {
  const valid = transport(200, ['{"ok":true}']);
  assert.deepEqual(await fetchJson(CATALOG_URLS[0], { get: valid.get }), { ok: true });
  assert.equal(valid.observed().options.rejectUnauthorized, true);
  for (const [fake, pattern] of [[transport(302, []), /302/], [transport(200, ['{']), /JSON/],
    [transport(200, ['x'.repeat(MAX_BYTES + 1)]), /2 MiB/],
    [transport(200, [], { interrupted: true }), /interrupted/],
    [transport(200, [], { neverEnd: true }), /timed out/]]) {
    await assert.rejects(fetchJson(CATALOG_URLS[0], { get: fake.get, timeout: 20 }), pattern);
  }
});

test('certificate and authentication-like network errors do not expose raw response text', async () => {
  const get = () => {
    const request = new EventEmitter(); request.destroy = () => {};
    process.nextTick(() => request.emit('error', Object.assign(new Error('private raw error'), { code: 'CERT_HAS_EXPIRED' })));
    return request;
  };
  await assert.rejects(fetchJson(CATALOG_URLS[0], { get }), error => {
    assert.match(error.message, /CERT_HAS_EXPIRED/);
    assert.equal(error.message.includes('private raw error'), false);
    return true;
  });
});

function terminal() {
  const input = new PassThrough(); input.isTTY = true; input.isRaw = false;
  input.setRawMode = value => { input.isRaw = value; };
  let visible = '';
  const output = new Writable({ write(chunk, encoding, done) { visible += chunk.toString(); done(); } });
  output.isTTY = true;
  return { input, output, visible: () => visible };
}

test('hidden password prompt accepts input/backspace, never echoes password, and restores terminal mode', async () => {
  const tty = terminal();
  const pending = readTerminalLine('Password: ', { secret: true, input: tty.input, output: tty.output });
  tty.input.emit('keypress', 'secretX', {});
  tty.input.emit('keypress', '', { name: 'backspace' });
  tty.input.emit('keypress', '\r', { name: 'return' });
  assert.equal(await pending, 'secret');
  assert.equal(tty.visible(), 'Password: \n');
  assert.equal(tty.input.isRaw, false);
  assert.equal(tty.input.isPaused(), true);
  assert.equal(tty.input.listenerCount('keypress'), 0);
});

test('hidden prompt cancellation restores terminal mode and rejects non-terminal credential input', async () => {
  const tty = terminal();
  const pending = readTerminalLine('Password: ', { secret: true, input: tty.input, output: tty.output });
  tty.input.emit('keypress', 'secret', {});
  tty.input.emit('keypress', '\x03', { ctrl: true, name: 'c' });
  await assert.rejects(pending, /cancelled/);
  assert.equal(tty.visible().includes('secret'), false);
  assert.equal(tty.input.isRaw, false);
  await assert.rejects(readTerminalLine('Password: ', { input: new PassThrough() }), /interactive terminal/);
});

test('CLI supports spaced output paths but no credential flags; help and non-TTY guard need no network', () => {
  assert.equal(parseArguments(['--template', '--output', 'C:\\folder with spaces\\test.conf']).template, true);
  assert.throws(() => parseArguments(['--password', 'private']), /Unknown option/);
  assert.throws(() => parseArguments(['--output']), /Missing path/);
  assert.throws(() => parseArguments(['--output', 'wrong.json']), /\.conf/);
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0); assert.match(help.stdout, /password input is hidden/);
  const piped = spawnSync(process.execPath, [cli], { encoding: 'utf8', input: 'secret\n' });
  assert.equal(piped.status, 1); assert.match(piped.stderr, /interactive terminal/);
  assert.equal((piped.stdout + piped.stderr).includes('secret'), false);
});
