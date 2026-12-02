'use strict';

const { EventEmitter } = require('node:events');
const RECENT_MS = 15 * 60 * 1000;

class ServerMonitor extends EventEmitter {
  constructor({ catalog, getCredentials, probe, countryInfo, now = Date.now }) {
    super();
    Object.assign(this, { catalog, getCredentials, probe, countryInfo, now });
    this.results = new Map();
    this.sequence = 0;
    this.generation = 0;
    this.job = null;
    this.state = { phase: 'idle', completed: 0, total: 0, error: null };
  }

  snapshot() {
    const rows = this.catalog.locations.map(location => {
      const country = this.countryInfo(location.country);
      const result = this.results.get(location.alias);
      const known = this.catalog.endpoints?.[location.alias];
      const changed = result?.host && known && (known.host !== result.host || known.port !== result.port);
      const stale = !!result?.checkedAt && (this.now() - result.checkedAt > RECENT_MS || !!changed || result.configUrl !== location.pacfile);
      return { alias: location.alias, location: location.location, country: country.name, flagCode: country.code,
        ...(result || { status: 'untested', reason: 'Not checked in this app session.', checkedAt: null }), stale };
    });
    return { ...this.state, sequence: this.sequence, catalogWarning: this.catalog.warning || null,
      rows, available: rows.filter(row => row.status === 'available' && !row.stale).length };
  }

  publish(patch = {}) {
    Object.assign(this.state, patch);
    ++this.sequence;
    const snapshot = this.snapshot();
    this.emit('status', snapshot);
    return snapshot;
  }

  start(alias) {
    if (alias !== undefined && (typeof alias !== 'string' || !/^[a-z\d_-]{1,80}$/i.test(alias))) return Promise.reject(new Error('Invalid server identifier.'));
    if (this.job) return Promise.reject(new Error('A server check is already running.'));
    const job = { abort: new AbortController(), generation: this.generation, done: null, authenticationFailed: false };
    this.job = job;
    this.publish({ phase: 'refreshing', completed: 0, total: 0, error: null });
    job.done = this.run(job, alias);
    return job.done;
  }

  async run(job, alias) {
    let credentials;
    try {
      // Refresh bypasses the 24-hour list cache; resolve() refreshes each actual
      // server address separately, with a validated offline fallback.
      await this.catalog.refresh(true);
      if (job.abort.signal.aborted) throw new Error('Check cancelled.');
      const locations = this.catalog.locations.filter(location => alias === undefined || location.alias === alias);
      if (!locations.length) throw new Error('No matching server is in the current provider catalogue.');
      credentials = await this.getCredentials();
      if (job.abort.signal.aborted) throw new Error('Check cancelled.');
      this.publish({ phase: 'checking', total: locations.length });
      let index = 0;
      let completed = 0;
      const worker = async () => {
        while (index < locations.length && !job.abort.signal.aborted) {
          const location = locations[index++];
          const previous = this.results.get(location.alias);
          this.results.set(location.alias, { ...previous, status: 'checking', reason: 'Resolving and checking HTTPS…' });
          this.publish();
          let endpoint;
          let result;
          try {
            endpoint = await this.catalog.resolve({ manual: false, location: location.alias }, job.abort.signal, true);
            if (job.abort.signal.aborted) break;
            result = await this.probe(endpoint, credentials, { signal: job.abort.signal });
          } catch {
            if (job.abort.signal.aborted) break;
            result = { status: 'config-error', reason: 'Cannot load a validated HTTPS address for this location.', checkedAt: this.now(), latencyMs: null };
          }
          if (job.abort.signal.aborted || job.generation !== this.generation) break;
          this.results.set(location.alias, { ...result, host: endpoint?.host || null, port: endpoint?.port || null,
            cached: !!endpoint?.cached, configUrl: location.pacfile });
          this.publish({ completed: ++completed });
          if (result.status === 'auth-error') {
            job.authenticationFailed = true;
            job.abort.abort();
          }
        }
      };
      await Promise.allSettled(Array.from({ length: Math.min(4, locations.length) }, worker));
      if (job.authenticationFailed) this.publish({ phase: 'error', error: 'VPN service login was rejected. Update your saved credentials before checking more servers.' });
      else this.publish({ phase: job.abort.signal.aborted ? 'cancelled' : 'complete' });
    } catch (error) {
      this.publish({ phase: job.abort.signal.aborted ? 'cancelled' : 'error', error: job.abort.signal.aborted ? null : error.message });
    } finally {
      if (credentials) credentials.password = '';
      for (const [key, result] of this.results) if (result.status === 'checking') this.results.delete(key);
      if (this.job === job) this.job = null;
      if (job.generation !== this.generation) this.publish({ phase: 'idle', error: null });
      else if (['refreshing', 'checking', 'cancelling'].includes(this.state.phase)) this.publish({ phase: 'cancelled' });
      else this.publish();
    }
    return this.snapshot();
  }

  cancel() {
    if (this.job) { this.job.abort.abort(); this.publish({ phase: 'cancelling' }); }
    return this.snapshot();
  }

  invalidate() {
    ++this.generation;
    this.results.clear();
    this.cancel();
    return this.publish(this.job ? {} : { phase: 'idle', error: null });
  }

  async stop() { this.cancel(); await this.job?.done; }
}

module.exports = { ServerMonitor, RECENT_MS };
