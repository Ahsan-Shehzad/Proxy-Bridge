'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ServerMonitor, RECENT_MS } = require('../server-monitor');
const { countryInfo } = require('../../ios/lib/countries');
const { probeServer } = require('../../host/server-probe');
const { EventEmitter } = require('node:events');

function fixture(count = 8) {
  let clock = 100000;
  const controls = { active: 0, maximum: 0, calls: [], block: false, auth: false, credentialFailure: false };
  const locations = Array.from({ length: count }, (_, index) => ({ alias: `in${index}`, location: `India ${index}`,
    country: 'in', pacfile: `https://cachezone.net/in${index}.json` }));
  const catalog = { locations, endpoints: {}, warning: null, async refresh(force) { controls.calls.push(force); },
    async resolve(settings, signal, details) { assert.equal(details, true); return { host: `${settings.location}.cachezone.net`, port: 443, cached: settings.location === 'in1' }; } };
  const monitor = new ServerMonitor({ catalog, countryInfo, now: () => clock,
    getCredentials: async () => { if (controls.credentialFailure) throw new Error('Save your VPN service credentials first.'); return { username: 'fixture-user', password: 'private-fixture-secret' }; },
    probe: async (endpoint, credentials, { signal }) => {
      assert.equal(credentials.password, 'private-fixture-secret');
      controls.active++; controls.maximum = Math.max(controls.maximum, controls.active);
      if (controls.block) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      else await new Promise(resolve => setTimeout(resolve, 2));
      controls.active--;
      return { status: controls.auth ? 'auth-error' : 'available', reason: controls.auth ? 'Login rejected.' : 'HTTPS check passed.', latencyMs: 123, checkedAt: clock };
    }
  });
  return { monitor, controls, catalog, advance: duration => { clock += duration; } };
}

test('server checks refresh all addresses, bound concurrency, and return country names without credentials', async () => {
  const { monitor, controls } = fixture();
  const metadata = []; monitor.on('status', value => metadata.push(value));
  const state = await monitor.start();
  assert.equal(state.phase, 'complete'); assert.equal(state.available, 8); assert.equal(state.completed, 8);
  assert.equal(controls.maximum, 4); assert.deepEqual(controls.calls, [true]);
  assert.equal(state.rows[0].country, 'India'); assert.equal(state.rows[0].flagCode, 'in');
  assert.equal(state.rows[1].cached, true);
  assert.equal(JSON.stringify(metadata).includes('private-fixture-secret'), false);
  assert.equal(JSON.stringify(metadata).includes('fixture-user'), false);
});

test('one-server check tests only its requested alias; stale and changed endpoints are not counted working', async () => {
  const { monitor, advance, catalog } = fixture(3);
  let state = await monitor.start('in1');
  assert.equal(state.available, 1); assert.equal(state.total, 1);
  assert.equal(state.rows[0].status, 'untested');
  advance(RECENT_MS + 1); assert.equal(monitor.snapshot().available, 0);
  state = await monitor.start('in1'); assert.equal(state.available, 1);
  catalog.endpoints.in1 = { host: 'new.cachezone.net', port: 443 };
  assert.equal(monitor.snapshot().rows[1].stale, true);
  assert.equal(monitor.snapshot().available, 0);
});

test('cancellation stops checks, removes in-flight placeholders and permits retry', async () => {
  const { monitor, controls } = fixture(); controls.block = true;
  const pending = monitor.start(); await new Promise(resolve => setTimeout(resolve, 5));
  await assert.rejects(monitor.start(), /already running/);
  monitor.cancel(); const result = await pending;
  assert.equal(result.phase, 'cancelled'); assert.ok(result.rows.every(row => row.status === 'untested'));
  controls.block = false; assert.equal((await monitor.start('in0')).available, 1);
});

test('credential changes discard previous results and prevent late results from reappearing', async () => {
  const { monitor, controls } = fixture();
  await monitor.start('in0'); controls.block = true;
  const pending = monitor.start(); await new Promise(resolve => setTimeout(resolve, 5));
  monitor.invalidate(); await pending;
  assert.equal(monitor.snapshot().phase, 'idle'); assert.equal(monitor.snapshot().available, 0);
  assert.ok(monitor.snapshot().rows.every(row => row.status === 'untested'));
});

