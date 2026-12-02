const element = id => document.getElementById(id);
const fieldIds = ['location', 'manual', 'manual-host', 'manual-port', 'username', 'password', 'forget-password', 'local-port', 'launch-at-login', 'auto-connect', 'winhttp-sync-exclusions', 'winhttp-restore-on-disconnect', 'winhttp-custom-bypass', 'excluded-domains', 'excluded-apps'];
let state = null;
let initialized = false;
let saving = false;
let toggling = false;
let winhttpToggling = false;
let winhttpOperating = false;
let refreshing = false;
let saveError = null;
let editVersion = 0;
let locationSignature = '';
let samples = [];
let sessionId = null;
let exportState = { sequence: -1, phase: 'idle', format: null, completed: 0, total: 0, saved: {}, warnings: [] };
let exportRequestPending = false;
let serverState = { sequence: -1, phase: 'idle', rows: [], available: 0, completed: 0, total: 0 };
let serverRequestPending = false;
const serverNodes = new Map();
const canvas = element('chart');
const context = canvas.getContext('2d');

function errorText(id, message) {
  element(id).textContent = message || '';
  element(id).hidden = !message;
}

function renderExports() {
  const ready = !!state?.settings.username && !!state?.settings.hasPassword;
  const busy = exportRequestPending || ['choosing', 'fetching', 'saving', 'cancelling'].includes(exportState.phase);
  element('export-credential-status').textContent = ready ? 'Saved service credentials are ready to export.' : 'Save your service username and password in Settings first.';
  element('export-draft-note').hidden = !dirty();
  for (const format of ['shadowrocket', 'clash']) {
    const label = format === 'shadowrocket' ? 'Shadowrocket' : 'Clash Verge';
    element(`export-${format}-btn`).disabled = !ready || busy || saving;
    element(`export-${format}-btn`).textContent = busy && exportState.format === format ? 'Exporting…' : `Export ${label}`;
    const saved = exportState.saved[format];
    element(`export-${format}-result`).hidden = !saved;
    element(`export-${format}-path`).textContent = saved ? `${saved.count} locations · ${saved.path}` : '';
  }
  const name = exportState.format === 'shadowrocket' ? 'Shadowrocket' : 'Clash Verge';
  const saved = exportState.saved[exportState.format];
  const messages = {
    idle: 'Choose a format to create a private configuration.',
    choosing: 'Choose where to save your configuration…',
    fetching: exportState.total ? `Checking locations… ${exportState.completed} / ${exportState.total}` : 'Fetching current VPN.AC locations…',
    saving: 'Saving your private configuration…',
    cancelling: 'Cancelling export…',
    cancelled: 'Export cancelled. Previous files were kept.',
    complete: `${name} exported · ${saved?.count || 0} locations.`,
    error: 'Export failed. Your previous export was kept.'
  };
  element('export-status').textContent = messages[exportState.phase] || messages.idle;
  element('export-cancel-btn').hidden = exportState.phase !== 'fetching';
  const progress = element('export-progress');
  progress.hidden = !['fetching', 'cancelling'].includes(exportState.phase) || !exportState.total;
  progress.max = exportState.total || 1;
  progress.value = exportState.completed || 0;
  errorText('export-error', exportState.error);
  const warnings = element('export-warnings');
  warnings.replaceChildren(...(exportState.warnings || []).map(message => {
    const item = document.createElement('li'); item.textContent = message; return item;
  }));
  warnings.hidden = !(exportState.warnings || []).length;
}

function renderExportState(next) {
  if (next.sequence < exportState.sequence) return;
  exportState = next;
  renderExports();
}

function showTab(name) {
  for (const tab of ['dashboard', 'settings', 'servers', 'exports']) {
    const selected = tab === name;
    element(tab).hidden = !selected;
    element(`${tab}-tab`).classList.toggle('selected', selected);
    if (selected) element(`${tab}-tab`).setAttribute('aria-current', 'page');
    else element(`${tab}-tab`).removeAttribute('aria-current');
  }
  element('main-scroll').scrollTo(0, 0);
  if (name === 'dashboard') drawChart();
  if (name === 'servers') window.bridge.getServerState().then(renderServerState).catch(error => errorText('server-error', error.message));
}

