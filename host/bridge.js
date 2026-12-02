const { ProxyEngine } = require('./proxy');

const engine = new ProxyEngine(message => send(message));
let input = Buffer.alloc(0);
let exiting = false;

function send(message) {
  if (exiting || process.stdout.destroyed) return;
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
}

async function handle(message) {
  try {
    let data;
    if (message.type === 'configure') data = await engine.configure(message.data, message.revision);
    else if (message.type === 'status_request') data = await engine.status();
    else if (message.type === 'probe') data = await engine.probe();
    else if (message.type === 'monitor') data = engine.setMonitoring(message.enabled);
    else throw new Error('Unknown native host command. Restart Chrome to reload the updated host.');
    send({ type: 'response', requestId: message.requestId, protocolVersion: 2, ok: true, status: data });
  } catch (error) {
    send({ type: 'response', requestId: message.requestId, protocolVersion: 2, ok: false,
      error: error.message, status: engine.snapshot() });
  }
}

process.stdin.on('data', chunk => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4) {
    const length = input.readUInt32LE(0);
    if (length > 1024 * 1024) return shutdown();
    if (input.length < length + 4) break;
    const body = input.subarray(4, length + 4);
    input = input.subarray(length + 4);
    try { handle(JSON.parse(body.toString('utf8'))); }
    catch { send({ type: 'protocol_error', error: 'Invalid native message.' }); }
  }
});

async function shutdown() {
  if (exiting) return;
  exiting = true;
  try { await engine.shutdown(); }
  catch (error) { process.stderr.write(`Proxy cleanup failed: ${error.message}\n`); }
  process.exit(0);
}

process.stdin.on('end', shutdown);
process.stdin.on('error', shutdown);
process.stdout.on('error', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
