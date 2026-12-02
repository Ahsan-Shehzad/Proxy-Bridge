const { EventEmitter } = require('node:events');

class WorkerClient extends EventEmitter {
  constructor(utilityProcess, workerPath, backendPath) {
    super();
    this.pending = new Map();
    this.counter = 0;
    this.alive = true;
    this.expectedExit = false;
    this.child = utilityProcess.fork(workerPath, [backendPath, String(process.pid)], { serviceName: 'Proxy Bridge Network', stdio: 'ignore' });
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.ready.catch(() => {});
    this.readyTimeout = setTimeout(() => { this.child.kill(); }, 15000);
    this.child.on('message', message => {
      if (message.type === 'ready') { clearTimeout(this.readyTimeout); this.readyResolve(); }
      else if (message.type === 'response') {
        const pending = this.pending.get(message.requestId);
        if (!pending) return;
        this.pending.delete(message.requestId);
        clearTimeout(pending.timeout);
        if (message.ok) pending.resolve(message.status);
        else pending.reject(new Error(message.error));
      } else if (message.type === 'status' || message.type === 'traffic') this.emit(message.type, message);
    });
    this.child.on('exit', () => {
      this.alive = false;
      clearTimeout(this.readyTimeout);
      const error = new Error('The proxy network process stopped.');
      this.readyReject(error);
      for (const pending of this.pending.values()) { clearTimeout(pending.timeout); pending.reject(error); }
      this.pending.clear();
      if (!this.expectedExit) this.emit('crash', error);
    });
  }

  async request(type, extra = {}) {
    await this.ready;
    if (!this.alive) throw new Error('The proxy network process is unavailable.');
    const requestId = ++this.counter;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('The proxy network process did not respond.'));
        this.child.kill();
      }, 15000);
      this.pending.set(requestId, { resolve, reject, timeout });
      this.child.postMessage({ type, requestId, ...extra });
    });
  }

  cancel() { if (this.alive) this.child.postMessage({ type: 'cancel' }); }

  async shutdown() {
    this.expectedExit = true;
    this.cancel();
    if (this.alive) await this.request('shutdown');
  }
}

module.exports = { WorkerClient };