function formSettings() {
  return {
    location: element('location').value, manual: element('manual').checked,
    manualHost: element('manual-host').value.trim(), manualPort: Number(element('manual-port').value),
    username: element('username').value.trim(), password: element('password').value,
    forgetPassword: element('forget-password').checked, localPort: Number(element('local-port').value),
    launchAtLogin: element('launch-at-login').checked, autoConnect: element('auto-connect').checked,
    winhttpSyncExclusions: element('winhttp-sync-exclusions').checked,
    winhttpRestoreOnDisconnect: element('winhttp-restore-on-disconnect').checked,
    winhttpCustomBypass: element('winhttp-custom-bypass').value.split(';').map(item => item.trim()).filter(Boolean).join(';'),
    exclusions: { domains: element('excluded-domains').value.split(/\r?\n/).map(value => value.trim()).filter(Boolean),
      apps: element('excluded-apps').value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) }
  };
}

function dirty() {
  if (!state) return false;
  const values = formSettings();
  return !!values.password || values.forgetPassword || Object.keys(values).some(key =>
    !['password', 'forgetPassword'].includes(key) && JSON.stringify(values[key]) !== JSON.stringify(state.settings[key]));
}

function renderFormState() {
  const changed = dirty();
  const text = saving ? 'Applying…' : saveError ? 'Retry' : changed ? 'Unsaved changes' : state?.pendingChanges ? 'Saved for next connection' : 'Applied';
  element('save-state').textContent = state ? text : 'Loading…';
  element('save-btn').textContent = saving ? 'Applying…' : saveError ? 'Retry' : changed ? 'Apply changes' : 'Applied';
  element('save-btn').disabled = !state || saving || (!changed && !saveError);
  element('settings-indicator').textContent = changed ? '•' : '';
  element('manual-fields').hidden = !element('manual').checked;
  element('location').disabled = element('manual').checked;
  element('location-search').disabled = element('manual').checked;
  element('password').disabled = element('forget-password').checked;
  errorText('settings-error', saveError);
  renderExports();
  renderServers();
}

async function checkServers(alias) {
  if (serverRequestPending) return;
  serverRequestPending = true;
  renderServers();
  try { renderServerState(await window.bridge.checkServers(alias)); }
  catch (error) { serverState = { ...serverState, phase: 'error', error: error.message }; }
  finally { serverRequestPending = false; renderServers(); }
}

function renderServerState(next) {
  if (!next || next.sequence < serverState.sequence) return;
  serverState = next;
  renderServers();
}

function createServerRow(alias) {
  const row = document.createElement('article');
  row.className = 'server-row';
  const head = document.createElement('div'); head.className = 'server-row-head';
  const flag = document.createElement('img'); flag.className = 'country-flag'; flag.loading = 'lazy';
  flag.addEventListener('error', () => { if (!flag.src.endsWith('/xx.svg')) flag.src = '../assets/flags/xx.svg'; });
  const title = document.createElement('div'); title.className = 'server-title';
  const country = document.createElement('strong');
  const location = document.createElement('span'); location.className = 'server-location';
  title.append(country, location);
  const badge = document.createElement('span');
  head.append(flag, title, badge);
  const detail = document.createElement('p'); detail.className = 'server-detail';
  const footer = document.createElement('div'); footer.className = 'server-row-footer';
  const checked = document.createElement('span'); checked.className = 'server-time';
  const buttons = document.createElement('div'); buttons.className = 'server-row-buttons';
  const check = document.createElement('button'); check.className = 'text-button'; check.textContent = 'Check';
  check.addEventListener('click', () => checkServers(alias));
  const select = document.createElement('button'); select.className = 'text-button';
  select.addEventListener('click', async () => {
    const hadDrafts = dirty();
    try {
      const saved = await window.bridge.selectServer(alias);
      render(saved);
      if (!hadDrafts) populateSettings(saved.settings);
      renderFormState();
      element('server-selection-note').textContent = saved.canDisconnect ? 'Selected for the next connection. Disconnect and connect from Overview to switch.' : 'Server selected. Open Overview and click Connect.';
      element('server-selection-note').hidden = false;
    } catch (error) { errorText('server-error', error.message); }
  });
  buttons.append(check, select); footer.append(checked, buttons); row.append(head, detail, footer);
  row.parts = { flag, country, location, badge, detail, checked, check, select };
  return row;
}

