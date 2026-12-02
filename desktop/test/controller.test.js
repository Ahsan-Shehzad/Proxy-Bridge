const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { DesktopController } = require('../controller');
const { DEFAULTS } = require('../store');
const wait = delay => new Promise(resolve => setTimeout(resolve, delay));

function fixture(context, options = {}) {
  const calls = [];
  let windows = { enabled: false, owned: false, recoveryPending: false, server: '', environmentMatches: false };
  const controls = { failEnable: false, failDisable: false, failConfigure: false, healthError: null, probeGate: null };
  const workers = [];
  const store = { settings: { ...DEFAULTS, username: 'saved-user', location: 'us3' }, secret: 'saved-password',
    publicSettings() { return { ...this.settings, hasPassword: true }; }, load: async () => {},
    async save(input) { for (const key of Object.keys(DEFAULTS)) if (Object.hasOwn(input, key)) this.settings[key] = input[key]; if (input.password) this.secret = input.password; },
    async credentials() { return { username: this.settings.username, password: this.secret }; } };
  const catalog = { locations: [{ alias: 'us3', location: 'US West' }], view() { return { locations: this.locations, updatedAt: Date.now() }; },
    load: async () => {}, refresh: async () => {}, resolve: async () => ({ host: 'us3.cachezone.net', port: 443, scheme: 'https' }) };
  const lease = { held: false, blocked: false, async acquire() { if (this.blocked) throw new Error('Another Proxy Bridge owns the Windows proxy'); this.held = true; }, async release() { this.held = false; } };
  class Worker extends EventEmitter {
    constructor() { super(); this.alive = true; this.ready = Promise.resolve(); this.sequence = 0; this.configurations = []; }
    snapshot() { return { sessionId: `worker-${workers.indexOf(this)}`, sequence: ++this.sequence, running: true, localPort: this.config?.localPort,
      active: true, upstreamHost: this.config?.host, health: { state: controls.healthError ? 'failed' : 'healthy', error: controls.healthError }, totals: { upload: 0, download: 0 } }; }
    async request(type, data) {
      calls.push(type);
      if (type === 'configure') {
        if (controls.failConfigure) throw new Error('EADDRINUSE: local listener is occupied');
        this.config = { ...data.config }; this.configurations.push(this.config);
      }
      if (type === 'probe' && controls.probeGate) await controls.probeGate;
      return this.snapshot();
    }
    cancel() { controls.releaseProbe?.(); }
    async shutdown() { calls.push('shutdown'); this.alive = false; }
  }
  const manager = async (action, server) => {
    calls.push(action);
    if (action === 'enable') {
      windows = { enabled: true, owned: true, recoveryPending: true, server, recoveryServer: server, environmentMatches: true };
      if (controls.failEnable) throw new Error('Windows proxy write failed');
    }
    if (action === 'disable') {
      if (controls.failDisable) throw new Error('Windows proxy restoration failed');
      windows = { enabled: false, owned: false, recoveryPending: false, server: '', environmentMatches: false };
    }
    return { ...windows };
  };
  const controller = new DesktopController({ store, catalog, windows: manager, lease,
    createWorker: () => { const worker = new Worker(); workers.push(worker); return worker; },
    listener: async () => false, retryDelays: [10, 15, 20], healthDelay: 1000000, ...options });
  context.after(async () => { controls.failDisable = false; controls.failEnable = false; controls.releaseProbe?.(); await controller.disconnect(); });
  return { controller, store, controls, workers, calls, lease, manager, get windows() { return windows; } };
}

test('Connect verifies HTTPS before enabling Windows; Disconnect restores before worker shutdown', async context => {
  const item = fixture(context);
  await item.controller.initialize();
  item.calls.length = 0;
  await item.controller.connect();
  assert.equal(item.controller.state.phase, 'connected');
  assert.ok(item.calls.indexOf('probe') < item.calls.indexOf('enable'));
  assert.equal(item.workers[0].config.autoConfigure, false);
  assert.equal(JSON.stringify(item.controller.snapshot()).includes('saved-password'), false);
  item.calls.length = 0;
  await item.controller.disconnect();
  assert.ok(item.calls.indexOf('disable') < item.calls.indexOf('shutdown'));
  assert.equal(item.lease.held, false);
});

test('settings edits do not change active credentials, location, or port; toggle is independent', async context => {
  const item = fixture(context);
  await item.controller.connect();
  await item.controller.saveSettings({ username: 'next-user', password: 'next-password', localPort: 2080 });
  assert.equal(item.controller.snapshot().pendingChanges, true);
  await item.controller.setAutoConfigure(false);
  await item.controller.setAutoConfigure(true);
  assert.equal(item.windows.server, '127.0.0.1:1080');
  assert.equal(item.workers[0].config.password, 'saved-password');
  assert.equal(item.workers[0].configurations.length, 1);
});

test('Windows toggle failures roll back preference and system settings', async context => {
  const item = fixture(context);
  item.store.settings.autoConfigure = false;
  await item.controller.connect();
  item.controls.failEnable = true;
  await assert.rejects(item.controller.setAutoConfigure(true), /Windows proxy write failed/);
  assert.equal(item.store.settings.autoConfigure, false);
  assert.equal(item.windows.owned, false);
});

test('initial Windows activation failure restores previous state', async context => {
  const item = fixture(context);
  item.controls.failEnable = true;
  await item.controller.connect();
  assert.equal(item.controller.state.phase, 'error');
  assert.equal(item.windows.owned, false);
  assert.match(item.controller.state.error, /Windows proxy setup failed/);
});

