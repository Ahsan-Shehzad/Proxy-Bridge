'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');

async function verifyServers({ window, monitor, controller, directory }) {
  const checks = {};
  const catalog = monitor.catalog;
  const original = { locations: catalog.locations, endpoints: catalog.endpoints, updatedAt: catalog.updatedAt,
    warning: catalog.warning, refresh: catalog.refresh, resolve: catalog.resolve, probe: monitor.probe };
  const locations = [
    { alias: 'in1', location: 'India - Bangalore', country: 'in', continent: 'Asia', pacfile: 'https://cachezone.net/india.json' },
    { alias: 'jp1', location: 'Japan - Tokyo', country: 'jp', continent: 'Asia', pacfile: 'https://cachezone.net/japan.json' },
    { alias: 'us3', location: 'US West - Los Angeles', country: 'us', continent: 'America', pacfile: 'https://cachezone.net/us3.json' },
    { alias: 'de1', location: 'Germany - Frankfurt', country: 'de', continent: 'Europe', pacfile: 'https://cachezone.net/germany.json' }
  ];
  const controls = { block: true };
  const evaluate = code => window.webContents.executeJavaScript(code);
  const waitFor = expression => evaluate(`new Promise((resolve, reject) => {
    const deadline = Date.now() + 6000;
    const poll = () => { if (${expression}) resolve(true); else if (Date.now() > deadline) reject(new Error('Server UI wait timed out')); else setTimeout(poll, 20); }; poll();
  })`);
  const capture = async name => {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await new Promise(resolve => setTimeout(resolve, 100));
    await fs.writeFile(path.join(directory, name), (await window.webContents.capturePage()).toPNG());
  };
  await fs.mkdir(directory, { recursive: true });
  catalog.locations = locations; catalog.endpoints = {}; catalog.updatedAt = Date.now(); catalog.warning = null;
  catalog.refresh = async () => catalog.view();
  catalog.resolve = async settings => ({ host: `${settings.location}.cachezone.net`, port: 443, cached: false });
  monitor.probe = async (endpoint, credentials, { signal }) => {
    if (controls.block) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    const status = endpoint.host.startsWith('jp1.') ? 'tls-error' : endpoint.host.startsWith('us3.') ? 'timeout' : 'available';
    return { status, reason: status === 'available' ? 'Authenticated HTTPS check passed.' : status === 'tls-error'
      ? 'VPN server certificate verification failed.' : 'HTTPS check exceeded 10 seconds.',
      code: status === 'tls-error' ? 'CERT_HAS_EXPIRED' : null, latencyMs: status === 'available' ? 189 : null, checkedAt: Date.now() };
  };
  try {
    await evaluate('window.bridge.getState().then(value => { render(value, true); populateSettings(value.settings); renderFormState(); });');
    await evaluate('document.getElementById("servers-tab").click()');
    await waitFor('serverState.rows.length === 4');
    checks.serverTabOrder = await evaluate(`Array.from(document.querySelectorAll('.nav-button')).map(node => node.id).join(',') === 'dashboard-tab,settings-tab,servers-tab,exports-tab'`);
    await evaluate('document.getElementById("server-check-all").click()');
    await waitFor('serverState.phase === "checking"');
    checks.serverBusyControls = await evaluate(`document.getElementById('server-check-all').disabled && !document.getElementById('server-cancel').hidden`);
    await capture('servers-checking.png');
    await evaluate('document.getElementById("server-cancel").click()');
    await waitFor('serverState.phase === "cancelled" && !serverRequestPending');
    checks.serverCancellation = monitor.snapshot().rows.every(row => row.status === 'untested');
    controls.block = false;
    await evaluate('document.getElementById("server-check-all").click()');
    await waitFor('serverState.phase === "complete" && !serverRequestPending');
    checks.serverResultTypes = monitor.snapshot().available === 2 && monitor.snapshot().rows.some(row => row.status === 'tls-error') && monitor.snapshot().rows.some(row => row.status === 'timeout');
    await evaluate('Promise.all(Array.from(document.querySelectorAll(".country-flag")).map(image => image.decode().catch(() => {})))');
    checks.countryFlagImages = await evaluate(`Array.from(document.querySelectorAll('.country-flag')).length === 4 && Array.from(document.querySelectorAll('.country-flag')).every(image => image.naturalWidth > 0) && serverNodes.get('in1').parts.country.textContent === 'India'`);
    await capture('servers-results.png');

    await evaluate('document.getElementById("server-filter").value = "available"; renderServers();');
    checks.workingServerFilter = await evaluate(`Array.from(document.querySelectorAll('.server-row')).filter(row => !row.hidden).length === 2`);
    await evaluate('document.getElementById("server-search").value = "India"; renderServers();');
    checks.serverSearch = await evaluate(`Array.from(document.querySelectorAll('.server-row')).filter(row => !row.hidden).length === 1`);
    await capture('servers-filtered.png');
    await evaluate('serverNodes.get("in1").parts.select.click()');
    await waitFor('state.settings.location === "in1" && !state.settings.manual');
    checks.serverSelectionSaves = controller.store.settings.location === 'in1';
    const metadata = await evaluate('window.bridge.getServerState()');
    checks.serverSecretIsolation = !JSON.stringify(metadata).includes('diagnostic-export-fixture-password');
    await evaluate('window.bridge.saveSettings({ password: "diagnostic-new-fixture" })');
    await waitFor('serverState.rows.every(row => row.status === "untested")');
    checks.serverCredentialInvalidation = monitor.snapshot().available === 0;
    await evaluate('window.bridge.saveSettings({ password: "diagnostic-export-fixture-password" })');
    await evaluate('document.getElementById("server-search").value = ""; document.getElementById("server-filter").value = "all"; renderServers();');
    const layout = await evaluate(`(() => {
      const main = document.querySelector('main');
      const footer = document.querySelector('footer').getBoundingClientRect();
      return { horizontalOverflow: document.documentElement.scrollWidth > innerWidth || main.scrollWidth > main.clientWidth,
        footerVisible: footer.bottom <= innerHeight + 1 };
    })()`);
    checks.serverLayout = !layout.horizontalOverflow && layout.footerVisible;
    assert.ok(Object.values(checks).every(Boolean), 'One or more Servers diagnostics failed.');
    return { checks, fixtureLocations: locations.length, networkIsStubbed: true, layout };
  } finally {
    monitor.cancel(); await monitor.stop();
    catalog.locations = original.locations; catalog.endpoints = original.endpoints; catalog.updatedAt = original.updatedAt;
    catalog.warning = original.warning; catalog.refresh = original.refresh; catalog.resolve = original.resolve;
    monitor.probe = original.probe; monitor.invalidate();
  }
}

module.exports = { verifyServers };