function renderServers() {
  const busy = serverRequestPending || ['refreshing', 'checking', 'cancelling'].includes(serverState.phase);
  const ready = !!state?.settings.username && !!state?.settings.hasPassword;
  element('server-check-all').disabled = busy || !ready;
  element('server-check-all').textContent = busy ? 'Checking…' : 'Check all servers';
  element('server-cancel').hidden = !['refreshing', 'checking'].includes(serverState.phase);
  element('server-credential-note').hidden = ready;
  element('server-count').textContent = `${serverState.available} / ${serverState.rows.length} working`;
  element('server-count').className = `badge ${serverState.available ? 'good' : 'neutral'}`;
  const messages = { idle: 'Click Check all servers to test the current catalogue.', refreshing: 'Refreshing current VPN.AC addresses…',
    checking: `Checking HTTPS… ${serverState.completed} / ${serverState.total}`, cancelling: 'Cancelling checks…',
    cancelled: 'Checks cancelled. Completed results are kept.', complete: 'Checks complete. Select a working location below.', error: 'Checks stopped. Review the error below.' };
  element('server-status').textContent = messages[serverState.phase] || messages.idle;
  const progress = element('server-progress'); progress.hidden = !busy || !serverState.total;
  progress.max = serverState.total || 1; progress.value = serverState.completed || 0;
  errorText('server-error', serverState.error);
  errorText('server-catalog-warning', serverState.catalogWarning);
  const query = element('server-search').value.toLowerCase().trim();
  const filter = element('server-filter').value;
  const labels = { untested: 'Not checked', checking: 'Checking', available: 'Available', timeout: 'Timed out',
    'dns-error': 'DNS failed', 'tls-error': 'Certificate', 'auth-error': 'Login rejected', 'config-error': 'No address', unavailable: 'Unavailable' };
  const aliases = new Set(serverState.rows.map(row => row.alias));
  for (const [alias, node] of serverNodes) if (!aliases.has(alias)) { node.remove(); serverNodes.delete(alias); }
  let visible = 0;
  for (const item of serverState.rows) {
    let node = serverNodes.get(item.alias);
    if (!node) { node = createServerRow(item.alias); serverNodes.set(item.alias, node); element('server-list').append(node); }
    const parts = node.parts;
    const stamp = JSON.stringify(item);
    if (node.stamp !== stamp) {
      node.stamp = stamp;
      parts.flag.src = `../assets/flags/${/^[a-z]{2}$/.test(item.flagCode) ? item.flagCode : 'xx'}.svg`;
      parts.flag.alt = `${item.country} flag`;
      parts.country.textContent = item.country;
      parts.location.textContent = item.location;
      parts.badge.textContent = item.stale ? 'Check is old' : item.status === 'available' ? `${item.latencyMs} ms` : labels[item.status] || item.status;
      parts.badge.className = `badge ${item.stale || item.status === 'untested' ? 'neutral' : item.status === 'available' ? 'good' : item.status === 'checking' ? '' : 'bad'}`;
      parts.detail.textContent = `${item.reason || ''}${item.code ? ` (${item.code})` : ''}${item.host ? ` · ${item.host}:${item.port}` : ''}${item.cached ? ' · Saved address' : ''}`;
      parts.checked.textContent = item.checkedAt ? `Checked ${new Date(item.checkedAt).toLocaleTimeString()}${item.stale ? ' · recheck' : ''}` : 'No result yet';
    }
    const selected = !state?.settings.manual && state?.settings.location === item.alias;
    parts.select.textContent = selected ? 'Selected' : 'Select';
    parts.select.disabled = selected || saving;
    parts.check.disabled = !ready || busy;
    const matches = `${item.country} ${item.location} ${item.alias}`.toLowerCase().includes(query);
    const available = item.status === 'available' && !item.stale;
    const unknown = item.status === 'untested' || item.stale;
    node.hidden = !matches || filter === 'available' && !available || filter === 'problems' && (available || unknown || item.status === 'checking') || filter === 'untested' && !unknown;
    if (!node.hidden) visible++;
  }
  element('server-empty').hidden = visible > 0;
  element('server-empty').textContent = serverState.rows.length ? 'No servers match this filter.' : 'No locations loaded yet. Check all servers to refresh the catalogue.';
}