test('missing login and rejected authentication stop a scan without retrying every endpoint', async () => {
  const { monitor, controls } = fixture(70);
  controls.credentialFailure = true;
  assert.match((await monitor.start()).error, /credentials/);
  controls.credentialFailure = false; controls.auth = true;
  const result = await monitor.start();
  assert.equal(result.phase, 'error'); assert.match(result.error, /login was rejected/);
  assert.ok(result.completed <= 4); assert.ok(result.rows.some(row => row.status === 'auth-error'));
});

test('unresolved configurations have their own status; invalid identifiers are rejected', async () => {
  const { monitor, catalog } = fixture(1);
  catalog.resolve = async () => { throw new Error('404'); };
  assert.equal((await monitor.start()).rows[0].status, 'config-error');
  await assert.rejects(monitor.start('../config'), /Invalid server/);
});

class Socket extends EventEmitter {
  constructor() { super(); this.writes = []; }
  write(data) { this.writes.push(data); }
  destroy() { this.destroyed = true; }
  unshift() {}
}

function transport({ error, status = 200, targetStatus = 200, targetError, stall = false } = {}) {
  const sockets = []; const options = [];
  const connect = settings => {
    const socket = new Socket(); sockets.push(socket); options.push(settings);
    process.nextTick(() => {
      if (error && !settings.socket) return socket.emit('error', Object.assign(new Error('private underlying error'), { code: error }));
      if (targetError && settings.socket) return socket.emit('error', Object.assign(new Error('private destination error'), { code: targetError }));
      socket.emit('secureConnect');
      if (stall) return;
      if (!settings.socket) socket.emit('data', Buffer.from(`HTTP/1.1 ${status} Response\r\n\r\n`));
      else socket.emit('data', Buffer.from(`HTTP/1.1 ${targetStatus} Response\r\nConnection: close\r\n\r\n`));
    });
    return socket;
  };
  return { connect, sockets, options };
}

const endpoint = { host: 'in1.cachezone.net', port: 443 };
const credentials = { username: 'fixture', password: 'private-fixture-secret' };

test('HTTPS server probe verifies both TLS layers, uses OS lookup and exposes no credentials', async () => {
  const fake = transport(); const result = await probeServer(endpoint, credentials, { connect: fake.connect });
  assert.equal(result.status, 'available');
  assert.ok(fake.options.every(value => value.rejectUnauthorized));
  assert.equal(fake.options[0].host, endpoint.host); assert.equal(fake.options[0].lookup, undefined);
  assert.ok(fake.sockets[0].writes[0].includes('CONNECT example.com:443'));
  assert.equal(JSON.stringify(result).includes(credentials.password), false);
  assert.ok(fake.sockets.every(socket => socket.destroyed));
});

test('probe distinguishes DNS, certificates, authentication, resets, target errors and timeouts', async () => {
  for (const [settings, expected] of [[{ error: 'ENOTFOUND' }, 'dns-error'], [{ error: 'CERT_HAS_EXPIRED' }, 'tls-error'],
    [{ status: 407 }, 'auth-error'], [{ error: 'ECONNRESET' }, 'unavailable'], [{ targetError: 'DEPTH_ZERO_SELF_SIGNED_CERT' }, 'tls-error'],
    [{ targetStatus: 503 }, 'unavailable'], [{ stall: true }, 'timeout']]) {
    const fake = transport(settings); const result = await probeServer(endpoint, credentials, { connect: fake.connect, timeoutMs: 15 });
    assert.equal(result.status, expected); assert.equal(result.reason.includes('private'), false);
  }
});

test('probe cancellation closes sockets and clears the deadline', async () => {
  const controller = new AbortController(); const fake = transport({ stall: true });
  const pending = probeServer(endpoint, credentials, { signal: controller.signal, connect: fake.connect });
  controller.abort(); assert.equal((await pending).status, 'cancelled');
  assert.ok(fake.sockets.every(socket => socket.destroyed));
});

test('country codes produce safe image identifiers, English names, and exported Unicode flags', () => {
  assert.deepEqual(countryInfo('IN'), { code: 'in', name: 'India', flag: '🇮🇳' });
  assert.equal(countryInfo('uk').code, 'gb'); assert.equal(countryInfo('US').flag, '🇺🇸');
  assert.equal(countryInfo('../us').code, 'xx'); assert.equal(countryInfo('zz').code, 'xx');
});
