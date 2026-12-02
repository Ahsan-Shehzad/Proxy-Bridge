const net = require('node:net');
const os = require('node:os');
const crypto = require('node:crypto');

class ProxyLease {
  constructor(name) {
    const identity = crypto.createHash('sha256').update(os.homedir().toLowerCase()).digest('hex').slice(0, 20);
    this.name = name || `\\\\.\\pipe\\LocalProxyBridge-${identity}`;
    this.server = null;
    this.acquiring = null;
  }

  async acquire() {
    if (this.acquiring) return this.acquiring;
    if (this.server) return;
    this.acquiring = new Promise((resolve, reject) => {
      const server = net.createServer(socket => socket.destroy());
      server.once('error', error => {
        server.close();
        reject(new Error(error.code === 'EADDRINUSE' || error.code === 'EACCES'
          ? 'Another Proxy Bridge owns the Windows proxy. Disconnect the desktop app or disable the Chrome bridge extension first.'
          : `Cannot acquire proxy ownership: ${error.message}`));
      });
      server.listen(this.name, () => {
        this.server = server;
        resolve();
      });
    });
    try { await this.acquiring; }
    finally { this.acquiring = null; }
  }

  async release() {
    if (this.acquiring) await this.acquiring.catch(() => {});
    const server = this.server;
    this.server = null;
    if (server) await new Promise(resolve => server.close(resolve));
  }
}

module.exports = { ProxyLease };
