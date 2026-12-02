'use strict';

const readline = require('node:readline');

function readTerminalLine(label, { secret = false, input = process.stdin, output = process.stdout, signal } = {}) {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(new Error('Credentials require an interactive terminal. Double-click export-shadowrocket.bat, or use --template without credentials.'));
  }
  if (signal?.aborted) return Promise.reject(new Error('Export cancelled.'));
  return new Promise((resolve, reject) => {
    let value = '';
    const wasRaw = !!input.isRaw;
    const wasFlowing = input.readableFlowing === true;
    function finish(error) {
      input.removeListener('keypress', onKey);
      signal?.removeEventListener('abort', abort);
      input.setRawMode(wasRaw);
      // Initially idle TTY streams have readableFlowing === null, yet
      // isPaused() === false. They must be paused too or Node never exits.
      if (!wasFlowing) input.pause();
      output.write('\n');
      if (error) reject(error); else resolve(value);
      value = '';
    }
    function abort() { finish(new Error('Export cancelled.')); }
    function onKey(text, key = {}) {
      if (key.name === 'return' || key.name === 'enter') return finish();
      if (key.ctrl && ['c', 'd'].includes(key.name)) return abort();
      if (key.name === 'backspace') {
        if (value) {
          value = Array.from(value).slice(0, -1).join('');
          if (!secret) output.write('\b \b');
        }
        return;
      }
      if (key.ctrl || key.meta || !text || /[\x00-\x1f\x7f]/.test(text) || key.name && ['left', 'right', 'up', 'down', 'home', 'end', 'delete', 'escape', 'tab'].includes(key.name)) return;
      if (value.length + text.length > 4096) return;
      value += text;
      if (!secret) output.write(text);
    }
    readline.emitKeypressEvents(input);
    input.on('keypress', onKey);
    signal?.addEventListener('abort', abort, { once: true });
    input.setRawMode(true);
    input.resume();
    output.write(label);
  });
}

module.exports = { readTerminalLine };
