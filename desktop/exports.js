'use strict';

const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs/promises');

const FORMATS = Object.freeze({
  shadowrocket: { title: 'Shadowrocket', filename: 'VPNAC-Shadowrocket.conf', extensions: ['conf'] },
  clash: { title: 'Clash Verge Rev', filename: 'VPNAC-Clash.yaml', extensions: ['yaml', 'yml'] }
});

function loadRuntime(root) {
  return {
    Catalog: require(path.join(root, 'clash', 'lib', 'catalog.js')).Catalog,
    exportProfile: require(path.join(root, 'ios', 'export-shadowrocket.js')).exportProfile,
    builders: {
      shadowrocket: require(path.join(root, 'ios', 'lib', 'profile.js')).buildProfile,
      clash: require(path.join(root, 'clash', 'lib', 'profile.js')).buildProfile
    },
    countryInfo: require(path.join(root, 'ios', 'lib', 'countries.js')).countryInfo
  };
}

class ExportManager extends EventEmitter {
  constructor({ runtimeRoot, directory, documentsDirectory, chooseFile, getCredentials, getExclusions, revealFile, runtime }) {
    super();
    Object.assign(this, { runtimeRoot, directory, documentsDirectory, chooseFile, getCredentials, revealFile });
    this.runtime = runtime;
    this.getExclusions = getExclusions;
    this.job = null;
    this.sequence = 0;
    this.state = { phase: 'idle', format: null, completed: 0, total: 0, error: null, warnings: [], saved: {} };
  }

  snapshot() {
    return { ...this.state, sequence: this.sequence, warnings: [...this.state.warnings],
      saved: Object.fromEntries(Object.entries(this.state.saved).map(([key, value]) => [key, { ...value }])) };
  }

  publish(patch = {}) {
    Object.assign(this.state, patch);
    ++this.sequence;
    const snapshot = this.snapshot();
    this.emit('status', snapshot);
    return snapshot;
  }

  start(format) {
    if (!Object.hasOwn(FORMATS, format)) return Promise.reject(new Error('Unknown export format.'));
    if (this.job) return Promise.reject(new Error('An export is already running.'));
    const job = { abort: new AbortController(), done: null };
    this.job = job;
    this.publish({ phase: 'choosing', format, completed: 0, total: 0, error: null, warnings: [] });
    job.done = this.run(format, job);
    return job.done;
  }

  async run(format, job) {
    const definition = FORMATS[format];
    try {
      const selection = await this.chooseFile({ title: `Export ${definition.title} configuration`,
        defaultPath: this.state.saved[format]?.path || path.join(this.documentsDirectory, definition.filename),
        buttonLabel: 'Export', filters: [{ name: `${definition.title} configuration`, extensions: definition.extensions }] });
      if (selection.canceled || !selection.filePath || job.abort.signal.aborted) {
        this.publish({ phase: 'cancelled' });
        return this.snapshot();
      }
      let filename = selection.filePath;
      if (!path.extname(filename)) filename += `.${definition.extensions[0]}`;
      if (!definition.extensions.includes(path.extname(filename).slice(1).toLowerCase())) {
        throw new Error(`Choose a .${definition.extensions[0]} filename for this export.`);
      }
      this.runtime ||= loadRuntime(this.runtimeRoot);
      const exclusions = format === 'clash' ? await this.getExclusions?.() : undefined;
      this.publish({ phase: 'fetching' });
      const result = await this.runtime.exportProfile({
        catalog: new this.runtime.Catalog(path.join(this.directory, 'export-cache')),
        output: filename, profileBuilder: (entries, credentials, options) => this.runtime.builders[format](entries, credentials, { ...options, exclusions }), signal: job.abort.signal,
        progress: (completed, total) => this.publish({ completed, total }),
        getCredentials: async () => {
          const credentials = await this.getCredentials();
          if (job.abort.signal.aborted) { credentials.password = ''; throw new Error('Export cancelled.'); }
          this.publish({ phase: 'saving' });
          return credentials;
        }
      });
      this.publish({ phase: 'complete', warnings: result.warnings,
        saved: { ...this.state.saved, [format]: { path: result.output, count: result.count,
          selected: result.selected, exportedAt: Date.now() } } });
    } catch (error) {
      this.publish({ phase: job.abort.signal.aborted ? 'cancelled' : 'error',
        error: job.abort.signal.aborted ? null : error.message });
    } finally { if (this.job === job) this.job = null; }
    return this.snapshot();
  }

  cancel() {
    if (this.job && ['choosing', 'fetching'].includes(this.state.phase)) {
      this.job.abort.abort();
      this.publish({ phase: 'cancelling' });
    }
    return this.snapshot();
  }

  async stop() {
    this.cancel();
    await this.job?.done;
  }

  async reveal(format) {
    if (!Object.hasOwn(FORMATS, format)) throw new Error('Unknown export format.');
    const filename = this.state.saved[format]?.path;
    if (!filename) throw new Error('Export a configuration first.');
    try { await fs.access(filename); } catch { throw new Error('The exported file has been moved or deleted.'); }
    this.revealFile(filename);
    return true;
  }
}

module.exports = { ExportManager, FORMATS, loadRuntime };
