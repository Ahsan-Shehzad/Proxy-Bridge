const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { ProxyEngine } = require('../../host/proxy');
const { ProxyLease } = require('../../host/ownership');

test('network-only mode forwards data and never reads or writes Windows settings', async context => {
  const target = http.createServer((request, response) => response.end('network-only'));
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const engine = new ProxyEngine(() => {}, { manageWindows: false, automaticProbes: false,
    windows: async () => { throw new Error('Windows must never be touched'); } });
  context.after(async () => { await engine.shutdown(); await new Promise(resolve => target.close(resolve)); });
  const temporary = net.createServer();
  await new Promise(resolve => temporary.listen(0, '127.0.0.1', resolve));
  const port = temporary.address().port;
  await new Promise(resolve => temporary.close(resolve));
  await engine.configure({ localPort: port, active: false }, 1);
  const result = await new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path: `http://127.0.0.1:${target.address().port}/`, agent: false }, response => {
      let body = ''; response.on('data', chunk => { body += chunk; }); response.on('end', () => resolve(body));
    }); request.on('error', reject);
  });
  assert.equal(result, 'network-only');
  assert.equal((await engine.status()).windows, null);
  engine.setMonitoring(true);
  assert.equal(engine.probeTimer, undefined);
  engine.setMonitoring(false);
});

test('the per-user named pipe excludes a second owner and releases cleanly', async context => {
  const name = `\\\\.\\pipe\\LocalProxyBridge-test-${crypto.randomUUID()}`;
  const first = new ProxyLease(name);
  const second = new ProxyLease(name);
  context.after(async () => { await first.release(); await second.release(); });
  await first.acquire();
  await assert.rejects(second.acquire(), /Another Proxy Bridge/);
  await first.release();
  await second.acquire();
});

test('native host mode retains confirmed Windows reconciliation and ownership cleanup', async context => {
  const calls = [];
  const temporary = net.createServer();
  await new Promise(resolve => temporary.listen(0, '127.0.0.1', resolve));
  const port = temporary.address().port;
  await new Promise(resolve => temporary.close(resolve));
  const engine = new ProxyEngine(() => {}, { automaticProbes: false,
    lease: { acquire: async () => calls.push('acquire'), release: async () => calls.push('release') },
    windows: async (action, server) => {
      calls.push(action);
      return { enabled: action === 'enable', owned: action === 'enable', environmentMatches: action === 'enable', server };
    } });
  context.after(() => engine.shutdown());
  const config = { localPort: port, active: true, scheme: 'https', host: 'proxy.example', port: 443,
    username: 'test', password: 'test', autoConfigure: true };
  assert.equal((await engine.configure(config, 1)).windows.owned, true);
  assert.equal((await engine.configure({ ...config, autoConfigure: false }, 2)).windows.owned, false);
  assert.ok(calls.indexOf('acquire') < calls.indexOf('enable'));
  await engine.shutdown();
  assert.equal(calls.at(-1), 'release');
});
