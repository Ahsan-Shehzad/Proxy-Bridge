const net = require('net');
const tls = require('tls');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { performance } = require('perf_hooks');
const { ProxyLease } = require('./ownership');
const { normalizeExclusions, matchesDomain, windowsBypass, ProcessOwner } = require('./routing');

function windowsProxy(action, server, exclusions = { domains: [], apps: [] }) {
  const bypass = windowsBypass(exclusions);
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(__dirname, 'proxy_manager.ps1'), '-Action', action, '-Server', server || '',
      '-Override', bypass.override, '-NoProxy', bypass.noProxy],
    { windowsHide: true, timeout: 15000 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(`Windows proxy update failed: ${stderr.trim() || error.message}`));
      try { resolve(JSON.parse(stdout.replace(/^\uFEFF/, '').trim())); }
      catch { reject(new Error('Windows proxy returned an invalid status.')); }
    });
  });
}

function winhttpBypass(exclusions = { domains: [], apps: [] }, syncExclusions = true, customBypass = '') {
  const base = syncExclusions
    ? windowsBypass(exclusions).override.split(';').filter(Boolean)
    : ['<local>', 'localhost', '127.0.0.1'];
  const extra = typeof customBypass === 'string'
    ? customBypass.split(';').map(item => item.trim()).filter(Boolean)
    : [];
  for (const entry of extra) {
    if (/[\x00-\x1f\x7f"=\s]/.test(entry)) throw new Error('WinHTTP bypass entries cannot contain spaces, quotes, or control characters.');
  }
  return [...new Set([...base, ...extra])].join(';');
}

function winhttpProxy(action, server = '', exclusions = { domains: [], apps: [] }, options = {}) {
  if (!['status', 'enable', 'disable', 'reset'].includes(action)) {
    return Promise.reject(new Error(`Unsupported WinHTTP action: ${action}`));
  }
  if (action === 'enable' && !/^127\.0\.0\.1:\d{1,5}$/.test(server || '')) {
    return Promise.reject(new Error('Invalid local WinHTTP proxy server address.'));
  }
  const syncExclusions = options.syncExclusions !== false;
  const override = action === 'enable' ? winhttpBypass(exclusions, syncExclusions, options.customBypass || '') : '';
  const timeout = action === 'status' ? 15000 : 60000;
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(__dirname, 'winhttp_manager.ps1'), '-Action', action, '-Server', server || '',
      '-Override', override],
    { windowsHide: true, timeout }, (error, stdout, stderr) => {
      if (error) {
        const line = (stderr || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || error.message;
        return reject(new Error(line.includes('WinHTTP') ? line : `WinHTTP update failed: ${line}`));
      }
      try { resolve(JSON.parse(stdout.replace(/^\uFEFF/, '').trim())); }
      catch { reject(new Error('WinHTTP manager returned an invalid status.')); }
    });
  });
}

class ProxyEngine {
  constructor(emit, options = {}) {
    this.emit = emit;
    this.windows = options.windows || windowsProxy;
    this.manageWindows = options.manageWindows !== false;
    this.automaticProbes = options.automaticProbes !== false;
    this.lease = options.lease || new ProxyLease();
    this.probeTarget = new URL(options.probeTarget || 'https://example.com/');
    this.sessionId = crypto.randomUUID();
    this.sequence = 0;
    this.revision = 0;
    this.config = null;
    this.server = null;
    this.windowsState = null;
    this.windowsError = null;
    this.windowsManaged = false;
    this.error = null;
    this.health = { state: 'unchecked', checkedAt: null, error: null };
    this.sockets = new Set();
    this.uploadClosed = 0;
    this.downloadClosed = 0;
    this.queue = Promise.resolve();
    this.monitoring = false;
    this.stopping = false;
    this.probeQueued = false;
    this.cancelProbe = null;
    this.processOwner = options.processOwner || new ProcessOwner();
  }

  enqueue(operation) {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }

  totals() {
    let upload = this.uploadClosed;
    let download = this.downloadClosed;
    for (const socket of this.sockets) {
      upload += socket.bytesRead;
      download += socket.bytesWritten;
    }
    return { upload, download };
  }

  needsCredentials() {
    return !!this.config?.active && (!this.config.username || !this.config.password);
  }

  snapshot() {
    return {
      sessionId: this.sessionId, sequence: ++this.sequence, revision: this.revision,
      running: !!this.server?.listening,
      localPort: this.server?.listening ? this.server.address().port : null,
      active: !!this.config?.active, upstreamHost: this.config?.host || '',
      upstreamPort: this.config?.port || null, upstreamError: this.config?.upstreamError || null,
      autoConfigure: this.config?.autoConfigure ?? true,
      credentialsRequired: this.needsCredentials(),
      windows: this.windowsState, windowsError: this.windowsError,
      health: { ...this.health }, error: this.error, totals: this.totals()
    };
  }

