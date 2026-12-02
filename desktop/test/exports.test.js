'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { ExportManager, loadRuntime } = require('../exports');

const india = { alias: 'in1', location: 'India - Bangalore', country: 'in', continent: 'Asia', pacfile: 'https://cachezone.net/india.json' };
const usa = { alias: 'us1', location: 'US West', country: 'us', continent: 'America', pacfile: 'https://cachezone.net/us1.json' };

async function fixture(t, options = {}) {
  const temporary = path.resolve(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temporary, 'proxy-bridge-export-ui-'));
  t.after(async () => {
    if (!path.resolve(directory).startsWith(temporary + path.sep)) throw new Error('Unsafe test cleanup.');
    await fs.rm(directory, { recursive: true, force: true });
  });
  const runtime = loadRuntime(path.resolve(__dirname, '..', '..'));
  const controls = { chooseCancel: false, fetchBlocked: false, failCredential: false,
    password: 'fixture-private-password', choices: [], credentialsRequested: 0, metadata: [], revealed: [], missing: false };
  const fetcher = async (address, { signal } = {}) => {
    if (address.includes('locations-zones')) return [india, usa];
    if (controls.fetchBlocked) await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
    if (controls.missing) throw new Error('offline');
    return { config: { mode: 'fixed_servers', rules: { singleProxy: {
      scheme: 'https', host: address.includes('india') ? 'in1.cachezone.net' : 'us1.cachezone.net', port: 443
    } } } };
  };
  class Catalog extends runtime.Catalog {
    constructor(cacheDirectory) { super(cacheDirectory, { fetcher, fallbackDirectory: path.join(directory, 'absent') }); }
  }
  const manager = new ExportManager({ runtimeRoot: path.resolve(__dirname, '..', '..'), directory,
    documentsDirectory: directory, runtime: { ...runtime, Catalog },
    chooseFile: async selection => {
      controls.choices.push(selection);
      return { canceled: controls.chooseCancel, filePath: options.output || path.join(directory, path.basename(selection.defaultPath)) };
    },
    getCredentials: async () => {
      controls.credentialsRequested++;
      if (controls.failCredential) throw new Error('Save your VPN service username and password first.');
      return { username: 'fixture-user', password: controls.password };
    },
    getExclusions: async () => options.exclusions,
    revealFile: filename => controls.revealed.push(filename)
  });
  manager.on('status', metadata => controls.metadata.push(metadata));
  return { manager, controls, directory };
}

test('both GUI exports use native Save As filters, saved credentials, and real builders without exposing secrets', async t => {
  const { manager, controls } = await fixture(t);
  for (const format of ['shadowrocket', 'clash']) {
    const result = await manager.start(format);
    assert.equal(result.phase, 'complete');
    assert.equal(result.saved[format].count, 2);
    const text = await fs.readFile(result.saved[format].path, 'utf8');
    assert.ok(text.includes(controls.password));
    assert.ok(text.includes('in1.cachezone.net'));
    assert.ok(text.includes('us1.cachezone.net'));
    assert.ok(controls.metadata.some(item => item.phase === 'fetching' && item.completed === 2));
    assert.ok(controls.metadata.some(item => item.phase === 'saving'));
    assert.equal(JSON.stringify(controls.metadata).includes(controls.password), false);
    assert.equal(JSON.stringify(manager.snapshot()).includes('fixture-user'), false);
    const choice = controls.choices.at(-1);
    assert.deepEqual(choice.filters[0].extensions, format === 'clash' ? ['yaml', 'yml'] : ['conf']);
  }
  assert.equal(controls.credentialsRequested, 2);
  assert.equal(Object.keys(manager.snapshot().saved).length, 2);
});

test('GUI Clash export uses the saved custom exclusions and leaves Shadowrocket unchanged', async t => {
  const { manager } = await fixture(t, { exclusions: { domains: ['custom.test'], apps: ['C:\\Apps\\Example.exe'] } });
  const state = await manager.start('clash');
  const text = await fs.readFile(state.saved.clash.path, 'utf8');
  assert.ok(text.includes('DOMAIN-SUFFIX,custom.test,DIRECT'));
  assert.ok(text.includes('PROCESS-PATH,C:\\\\Apps\\\\Example.exe,DIRECT'));
  assert.equal(text.includes('DOMAIN-SUFFIX,pintia.cn,'), false);
  const ios = await manager.start('shadowrocket');
  assert.equal((await fs.readFile(ios.saved.shadowrocket.path, 'utf8')).includes('custom.test'), false);
});

