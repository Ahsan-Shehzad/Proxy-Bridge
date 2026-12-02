'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Catalog: PublicCatalog } = require('../../ios/lib/catalog');
const { Catalog } = require('../lib/catalog');
const { buildProfile, credentialField } = require('../lib/profile');
const { exportProfile } = require('../../ios/export-shadowrocket');
const { parseArguments } = require('../export-clash');

const india = { alias: 'in1', location: 'India - Bangalore', country: 'in', continent: 'Asia', pacfile: 'https://cachezone.net/india.json' };
const usa = { alias: 'us1b', location: 'US - New York', country: 'us', continent: 'America', pacfile: 'https://cachezone.net/us1B.json' };
const endpoint = alias => ({ host: `${alias}.cachezone.net`, port: alias === 'in1' ? 1443 : 443, scheme: 'https' });
const response = alias => ({ config: { mode: 'fixed_servers', rules: { singleProxy: endpoint(alias) } } });
const entries = [usa, india].map(item => ({ ...item, ...endpoint(item.alias) }));
const credentials = () => ({ username: 'fixture-user', password: 'punctuation, "quotes" \\ #; [] $%&@: Unicode-密码' });

async function directory(t) {
  const root = path.resolve(os.tmpdir());
  const folder = await fs.mkdtemp(path.join(root, 'proxy-bridge-clash-test-'));
  t.after(async () => {
    if (!path.resolve(folder).startsWith(root + path.sep)) throw new Error('Unsafe cleanup path.');
    await fs.rm(folder, { recursive: true, force: true });
  });
  return folder;
}

function scalars(text, key) {
  return [...text.matchAll(new RegExp(`^\\s+${key}: (.+)$`, 'gm'))].map(match => JSON.parse(match[1]));
}

test('Clash YAML contains actual HTTPS endpoints and a complete India-first manual group', () => {
  const result = buildProfile(entries, credentials());
  assert.equal(result.count, 2);
  assert.equal(result.selected, '🇮🇳 India - Bangalore (in1)');
  assert.deepEqual(scalars(result.text, 'type'), ['http', 'http', 'select']);
  assert.deepEqual(scalars(result.text, 'tls'), [true, true]);
  assert.deepEqual(scalars(result.text, 'skip-cert-verify'), [false, false]);
  assert.deepEqual(scalars(result.text, 'server'), ['us1b.cachezone.net', 'in1.cachezone.net']);
  assert.deepEqual(scalars(result.text, 'port'), [443, 1443]);
  assert.ok(result.text.includes('      - "🇮🇳 India - Bangalore (in1)"\n      - "🇺🇸 US - New York (us1b)"'));
  assert.ok(result.text.includes('"NETWORK,udp,REJECT"'));
  assert.ok(result.text.includes('"MATCH,VPNAC"'));
  assert.ok(result.text.includes('disable-udp: true'));
  assert.ok(result.text.includes('allow-lan: false'));
  assert.ok(result.text.includes('bind-address: "127.0.0.1"'));
  assert.ok(result.text.includes('mode: "rule"'));
  assert.ok(result.text.includes('"https://1.1.1.1/dns-query#VPNAC"'));
  assert.ok(result.text.includes('proxy-server-nameserver:\n    - "system"'));
  assert.ok(result.text.includes('respect-rules: true'));
  assert.equal(/external-controller|external-ui|geosite|GEOIP|rule-providers/.test(result.text), false);
});

test('bootstrap uses system DNS without a direct Cloudflare dependency, while normal DNS stays proxied', () => {
  const result = buildProfile(entries, credentials());
  const block = result.text.split('dns:\n')[1].split('\nproxies:')[0];
  assert.match(block, /default-nameserver:\n    - "system"/);
  assert.match(block, /proxy-server-nameserver:\n    - "system"/);
  assert.match(block, /nameserver:\n    - "https:\/\/1\.1\.1\.1\/dns-query#VPNAC"\n    - "https:\/\/1\.0\.0\.1\/dns-query#VPNAC"/);
  assert.equal(block.includes('#DIRECT'), false);
  assert.equal((block.match(/"system"/g) || []).length, 5);
});

test('YAML quoting preserves credential punctuation and does not permit injected keys or rules', () => {
  const secret = credentials();
  const result = buildProfile(entries, secret);
  assert.deepEqual(scalars(result.text, 'password'), [secret.password, secret.password]);
  assert.deepEqual(scalars(result.text, 'username'), [secret.username, secret.username]);
  for (const value of ['', 'x\nmode: direct', '\x1b[31m', 'x\u2028rules:']) {
    assert.throws(() => credentialField(value, 'password'), /Invalid VPN service password/);
  }
  assert.throws(() => credentialField('user:other', 'username'));
  assert.equal(credentialField(' padded password ', 'password'), ' padded password ');
  const hostile = entries.map(item => ({ ...item, location: 'Duplicate, "name" = [rules]' }));
  const output = buildProfile(hostile, secret).text;
  assert.equal((output.match(/^rules:/gm) || []).length, 1);
  assert.ok(output.includes('Duplicate name rules (in1)'));
  assert.ok(output.includes('Duplicate name rules (us1b)'));
});

