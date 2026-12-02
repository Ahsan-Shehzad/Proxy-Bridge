const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULTS, validateSettings } = require('../store');
const { DesktopController } = require('../controller');
const { winhttpBypass, winhttpProxy } = require('../../host/proxy');

function createFixture(context, options = {}) {
  const calls = [];
  const winhttpCalls = [];
  let windows = { enabled: false, owned: false, recoveryPending: false, server: '', environmentMatches: false };
  let winhttp = { enabled: false, direct: true, owned: false, recoveryPending: false, recoveryServer: '', server: '', bypassList: '' };
  const controls = { failWinhttpEnable: false, failWinhttpDisable: false, winhttpSyncError: null };
  const workers = [];
  const store = {
    settings: { ...DEFAULTS, username: 'saved-user', location: 'us3', ...options.settings },
    secret: 'saved-password',
    publicSettings() { return { ...this.settings, hasPassword: true }; },
    load: async () => {},
    async save(input) {
      for (const key of Object.keys(DEFAULTS)) if (Object.hasOwn(input, key)) this.settings[key] = input[key];
      if (input.password) this.secret = input.password;
    },
    async credentials() { return { username: this.settings.username, password: this.secret }; }
  };
  const catalog = {
    locations: [{ alias: 'us3', location: 'US West' }],
    view() { return { locations: this.locations, updatedAt: Date.now() }; },
    load: async () => {},
    refresh: async () => {},
    resolve: async () => ({ host: 'us3.cachezone.net', port: 443, scheme: 'https' })
  };
  const lease = { held: false, async acquire() { this.held = true; }, async release() { this.held = false; } };

  class Worker extends EventEmitter {
    constructor() { super(); this.alive = true; this.ready = Promise.resolve(); this.sequence = 0; }
    snapshot() {
      return {
        sessionId: `worker-${workers.indexOf(this)}`, sequence: ++this.sequence, running: true,
        localPort: this.config?.localPort, active: true, upstreamHost: this.config?.host,
        health: { state: 'healthy', error: null }, totals: { upload: 0, download: 0 }
      };
    }
    async request(type, data) {
      calls.push(type);
      if (type === 'configure') this.config = { ...data.config };
      return this.snapshot();
    }
    cancel() {}
    async shutdown() { calls.push('shutdown'); this.alive = false; }
  }

  const windowsManager = async (action, server) => {
    calls.push(`windows:${action}`);
    if (action === 'enable') windows = { enabled: true, owned: true, recoveryPending: true, server, recoveryServer: server, environmentMatches: true };
    if (action === 'disable') windows = { enabled: false, owned: false, recoveryPending: false, server: '', environmentMatches: false };
    return { ...windows };
  };

  const winhttpManager = async (action, server, exclusions, opts = {}) => {
    winhttpCalls.push({ action, server, exclusions, opts });
    if (action === 'enable') {
      if (controls.failWinhttpEnable) throw new Error(controls.winhttpSyncError || 'WinHTTP administrator prompt was cancelled.');
      const bypass = winhttpBypass(exclusions, opts.syncExclusions !== false, opts.customBypass || '');
      winhttp = { enabled: true, direct: false, owned: true, recoveryPending: true, recoveryServer: server, server, bypassList: bypass };
    }
    if (action === 'disable' || action === 'reset') {
      if (controls.failWinhttpDisable) throw new Error('WinHTTP restoration failed.');
      winhttp = { enabled: false, direct: true, owned: false, recoveryPending: false, recoveryServer: '', server: '', bypassList: '' };
    }
    return { ...winhttp };
  };

  const controller = new DesktopController({
    store, catalog, windows: windowsManager, winhttp: winhttpManager, lease,
    createWorker: () => { const worker = new Worker(); workers.push(worker); return worker; },
    listener: async () => false, retryDelays: [10, 15], healthDelay: 1000000
  });

  context.after(async () => {
    controls.failWinhttpDisable = false;
    controls.failWinhttpEnable = false;
    await controller.disconnect().catch(() => {});
  });

  return { controller, store, controls, calls, winhttpCalls, get winhttp() { return winhttp; }, get windows() { return windows; } };
}

test('WinHTTP settings validate defaults, booleans, and custom bypass syntax', () => {
  assert.equal(DEFAULTS.winhttpAutoConfigure, false);
  assert.equal(DEFAULTS.winhttpSyncExclusions, true);
  assert.equal(DEFAULTS.winhttpRestoreOnDisconnect, true);
  assert.equal(DEFAULTS.winhttpCustomBypass, '');

  const valid = validateSettings({
    winhttpAutoConfigure: true,
    winhttpSyncExclusions: false,
    winhttpRestoreOnDisconnect: false,
    winhttpCustomBypass: ' *.microsoft.com ; intranet.local ; *.microsoft.com '
  });
  assert.equal(valid.winhttpAutoConfigure, true);
  assert.equal(valid.winhttpSyncExclusions, false);
  assert.equal(valid.winhttpRestoreOnDisconnect, false);
  assert.equal(valid.winhttpCustomBypass, '*.microsoft.com;intranet.local');

  assert.throws(() => validateSettings({ winhttpAutoConfigure: 'yes' }), /Invalid winhttpAutoConfigure/);
  assert.throws(() => validateSettings({ winhttpSyncExclusions: 1 }), /Invalid winhttpSyncExclusions/);
  assert.throws(() => validateSettings({ winhttpCustomBypass: 'bad host' }), /spaces, quotes/);
  assert.throws(() => validateSettings({ winhttpCustomBypass: '"quoted"' }), /spaces, quotes/);
});

