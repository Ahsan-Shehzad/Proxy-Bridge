const http = require('node:http');
const net = require('node:net');

// Exercise the real utility process and packaged PowerShell helper using only
// loopback traffic. The deliberately invalid VPN endpoint must never be used.
async function verifyRouting(worker) {
  let authSeen = false;
  const target = http.createServer((request, response) => {
    authSeen ||= !!request.headers['proxy-authorization'];
    response.end('direct-app-fixture');
  });
  const spare = net.createServer();
  try {
    await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
    await new Promise(resolve => spare.listen(0, '127.0.0.1', resolve));
    const localPort = spare.address().port;
    await new Promise(resolve => spare.close(resolve));
    await worker.request('configure', { revision: 2, config: { active: true, autoConfigure: false, localPort,
      scheme: 'https', host: 'unreachable.invalid', port: 443, username: 'diagnostic-only', password: 'diagnostic-only',
      exclusions: { domains: [], apps: [process.execPath] } } });
    const body = await new Promise((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port: localPort, agent: false,
        path: `http://127.0.0.1:${target.address().port}/`, headers: { 'Proxy-Authorization': 'Basic fixture-only' } }, response => {
        let text = ''; response.on('data', data => text += data); response.on('end', () => resolve(text));
      });
      request.on('error', reject);
      request.setTimeout(7000, () => request.destroy(new Error('Direct app diagnostic timed out.')));
    });
    return { nativeAppExclusion: body === 'direct-app-fixture', directRequestStripsProxyAuth: !authSeen };
  } finally {
    if (spare.listening) await new Promise(resolve => spare.close(resolve));
    await new Promise(resolve => target.close(resolve));
  }
}

module.exports = { verifyRouting };
