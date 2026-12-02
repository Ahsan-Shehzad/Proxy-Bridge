const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const { normalizeExclusions, matchesDomain, windowsBypass, defaultExclusions } = require('../exclusions');
const { ProcessOwner } = require('../../host/routing');
const { ProxyEngine } = require('../../host/proxy');
const { validateSettings } = require('../store');

test('URLs normalize to boundary-matched domains; executable paths never accept arguments or rule injection', () => {
  const rules = normalizeExclusions({ domains: ['https://PINTIA.cn/problem?a=1', '*.pintia.cn', '例子.中国'], apps: ['C:/Apps/CXStudy.exe', 'c:\\apps\\cxstudy.exe'] });
  assert.deepEqual(rules.domains, ['pintia.cn', 'xn--fsqu00a.xn--fiqs8s']);
  assert.equal(rules.apps.length, 1);
  for (const host of ['pintia.cn', 'a.pintia.cn', 'PINTIA.CN.']) assert.equal(matchesDomain(host, rules.domains), true);
  for (const host of ['evilpintia.cn', 'pintia.cn.evil.test']) assert.equal(matchesDomain(host, rules.domains), false);
  for (const domain of ['*', 'cn', 'bad.test,DIRECT', 'https://u:p@pintia.cn', 'pintia.cn\nother.test'])
    assert.throws(() => normalizeExclusions({ domains: [domain], apps: [] }));
  for (const app of ['cxstudy.exe', 'C:\\a.exe --arg', 'C:\\a,REJECT.exe', 'C:\\*.exe', 'C:\\a.exe\n'])
    assert.throws(() => normalizeExclusions({ domains: [], apps: [app] }));
});

test('settings migration installs requested defaults, allows clearing them, and emits Windows/CLI bypass patterns', () => {
  assert.deepEqual(validateSettings({}).exclusions, defaultExclusions());
  assert.deepEqual(validateSettings({ exclusions: { domains: [], apps: [] } }).exclusions, { domains: [], apps: [] });
  const bypass = windowsBypass({ domains: ['pintia.cn'], apps: [] });
  assert.ok(bypass.override.endsWith(';pintia.cn;*.pintia.cn'));
  assert.ok(bypass.noProxy.endsWith(',pintia.cn,.pintia.cn'));
});

test('route chooses domain and exact executable DIRECT before VPN; unknown app blocks rather than proxies', async () => {
  let identified = 'C:\\Apps\\Other.exe';
  let lookups = 0;
  const engine = new ProxyEngine(() => {}, { manageWindows: false,
    processOwner: { lookup: async () => { lookups++; if (!identified) throw new Error('unavailable'); return identified; }, close() {} } });
  const forwarded = [];
  engine.forward = (client, config) => forwarded.push(config.active);
  const client = { destroyed: false, remotePort: 12345, localPort: 1080, end(text) { this.response = text; } };
  const config = { active: true, exclusions: { domains: ['pintia.cn'], apps: ['C:\\Apps\\CXStudy.exe'] } };
  await engine.route(client, config, 'CONNECT', 'pintia.cn', 443, Buffer.alloc(0));
  assert.equal(lookups, 0);
  await engine.route(client, config, 'CONNECT', 'example.com', 443, Buffer.alloc(0));
  identified = 'c:\\apps\\cxstudy.exe';
  await engine.route(client, config, 'CONNECT', 'other.test', 443, Buffer.alloc(0));
  identified = null;
  await engine.route(client, config, 'CONNECT', 'other.test', 443, Buffer.alloc(0));
  assert.deepEqual(forwarded, [false, true, false]);
  assert.match(client.response, /^HTTP\/1.1 503/);
  assert.match(client.response, /blocked to preserve exclusions/);
  await engine.shutdown();
});

test('excluded HTTP and CONNECT traffic reaches local destination even when VPN endpoint is unavailable', async t => {
  const target = http.createServer((req, res) => res.end('direct-success'));
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const temporary = net.createServer();
  await new Promise(resolve => temporary.listen(0, '127.0.0.1', resolve));
  const localPort = temporary.address().port;
  await new Promise(resolve => temporary.close(resolve));
  const engine = new ProxyEngine(() => {}, { manageWindows: false, automaticProbes: false });
  t.after(async () => { await engine.shutdown(); await new Promise(resolve => target.close(resolve)); });
  await engine.configure({ localPort, active: true, host: 'unreachable.invalid', port: 443, scheme: 'https', username: 'fixture', password: 'fixture',
    exclusions: { domains: ['127.0.0.1'], apps: [] } }, 1);
  const result = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: localPort, path: `http://127.0.0.1:${target.address().port}/`, agent: false }, res => {
      let text = ''; res.on('data', data => text += data); res.on('end', () => resolve(text));
    }).on('error', reject);
  });
  assert.equal(result, 'direct-success');
  const response = await new Promise((resolve, reject) => {
    const socket = net.connect(localPort, '127.0.0.1');
    let data = ''; socket.on('error', reject); socket.on('data', chunk => data += chunk);
    socket.on('end', () => resolve(data));
    socket.on('connect', () => socket.write(`CONNECT 127.0.0.1:${target.address().port} HTTP/1.1\r\n\r\nGET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`));
  });
  assert.match(response, /200 Connection Established/);
  assert.match(response, /direct-success/);
});

test('Windows process helper identifies the real loopback socket owner without elevation', { skip: process.platform !== 'win32' }, async t => {
  const owner = new ProcessOwner();
  const server = net.createServer();
  let accepted;
  const connected = new Promise(resolve => server.once('connection', socket => { accepted = socket; resolve(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = net.connect(server.address().port, '127.0.0.1');
  t.after(async () => { owner.close(); accepted?.destroy(); client.destroy(); await new Promise(resolve => server.close(resolve)); });
  await connected;
  const executable = await owner.lookup(accepted.remotePort, accepted.localPort);
  assert.equal(executable.toLowerCase(), process.execPath.toLowerCase());
  await assert.rejects(owner.lookup(1, 1), /Cannot identify/);
});
