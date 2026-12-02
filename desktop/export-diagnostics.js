'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { loadRuntime } = require('./exports');

async function verifyExports({ window, manager, store, directory }) {
  const checks = {};
  const controls = { block: false, cancelDialog: false, choices: [] };
  const original = { runtime: manager.runtime, chooseFile: manager.chooseFile };
  const runtime = loadRuntime(manager.runtimeRoot);
  const locations = [
    { alias: 'in1', location: 'India - Bangalore', country: 'in', continent: 'Asia', pacfile: 'https://cachezone.net/india.json' },
    { alias: 'sg1', location: 'Singapore', country: 'sg', continent: 'Asia', pacfile: 'https://cachezone.net/singapore.json' }
  ];
  const password = 'diagnostic-export-fixture-password';
  const fetcher = async (address, { signal } = {}) => {
    if (signal?.aborted) throw new Error('cancelled');
    if (address.includes('locations-zones')) return locations;
    if (controls.block) await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
    return { config: { mode: 'fixed_servers', rules: { singleProxy: {
      host: address.includes('india') ? 'in1.cachezone.net' : 'sg1.cachezone.net', port: 443, scheme: 'https'
    } } } };
  };
  class DiagnosticCatalog extends runtime.Catalog {
    constructor(cacheDirectory) { super(cacheDirectory, { fetcher, fallbackDirectory: path.join(directory, 'absent') }); }
  }
  const evaluate = code => window.webContents.executeJavaScript(code);
  const waitFor = expression => evaluate(`new Promise((resolve, reject) => {
    const deadline = Date.now() + 6000;
    const poll = () => { if (${expression}) resolve(true); else if (Date.now() > deadline) reject(new Error('Export UI wait timed out')); else setTimeout(poll, 20); };
    poll();
  })`);
  const capture = async name => {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await new Promise(resolve => setTimeout(resolve, 100));
    await fs.writeFile(path.join(directory, name), (await window.webContents.capturePage()).toPNG());
  };
  await fs.mkdir(directory, { recursive: true });
  manager.runtime = { ...runtime, Catalog: DiagnosticCatalog };
  manager.chooseFile = async options => {
    controls.choices.push(options);
    return { canceled: controls.cancelDialog, filePath: path.join(directory, options.filters[0].extensions[0] === 'conf' ? 'fixture.conf' : 'fixture.yaml') };
  };
  try {
    await store.save({ username: 'diagnostic-export-user', password });
    await evaluate('window.bridge.getState().then(value => { render(value, true); populateSettings(value.settings); renderFormState(); })');
    await evaluate('showTab("exports")');
    checks.exportsTab = await evaluate(`!document.getElementById('exports').hidden &&
      document.getElementById('exports-tab').getAttribute('aria-current') === 'page' &&
      !document.getElementById('export-shadowrocket-btn').disabled && !document.getElementById('export-clash-btn').disabled`);
    await capture('exports-ready.png');

    await evaluate('document.getElementById("export-shadowrocket-btn").click()');
    await waitFor('exportState.phase === "complete" && !exportRequestPending');
    const shadowrocket = await fs.readFile(path.join(directory, 'fixture.conf'), 'utf8');
    checks.shadowrocketExportIpc = shadowrocket.includes(password) && shadowrocket.includes(' = https,') &&
      manager.snapshot().saved.shadowrocket.count === 2 && controls.choices[0].filters[0].extensions[0] === 'conf';

    controls.block = true;
    await evaluate('document.getElementById("export-clash-btn").click()');
    await waitFor('exportState.phase === "fetching"');
    checks.exportBusyControls = await evaluate(`document.getElementById('export-clash-btn').disabled &&
      document.getElementById('export-shadowrocket-btn').disabled && !document.getElementById('export-cancel-btn').hidden`);
    await evaluate('document.getElementById("export-cancel-btn").click()');
    await waitFor('exportState.phase === "cancelled" && !exportRequestPending');
    checks.exportCancellation = !await fs.stat(path.join(directory, 'fixture.yaml')).catch(() => null);
    controls.block = false;

    await evaluate('document.getElementById("export-clash-btn").click()');
    await waitFor('exportState.phase === "complete" && !exportRequestPending');
    const clash = await fs.readFile(path.join(directory, 'fixture.yaml'), 'utf8');
    checks.clashExportIpc = clash.includes(password) && clash.includes('tls: true') && clash.includes('skip-cert-verify: false') &&
      manager.snapshot().saved.clash.count === 2;
    checks.clashExclusionsExportIpc = clash.includes('DOMAIN-SUFFIX,pintia.cn,DIRECT') &&
      clash.includes('DOMAIN-SUFFIX,chaoxing.com,DIRECT') && clash.includes('PROCESS-PATH,') &&
      clash.indexOf('DOMAIN-SUFFIX,pintia.cn,DIRECT') < clash.indexOf('NETWORK,udp,REJECT');
    const metadata = await evaluate('window.bridge.getExportState()');
    checks.exportSecretIsolation = !JSON.stringify(metadata).includes(password) &&
      !await evaluate(`document.body.textContent.includes(${JSON.stringify(password)})`);
    checks.exportSavedFilesUi = await evaluate(`!document.getElementById('export-shadowrocket-result').hidden &&
      !document.getElementById('export-clash-result').hidden &&
      document.getElementById('export-clash-path').textContent.includes('2 locations')`);
    await capture('exports-complete.png');

    controls.cancelDialog = true;
    await evaluate('document.getElementById("export-clash-btn").click()');
    await waitFor('exportState.phase === "cancelled" && !exportRequestPending');
    checks.exportDialogCancellation = (await fs.readFile(path.join(directory, 'fixture.yaml'), 'utf8')) === clash;
    controls.cancelDialog = false;

    await store.save({ password: 'unsupported,shadowrocket-password' });
    await evaluate('document.getElementById("export-shadowrocket-btn").click()');
    await waitFor('exportState.phase === "error" && !exportRequestPending');
    checks.exportErrorsPreserveFile = (await fs.readFile(path.join(directory, 'fixture.conf'), 'utf8')) === shadowrocket &&
      await evaluate(`!document.getElementById('export-error').hidden && document.getElementById('export-error').textContent.includes('cannot be represented safely')`);
    await capture('exports-error.png');

    await store.save({ forgetPassword: true });
    await evaluate('window.bridge.getState().then(value => render(value, true))');
    checks.exportMissingCredentials = await evaluate(`document.getElementById('export-shadowrocket-btn').disabled && document.getElementById('export-clash-btn').disabled`);
    await store.save({ password });
    await evaluate('window.bridge.getState().then(value => render(value, true))');
    await evaluate('document.getElementById("password").value = "unsaved-fixture"; renderFormState();');
    checks.exportSavedCredentialsHint = await evaluate(`!document.getElementById('export-draft-note').hidden`);
    await evaluate('document.getElementById("password").value = ""; renderFormState();');

    const layout = await evaluate(`(() => {
      const main = document.querySelector('main');
      main.scrollTop = main.scrollHeight;
      const footer = document.querySelector('footer').getBoundingClientRect();
      return { horizontalOverflow: document.documentElement.scrollWidth > innerWidth || main.scrollWidth > main.clientWidth,
        footerVisible: footer.bottom <= innerHeight + 1,
        statusReachable: document.getElementById('export-status').getBoundingClientRect().bottom <= main.getBoundingClientRect().bottom };
    })()`);
    checks.exportsLayout = !layout.horizontalOverflow && layout.footerVisible && layout.statusReachable;
    await capture('exports-bottom.png');
    assert.ok(Object.values(checks).every(Boolean), 'One or more export diagnostics failed.');
    return { checks, fixtureLocations: locations.length, saveDialogIsStubbed: true, layout };
  } finally {
    controls.block = false;
    await manager.stop();
    manager.runtime = original.runtime;
    manager.chooseFile = original.chooseFile;
    await fs.unlink(path.join(directory, 'fixture.conf')).catch(() => {});
    await fs.unlink(path.join(directory, 'fixture.yaml')).catch(() => {});
  }
}

module.exports = { verifyExports };
