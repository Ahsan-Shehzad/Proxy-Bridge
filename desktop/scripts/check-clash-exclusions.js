// Optional integration check against an installed Mihomo core. All proxy/target
// sockets and fixture credentials stay on loopback; no VPN login is used.
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { buildProfile } = require('../../clash/lib/profile');
const yaml = require('js-yaml');

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  const executable = process.argv[2] || 'C:\\Program Files\\Clash Verge\\verge-mihomo.exe';
  const directory = path.resolve(__dirname, '..', 'test-output', 'clash-exclusions');
  await fs.mkdir(directory, { recursive: true });
  const target = http.createServer((request, response) => response.end('direct-fixture'));
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const results = [];
  try {
    for (const scenario of ['domain', 'app', 'no-exclusion']) {
      const exclusions = { domains: scenario === 'domain' ? ['direct.test'] : [], apps: scenario === 'app' ? [process.execPath] : [] };
      const profile = buildProfile([{ alias: 'in1', country: 'in', continent: 'Asia', location: 'Fixture',
        pacfile: 'https://cachezone.net/fixture.json', host: 'in1.cachezone.net', port: 443, scheme: 'https' }],
      { username: 'fixture-only', password: 'fixture-only' }, { exclusions });
      const config = yaml.load(profile.text);
      const mixedPort = await freePort();
      config['mixed-port'] = mixedPort;
      config.dns.enable = false;
      config.hosts = { 'direct.test': '127.0.0.1' };
      config['log-level'] = 'info';
      config.proxies[0].server = '127.0.0.1';
      config.proxies[0].port = await freePort();
      const filename = path.join(directory, `${scenario}.yaml`);
      await fs.writeFile(filename, yaml.dump(config));
      const child = spawn(executable, ['-d', directory, '-f', filename], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let log = '';
      child.stdout.on('data', chunk => log += chunk);
      child.stderr.on('data', chunk => log += chunk);
      try {
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => { clearInterval(interval); reject(new Error('Core startup timed out.')); }, 5000);
          const interval = setInterval(() => {
            if (/Mixed\(http\+socks\) proxy listening/i.test(log) && /Start initial compatible provider VPNAC/.test(log) && /Start initial compatible provider default/.test(log)) {
              clearTimeout(timeout); clearInterval(interval); setTimeout(resolve, 150);
            }
            else if (child.exitCode !== null) { clearTimeout(timeout); clearInterval(interval); reject(new Error('Core exited.')); }
          }, 20);
          child.once('error', error => { clearTimeout(timeout); clearInterval(interval); reject(error); });
        });
        const body = await new Promise((resolve, reject) => {
          const authority = `${scenario === 'domain' ? 'direct.test' : '127.0.0.1'}:${target.address().port}`;
          const request = http.get({ host: '127.0.0.1', port: mixedPort, path: `http://${authority}/`, headers: { Host: authority }, agent: false }, response => {
            let text = ''; response.on('data', chunk => text += chunk); response.on('end', () => resolve(text));
          });
          request.on('error', reject);
          request.setTimeout(5000, () => request.destroy(new Error('Core request timed out.')));
        });
        const success = scenario === 'no-exclusion' ? body !== 'direct-fixture' : body === 'direct-fixture';
        const matchedRule = scenario === 'app' ? /match ProcessPath.*using DIRECT/i.test(log) :
          scenario === 'domain' ? /match DomainSuffix.*using DIRECT/i.test(log) : /VPNAC|dial.*error/i.test(log);
        results.push({ scenario, success, matchedRule, response: body.slice(0, 240) });
        await fs.writeFile(path.join(directory, `${scenario}.log`), log);
      } finally { const exited = once(child, 'exit'); child.kill(); await exited; }
    }
  } finally { await new Promise(resolve => target.close(resolve)); }
  await fs.writeFile(path.join(directory, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results));
  if (!results.every(result => result.success && result.matchedRule)) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
