'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// A same-directory rename replaces the destination only after the complete file
// has been flushed. Never remove the destination to work around a rename error.
async function atomicWrite(filename, contents, io = fs) {
  const destination = path.resolve(filename);
  await io.mkdir(path.dirname(destination), { recursive: true });
  const temporary = path.join(path.dirname(destination), `.${path.basename(destination)}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await io.open(temporary, 'wx', 0o600);
    await handle.writeFile(contents, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await io.rename(temporary, destination);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await io.unlink(temporary).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

module.exports = { atomicWrite };