function populateSettings(settings) {
  element('username').value = settings.username;
  element('password').value = '';
  element('forget-password').checked = false;
  element('local-port').value = settings.localPort;
  element('manual').checked = settings.manual;
  element('manual-host').value = settings.manualHost;
  element('manual-port').value = settings.manualPort;
  element('launch-at-login').checked = settings.launchAtLogin;
  element('auto-connect').checked = settings.autoConnect;
  element('winhttp-sync-exclusions').checked = settings.winhttpSyncExclusions !== false;
  element('winhttp-restore-on-disconnect').checked = settings.winhttpRestoreOnDisconnect !== false;
  element('winhttp-custom-bypass').value = settings.winhttpCustomBypass || '';
  element('excluded-domains').value = settings.exclusions.domains.join('\n');
  element('excluded-apps').value = settings.exclusions.apps.join('\n');
  renderLocations(settings.location);
  if (!settings.hasPassword || !settings.username) showTab('settings');
}

function renderLocations(selected = element('location').value) {
  if (!state) return;
  const filter = element('location-search').value.trim().toLowerCase();
  const choices = state.catalog.locations.filter(location => location.alias === selected ||
    `${location.location} ${location.continent} ${location.country}`.toLowerCase().includes(filter));
  element('location').replaceChildren(new Option('Choose a location', ''));
  if (selected && !choices.some(location => location.alias === selected)) {
    element('location').add(new Option(`${selected} · saved location unavailable`, selected));
  }
  for (const location of choices) element('location').add(new Option(`${location.location} · ${location.continent}`, location.alias));
  element('location').value = selected;
  element('catalog-note').textContent = state.catalog.warning || (state.catalog.updatedAt
    ? `${state.catalog.locations.length} locations · Updated ${new Date(state.catalog.updatedAt).toLocaleString()}`
    : 'Fetching the provider catalogue. You can also enter a manual HTTPS endpoint.');
}

function formatBytes(bytes, rate = false) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = Math.max(0, Number(bytes) || 0);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return `${value.toFixed(index && value < 100 ? 1 : 0)} ${units[index]}${rate ? '/s' : ''}`;
}

function drawChart() {
  if (element('dashboard').hidden) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.strokeStyle = '#ffffff10';
  context.lineWidth = 1;
  for (const fraction of [0, .5, 1]) {
    context.beginPath(); context.moveTo(0, 2 + fraction * (height - 4)); context.lineTo(width, 2 + fraction * (height - 4)); context.stroke();
  }
  const maximum = Math.max(1024, ...samples.filter(Boolean).flatMap(sample => [sample.uploadRate, sample.downloadRate])) * 1.15;
  element('chart-scale').textContent = formatBytes(maximum, true);
  for (const [key, color] of [['downloadRate', '#68e2c5'], ['uploadRate', '#91b6ff']]) {
    context.strokeStyle = color;
    context.lineWidth = 2;
    context.beginPath();
    let connected = false;
    samples.forEach((sample, index) => {
      if (!sample) { connected = false; return; }
      const horizontal = (60 - samples.length + index) / 59 * width;
      const vertical = height - 3 - sample[key] / maximum * (height - 8);
      if (connected) context.lineTo(horizontal, vertical);
      else context.moveTo(horizontal, vertical);
      connected = true;
    });
    context.stroke();
  }
}

function totals(value) {
  element('session-total').textContent = `↓ ${formatBytes(value.download)} · ↑ ${formatBytes(value.upload)}`;
}

function traffic(sample) {
  if (sample.sessionId !== sessionId) return;
  const previous = samples.findLast(Boolean);
  if (previous && sample.time <= previous.time) return;
  if (previous && sample.time - previous.time > 2500) samples.push(...Array(Math.min(60, Math.round((sample.time - previous.time) / 1000) - 1)).fill(null));
  samples.push(sample);
  samples = samples.slice(-60);
  element('download-rate').textContent = formatBytes(sample.downloadRate, true);
  element('upload-rate').textContent = formatBytes(sample.uploadRate, true);
  totals(sample);
  drawChart();
}