test('custom exclusions precede UDP rejection and catch-all, with direct system DNS and no Edge-wide bypass', () => {
  const exclusions = { domains: ['https://pintia.cn/problem', 'chaoxing.com'], apps: ['C:\\Apps\\CXStudy.exe'] };
  const output = buildProfile(entries, credentials(), { exclusions }).text;
  const rules = output.split('\nrules:\n')[1].trim().split('\n').map(line => JSON.parse(line.trim().slice(2)));
  assert.deepEqual(rules, ['DOMAIN-SUFFIX,pintia.cn,DIRECT', 'DOMAIN-SUFFIX,chaoxing.com,DIRECT',
    'PROCESS-PATH,C:\\Apps\\CXStudy.exe,DIRECT', 'NETWORK,udp,REJECT', 'MATCH,VPNAC']);
  assert.ok(output.includes('find-process-mode: "always"'));
  assert.ok(output.includes('direct-nameserver:\n    - "system"'));
  assert.ok(output.includes('"+.pintia.cn":\n      - "system"'));
  assert.equal(output.includes('msedge.exe'), false);
  const cleared = buildProfile(entries, credentials(), { exclusions: { domains: [], apps: [] } }).text;
  assert.equal(cleared.includes('DOMAIN-SUFFIX,'), false);
  assert.equal(cleared.includes('PROCESS-PATH,'), false);
});

test('template contains placeholders rather than supplied secrets; invalid upstreams remain rejected', () => {
  const template = buildProfile(entries, credentials(), { template: true });
  assert.match(template.text, /TEMPLATE ONLY/);
  assert.deepEqual(scalars(template.text, 'password'), ['YOUR_VPN_PASSWORD', 'YOUR_VPN_PASSWORD']);
  assert.equal(template.text.includes('fixture-user'), false);
  assert.throws(() => buildProfile([{ ...entries[0], host: 'evil.test' }], credentials()), /trusted fixed HTTPS/);
  assert.throws(() => buildProfile([entries[0], entries[0]], credentials()), /duplicate/);
});

test('Clash exporter reuses only validated public Shadowrocket endpoints and does not modify the source cache', async t => {
  const folder = await directory(t);
  const fallbackDirectory = path.join(folder, 'ios-cache');
  const seed = new PublicCatalog(fallbackDirectory, { fetcher: async address => address.includes('locations-zones') ? [india, usa] : response(address.includes('india') ? 'in1' : 'us1b') });
  await seed.refresh(); await seed.resolveAll(); await seed.persist();
  const original = await fs.readFile(seed.filename, 'utf8');
  const catalog = new Catalog(path.join(folder, 'clash-cache'), { fallbackDirectory, fetcher: async address => {
    if (address.includes('locations-zones')) return [india, usa];
    if (address.includes('india')) return response('in1');
    throw new Error('404');
  } });
  const output = path.join(folder, 'private.yaml');
  const result = await exportProfile({ catalog, output, getCredentials: async () => credentials(), profileBuilder: buildProfile });
  assert.equal(result.count, 2);
  assert.match(result.warnings.join(' '), /saved endpoint for us1b/);
  assert.equal(await fs.readFile(seed.filename, 'utf8'), original);
  assert.deepEqual(scalars(await fs.readFile(output, 'utf8'), 'password'), [credentials().password, credentials().password]);
  assert.equal((await fs.readFile(catalog.filename, 'utf8')).includes('fixture-user'), false);
  assert.equal(JSON.stringify(result).includes('fixture-user'), false);
});

test('Clash exporter preserves a previous YAML if an uncached node fails and never requests credentials', async t => {
  const folder = await directory(t);
  const output = path.join(folder, 'private.yaml');
  await fs.writeFile(output, 'previous');
  let requested = false;
  const catalog = new Catalog(path.join(folder, 'clash-cache'), { fallbackDirectory: path.join(folder, 'absent'),
    fetcher: async address => { if (address.includes('locations-zones')) return [india]; throw new Error('404'); } });
  await assert.rejects(exportProfile({ catalog, output, getCredentials: async () => { requested = true; return credentials(); }, profileBuilder: buildProfile }), /Incomplete export/);
  assert.equal(requested, false);
  assert.equal(await fs.readFile(output, 'utf8'), 'previous');
});

test('Clash CLI accepts YAML paths and rejects password arguments and noninteractive secret input', () => {
  assert.ok(parseArguments(['--template']).output.endsWith('.template.yaml'));
  assert.ok(parseArguments(['--output', 'file with spaces.yml']).output.endsWith('file with spaces.yml'));
  assert.throws(() => parseArguments(['--password', 'secret']), /Unknown option/);
  assert.throws(() => parseArguments(['--output', 'wrong.conf']), /\.yaml/);
  const cli = path.resolve(__dirname, '..', 'export-clash.js');
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0); assert.match(help.stdout, /password input is hidden/);
  const piped = spawnSync(process.execPath, [cli], { encoding: 'utf8', input: 'secret\n' });
  assert.equal(piped.status, 1); assert.match(piped.stderr, /interactive terminal/);
  assert.equal((piped.stdout + piped.stderr).includes('secret'), false);
});
