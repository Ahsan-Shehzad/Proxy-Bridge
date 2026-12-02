const HOST_NAME = 'com.localproxy.bridge';
const DEFAULTS = { username: '', password: '', localPort: 1080, autoConfigure: true };
const popups = new Set();
const pending = new Map();
let nativePort = null;
let connecting = null;
let lastStatus = null;
let revision = 0;
let requestCounter = 0;
let generation = 0;
let reconnectTimer = null;
let reconnectDelay = 5000;
let operations = Promise.resolve();

function publish(message) {
  for (const popup of popups) {
    try { popup.postMessage(message); } catch { popups.delete(popup); }
  }
}

function acceptStatus(status) {
  if (!status) return;
  if (lastStatus?.sessionId === status.sessionId && status.sequence <= lastStatus.sequence) return;
  lastStatus = status;
  publish({ type: 'status', status });
}

function unavailable(error) {
  lastStatus = { running: false, unavailable: true, error, sessionId: null };
  publish({ type: 'status', status: lastStatus });
}

function serialize(operation) {
  const result = operations.then(operation);
  operations = result.catch(() => {});
  return result;
}

function nativeRequest(type, extra = {}) {
  return new Promise((resolve, reject) => {
    if (!nativePort) return reject(new Error('Native host unavailable. Run install.bat, then reload the extension.'));
    const requestId = `${generation}:${++requestCounter}`;
    const timeout = setTimeout(() => {
      pending.delete(requestId);
      const error = new Error('Native host did not confirm the operation. Restart Chrome to reload the host, then retry.');
      reject(error);
      const connection = nativePort;
      nativePort = null;
      connection?.disconnect();
      for (const request of pending.values()) {
        clearTimeout(request.timeout);
        request.reject(error);
      }
      pending.clear();
      unavailable(error.message);
      scheduleReconnect();
    }, 45000);
    pending.set(requestId, { resolve, reject, timeout });
    try { nativePort.postMessage({ type, requestId, ...extra }); }
    catch (error) {
      clearTimeout(timeout);
      pending.delete(requestId);
      reject(error);
    }
  });
}

function chromeProxy() {
  return new Promise((resolve, reject) => {
    chrome.proxy.settings.get({ incognito: false }, configuration => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(configuration.value);
    });
  });
}

function extractProxyDetails(value, localPort) {
  const inactive = { active: false, host: '', port: 0, scheme: 'https', upstreamError: null };
  if (!value || ['direct', 'system'].includes(value.mode)) return inactive;
  if (value.mode !== 'fixed_servers') {
    return { ...inactive, upstreamError: `Chrome proxy mode “${value.mode}” is unsupported. Select a fixed HTTPS SecureProxy server.` };
  }
  const selected = value.rules?.singleProxy || value.rules?.proxyForHttps;
  if (!selected?.host) return { ...inactive, upstreamError: 'Chrome has no HTTPS upstream proxy configured.' };
  const scheme = selected.scheme || 'http';
  const port = selected.port ?? (scheme === 'https' ? 443 : 80);
  if (scheme !== 'https') return { ...inactive, upstreamError: `Upstream protocol “${scheme}” is unsupported. Select an HTTPS SecureProxy server.` };
  if (port === localPort && /^(localhost\.?|127\.[\d.]+|\[?::1\]?)$/i.test(selected.host)) {
    return { ...inactive, upstreamError: 'Chrome points to this bridge itself. Select a remote SecureProxy server.' };
  }
  return { active: true, host: selected.host, port, scheme, upstreamError: null };
}

async function configure(settings) {
  const upstream = extractProxyDetails(await chromeProxy(), settings.localPort);
  return nativeRequest('configure', { revision: ++revision, data: { ...settings, ...upstream } });
}