function render(next, force = false) {
  if (!force && state && next.sequence <= state.sequence) return;
  state = next;
  const signature = `${next.catalog.updatedAt}:${next.catalog.locations.length}:${next.catalog.warning}`;
  if (!initialized) { populateSettings(next.settings); initialized = true; }
  else if (signature !== locationSignature) renderLocations();
  locationSignature = signature;
  const phase = next.phase;
  document.body.dataset.phase = phase;
  const labels = { disconnected: 'Disconnected', connecting: 'Connecting', connected: 'Connected', reconnecting: 'Reconnecting', disconnecting: 'Disconnecting', error: 'Action required' };
  const badge = element('phase-badge');
  badge.textContent = labels[phase] || phase;
  badge.className = `badge ${phase === 'connected' ? 'good' : phase === 'error' ? 'bad' : phase === 'reconnecting' ? 'warning' : phase === 'disconnected' ? 'neutral' : ''}`;
  const savedLocation = next.catalog.locations.find(location => location.alias === next.settings.location)?.location;
  element('active-location').textContent = next.activeLocation || (next.settings.manual ? next.settings.manualHost || 'Choose your connection' : savedLocation || 'Choose your connection');
  element('connection-description').textContent = phase === 'connected' ? 'HTTPS verified. Your local bridge is ready.'
    : phase === 'connecting' ? 'Starting the listener and verifying the selected server…'
      : phase === 'reconnecting' ? `Proxy traffic stays on this bridge. ${next.retryAt ? `Next retry at ${new Date(next.retryAt).toLocaleTimeString()}.` : 'Retrying the selected server…'}`
        : phase === 'error' && next.canDisconnect ? 'Traffic will not fall back to a direct route. Correct the settings, then retry.'
          : phase === 'disconnecting' ? 'Restoring Windows settings before stopping…' : 'Connect directly to SecureProxy. No Chrome session needed.';
  element('connect-btn').textContent = phase === 'connected' ? 'Disconnect' : phase === 'connecting' ? 'Cancel' : phase === 'disconnecting' ? 'Disconnecting…'
    : next.canDisconnect ? 'Retry now' : 'Connect';
  const switchBusy = toggling || winhttpToggling || winhttpOperating;
  element('connect-btn').disabled = phase === 'disconnecting' || switchBusy;
  element('disconnect-btn').hidden = !next.canDisconnect || ['connected', 'connecting', 'disconnecting'].includes(phase);
  element('disconnect-btn').disabled = switchBusy;
  element('upstream').textContent = next.engine?.active ? `${next.engine.upstreamHost}:${next.engine.upstreamPort}` : '—';
  element('listener').textContent = next.engine?.running ? `127.0.0.1:${next.engine.localPort}` : 'Stopped';
  const health = next.engine?.health;
  element('health-status').textContent = health?.state === 'checking' ? 'Checking HTTPS through the local proxy…'
    : health?.checkedAt ? `${health.state === 'healthy' ? 'HTTPS check passed' : 'HTTPS check failed'} · ${new Date(health.checkedAt).toLocaleTimeString()}` : 'No verified connection yet';
  element('check-btn').disabled = !['connected', 'reconnecting'].includes(phase) || !next.engine?.running || health?.state === 'checking';
  element('check-btn').textContent = health?.state === 'checking' ? 'Checking…' : 'Check now';
  if (!toggling) element('auto-configure').checked = next.settings.autoConfigure;
  element('auto-configure').disabled = toggling || ['connecting', 'disconnecting'].includes(phase);
  element('windows-help').textContent = toggling ? 'Updating Windows proxy…' : next.settings.autoConfigure
    ? phase === 'connected' ? 'Windows proxy follows this verified connection.' : 'Enabled for the next verified connection.'
    : 'Off. Apps can still use the local proxy manually while connected.';
  const windows = next.windows;
  element('windows-status').textContent = !windows ? 'Windows proxy state unavailable.' : windows.owned
    ? `${windows.server} · ${windows.environmentMatches ? 'Windows and CLI settings verified' : 'CLI environment differs'}`
    : windows.enabled ? `${windows.server} · another proxy` : 'Windows proxy off · direct access available';
  if (!winhttpToggling) element('winhttp-auto-configure').checked = !!next.settings.winhttpAutoConfigure;
  element('winhttp-auto-configure').disabled = winhttpToggling || winhttpOperating || ['connecting', 'disconnecting'].includes(phase);
  element('winhttp-help').textContent = winhttpToggling ? 'Updating WinHTTP (check UAC prompt)…' : next.settings.winhttpAutoConfigure
    ? phase === 'connected' ? 'WinHTTP follows this verified connection.' : 'Enabled for next verified connection (UAC).'
    : 'Off. WinHTTP uses Direct unless enabled here.';
  const winhttp = next.winhttp;
  const winhttpSummary = !winhttp ? 'WinHTTP state unavailable.'
    : winhttp.owned ? `${winhttp.server} · Proxy Bridge active${winhttp.bypassList ? ` (${winhttp.bypassList.split(';').length} bypass)` : ''}`
      : winhttp.enabled ? `${winhttp.server} · external WinHTTP proxy${winhttp.recoveryPending ? ' (recovery pending)' : ''}`
        : winhttp.recoveryPending ? 'Direct · recovery record pending' : 'WinHTTP direct (no proxy)';
  element('winhttp-status').textContent = winhttpSummary;
  element('winhttp-settings-status').textContent = !winhttp ? 'WinHTTP state unavailable.'
    : `${winhttpSummary}${winhttp.bypassList ? ` · Bypass: ${winhttp.bypassList}` : ''}`;
  element('winhttp-refresh-btn').disabled = winhttpOperating || winhttpToggling;
  element('winhttp-reset-btn').disabled = winhttpOperating || winhttpToggling || ['connecting', 'disconnecting'].includes(phase);
  element('credential-note').textContent = next.settings.hasPassword ? 'Password saved with Windows encryption. Leave the password field blank to keep it.' : 'No password saved.';
  element('password').placeholder = next.settings.hasPassword ? 'Saved · enter a replacement' : 'Enter VPN password';
  element('pending-note').hidden = !next.pendingChanges;
  errorText('global-error', next.error);
  if (next.engine?.sessionId && next.engine.sessionId !== sessionId) {
    const restarted = sessionId !== null;
    sessionId = next.engine.sessionId;
    samples = [];
    element('download-rate').textContent = '—'; element('upload-rate').textContent = '—';
    element('traffic-note').textContent = restarted ? 'Network process restarted. Session totals reset.' : 'Local proxy bytes, including protocol overhead and small HTTPS checks.';
    drawChart();
  }
  if (next.engine?.totals) totals(next.engine.totals);
  if (!next.engine?.running) { element('download-rate').textContent = '—'; element('upload-rate').textContent = '—'; }
  renderFormState();
}

