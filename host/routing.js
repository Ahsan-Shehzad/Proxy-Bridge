'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const local = path.join(__dirname, '..', 'ios', 'lib', 'exclusions.js');
const exclusions = require(fs.existsSync(local) ? local : path.join(__dirname, '..', 'exporters', 'ios', 'lib', 'exclusions.js'));

// Query only the owner of the accepted loopback TCP connection. No process
// enumeration, command lines, credentials, or browsing history are collected.
class ProcessOwner {
  constructor() { this.pending = new Map(); this.sequence = 0; this.child = null; }
  lookup(clientPort, proxyPort) {
    if (this.closed) return Promise.reject(new Error('App identification has stopped.'));
    if (process.platform !== 'win32') return Promise.reject(new Error('App exclusions require Windows.'));
    if (this.pending.size >= 128) return Promise.reject(new Error('App identification is busy.'));
    if (!this.child) {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'process-owner.ps1')],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      this.child = child;
      const lines = createInterface({ input: child.stdout });
      lines.on('line', line => {
        try {
          const value = JSON.parse(line);
          const task = this.pending.get(value.id);
          if (task) { this.pending.delete(value.id); clearTimeout(task.timer); value.path ? task.resolve(value.path) : task.reject(new Error('Cannot identify the requesting app.')); }
        } catch { /* Reject outstanding work on timeout; never trust non-JSON output. */ }
      });
      let finished = false;
      const failed = () => {
        if (finished) return;
        finished = true;
        if (this.child === child) this.child = null;
        lines.close();
        for (const task of this.pending.values()) { clearTimeout(task.timer); task.reject(new Error('App identification is unavailable.')); }
        this.pending.clear();
      };
      child.on('error', failed); child.on('exit', failed); child.stdin.on('error', () => {});
    }
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('App identification timed out.')); }, 5000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, clientPort, proxyPort }) + '\n');
    });
  }
  close() { this.closed = true; this.child?.kill(); }
}

module.exports = { ...exclusions, ProcessOwner };
