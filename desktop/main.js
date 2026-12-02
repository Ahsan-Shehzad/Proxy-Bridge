const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, nativeTheme, utilityProcess, safeStorage, screen, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const net = require('node:net');
const { pathToFileURL } = require('node:url');
const { SettingsStore } = require('./store');
const { Catalog } = require('./catalog');
const { DesktopController } = require('./controller');
const { WorkerClient } = require('./worker-client');
const { ExportManager, loadRuntime } = require('./exports');
const { ServerMonitor } = require('./server-monitor');
const { compactWindowOptions, hideToTray, showFromTray, bindTrayLifecycle } = require('./window-policy');

const diagnosticArgument = process.argv.find(argument => argument.startsWith('--diagnostics='));
const diagnosticOutput = diagnosticArgument?.slice('--diagnostics='.length);
app.setName('Proxy Bridge');
app.setPath('userData', diagnosticOutput ? path.join(os.tmpdir(), `proxy-bridge-diagnostics-${process.pid}`)
  : path.join(app.getPath('appData'), 'LocalProxyBridgeDesktop'));

const backendPath = app.isPackaged ? path.join(process.resourcesPath, 'backend') : path.join(__dirname, '..', 'host');
const workerPath = app.isPackaged ? path.join(backendPath, 'worker.js') : path.join(__dirname, 'worker.js');
const { windowsProxy, winhttpProxy } = require(path.join(backendPath, 'proxy.js'));
const { ProxyLease } = require(path.join(backendPath, 'ownership.js'));
const { probeServer } = require(path.join(backendPath, 'server-probe.js'));
const htmlPath = path.join(__dirname, 'renderer', 'index.html');
let window;
let tray;
let controller;
let initialized;
let exportsManager;
let serverMonitor;
let quitting = false;
let quittingPromise = null;
const ownsInstance = app.requestSingleInstanceLock();

function showWindow() {
  showFromTray(window, controller);
}

async function quitSafely() {
  if (quittingPromise) return quittingPromise;
  quittingPromise = (async () => {
    try {
      await initialized;
      await exportsManager?.stop();
      await serverMonitor?.stop();
      await controller.disconnect();
      quitting = true;
      tray?.destroy();
      app.quit();
    } catch {
      quittingPromise = null;
      showWindow();
    }
  })();
  return quittingPromise;
}