test('Save As cancellation decrypts nothing and preserves the prior success', async t => {
  const { manager, controls } = await fixture(t);
  const initial = await manager.start('shadowrocket');
  const previous = await fs.readFile(initial.saved.shadowrocket.path, 'utf8');
  controls.chooseCancel = true;
  const result = await manager.start('shadowrocket');
  assert.equal(result.phase, 'cancelled');
  assert.equal(controls.credentialsRequested, 1);
  assert.deepEqual(result.saved, initial.saved);
  assert.equal(await fs.readFile(initial.saved.shadowrocket.path, 'utf8'), previous);
});

test('GUI cancellation aborts network work, keeps old output and allows a new export', async t => {
  const { manager, controls, directory } = await fixture(t);
  controls.fetchBlocked = true;
  const fetching = new Promise(resolve => manager.once('status', resolve));
  const pending = manager.start('clash');
  await fetching;
  await new Promise(resolve => setTimeout(resolve, 10));
  await assert.rejects(manager.start('shadowrocket'), /already running/);
  assert.equal(manager.cancel().phase, 'cancelling');
  const result = await pending;
  assert.equal(result.phase, 'cancelled');
  assert.equal(controls.credentialsRequested, 0);
  await assert.rejects(fs.access(path.join(directory, 'VPNAC-Clash.yaml')));
  controls.fetchBlocked = false;
  assert.equal((await manager.start('clash')).phase, 'complete');
});

test('credential and format errors preserve a prior file and have actionable metadata', async t => {
  const { manager, controls } = await fixture(t);
  const first = await manager.start('shadowrocket');
  const previous = await fs.readFile(first.saved.shadowrocket.path, 'utf8');
  controls.password = 'contains,comma';
  const result = await manager.start('shadowrocket');
  assert.equal(result.phase, 'error');
  assert.match(result.error, /cannot be represented safely/);
  assert.equal(result.error.includes(controls.password), false);
  assert.equal(await fs.readFile(first.saved.shadowrocket.path, 'utf8'), previous);
  controls.failCredential = true;
  assert.match((await manager.start('clash')).error, /Save your VPN service/);
});

test('missing endpoints prevent a GUI export and never request credentials', async t => {
  const { manager, controls } = await fixture(t);
  controls.missing = true;
  const result = await manager.start('clash');
  assert.equal(result.phase, 'error');
  assert.match(result.error, /Incomplete export/);
  assert.equal(controls.credentialsRequested, 0);
});

test('reveal opens only a previously exported existing file, and unknown formats are rejected', async t => {
  const { manager, controls } = await fixture(t);
  await assert.rejects(manager.start('__proto__'), /Unknown export/);
  await assert.rejects(manager.reveal('clash'), /Export a configuration first/);
  const result = await manager.start('clash');
  assert.equal(await manager.reveal('clash'), true);
  assert.deepEqual(controls.revealed, [result.saved.clash.path]);
  await fs.unlink(result.saved.clash.path);
  await assert.rejects(manager.reveal('clash'), /moved or deleted/);
});

test('wrong filename suffix refuses export before fetching or decrypting', async t => {
  const { manager, controls } = await fixture(t, { output: 'wrong.txt' });
  const result = await manager.start('clash');
  assert.equal(result.phase, 'error');
  assert.match(result.error, /\.yaml/);
  assert.equal(controls.credentialsRequested, 0);
});

test('quitting cancels an in-progress export and waits for cleanup', async t => {
  const { manager, controls } = await fixture(t);
  controls.fetchBlocked = true;
  const pending = manager.start('shadowrocket');
  await new Promise(resolve => setTimeout(resolve, 10));
  await manager.stop();
  assert.equal((await pending).phase, 'cancelled');
  assert.equal(manager.job, null);
});

test('cached endpoint warnings reach GUI metadata', async t => {
  const { manager, controls } = await fixture(t);
  await manager.start('clash');
  controls.missing = true;
  const result = await manager.start('clash');
  assert.equal(result.phase, 'complete');
  assert.equal(result.warnings.length, 2);
  assert.match(result.warnings[0], /saved endpoint/);
});