for (const id of fieldIds) element(id).addEventListener('input', () => { editVersion++; saveError = null; renderFormState(); });
element('browse-excluded-app').addEventListener('click', async () => {
  try {
    const executable = await window.bridge.chooseExcludedApp();
    if (executable) {
      const field = element('excluded-apps');
      field.value = [field.value.trim(), executable].filter(Boolean).join('\n');
      editVersion++; saveError = null; renderFormState();
    }
  } catch (error) { saveError = error.message; renderFormState(); }
});
element('location-search').addEventListener('input', () => renderLocations());
element('dashboard-tab').addEventListener('click', () => showTab('dashboard'));
element('settings-tab').addEventListener('click', () => showTab('settings'));
element('exports-tab').addEventListener('click', () => showTab('exports'));
element('servers-tab').addEventListener('click', () => showTab('servers'));
element('server-check-all').addEventListener('click', () => checkServers());
element('server-cancel').addEventListener('click', async () => {
  try { renderServerState(await window.bridge.cancelServerChecks()); } catch (error) { errorText('server-error', error.message); }
});
element('server-search').addEventListener('input', renderServers);
element('server-filter').addEventListener('change', renderServers);
element('export-settings-btn').addEventListener('click', () => showTab('settings'));
for (const format of ['shadowrocket', 'clash']) {
  element(`export-${format}-btn`).addEventListener('click', async () => {
    if (exportRequestPending) return;
    exportRequestPending = true;
    errorText('export-error', null);
    renderExports();
    try { renderExportState(await window.bridge.exportConfiguration(format)); }
    catch (error) { exportState = { ...exportState, phase: 'error', error: error.message }; }
    finally { exportRequestPending = false; renderExports(); }
  });
  element(`export-${format}-reveal`).addEventListener('click', async () => {
    try { await window.bridge.revealExport(format); }
    catch (error) { errorText('export-error', error.message); }
  });
}
element('export-cancel-btn').addEventListener('click', async () => {
  try { renderExportState(await window.bridge.cancelExport()); }
  catch (error) { errorText('export-error', error.message); }
});
element('choose-btn').addEventListener('click', () => showTab('settings'));
element('hide-btn').addEventListener('click', () => window.bridge.hide());
element('minimize-btn').addEventListener('click', () => window.bridge.hide());
element('close-btn').addEventListener('click', () => window.bridge.hide());
element('quit-btn').addEventListener('click', () => window.bridge.quit());
element('connect-btn').addEventListener('click', async () => {
  try {
    const stopping = ['connecting', 'connected'].includes(state.phase);
    render(await (stopping ? window.bridge.disconnect() : window.bridge.connect()));
  } catch (error) { errorText('global-error', error.message); }
});
element('disconnect-btn').addEventListener('click', async () => {
  try { render(await window.bridge.disconnect()); } catch (error) { errorText('global-error', error.message); }
});
element('check-btn').addEventListener('click', async () => {
  try { render(await window.bridge.check()); } catch (error) { errorText('global-error', error.message); }
});
element('settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  const version = editVersion;
  saving = true;
  saveError = null;
  renderFormState();
  try {
    render(await window.bridge.saveSettings(formSettings()));
    if (version === editVersion) {
      element('password').value = ''; element('forget-password').checked = false;
      element('excluded-domains').value = state.settings.exclusions.domains.join('\n');
      element('excluded-apps').value = state.settings.exclusions.apps.join('\n');
    }
  } catch (error) { saveError = error.message; }
  finally { saving = false; renderFormState(); }
});
element('auto-configure').addEventListener('change', async () => {
  const desired = element('auto-configure').checked;
  toggling = true;
  element('auto-configure').disabled = true;
  errorText('toggle-error', null);
  try { render(await window.bridge.setAutoConfigure(desired)); }
  catch (error) { element('auto-configure').checked = state.settings.autoConfigure; errorText('toggle-error', error.message); }
  finally {
    toggling = false;
    render(state, true);
  }
});
element('winhttp-auto-configure').addEventListener('change', async () => {
  const desired = element('winhttp-auto-configure').checked;
  winhttpToggling = true;
  element('winhttp-auto-configure').disabled = true;
  errorText('winhttp-toggle-error', null);
  try { render(await window.bridge.setWinhttpAutoConfigure(desired)); }
  catch (error) { element('winhttp-auto-configure').checked = !!state.settings.winhttpAutoConfigure; errorText('winhttp-toggle-error', error.message); }
  finally {
    winhttpToggling = false;
    render(state, true);
  }
});
element('winhttp-refresh-btn').addEventListener('click', async () => {
  if (winhttpOperating) return;
  winhttpOperating = true;
  errorText('winhttp-settings-error', null);
  render(state, true);
  try { render(await window.bridge.refreshWinhttp()); }
  catch (error) { errorText('winhttp-settings-error', error.message); }
  finally {
    winhttpOperating = false;
    render(state, true);
  }
});
element('winhttp-reset-btn').addEventListener('click', async () => {
  if (winhttpOperating) return;
  winhttpOperating = true;
  errorText('winhttp-settings-error', null);
  render(state, true);
  try { render(await window.bridge.resetWinhttp()); }
  catch (error) { errorText('winhttp-settings-error', error.message); }
  finally {
    winhttpOperating = false;
    render(state, true);
  }
});
element('refresh-btn').addEventListener('click', async () => {
  if (refreshing) return;
  refreshing = true;
  element('refresh-btn').disabled = true;
  element('refresh-btn').textContent = 'Refreshing…';
  try { render(await window.bridge.refreshLocations()); }
  catch (error) { errorText('settings-error', error.message); }
  finally { refreshing = false; element('refresh-btn').disabled = false; element('refresh-btn').textContent = 'Refresh locations'; }
});
window.addEventListener('resize', drawChart);
const unsubscribeStatus = window.bridge.onStatus(render);
const unsubscribeTraffic = window.bridge.onTraffic(traffic);
const unsubscribeExports = window.bridge.onExportStatus(renderExportState);
const unsubscribeServers = window.bridge.onServerStatus(renderServerState);
const serverAgeTimer = setInterval(() => {
  if (!document.hidden && !element('servers').hidden) window.bridge.getServerState().then(renderServerState).catch(() => {});
}, 30000);
window.addEventListener('beforeunload', () => { clearInterval(serverAgeTimer); unsubscribeStatus(); unsubscribeTraffic(); unsubscribeExports(); unsubscribeServers(); });
window.bridge.getState().then(render).catch(error => errorText('global-error', error.message));
window.bridge.getExportState().then(renderExportState).catch(error => errorText('export-error', error.message));
window.bridge.getServerState().then(renderServerState).catch(error => errorText('server-error', error.message));
drawChart();
