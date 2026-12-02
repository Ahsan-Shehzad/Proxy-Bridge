'use strict';

const tls = require('node:tls');

// An isolated HTTPS check through a remote HTTPS CONNECT proxy. No listener,
// Windows settings, cached IP addresses, or direct fallback are involved.
function probeServer(endpoint, credentials, { signal, timeoutMs = 10000, connect = tls.connect,
  target = new URL('https://example.com/') } = {}) {
  return new Promise(resolve => {
    const started = Date.now();
    let upstream;
    let secure;
    let stage = 'proxy';
    let finished = false;
    let timer;
    function finish(status, reason, code = null) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      secure?.destroy();
      upstream?.destroy();
      resolve({ status, reason, code, latencyMs: status === 'available' ? Date.now() - started : null, checkedAt: Date.now() });
    }
    const abort = () => finish('cancelled', 'Check cancelled.');
    const error = failure => {
      const code = failure.code || '';
      if (/ENOTFOUND|EAI_AGAIN|EAI_FAIL/.test(code)) finish('dns-error', 'System DNS could not resolve the VPN server.', code);
      else if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) finish('tls-error', stage === 'proxy'
        ? 'VPN server certificate verification failed.' : 'HTTPS destination certificate verification failed.', code);
      else if (code === 'ETIMEDOUT') finish('timeout', 'Connection timed out.', code);
      else finish('unavailable', stage === 'proxy' ? 'VPN server connection failed.' : 'HTTPS request through the VPN failed.', /^[A-Z0-9_]{1,80}$/.test(code) ? code : null);
    };
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => finish('timeout', `HTTPS check exceeded ${timeoutMs / 1000} seconds.`), timeoutMs);
    try {
      // Leaving lookup to Node uses the operating system resolver and automatic
      // address-family selection, exactly like the main proxy engine.
      upstream = connect({ host: endpoint.host, port: endpoint.port, servername: endpoint.host, rejectUnauthorized: true });
      upstream.on('error', error);
      upstream.once('end', () => { if (!secure) finish('unavailable', 'VPN server closed the connection before CONNECT completed.'); });
      upstream.once('secureConnect', () => {
        const authority = `${target.hostname}:${target.port || 443}`;
        const authentication = Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64');
        upstream.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Authorization: Basic ${authentication}\r\n\r\n`);
      });
      let header = Buffer.alloc(0);
      const receive = chunk => {
        header = Buffer.concat([header, chunk]);
        if (header.length > 65536) return finish('unavailable', 'VPN server response headers were too large.');
        const end = header.indexOf('\r\n\r\n');
        if (end < 0) return;
        upstream.removeListener('data', receive);
        const status = Number(header.toString('latin1', 0, end).match(/^HTTP\/1\.[01] (\d{3})\b/)?.[1]);
        if (status === 407) return finish('auth-error', 'VPN service credentials were rejected (407).', 'HTTP_407');
        if (status !== 200) return finish('unavailable', `VPN server rejected CONNECT (${status || 'invalid response'}).`);
        if (signal?.aborted) return abort();
        const remaining = header.subarray(end + 4);
        if (remaining.length) upstream.unshift(remaining);
        stage = 'destination';
        try {
          secure = connect({ socket: upstream, servername: target.hostname, rejectUnauthorized: true });
          secure.on('error', error);
          secure.once('end', () => finish('unavailable', 'HTTPS destination closed before returning a response.'));
          secure.once('secureConnect', () => secure.write(`GET ${target.pathname}${target.search} HTTP/1.1\r\nHost: ${target.host}\r\nConnection: close\r\n\r\n`));
          let response = '';
          secure.on('data', data => {
            response += data.toString('latin1');
            const line = response.indexOf('\r\n');
            if (line < 0) {
              if (response.length > 8192) finish('unavailable', 'Invalid HTTPS response.');
              return;
            }
            const code = Number(response.slice(0, line).match(/^HTTP\/1\.[01] (\d{3})\b/)?.[1]);
            if (code >= 200 && code < 400) finish('available', 'Authenticated HTTPS check passed.');
            else finish('unavailable', `HTTPS check returned ${code || 'an invalid response'}.`);
          });
        } catch (failure) { error(failure); }
      };
      upstream.on('data', receive);
    } catch (failure) { error(failure); }
  });
}

module.exports = { probeServer };