  publish() {
    const status = this.snapshot();
    this.emit({ type: 'status', status });
    return status;
  }

  async readWindows() {
    if (!this.manageWindows) return;
    try {
      this.windowsState = await this.windows('status');
      this.windowsError = null;
    } catch (error) {
      this.windowsState = null;
      this.windowsError = error.message;
    }
  }

  status() {
    return this.enqueue(async () => {
      await this.readWindows();
      return this.publish();
    });
  }

  async listen(port) {
    const server = net.createServer(socket => this.handleClient(socket));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    server.on('error', error => {
      this.error = error.message;
      this.publish();
    });
    return server;
  }

  configure(config, revision) {
    return this.enqueue(async () => {
      config = { ...config, exclusions: normalizeExclusions(config?.exclusions || { domains: [], apps: [] }) };
      if (this.stopping) throw new Error('Native host is shutting down.');
      if (!Number.isInteger(config?.localPort) || config.localPort < 1025 || config.localPort > 65535) {
        throw new Error('Local port must be an integer between 1025 and 65535.');
      }
      if (config.active && (config.scheme !== 'https' || !config.host ||
        !Number.isInteger(config.port) || config.port < 1 || config.port > 65535)) {
        throw new Error('A valid HTTPS upstream proxy is required.');
      }
      if (config.active && config.port === config.localPort &&
        /^(localhost\.?|127\.[\d.]+|\[?::1\]?)$/i.test(config.host)) {
        throw new Error('The upstream cannot point to this bridge itself.');
      }
      const previousConfig = this.config;
      const previousServer = this.server;
      let candidate = previousServer;
      let windowsAttempted = false;
      try {
        if (this.manageWindows) await this.lease.acquire();
        if (!candidate?.listening || candidate.address().port !== config.localPort) {
          candidate = await this.listen(config.localPort);
        }
        const enable = config.active && config.autoConfigure && !config.upstreamError && !!config.username && !!config.password;
        windowsAttempted = this.manageWindows;
        this.windowsManaged = this.manageWindows;
        if (this.manageWindows) this.windowsState = await this.windows(enable ? 'enable' : 'disable', `127.0.0.1:${config.localPort}`, config.exclusions);
        this.windowsError = null;
        if (this.manageWindows && enable && (!this.windowsState.enabled || !this.windowsState.owned ||
          !this.windowsState.environmentMatches || this.windowsState.server !== `127.0.0.1:${config.localPort}`)) {
          throw new Error('Windows did not confirm the requested proxy settings.');
        }
        if (this.manageWindows && !enable && this.windowsState.owned) throw new Error('Windows proxy is still assigned to this bridge.');
        this.config = { ...config };
        this.server = candidate;
        this.revision = revision;
        this.error = null;
        this.health = { state: 'unchecked', checkedAt: null, error: null };
        if (previousServer && candidate !== previousServer) previousServer.close();
        const status = this.publish();
        if (this.monitoring) this.scheduleProbe();
        return status;
      } catch (error) {
        if (candidate && candidate !== previousServer) candidate.close();
        if (windowsAttempted) {
          try {
            const restore = previousConfig?.active && previousConfig.autoConfigure && !previousConfig.upstreamError &&
              !!previousConfig.username && !!previousConfig.password;
            this.windowsState = await this.windows(restore ? 'enable' : 'disable',
              previousConfig ? `127.0.0.1:${previousConfig.localPort}` : '', previousConfig?.exclusions);
            this.windowsError = null;
          } catch (rollbackError) {
            this.windowsState = null;
            this.windowsError = rollbackError.message;
          }
        }
        this.error = error.message;
        this.publish();
        if (!previousConfig && !this.windowsManaged) await this.lease.release();
        throw error;
      }
    });
  }

