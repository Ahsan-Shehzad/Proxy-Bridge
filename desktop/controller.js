const { EventEmitter } = require('node:events');
const net = require('node:net');
const { validateSettings } = require('./store');

function listenerExists(address) {
  const match = /^127\.0\.0\.1:(\d+)$/.exec(address || '');
  if (!match) return Promise.resolve(false);
  return new Promise(resolve => {
    const socket = net.connect(Number(match[1]), '127.0.0.1');
    const finish = exists => { socket.destroy(); resolve(exists); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(750, () => finish(false));
  });
}

function requiresCorrection(message) {
  return /authentication|407|certificate|cert_|self.signed|altnames|unable to verify|decrypt|encryption|credentials|select a|invalid|must be|another proxy bridge|already listening|windows proxy|windows did not|winhttp|outside cachezone|untrusted/i.test(message);
}

const defaultWinhttp = async () => ({ enabled: false, direct: true, owned: false, recoveryPending: false, server: '', bypassList: '' });

class DesktopController extends EventEmitter {
  constructor({ store, catalog, windows, winhttp = defaultWinhttp, lease, createWorker, startupChanged = () => {}, listener = listenerExists,
    retryDelays = [5000, 10000, 30000], healthDelay = 30000 }) {
    super();
    Object.assign(this, { store, catalog, windows, winhttp, lease, createWorker, startupChanged, listener, retryDelays, healthDelay });
    this.state = { phase: 'disconnected', error: null, engine: null, windows: null, winhttp: null, retryAt: null };
    this.queue = Promise.resolve();
    this.intent = 0;
    this.sequence = 0;
    this.revision = 0;
    this.retryCount = 0;
    this.visible = true;
    this.wantConnected = false;
    this.leaseHeld = false;
    this.windowsTouched = false;
    this.winhttpTouched = false;
    this.worker = null;
    this.activeSession = null;
    this.configuredWorker = null;
    this.configuredSession = null;
    this.pendingChanges = false;
    this.closingWorker = false;
  }

  enqueue(operation) {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }

  snapshot() {
    return { ...this.state, sequence: ++this.sequence, settings: this.store.publicSettings(), catalog: this.catalog.view(),
      activeLocation: this.activeSession?.label || null, pendingChanges: this.pendingChanges,
      canDisconnect: this.wantConnected || this.leaseHeld || !!this.worker };
  }

  publish() { const state = this.snapshot(); this.emit('status', state); return state; }

  clearTimers() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.healthTimer);
    this.state.retryAt = null;
  }

  async takeOwnership() {
    if (!this.leaseHeld) { await this.lease.acquire(); this.leaseHeld = true; }
  }

  async releaseOwnership() {
    await this.lease.release();
    this.leaseHeld = false;
  }

  async restoreWindows() {
    const status = await this.windows('disable');
    this.state.windows = status;
    if (status.owned || status.recoveryPending) throw new Error('Windows proxy restoration was not confirmed. Retry Disconnect before quitting.');
    this.windowsTouched = false;
  }

  async enableWindows() {
    const address = `127.0.0.1:${this.activeSession.config.localPort}`;
    this.windowsTouched = true;
    const status = await this.windows('enable', address, this.activeSession.config.exclusions);
    this.state.windows = status;
    if (!status.enabled || !status.owned || !status.environmentMatches || status.server !== address) {
      throw new Error('Windows did not confirm the requested proxy and CLI settings.');
    }
  }

  winhttpOptions(settings = this.activeSession?.settings || this.store.settings) {
    return { syncExclusions: settings.winhttpSyncExclusions !== false, customBypass: settings.winhttpCustomBypass || '' };
  }

  async enableWinhttp() {
    const address = `127.0.0.1:${this.activeSession.config.localPort}`;
    this.winhttpTouched = true;
    const status = await this.winhttp('enable', address, this.activeSession.config.exclusions, this.winhttpOptions());
    this.state.winhttp = status;
    if (!status.enabled || !status.owned || status.server !== address) {
      throw new Error('Windows did not confirm the requested WinHTTP proxy settings.');
    }
  }

  async restoreWinhttp() {
    const server = this.activeSession ? `127.0.0.1:${this.activeSession.config.localPort}` : (this.state.winhttp?.recoveryServer || '');
    const status = await this.winhttp('disable', server);
    this.state.winhttp = status;
    if (status.owned || status.recoveryPending) {
      throw new Error('WinHTTP proxy restoration was not confirmed. Retry Disconnect before quitting.');
    }
    this.winhttpTouched = false;
  }

  async rollbackWinhttpFailure(touchedBefore, previousWinhttp) {
    try {
      const current = await this.winhttp('status').catch(() => null);
      if (current) this.state.winhttp = current;
      if (touchedBefore && previousWinhttp?.owned && previousWinhttp.server) {
        if (current?.server !== previousWinhttp.server) {
          this.state.winhttp = await this.winhttp('enable', previousWinhttp.server, this.activeSession?.config?.exclusions, this.winhttpOptions());
        }
        this.winhttpTouched = true;
      } else {
        if (current?.recoveryPending || current?.owned) await this.restoreWinhttp();
        this.winhttpTouched = false;
      }
    } catch {
      this.winhttpTouched = touchedBefore;
    }
  }

  async recoverStale() {
    this.state.windows = await this.windows('status');
    this.state.winhttp = await this.winhttp('status').catch(() => null);
    if (!this.state.windows.recoveryPending || this.windowsTouched) return;
    await this.takeOwnership();
    if (await this.listener(this.state.windows.recoveryServer)) {
      await this.releaseOwnership();
      throw new Error('A previous bridge is already listening. Disable the Chrome bridge or quit the other app before connecting.');
    }
    this.windowsTouched = true;
    await this.restoreWindows();
  }

  async initialize() {
    try {
      await this.store.load();
      await this.catalog.load();
      await this.recoverStale();
      if (this.leaseHeld) await this.releaseOwnership();
    } catch (error) { this.state.phase = 'error'; this.state.error = error.message; }
    this.publish();
    this.catalog.refresh().then(() => this.publish()).catch(error => { this.catalog.warning = error.message; this.publish(); });
    return this.snapshot();
  }

  async ensureWorker() {
    if (this.worker?.alive) return;
    const worker = this.createWorker();
    this.worker = worker;
    worker.on('status', ({ status }) => {
      if (this.worker !== worker) return;
      const previous = this.state.engine;
      if (previous?.sessionId === status.sessionId && previous.sequence >= status.sequence) return;
      this.state.engine = status;
      this.publish();
    });
    worker.on('traffic', message => {
      if (this.worker === worker && this.visible && message.sessionId === this.state.engine?.sessionId) this.emit('traffic', message);
    });
    worker.on('crash', error => {
      if (this.worker !== worker || this.closingWorker) return;
      this.worker = null;
      this.configuredWorker = null;
      this.configuredSession = null;
      this.state.engine = null;
      this.state.error = error.message;
      if (this.wantConnected) { this.state.phase = 'reconnecting'; this.scheduleRetry(this.intent); }
      this.publish();
    });
    await worker.ready;
  }

  assertIntent(intent) {
    if (intent !== this.intent || !this.wantConnected) throw new Error('Connection cancelled.');
  }

  connect() {
    const intent = ++this.intent;
    this.wantConnected = true;
    this.clearTimers();
    this.abort?.abort();
    this.worker?.cancel();
    this.state.phase = 'connecting';
    this.state.error = null;
    this.publish();
    return this.enqueue(() => this.attempt(intent, true));
  }

  async attempt(intent, manual = false) {
    if (intent !== this.intent || !this.wantConnected) return this.snapshot();
    this.clearTimers();
    this.state.phase = manual ? 'connecting' : 'reconnecting';
    this.state.error = null;
    this.publish();
    try {
      if (manual || !this.activeSession) {
        const settings = { ...this.store.settings };
        const credentials = await this.store.credentials();
        this.abort = new AbortController();
        if (!settings.manual) await this.catalog.refresh();
        const endpoint = await this.catalog.resolve(settings, this.abort.signal);
        this.assertIntent(intent);
        await this.recoverStale();
        this.assertIntent(intent);
        await this.takeOwnership();
        this.assertIntent(intent);
        const location = this.catalog.locations.find(item => item.alias === settings.location);
        this.activeSession = { settings, config: { ...endpoint, ...credentials, localPort: settings.localPort, active: true, autoConfigure: false, exclusions: settings.exclusions },
          label: settings.manual ? `Manual · ${endpoint.host}` : location?.location || endpoint.host };
      } else if (this.activeSession.settings && !this.activeSession.settings.manual) {
        this.abort = new AbortController();
        await this.catalog.refresh();
        const endpoint = await this.catalog.resolve(this.activeSession.settings, this.abort.signal);
        this.assertIntent(intent);
        if (endpoint.host !== this.activeSession.config.host || endpoint.port !== this.activeSession.config.port) {
          Object.assign(this.activeSession.config, endpoint);
          this.configuredSession = null;
        }
      }
      this.assertIntent(intent);
      await this.ensureWorker();
      this.assertIntent(intent);
      const needsConfiguration = manual || this.configuredWorker !== this.worker || this.configuredSession !== this.activeSession;
      if (needsConfiguration) {
        await this.worker.request('configure', { config: this.activeSession.config, revision: ++this.revision });
        this.configuredWorker = this.worker;
        this.configuredSession = this.activeSession;
        this.pendingChanges = false;
      }
      await this.worker.request('monitor', { enabled: this.visible });
      const status = await this.worker.request('probe');
      this.assertIntent(intent);
      this.state.engine = status;
      if (status.health.state !== 'healthy') throw new Error(status.health.error || 'The HTTPS connection check failed.');
      const previousWindows = this.state.windows;
      const touchedBefore = this.windowsTouched;
      if (this.store.settings.autoConfigure) {
        try { await this.enableWindows(); }
        catch (error) {
          try {
            if (touchedBefore && previousWindows?.owned) {
              this.state.windows = await this.windows('enable', previousWindows.server, this.activeSession.config.exclusions);
            } else await this.restoreWindows();
          } catch (rollback) { throw new Error(`Windows proxy setup failed: ${error.message} Rollback failed: ${rollback.message}`); }
          throw new Error(`Windows proxy setup failed: ${error.message}`);
        }
      }
      else if (this.windowsTouched) await this.restoreWindows();
      else this.state.windows = await this.windows('status');
      this.assertIntent(intent);
      if (this.store.settings.winhttpAutoConfigure) {
        const previousWinhttp = this.state.winhttp;
        const winhttpTouchedBefore = this.winhttpTouched;
        try { await this.enableWinhttp(); }
        catch (error) {
          await this.rollbackWinhttpFailure(winhttpTouchedBefore, previousWinhttp);
          if (!touchedBefore && this.windowsTouched) await this.restoreWindows().catch(() => {});
          throw new Error(`WinHTTP proxy setup failed: ${error.message}`);
        }
      } else if (this.winhttpTouched && this.store.settings.winhttpRestoreOnDisconnect) {
        await this.restoreWinhttp();
      } else {
        this.state.winhttp = await this.winhttp('status').catch(() => this.state.winhttp);
      }
      this.assertIntent(intent);
      this.state.phase = 'connected';
      this.state.error = null;
      this.retryCount = 0;
      this.scheduleHealth(intent);
    } catch (error) {
      if (intent !== this.intent || !this.wantConnected) return this.snapshot();
      this.state.error = error.message;
      if (this.activeSession && !requiresCorrection(error.message)) {
        this.state.phase = 'reconnecting';
        this.scheduleRetry(intent);
      } else {
        this.state.phase = 'error';
        if (!this.worker && !this.windowsTouched && this.leaseHeld) await this.releaseOwnership();
      }
    }
    return this.publish();
  }

  scheduleRetry(intent) {
    if (this.state.retryAt && this.retryTimer) return;
    clearTimeout(this.healthTimer);
    clearTimeout(this.retryTimer);
    if (!this.wantConnected || intent !== this.intent) return;
    const delay = this.retryDelays[Math.min(this.retryCount++, this.retryDelays.length - 1)];
    this.state.retryAt = Date.now() + delay;
    this.retryTimer = setTimeout(() => {
      this.enqueue(() => this.attempt(intent)).catch(error => { this.state.error = error.message; this.publish(); });
    }, delay);
  }

  scheduleHealth(intent) {
    clearTimeout(this.healthTimer);
    this.healthTimer = setTimeout(() => this.check().catch(() => {}), this.healthDelay);
  }

  check() {
    return this.enqueue(async () => {
      const intent = this.intent;
      if (!this.wantConnected || !this.worker?.alive) return this.snapshot();
      this.clearTimers();
      try {
        const status = await this.worker.request('probe');
        this.assertIntent(intent);
        this.state.engine = status;
        this.state.windows = await this.windows('status');
        this.state.winhttp = await this.winhttp('status').catch(() => this.state.winhttp);
        if (status.health.state !== 'healthy') throw new Error(status.health.error || 'The HTTPS check failed.');
        if (this.store.settings.autoConfigure && !this.windowsTouched) await this.enableWindows();
        if (this.store.settings.winhttpAutoConfigure && !this.winhttpTouched) await this.enableWinhttp();
        this.state.phase = 'connected';
        this.state.error = null;
        this.retryCount = 0;
        this.scheduleHealth(intent);
      } catch (error) {
        if (intent !== this.intent || !this.wantConnected) return this.snapshot();
        this.state.error = error.message;
        this.state.phase = requiresCorrection(error.message) ? 'error' : 'reconnecting';
        if (this.state.phase === 'reconnecting') this.scheduleRetry(intent);
      }
      return this.publish();
    });
  }

  disconnect() {
    ++this.intent;
    this.wantConnected = false;
    this.clearTimers();
    this.abort?.abort();
    this.worker?.cancel();
    this.state.phase = 'disconnecting';
    this.publish();
    return this.enqueue(async () => {
      try {
        if (this.windowsTouched) await this.restoreWindows();
        if (this.winhttpTouched) {
          if (this.store.settings.winhttpRestoreOnDisconnect) await this.restoreWinhttp();
          else this.winhttpTouched = false;
        }
        if (this.worker) {
          this.closingWorker = true;
          await this.worker.shutdown();
          this.worker = null;
          this.closingWorker = false;
        }
        if (this.leaseHeld) await this.releaseOwnership();
        this.activeSession = null;
        this.configuredWorker = null;
        this.configuredSession = null;
        this.pendingChanges = false;
        this.state = { phase: 'disconnected', engine: null,
          windows: await this.windows('status').catch(() => null),
          winhttp: await this.winhttp('status').catch(() => null),
          error: null, retryAt: null };
      } catch (error) {
        this.closingWorker = false;
        this.state.phase = 'error';
        this.state.error = `Cleanup failed: ${error.message}`;
        this.publish();
        throw error;
      }
      return this.publish();
    });
  }

  saveSettings(input) {
    return this.enqueue(async () => {
      const previous = this.store.publicSettings();
      validateSettings(input, this.store.settings);
      const startupChanged = Object.hasOwn(input, 'launchAtLogin') && input.launchAtLogin !== previous.launchAtLogin;
      try {
        if (startupChanged) await this.startupChanged(input.launchAtLogin);
        await this.store.save({ ...input, autoConfigure: previous.autoConfigure, winhttpAutoConfigure: previous.winhttpAutoConfigure });
      } catch (error) {
        if (startupChanged) await this.startupChanged(previous.launchAtLogin);
        throw error;
      }
      const winhttpChanged = (this.winhttpTouched || this.store.settings.winhttpAutoConfigure) &&
        ['winhttpSyncExclusions', 'winhttpCustomBypass'].some(key => previous[key] !== this.store.settings[key]);
      const connectionChanged = ['username', 'location', 'manual', 'manualHost', 'manualPort', 'localPort']
        .some(key => previous[key] !== this.store.settings[key]) || JSON.stringify(previous.exclusions) !== JSON.stringify(this.store.settings.exclusions) || winhttpChanged || !!input.password || input.forgetPassword === true;
      if (this.activeSession && connectionChanged) this.pendingChanges = true;
      return this.publish();
    });
  }

  setAutoConfigure(enabled) {
    return this.enqueue(async () => {
      if (typeof enabled !== 'boolean') throw new Error('Invalid Windows proxy preference.');
      const previous = this.store.settings.autoConfigure;
      const touchedBefore = this.windowsTouched;
      try {
        if (this.wantConnected && this.activeSession) {
          if (enabled) {
            if (this.state.phase !== 'connected' || this.state.engine?.health.state !== 'healthy') {
              throw new Error('Verify the connection before enabling the Windows proxy.');
            }
            await this.enableWindows();
          } else if (this.windowsTouched) await this.restoreWindows();
        }
        await this.store.save({ autoConfigure: enabled });
      } catch (error) {
        if (touchedBefore || this.windowsTouched) {
          try {
            if (previous && touchedBefore) await this.enableWindows();
            else await this.restoreWindows();
          } catch (rollback) {
            this.state.error = `Windows proxy rollback failed: ${rollback.message}`;
            this.publish();
          }
        }
        throw error;
      }
      return this.publish();
    });
  }

  setWinhttpAutoConfigure(enabled) {
    return this.enqueue(async () => {
      if (typeof enabled !== 'boolean') throw new Error('Invalid WinHTTP proxy preference.');
      const previousWinhttp = this.state.winhttp;
      const touchedBefore = this.winhttpTouched;
      try {
        if (enabled) {
          if (this.wantConnected && this.activeSession) {
            if (this.state.phase !== 'connected' || this.state.engine?.health.state !== 'healthy') {
              throw new Error('Verify the connection before enabling the WinHTTP proxy.');
            }
            await this.enableWinhttp();
          }
        } else if (this.winhttpTouched || this.state.winhttp?.owned || this.state.winhttp?.recoveryPending) {
          await this.restoreWinhttp();
        }
        await this.store.save({ winhttpAutoConfigure: enabled });
      } catch (error) {
        if (enabled) await this.rollbackWinhttpFailure(touchedBefore, previousWinhttp);
        throw error;
      }
      return this.publish();
    });
  }

  refreshWinhttpStatus() {
    return this.enqueue(async () => {
      this.state.winhttp = await this.winhttp('status');
      return this.publish();
    });
  }

  resetWinhttp() {
    return this.enqueue(async () => {
      this.state.winhttp = await this.winhttp('reset');
      this.winhttpTouched = false;
      if (this.store.settings.winhttpAutoConfigure) await this.store.save({ winhttpAutoConfigure: false });
      return this.publish();
    });
  }

  setVisible(visible) {
    this.visible = !!visible;
    if (this.worker?.alive) this.worker.request('monitor', { enabled: this.visible }).catch(() => {});
  }

  refreshLocations() {
    return this.enqueue(async () => { await this.catalog.refresh(true); return this.publish(); });
  }
}

module.exports = { DesktopController, requiresCorrection, listenerExists };