test('network outage retains Windows ownership and retries the same server', async context => {
  const item = fixture(context);
  await item.controller.connect();
  item.controls.healthError = 'ECONNRESET';
  await item.controller.check();
  assert.equal(item.controller.state.phase, 'reconnecting');
  assert.equal(item.windows.owned, true);
  await wait(45);
  assert.ok(item.calls.filter(call => call === 'probe').length >= 3);
  assert.equal(item.calls.includes('disable'), false);
  assert.equal(item.workers[0].configurations.length, 1);
  item.controls.healthError = null;
  await wait(35);
  assert.equal(item.controller.state.phase, 'connected');
});

test('reconnect refreshes the selected server address without adopting pending saved settings', async context => {
  const item = fixture(context);
  await item.controller.connect();
  await item.controller.saveSettings({ location: 'other', password: 'next-secret' });
  let requested;
  item.controller.catalog.resolve = async settings => { requested = settings.location; return { host: 'updated.cachezone.net', port: 1443, scheme: 'https' }; };
  await item.controller.enqueue(() => item.controller.attempt(item.controller.intent));
  assert.equal(requested, 'us3');
  assert.equal(item.workers[0].config.host, 'updated.cachezone.net');
  assert.equal(item.workers[0].config.port, 1443);
  assert.equal(item.workers[0].config.password, 'saved-password');
});

test('authentication and certificate failures stop automatic retries until explicit action', async context => {
  const item = fixture(context);
  await item.controller.connect();
  for (const error of ['Upstream authentication failed (407).', 'self signed certificate']) {
    item.controls.healthError = error;
    await item.controller.check();
    const count = item.calls.length;
    assert.equal(item.controller.state.phase, 'error');
    await wait(35);
    assert.equal(item.calls.length, count);
    assert.equal(item.windows.owned, true);
  }
  item.controls.healthError = null;
  await item.controller.saveSettings({ password: 'corrected-password' });
  await item.controller.connect();
  assert.equal(item.workers[0].config.password, 'corrected-password');
});

test('worker crashes restart the backend without releasing Windows traffic to direct access', async context => {
  const item = fixture(context);
  await item.controller.connect();
  item.workers[0].alive = false;
  item.workers[0].emit('crash', new Error('crashed'));
  assert.equal(item.controller.state.phase, 'reconnecting');
  await wait(40);
  assert.equal(item.workers.length, 2);
  assert.equal(item.controller.state.phase, 'connected');
  assert.equal(item.calls.includes('disable'), false);
  assert.equal(item.windows.owned, true);
});

test('cancellation cannot activate Windows after an in-flight probe', async context => {
  const item = fixture(context);
  item.controls.probeGate = new Promise(resolve => { item.controls.releaseProbe = resolve; });
  const connecting = item.controller.connect();
  for (let attempt = 0; attempt < 100 && !item.calls.includes('probe'); attempt++) await wait(2);
  await item.controller.disconnect();
  await connecting;
  assert.equal(item.calls.includes('enable'), false);
  assert.equal(item.controller.state.phase, 'disconnected');
});

test('restoration failure keeps the app and ownership alive for a later cleanup retry', async context => {
  const item = fixture(context);
  await item.controller.connect();
  item.controls.failDisable = true;
  await assert.rejects(item.controller.disconnect(), /restoration failed/);
  assert.equal(item.lease.held, true);
  assert.equal(item.workers[0].alive, true);
  item.controls.failDisable = false;
  await item.controller.disconnect();
  assert.equal(item.lease.held, false);
});

test('ownership conflicts do not touch Windows or start a proxy', async context => {
  const item = fixture(context);
  item.lease.blocked = true;
  await item.controller.connect();
  assert.equal(item.controller.state.phase, 'error');
  assert.equal(item.workers.length, 0);
  assert.equal(item.calls.includes('enable'), false);
  assert.equal(item.calls.includes('disable'), false);
});

test('stale restoration records recover only when no previous listener exists', async context => {
  const item = fixture(context);
  await item.manager('enable', '127.0.0.1:1080');
  await item.controller.initialize();
  assert.equal(item.windows.recoveryPending, false);
  assert.equal(item.lease.held, false);
  await item.manager('enable', '127.0.0.1:1080');
  item.controller.listener = async () => true;
  await item.controller.initialize();
  assert.equal(item.windows.owned, true);
  assert.match(item.controller.state.error, /already listening/);
});

test('hiding disables traffic sampling while health timers remain active', async context => {
  const item = fixture(context);
  await item.controller.connect();
  item.controller.setVisible(false);
  assert.ok(item.controller.healthTimer);
  assert.equal(item.controller.visible, false);
});

test('failed worker configuration is retried before any Windows activation', async context => {
  const item = fixture(context);
  item.controls.failConfigure = true;
  await item.controller.connect();
  assert.equal(item.controller.state.phase, 'reconnecting');
  assert.equal(item.windows.owned, false);
  item.controls.failConfigure = false;
  await wait(45);
  assert.equal(item.controller.state.phase, 'connected');
  assert.equal(item.workers[0].configurations.length, 1);
  assert.ok(item.calls.filter(call => call === 'configure').length >= 2);
});

test('a failed port change cannot activate Windows on an unconfirmed listener', async context => {
  const item = fixture(context);
  await item.controller.connect();
  await item.controller.saveSettings({ localPort: 2080 });
  item.controls.failConfigure = true;
  await item.controller.connect();
  assert.equal(item.windows.server, '127.0.0.1:1080');
  item.controls.failConfigure = false;
  await wait(45);
  assert.equal(item.workers[0].config.localPort, 2080);
  assert.equal(item.windows.server, '127.0.0.1:2080');
});