async function ensureHost() {
  if (connecting) return connecting;
  if (nativePort) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  const currentGeneration = ++generation;
  connecting = (async () => {
    const connection = chrome.runtime.connectNative(HOST_NAME);
    nativePort = connection;
    connection.onMessage.addListener(message => {
      if (nativePort !== connection || generation !== currentGeneration) return;
      if (message.type === 'status_response') {
        for (const request of pending.values()) {
          clearTimeout(request.timeout);
          request.reject(new Error('The old native host is still running. Restart Chrome to load version 1.1.'));
        }
        pending.clear();
        return;
      }
      if (message.type === 'traffic') {
        if (message.sessionId === lastStatus?.sessionId) publish(message);
        return;
      }
      if (message.protocolVersion && message.protocolVersion !== 2) return;
      if (message.status) acceptStatus(message.status);
      if (message.type !== 'response') return;
      const request = pending.get(message.requestId);
      if (!request) return;
      clearTimeout(request.timeout);
      pending.delete(message.requestId);
      if (message.protocolVersion !== 2) request.reject(new Error('Restart Chrome to load the updated native host.'));
      else if (!message.ok) request.reject(new Error(message.error || 'Native host operation failed.'));
      else request.resolve(message.status);
    });
    connection.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message || 'Native host disconnected. Reconnecting…';
      if (nativePort !== connection) return;
      nativePort = null;
      for (const request of pending.values()) {
        clearTimeout(request.timeout);
        request.reject(new Error(reason));
      }
      pending.clear();
      unavailable(reason);
      scheduleReconnect();
    });
    await nativeRequest('status_request');
    const settings = await chrome.storage.local.get(DEFAULTS);
    await configure(settings);
    if (popups.size) await nativeRequest('monitor', { enabled: true });
    reconnectDelay = 5000;
  })();
  try { await connecting; }
  catch (error) {
    nativePort?.disconnect();
    nativePort = null;
    unavailable(error.message);
    scheduleReconnect();
    throw error;
  } finally { connecting = null; }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    serialize(() => ensureHost()).catch(() => {});
  }, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 30000);
}

async function command(request) {
  await ensureHost();
  if (request.type === 'get_state') {
    const status = await nativeRequest('monitor', { enabled: popups.size > 0 });
    return { settings: await chrome.storage.local.get(DEFAULTS), status };
  }
  if (request.type === 'check_connection') return { status: await nativeRequest('probe') };
  const previous = await chrome.storage.local.get(DEFAULTS);
  let settings;
  if (request.type === 'set_auto_configure') {
    if (typeof request.enabled !== 'boolean') throw new Error('Invalid auto-configure setting.');
    settings = { ...previous, autoConfigure: request.enabled };
  } else if (request.type === 'apply_settings') {
    const { username, password, localPort } = request.settings || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      throw new Error('Enter your VPN username and password.');
    }
    if (!Number.isInteger(localPort) || localPort < 1025 || localPort > 65535) {
      throw new Error('Local port must be an integer between 1025 and 65535.');
    }
    settings = { ...previous, username: username.trim(), password, localPort };
  } else throw new Error('Unknown popup command.');
  const status = await configure(settings);
  try { await chrome.storage.local.set(settings); }
  catch (error) {
    await configure(previous);
    throw new Error(`Could not save settings: ${error.message}`);
  }
  return { settings, status };
}

chrome.runtime.onConnect.addListener(popup => {
  if (popup.name !== 'proxy-popup') return;
  popups.add(popup);
  popup.onMessage.addListener(request => {
    serialize(() => command(request)).then(data => {
      try { popup.postMessage({ type: 'response', requestId: request.requestId, ok: true, data }); } catch {}
    }).catch(error => {
      try { popup.postMessage({ type: 'response', requestId: request.requestId, ok: false, error: error.message }); } catch {}
    });
  });
  popup.onDisconnect.addListener(() => {
    popups.delete(popup);
    if (!popups.size && nativePort) nativeRequest('monitor', { enabled: false }).catch(() => {});
  });
});

chrome.proxy.settings.onChange.addListener(() => {
  serialize(async () => {
    await ensureHost();
    await configure(await chrome.storage.local.get(DEFAULTS));
  }).catch(error => {
    if (!nativePort) unavailable(error.message);
    else publish({ type: 'operation_error', error: error.message });
  });
});

function start() { serialize(() => ensureHost()).catch(() => {}); }
chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
start();