test('winhttpBypass combines local defaults, exclusions when enabled, and custom hosts', async () => {
  const exclusions = { domains: ['pintia.cn', 'chaoxing.com'], apps: [] };
  assert.equal(
    winhttpBypass(exclusions, true, 'intranet.local;*.corp'),
    '<local>;localhost;127.0.0.1;pintia.cn;*.pintia.cn;chaoxing.com;*.chaoxing.com;intranet.local;*.corp'
  );
  assert.equal(
    winhttpBypass(exclusions, false, 'intranet.local'),
    '<local>;localhost;127.0.0.1;intranet.local'
  );
  await assert.rejects(winhttpProxy('invalid'), /Unsupported WinHTTP action/);
  await assert.rejects(winhttpProxy('enable', 'example.com:1080'), /Invalid local WinHTTP proxy server/);
});

test('connect applies WinHTTP when enabled and disconnect restores WinHTTP before shutdown', async context => {
  const item = createFixture(context, { settings: { winhttpAutoConfigure: true, winhttpCustomBypass: 'corp.local' } });
  await item.controller.initialize();
  await item.controller.connect();
  assert.equal(item.controller.state.phase, 'connected');
  assert.equal(item.winhttp.enabled, true);
  assert.equal(item.winhttp.server, '127.0.0.1:1080');
  assert.ok(item.winhttp.bypassList.includes('pintia.cn'));
  assert.ok(item.winhttp.bypassList.includes('corp.local'));

  item.calls.length = 0;
  await item.controller.disconnect();
  assert.equal(item.winhttp.enabled, false);
  assert.equal(item.winhttp.direct, true);
  assert.ok(item.winhttpCalls.some(call => call.action === 'disable'));
});

test('WinHTTP setup failure on connect rolls back WinINet without triggering a second disable prompt', async context => {
  const item = createFixture(context, { settings: { winhttpAutoConfigure: true } });
  item.controls.failWinhttpEnable = true;
  await item.controller.connect();
  assert.equal(item.controller.state.phase, 'error');
  assert.match(item.controller.state.error, /WinHTTP proxy setup failed/);
  assert.equal(item.winhttp.owned, false);
  assert.equal(item.windows.owned, false);
  assert.equal(item.winhttpCalls.filter(call => call.action === 'disable').length, 0);
});

test('live WinHTTP toggle while connected switches HKLM policy and rolls back cleanly on cancel', async context => {
  const item = createFixture(context);
  await item.controller.connect();
  assert.equal(item.winhttp.enabled, false);

  await item.controller.setWinhttpAutoConfigure(true);
  assert.equal(item.store.settings.winhttpAutoConfigure, true);
  assert.equal(item.winhttp.enabled, true);
  assert.equal(item.winhttp.server, '127.0.0.1:1080');

  await item.controller.setWinhttpAutoConfigure(false);
  assert.equal(item.store.settings.winhttpAutoConfigure, false);
  assert.equal(item.winhttp.enabled, false);

  item.controls.failWinhttpEnable = true;
  await assert.rejects(item.controller.setWinhttpAutoConfigure(true), /cancelled/);
  assert.equal(item.store.settings.winhttpAutoConfigure, false);
  assert.equal(item.controller.state.phase, 'connected');
});

test('winhttpRestoreOnDisconnect=false keeps WinHTTP configured on disconnect until explicit reset', async context => {
  const item = createFixture(context, {
    settings: { winhttpAutoConfigure: true, winhttpRestoreOnDisconnect: false }
  });
  await item.controller.connect();
  assert.equal(item.winhttp.enabled, true);
  await item.controller.disconnect();
  assert.equal(item.winhttp.enabled, true);
  assert.equal(item.winhttpCalls.some(call => call.action === 'disable'), false);

  await item.controller.resetWinhttp();
  assert.equal(item.winhttp.enabled, false);
  assert.equal(item.store.settings.winhttpAutoConfigure, false);
  assert.equal(item.winhttpCalls.at(-1).action, 'reset');
});

test('saveSettings preserves winhttpAutoConfigure and marks pendingChanges when active WinHTTP bypass changes', async context => {
  const item = createFixture(context, { settings: { winhttpAutoConfigure: true } });
  await item.controller.connect();
  await item.controller.saveSettings({ winhttpAutoConfigure: false, winhttpCustomBypass: '*.live.com' });
  assert.equal(item.store.settings.winhttpAutoConfigure, true);
  assert.equal(item.controller.snapshot().pendingChanges, true);
});

test('Overview, Settings, Preload, Main IPC, and Package extraResources wire all WinHTTP hooks', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

  for (const id of ['winhttp-auto-configure', 'winhttp-sync-exclusions', 'winhttp-restore-on-disconnect', 'winhttp-custom-bypass', 'winhttp-refresh-btn', 'winhttp-reset-btn']) {
    assert.ok(html.includes(`id="${id}"`), `Missing DOM element #${id}`);
  }
  for (const method of ['setWinhttpAutoConfigure', 'refreshWinhttp', 'resetWinhttp']) {
    assert.ok(preload.includes(method), `Missing preload method ${method}`);
  }
  for (const channel of ['bridge:winhttp-auto', 'bridge:winhttp-refresh', 'bridge:winhttp-reset']) {
    assert.ok(main.includes(channel), `Missing IPC handler ${channel}`);
  }
  assert.ok(pkg.build.extraResources.some(entry => Array.isArray(entry.filter) && entry.filter.includes('winhttp_manager.ps1')));
});