function updateTray(state) {
  if (!tray) return;
  const busy = ['connecting', 'disconnecting'].includes(state.phase);
  tray.setToolTip(`Proxy Bridge · ${state.phase}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Proxy Bridge', click: showWindow },
    { label: state.activeLocation || 'No active server', enabled: false },
    { type: 'separator' },
    { label: state.canDisconnect ? 'Disconnect' : 'Connect', enabled: !busy,
      click: () => (state.canDisconnect ? controller.disconnect() : controller.connect()).catch(() => showWindow()) },
    { type: 'separator' }, { label: 'Quit', click: quitSafely }
  ]));
}

function registerIpc() {
  function handle(channel, operation) {
    ipcMain.handle(channel, async (event, value) => {
      if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame ||
        event.senderFrame.url !== pathToFileURL(htmlPath).href) return { ok: false, error: 'Untrusted application frame.' };
      try {
        if (value !== undefined && JSON.stringify(value).length > 16000) throw new Error('Settings are too large.');
        await initialized;
        return { ok: true, data: await operation(value) };
      } catch (error) { return { ok: false, error: error.message }; }
    });
  }
  handle('bridge:state', () => controller.snapshot());
  handle('bridge:save', async input => {
    const previous = controller.store.settings.username;
    const state = await controller.saveSettings(input);
    if (input.password || input.forgetPassword === true || previous !== state.settings.username) serverMonitor.invalidate();
    return state;
  });
  handle('bridge:auto', enabled => controller.setAutoConfigure(enabled));
  handle('bridge:winhttp-auto', enabled => controller.setWinhttpAutoConfigure(enabled));
  handle('bridge:winhttp-refresh', () => controller.refreshWinhttpStatus());
  handle('bridge:winhttp-reset', () => controller.resetWinhttp());
  handle('bridge:connect', () => controller.connect());
  handle('bridge:disconnect', () => controller.disconnect());
  handle('bridge:check', () => controller.check());
  handle('bridge:locations', () => controller.refreshLocations());
  handle('bridge:choose-excluded-app', async () => {
    const result = await dialog.showOpenDialog(window, { title: 'Choose an app to connect directly',
      properties: ['openFile'], filters: [{ name: 'Windows executable', extensions: ['exe'] }] });
    return result.canceled ? null : result.filePaths[0];
  });
  handle('bridge:export-state', () => exportsManager.snapshot());
  handle('bridge:export', input => exportsManager.start(input?.format));
  handle('bridge:export-cancel', () => exportsManager.cancel());
  handle('bridge:export-reveal', input => exportsManager.reveal(input?.format));
  handle('bridge:server-state', () => serverMonitor.snapshot());
  handle('bridge:server-check', input => serverMonitor.start(input?.alias));
  handle('bridge:server-cancel', () => serverMonitor.cancel());
  handle('bridge:server-select', input => {
    if (typeof input?.alias !== 'string' || !controller.catalog.locations.some(location => location.alias === input.alias)) throw new Error('Select a server in the current catalogue.');
    return controller.saveSettings({ location: input.alias, manual: false });
  });
  handle('bridge:hide', () => hideToTray(window, controller));
  handle('bridge:quit', () => { quitSafely(); });
}

async function createWindow() {
  window = new BrowserWindow({ title: 'Proxy Bridge', ...compactWindowOptions(screen.getPrimaryDisplay().workAreaSize),
    show: false, backgroundColor: '#0b1016', icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), nodeIntegration: false,
      contextIsolation: true, sandbox: true, webSecurity: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, address) => { if (address !== pathToFileURL(htmlPath).href) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.on('render-process-gone', () => {
    if (!quitting) window.reload();
  });
  bindTrayLifecycle(window, controller, () => quitting);
  await window.loadFile(htmlPath);
  if (!diagnosticOutput && !process.argv.includes('--startup')) showWindow();
}

async function diagnostics() {
  const report = { packaged: app.isPackaged, version: app.getVersion(), electron: process.versions.electron, checks: {} };
  let worker;
  try {
    report.checks.windowsReadOnly = typeof (await windowsProxy('status')).enabled === 'boolean';
    const token = 'diagnostic-only-not-a-credential';
    const encrypted = await safeStorage.encryptStringAsync(token);
    report.checks.dpapiRoundTrip = (await safeStorage.decryptStringAsync(encrypted)).result === token;
    report.checks.preloadAndSandbox = await window.webContents.executeJavaScript(
      'window.bridge.getState().then(state => Boolean(!window.require && state.settings && !("password" in state.settings) && document.querySelector("#connect-btn")))');
    const probeServer = net.createServer();
    await new Promise(resolve => probeServer.listen(0, '127.0.0.1', resolve));
    const port = probeServer.address().port;
    await new Promise(resolve => probeServer.close(resolve));
    worker = controller.createWorker();
    let samples = 0;
    worker.on('traffic', () => samples++);
    worker.on('crash', () => {});
    const status = await worker.request('configure', { revision: 1,
      config: { active: false, localPort: port, username: '', password: '', autoConfigure: false } });
    report.checks.packagedBackend = status.running && !status.windows;
    await worker.request('monitor', { enabled: true });
    await new Promise(resolve => setTimeout(resolve, 1200));
    await worker.request('monitor', { enabled: false });
    report.checks.telemetry = samples >= 1;
    Object.assign(report.checks, await require('./routing-diagnostics').verifyRouting(worker));
    await worker.shutdown();
    worker = null;
    const exports = await require('./export-diagnostics').verifyExports({ window, manager: exportsManager,
      store: controller.store, directory: path.join(path.dirname(path.resolve(diagnosticOutput)), 'exports') });
    Object.assign(report.checks, exports.checks);
    report.exports = exports;
    const servers = await require('./server-diagnostics').verifyServers({ window, monitor: serverMonitor,
      controller, directory: path.join(path.dirname(path.resolve(diagnosticOutput)), 'servers') });
    Object.assign(report.checks, servers.checks);
    report.servers = servers;
    const ui = await require('./ui-diagnostics').verifyCompactUi(window, path.dirname(path.resolve(diagnosticOutput)));
    Object.assign(report.checks, ui.checks);
    report.ui = ui;
    report.passed = Object.values(report.checks).every(Boolean);
  } catch (error) { report.passed = false; report.error = error.message; }
  finally {
    if (worker) await worker.shutdown().catch(() => {});
    await fs.mkdir(path.dirname(path.resolve(diagnosticOutput)), { recursive: true });
    await fs.writeFile(path.resolve(diagnosticOutput), JSON.stringify(report, null, 2));
    quitting = true;
    app.exit(report.passed ? 0 : 1);
  }
}

if (!ownsInstance) app.quit();
else {
  app.on('second-instance', showWindow);
  app.on('before-quit', event => { if (!quitting) { event.preventDefault(); quitSafely(); } });
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    nativeTheme.themeSource = 'dark';
    app.setAccessibilitySupportEnabled(true);
    const store = new SettingsStore(app.getPath('userData'), safeStorage);
    const catalog = new Catalog(app.getPath('userData'));
    const runtimeRoot = app.isPackaged ? path.join(process.resourcesPath, 'exporters') : path.join(__dirname, '..');
    controller = new DesktopController({ store, catalog, windows: windowsProxy, winhttp: winhttpProxy, lease: new ProxyLease(),
      createWorker: () => new WorkerClient(utilityProcess, workerPath, backendPath),
      startupChanged: enabled => {
        if (typeof enabled !== 'boolean') throw new Error('Invalid startup preference.');
        app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath,
          args: app.isPackaged ? ['--startup'] : [__dirname, '--startup'] });
      } });
    exportsManager = new ExportManager({
      runtimeRoot,
      directory: app.getPath('userData'), documentsDirectory: app.getPath('documents'),
      chooseFile: options => dialog.showSaveDialog(window, options),
      getCredentials: () => controller.enqueue(() => store.credentials()),
      getExclusions: () => controller.enqueue(() => structuredClone(store.settings.exclusions)),
      revealFile: filename => shell.showItemInFolder(filename)
    });
    serverMonitor = new ServerMonitor({ catalog,
      getCredentials: () => controller.enqueue(() => store.credentials()),
      probe: probeServer, countryInfo: loadRuntime(runtimeRoot).countryInfo });
    serverMonitor.on('status', state => {
      if (window && !window.isDestroyed()) window.webContents.send('bridge:server-status', state);
    });
    exportsManager.on('status', state => {
      if (window && !window.isDestroyed()) window.webContents.send('bridge:export-status', state);
    });
    controller.on('status', state => {
      if (window && !window.isDestroyed()) window.webContents.send('bridge:status', state);
      updateTray(state);
    });
    controller.on('traffic', message => { if (window && !window.isDestroyed()) window.webContents.send('bridge:traffic', message); });
    initialized = diagnosticOutput ? (async () => { await store.load(); await catalog.load(); })() : controller.initialize();
    registerIpc();
    await createWindow();
    if (diagnosticOutput) return diagnostics();
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 24, height: 24 }));
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
    updateTray(controller.snapshot());
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'App', submenu: [{ label: 'Open dashboard', click: showWindow },
        { label: 'Hide to tray', click: () => hideToTray(window, controller) }, { type: 'separator' },
        { label: 'Quit', accelerator: 'Ctrl+Q', click: quitSafely }] },
      { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] }
    ]));
    await initialized;
    if (controller.state.phase === 'error') showWindow();
    else if (store.settings.autoConnect && controller.state.phase === 'disconnected') {
      controller.connect().then(state => { if (state.phase === 'error') showWindow(); }).catch(() => showWindow());
    }
  }).catch(error => {
    if (diagnosticOutput) {
      fs.writeFile(path.resolve(diagnosticOutput), JSON.stringify({ passed: false, error: error.message })).finally(() => app.exit(1));
    } else {
      process.stderr.write(`Proxy Bridge startup failed: ${error.message}\n`);
      if (controller) { controller.state.error = error.message; controller.state.phase = 'error'; controller.publish(); showWindow(); }
      else app.exit(1);
    }
  });
}
