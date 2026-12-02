const path = require('node:path');
const { ProxyEngine } = require(path.join(process.argv[2], 'proxy.js'));

const engine = new ProxyEngine(message => process.parentPort.postMessage(message),
  { manageWindows: false, automaticProbes: false });
let closing = false;

process.parentPort.on('message', async ({ data }) => {
  if (data.type === 'cancel') { engine.cancelProbe?.(); return; }
  try {
    let status;
    if (data.type === 'configure') status = await engine.configure(data.config, data.revision);
    else if (data.type === 'probe') status = await engine.probe();
    else if (data.type === 'monitor') status = engine.setMonitoring(!!data.enabled);
    else if (data.type === 'shutdown') {
      closing = true;
      await engine.shutdown();
      process.parentPort.postMessage({ type: 'response', requestId: data.requestId, ok: true });
      process.exit(0);
      return;
    } else throw new Error('Unknown worker operation.');
    process.parentPort.postMessage({ type: 'response', requestId: data.requestId, ok: true, status });
  } catch (error) {
    process.parentPort.postMessage({ type: 'response', requestId: data.requestId, ok: false, error: error.message });
  }
});

const parentPid = Number(process.argv[3]);
setInterval(() => {
  if (closing || !parentPid) return;
  try { process.kill(parentPid, 0); }
  catch {
    closing = true;
    engine.shutdown().finally(() => process.exit(0));
  }
}, 2000).unref();

process.parentPort.postMessage({ type: 'ready' });
