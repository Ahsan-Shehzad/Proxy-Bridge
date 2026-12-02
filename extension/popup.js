document.addEventListener('DOMContentLoaded', () => {
  const element = id => document.getElementById(id);
  const username = element('username');
  const password = element('password');
  const localPort = element('local-port');
  const toggle = element('auto-configure');
  const save = element('save-btn');
  const check = element('check-btn');
  const canvas = element('traffic-chart');
  const context = canvas.getContext('2d');
  const requests = new Map();
  let requestId = 0;
  let settings = null;
  let status = null;
  let applying = false;
  let toggling = false;
  let checking = false;
  let applyError = null;
  let sessionId = null;
  let samples = [];
  let connection;

  function errorText(id, text) {
    element(id).textContent = text || '';
    element(id).hidden = !text;
  }

  function request(type, extra = {}) {
    return new Promise((resolve, reject) => {
      if (!connection) return reject(new Error('Extension background disconnected. Close and reopen this popup.'));
      const currentId = ++requestId;
      requests.set(currentId, { resolve, reject });
      try { connection.postMessage({ type, requestId: currentId, ...extra }); }
      catch (error) { requests.delete(currentId); reject(error); }
    });
  }

  function fields() {
    return { username: username.value.trim(), password: password.value, localPort: Number(localPort.value) };
  }

  function dirty() {
    const draft = fields();
    return !!settings && ['username', 'password', 'localPort'].some(key => draft[key] !== settings[key]);
  }

  function renderControls() {
    const ready = !!settings;
    const available = !!status?.running && !status?.unavailable;
    const changed = dirty();
    const state = applying ? 'Applying…' : applyError || (ready && status?.error) ? 'Retry' : changed ? 'Unsaved changes'
      : available && !status.error && settings?.username && settings?.password ? 'Applied' : ready ? 'Not applied' : 'Loading…';
    element('settings-state').textContent = state;
    save.textContent = applying ? 'Applying…' : state === 'Retry' ? 'Retry' : state === 'Applied' ? 'Applied' : 'Apply changes';
    save.disabled = !ready || applying || toggling || (state === 'Applied' && !changed);
    toggle.disabled = !ready || !available || toggling || applying;
    if (!toggling && settings) toggle.checked = settings.autoConfigure;
    check.disabled = checking || status?.health?.state === 'checking' || status?.credentialsRequired || applying || toggling;
    check.textContent = checking || status?.health?.state === 'checking' ? 'Checking…' : available ? 'Check now' : 'Reconnect';
    if (toggling) element('auto-help').textContent = 'Updating Windows proxy…';
    else if (!available) element('auto-help').textContent = 'Connect to the native host to change this setting.';
    else if (status.credentialsRequired) element('auto-help').textContent = 'Enter and apply your VPN credentials before automatic configuration can start.';
    else if (settings?.autoConfigure && !status.active && !status.upstreamError) {
      element('auto-help').textContent = 'Automatic Windows proxy enabled; waiting for SecureProxy.';
    } else if (settings?.autoConfigure) element('auto-help').textContent = 'Windows proxy follows the selected SecureProxy server.';
    else element('auto-help').textContent = 'Automatic Windows proxy disabled. Apps can still use the local HTTP proxy.';
    errorText('settings-error', applyError);
  }

  function renderStatus(next) {
    if (status?.sessionId && status.sessionId === next.sessionId && next.sequence <= status.sequence) return;
    status = next;
    const available = next.running && !next.unavailable;
    if (next.sessionId && sessionId !== next.sessionId) {
      const restarted = sessionId !== null;
      sessionId = next.sessionId;
      samples = [];
      element('download-rate').textContent = '—';
      element('upload-rate').textContent = '—';
      element('traffic-note').textContent = restarted ? 'Host restarted. Session totals reset; waiting for a new sample.' : 'Waiting for a traffic sample…';
      draw();
    }
    let label = 'Checking';
    let badgeClass = 'checking';
    if (!available && !next.unavailable && !next.error) { label = 'Checking'; badgeClass = 'checking'; }
    else if (!available) { label = 'Host unavailable'; badgeClass = 'failed'; }
    else if (next.error || next.upstreamError || next.credentialsRequired) { label = 'Connection failed'; badgeClass = 'failed'; }
    else if (!next.active) { label = 'Direct mode'; badgeClass = 'direct'; }
    else if (next.health?.state === 'healthy') { label = 'Connected'; badgeClass = 'connected'; }
    else if (next.health?.state === 'failed') { label = 'Connection failed'; badgeClass = 'failed'; }
    element('status-badge').textContent = label;
    element('status-badge').className = `badge ${badgeClass}`;
    element('upstream-display').textContent = !available ? next.unavailable ? 'Unavailable' : 'Reading Chrome settings…' : next.upstreamError ? 'Unsupported configuration'
      : next.active ? `${next.upstreamHost}:${next.upstreamPort}` : 'Direct · SecureProxy off';
    element('local-display').textContent = available ? `127.0.0.1:${next.localPort}` : next.unavailable ? 'Not listening' : 'Starting…';
    const windows = next.windows;
    element('windows-display').textContent = next.windowsError ? 'Could not read Windows settings' : !windows ? 'Unknown'
      : windows.owned ? `${windows.server}${windows.environmentMatches ? ' · verified' : ' · CLI environment differs'}`
        : windows.enabled ? `${windows.server} · another proxy` : 'Off · direct access';
    const checkedTime = next.health?.checkedAt ? new Date(next.health.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : null;
    element('probe-display').textContent = !available ? next.unavailable ? 'Native host unavailable. Install or reconnect the bridge.' : 'Starting the native host…'
      : next.credentialsRequired ? 'Enter VPN credentials to check the connection.'
        : next.health?.state === 'checking' ? 'Checking HTTPS through the local proxy…'
        : next.health?.state === 'healthy' ? `HTTPS probe passed · ${checkedTime}`
          : next.health?.state === 'failed' ? `HTTPS probe failed · ${checkedTime}` : 'Connection has not been checked yet.';
    errorText('connection-error', next.error || next.upstreamError || next.windowsError ||
      (next.credentialsRequired ? 'VPN credentials are required. Expand Credentials & local port to finish setup.' : next.health?.error));
    if (next.totals) renderTotals(next.totals);
    if (!available) {
      element('download-rate').textContent = '—';
      element('upload-rate').textContent = '—';
      element('traffic-note').textContent = next.unavailable ? 'Host unavailable. Waiting to reconnect; chart gaps indicate missing samples.' : 'Waiting for the native host to start…';
    }
    renderControls();
  }

  function formatBytes(bytes, rate = false) {
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let unit = 0;
    let value = Math.max(0, bytes);
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
    return `${value.toFixed(unit && value < 100 ? 1 : 0)} ${units[unit]}${rate ? '/s' : ''}`;
  }

  function renderTotals(totals) {
    element('download-total').textContent = formatBytes(totals.download);
    element('upload-total').textContent = formatBytes(totals.upload);
  }

  function draw() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.strokeStyle = '#263246';
    context.lineWidth = 1;
    for (const fraction of [0, .5, 1]) {
      context.beginPath();
      context.moveTo(0, 2 + fraction * (height - 4));
      context.lineTo(width, 2 + fraction * (height - 4));
      context.stroke();
    }
    const maximum = Math.max(1024, ...samples.filter(Boolean).flatMap(sample => [sample.downloadRate, sample.uploadRate])) * 1.15;
    element('chart-scale').textContent = formatBytes(maximum, true);
    for (const [key, color] of [['downloadRate', '#52dec5'], ['uploadRate', '#85aaff']]) {
      context.strokeStyle = color;
      context.lineWidth = 1.8;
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

  function traffic(sample) {
    if (sample.sessionId !== sessionId || !status?.running) return;
    const previous = samples.findLast(Boolean);
    if (previous && sample.time <= previous.time) return;
    if (previous && sample.time - previous.time > 2500) {
      const missing = Math.min(60, Math.round((sample.time - previous.time) / 1000) - 1);
      samples.push(...Array(missing).fill(null));
    }
    samples.push(sample);
    samples = samples.slice(-60);
    element('download-rate').textContent = formatBytes(sample.downloadRate, true);
    element('upload-rate').textContent = formatBytes(sample.uploadRate, true);
    element('traffic-note').textContent = 'Local proxy bytes, including protocol overhead and connection checks.';
    renderTotals(sample);
    draw();
  }

  function adoptSettings(next, initialize = false) {
    settings = next;
    if (initialize) {
      username.value = next.username;
      password.value = next.password;
      localPort.value = next.localPort;
      element('configuration-details').open = !next.username || !next.password;
    }
    toggle.checked = next.autoConfigure;
  }

  async function initialize() {
    checking = true;
    renderControls();
    try {
      const data = await request('get_state');
      adoptSettings(data.settings, !settings);
      renderStatus(data.status);
    } catch (error) {
      renderStatus({ running: false, unavailable: true, error: error.message });
    } finally { checking = false; renderControls(); }
  }

  connection = chrome.runtime.connect({ name: 'proxy-popup' });
  connection.onMessage.addListener(message => {
    if (message.type === 'status') renderStatus(message.status);
    else if (message.type === 'traffic') traffic(message);
    else if (message.type === 'operation_error') errorText('connection-error', message.error);
    else if (message.type === 'response') {
      const pending = requests.get(message.requestId);
      if (!pending) return;
      requests.delete(message.requestId);
      if (message.ok) pending.resolve(message.data);
      else pending.reject(new Error(message.error));
    }
  });
  connection.onDisconnect.addListener(() => {
    const message = chrome.runtime.lastError?.message || 'Extension background disconnected. Close and reopen this popup.';
    connection = null;
    for (const pending of requests.values()) pending.reject(new Error(message));
    requests.clear();
    renderStatus({ running: false, unavailable: true, error: message });
  });

  for (const field of [username, password, localPort]) field.addEventListener('input', () => {
    applyError = null;
    renderControls();
  });

  element('toggle-password').addEventListener('click', () => {
    const visible = password.type === 'password';
    password.type = visible ? 'text' : 'password';
    element('toggle-password').textContent = visible ? 'Hide' : 'Show';
    element('toggle-password').setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
    element('toggle-password').setAttribute('aria-pressed', String(visible));
  });

  toggle.addEventListener('change', async () => {
    const desired = toggle.checked;
    toggling = true;
    errorText('toggle-error', null);
    renderControls();
    try {
      const data = await request('set_auto_configure', { enabled: desired });
      adoptSettings(data.settings);
      renderStatus(data.status);
    } catch (error) {
      toggle.checked = settings.autoConfigure;
      errorText('toggle-error', error.message);
    } finally { toggling = false; renderControls(); }
  });

  element('config-form').addEventListener('submit', async event => {
    event.preventDefault();
    const draft = fields();
    applying = true;
    applyError = null;
    renderControls();
    try {
      const data = await request('apply_settings', { settings: draft });
      adoptSettings(data.settings);
      renderStatus(data.status);
    } catch (error) { applyError = error.message; }
    finally { applying = false; renderControls(); }
  });

  check.addEventListener('click', async () => {
    if (!status?.running || status.unavailable) return initialize();
    checking = true;
    renderControls();
    try { renderStatus((await request('check_connection')).status); }
    catch (error) { errorText('connection-error', error.message); }
    finally { checking = false; renderControls(); }
  });
  window.addEventListener('pagehide', () => connection?.disconnect(), { once: true });
  draw();
  initialize();
});