  handleClient(client) {
    this.sockets.add(client);
    client.once('close', () => {
      this.uploadClosed += client.bytesRead;
      this.downloadClosed += client.bytesWritten;
      this.sockets.delete(client);
    });
    client.on('error', () => {});
    client.setTimeout(10000, () => client.destroy());
    let buffer = Buffer.alloc(0);
    const receive = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) {
        if (buffer.length > 65536) client.destroy();
        return;
      }
      client.pause();
      client.removeListener('data', receive);
      const config = this.config;
      if (!config || config.upstreamError || this.needsCredentials()) {
        client.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        return;
      }
      try {
        const firstEnd = buffer.indexOf('\r\n');
        const [method, target, version] = buffer.toString('latin1', 0, firstEnd).split(' ');
        if (!method || !target || !/^HTTP\/1\.[01]$/.test(version)) throw new Error('Invalid request.');
        let destination;
        let initial;
        if (method === 'CONNECT') {
          destination = new URL(`http://${target}`);
          initial = buffer.subarray(headerEnd + 4);
        } else {
          destination = new URL(target);
          if (destination.protocol !== 'http:') throw new Error('Use CONNECT for HTTPS.');
          const headers = buffer.toString('latin1', firstEnd + 2, headerEnd).split('\r\n')
            .filter(header => !/^proxy-(authorization|connection):/i.test(header));
          initial = Buffer.concat([Buffer.from(`${method} ${destination.pathname}${destination.search} ${version}\r\n${headers.join('\r\n')}\r\n\r\n`, 'latin1'),
            buffer.subarray(headerEnd + 4)]);
        }
        const host = destination.hostname.replace(/^\[|\]$/g, '');
        const port = Number(destination.port || (method === 'CONNECT' ? 443 : 80));
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid destination port.');
        this.route(client, { ...config }, method, host, port, initial);
      } catch {
        client.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      }
    };
    client.on('data', receive);
  }

  async route(client, config, method, host, port, initial) {
    try {
      const rules = config.exclusions || { domains: [], apps: [] };
      let direct = matchesDomain(host, rules.domains);
      if (config.active && !direct && rules.apps.length) {
        const executable = await this.processOwner.lookup(client.remotePort, client.localPort);
        direct = rules.apps.some(app => app.toLowerCase() === executable.toLowerCase());
      }
      if (!client.destroyed) this.forward(client, { ...config, active: config.active && !direct }, method, host, port, initial);
    } catch {
      // With app exclusions enabled, an unknown process must not silently use
      // the VPN. A failed direct connection likewise never retries via VPN.
      if (!client.destroyed) client.end('HTTP/1.1 503 App Identification Unavailable\r\nProxy-Error: Cannot identify app; request blocked to preserve exclusions.\r\nConnection: close\r\n\r\n');
    }
  }

  forward(client, config, method, host, port, initial) {
    const authority = `${host.includes(':') ? `[${host}]` : host}:${port}`;
    const upstream = config.active
      ? tls.connect({ host: config.host, port: config.port,
        servername: net.isIP(config.host) ? undefined : config.host, rejectUnauthorized: true })
      : net.connect({ host, port });
    let established = false;
    const fail = (message, code = 502) => {
      if (!established && !client.destroyed) {
        const safeMessage = message.replace(/[\r\n]/g, ' ').slice(0, 240);
        client.end(`HTTP/1.1 ${code} Proxy Error\r\nProxy-Error: ${safeMessage}\r\nConnection: close\r\n\r\n`);
      } else client.destroy();
      upstream.destroy();
    };
    const pipe = remaining => {
      established = true;
      client.setTimeout(0);
      upstream.setTimeout(0);
      if (method === 'CONNECT') client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (initial.length) upstream.write(initial);
      if (remaining?.length) client.write(remaining);
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    };
    upstream.setTimeout(10000, () => fail('Upstream connection timed out.', 504));
    upstream.on('error', error => fail(error.message));
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => { if (!client.destroyed) client.end(); });
    if (!config.active) upstream.once('connect', () => pipe());
    else {
      upstream.once('secureConnect', () => {
        const auth = Buffer.from(`${config.username}:${config.password}`).toString('base64');
        upstream.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`);
      });
      let headers = Buffer.alloc(0);
      const receive = chunk => {
        headers = Buffer.concat([headers, chunk]);
        const end = headers.indexOf('\r\n\r\n');
        if (end < 0) {
          if (headers.length > 65536) fail('Upstream response headers are too large.');
          return;
        }
        upstream.removeListener('data', receive);
        const response = headers.toString('latin1', 0, end);
        const code = Number(response.match(/^HTTP\/1\.[01] (\d{3})\b/)?.[1]);
        if (code === 200) pipe(headers.subarray(end + 4));
        else fail(code === 407 ? 'Upstream authentication failed (407).' : `Upstream rejected CONNECT (${code || 'invalid response'}).`);
      };
      upstream.on('data', receive);
    }
  }

  scheduleProbe() {
    if (!this.automaticProbes || this.probeQueued || !this.monitoring || this.stopping || this.needsCredentials()) return;
    this.probeQueued = true;
    this.probe(true).catch(() => {}).finally(() => {
      this.probeQueued = false;
      if (this.monitoring && this.health.state === 'unchecked' && this.server?.listening && !this.config?.upstreamError) this.scheduleProbe();
    });
  }

  probe(automatic = false) {
    return this.enqueue(async () => {
      if (this.stopping || (automatic && !this.monitoring)) return this.snapshot();
      if (!this.server?.listening || this.config?.upstreamError || this.needsCredentials()) return this.publish();
      await this.readWindows();
      if (this.stopping || (automatic && !this.monitoring)) return this.snapshot();
      this.health = { ...this.health, state: 'checking', error: null };
      this.publish();
      await new Promise(resolve => {
        const target = this.probeTarget;
        const port = Number(target.port || 443);
        const socket = net.connect({ host: '127.0.0.1', port: this.server.address().port });
        let secure;
        let finished = false;
        const finish = (error, cancelled = false) => {
          if (finished) return;
          finished = true;
          clearTimeout(timeout);
          this.cancelProbe = null;
          secure?.destroy();
          socket.destroy();
          this.health = cancelled ? { state: 'unchecked', checkedAt: null, error: null }
            : { state: error ? 'failed' : 'healthy', checkedAt: new Date().toISOString(), error: error || null };
          resolve();
        };
        const timeout = setTimeout(() => finish('Probe timed out after 5 seconds.'), 5000);
        this.cancelProbe = () => finish(null, true);
        socket.on('error', error => finish(error.message));
        socket.once('connect', () => socket.write(`CONNECT ${target.hostname}:${port} HTTP/1.1\r\nHost: ${target.hostname}:${port}\r\n\r\n`));
        let buffer = Buffer.alloc(0);
        const receive = chunk => {
          buffer = Buffer.concat([buffer, chunk]);
          const end = buffer.indexOf('\r\n\r\n');
          if (end < 0) return;
          socket.removeListener('data', receive);
          const header = buffer.toString('latin1', 0, end);
          if (!/^HTTP\/1\.[01] 200\b/.test(header)) {
            return finish(header.match(/\r\nProxy-Error: ([^\r\n]+)/i)?.[1] || 'Local proxy rejected the connection check.');
          }
          const remaining = buffer.subarray(end + 4);
          if (remaining.length) socket.unshift(remaining);
          secure = tls.connect({ socket, servername: target.hostname, rejectUnauthorized: true }, () => {
            secure.write(`GET ${target.pathname}${target.search} HTTP/1.1\r\nHost: ${target.host}\r\nConnection: close\r\n\r\n`);
          });
          secure.on('error', error => finish(error.message));
          secure.once('end', () => finish('Probe ended before a valid HTTPS response.'));
          let response = '';
          secure.on('data', data => {
            response += data.toString('latin1');
            if (response.includes('\r\n')) {
              const code = Number(response.match(/^HTTP\/1\.[01] (\d{3})\b/)?.[1]);
              finish(code >= 200 && code < 400 ? null : `Probe endpoint returned HTTP ${code || 'invalid response'}.`);
            }
          });
        };
        socket.on('data', receive);
        socket.once('end', () => { if (!secure) finish('Local proxy closed the connection check.'); });
      });
      return this.publish();
    });
  }

  setMonitoring(enabled) {
    if (this.stopping) enabled = false;
    if (this.monitoring === enabled) return this.snapshot();
    this.monitoring = enabled;
    clearInterval(this.trafficTimer);
    clearInterval(this.probeTimer);
    if (enabled) {
      let previous = { ...this.totals(), time: performance.now() };
      this.trafficTimer = setInterval(() => {
        const now = performance.now();
        const totals = this.totals();
        const elapsed = (now - previous.time) / 1000;
        this.emit({ type: 'traffic', sessionId: this.sessionId, time: Date.now(), ...totals,
          uploadRate: Math.max(0, (totals.upload - previous.upload) / elapsed),
          downloadRate: Math.max(0, (totals.download - previous.download) / elapsed) });
        previous = { ...totals, time: now };
      }, 1000);
      if (this.automaticProbes) {
        this.probeTimer = setInterval(() => this.scheduleProbe(), 30000);
        this.scheduleProbe();
      }
    } else this.cancelProbe?.();
    return this.snapshot();
  }

  async shutdown() {
    this.processOwner.close();
    this.stopping = true;
    this.setMonitoring(false);
    await this.queue;
    for (const socket of this.sockets) socket.destroy();
    this.server?.close();
    if (this.windowsManaged) await this.windows('disable');
    await this.lease.release();
  }
}

module.exports = { ProxyEngine, windowsProxy, winhttpProxy, winhttpBypass };
