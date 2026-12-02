const fs = require('node:fs/promises');
const path = require('node:path');

async function verifyCompactUi(window, directory) {
  const checks = {};
  const traits = { maximizable: window.isMaximizable(), resizable: window.isResizable(),
    fullscreenable: window.isFullScreenable(), bounds: window.getBounds() };
  checks.compactWindow = !traits.maximizable && !traits.resizable && !traits.fullscreenable &&
    traits.bounds.width <= 444 && traits.bounds.height <= 744;
  const painted = async () => {
    await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await new Promise(resolve => setTimeout(resolve, 200));
  };
  await window.webContents.executeJavaScript(`
    render({ sequence: 100000, phase: 'connected', error: null, retryAt: null, canDisconnect: true,
      activeLocation: 'Singapore', pendingChanges: false,
      settings: { username: 'preview-user', hasPassword: true, localPort: 1080, autoConfigure: true,
        winhttpAutoConfigure: true, winhttpSyncExclusions: true, winhttpRestoreOnDisconnect: true, winhttpCustomBypass: '',
        location: 'sg1', manual: false, manualHost: '', manualPort: 443, launchAtLogin: false, autoConnect: false,
        exclusions: ${JSON.stringify(require('./exclusions').defaultExclusions())} },
      catalog: { locations: [{ alias: 'sg1', location: 'Singapore', country: 'SG', continent: 'Asia' }],
        updatedAt: Date.now(), warning: null },
      windows: { enabled: true, owned: true, server: '127.0.0.1:1080', environmentMatches: true },
      winhttp: { enabled: true, direct: false, owned: true, recoveryPending: true, server: '127.0.0.1:1080', bypassList: '<local>;localhost;127.0.0.1;pintia.cn;*.pintia.cn' },
      engine: { active: true, running: true, upstreamHost: 'sg1.cachezone.net', upstreamPort: 443,
        localPort: 1080, sessionId: 'ui-preview-only', health: { state: 'healthy', checkedAt: Date.now() },
        totals: { download: 24800000, upload: 4200000 } } });
    populateSettings(state.settings);
    renderFormState();
    showTab('dashboard');
    for (let index = 0; index < 60; index++) traffic({ sessionId: 'ui-preview-only',
      time: Date.now() - (59 - index) * 1000,
      downloadRate: 420000 + Math.sin(index * .35) * 230000 + Math.cos(index * .7) * 70000,
      uploadRate: 85000 + Math.cos(index * .3) * 45000,
      download: 24800000, upload: 4200000 });
  `);
  checks.unchangedSettings = await window.webContents.executeJavaScript(`
    document.getElementById('save-btn').disabled && document.getElementById('save-btn').textContent === 'Applied' &&
    document.getElementById('settings-indicator').textContent === ''`);
  const layout = await window.webContents.executeJavaScript(`(() => {
    const main = document.querySelector('main');
    const footer = document.querySelector('footer').getBoundingClientRect();
    return { width: innerWidth, height: innerHeight, mainHeight: main.clientHeight,
      dashboardHeight: document.getElementById('dashboard').getBoundingClientRect().height,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth || main.scrollWidth > main.clientWidth,
      footerVisible: footer.bottom <= innerHeight + 1,
      controls: ['minimize-btn', 'close-btn'].every(id => Boolean(document.getElementById(id))),
      noMaximizeControl: !document.querySelector('[aria-label*="Maximize"]') };
  })()`);
  checks.compactLayout = !layout.horizontalOverflow && layout.footerVisible && layout.controls && layout.noMaximizeControl &&
    layout.dashboardHeight <= layout.mainHeight + 1;
  await fs.mkdir(directory, { recursive: true });
  await painted();
  await fs.writeFile(path.join(directory, 'compact-overview.png'), (await window.webContents.capturePage()).toPNG());
  await window.webContents.executeJavaScript(`showTab('settings');`);
  checks.exclusionsDefaults = await window.webContents.executeJavaScript(`
    document.getElementById('excluded-domains').value.includes('pintia.cn') &&
    document.getElementById('excluded-domains').value.includes('chaoxing.com') &&
    document.getElementById('excluded-apps').value.toLowerCase().includes('cxstudy.exe') &&
    typeof window.bridge.chooseExcludedApp === 'function'`);
  await window.webContents.executeJavaScript(`document.getElementById('exclusions-card').scrollIntoView();`);
  await painted();
  await fs.writeFile(path.join(directory, 'exclusions.png'), (await window.webContents.capturePage()).toPNG());
  checks.exclusionsLayout = await window.webContents.executeJavaScript(`(() => {
    const main = document.querySelector('main');
    return main.scrollWidth <= main.clientWidth && ['excluded-domains', 'excluded-apps'].every(id => {
      const box = document.getElementById(id).getBoundingClientRect();
      return box.width > 200 && box.right <= innerWidth;
    });
  })()`);
  await window.webContents.executeJavaScript(`document.querySelector('main').scrollTop = 0;`);
  await painted();
  await fs.writeFile(path.join(directory, 'compact-settings.png'), (await window.webContents.capturePage()).toPNG());
  checks.settingsWorkflow = await window.webContents.executeJavaScript(`(() => {
    const port = document.getElementById('local-port');
    port.value = '1081';
    port.dispatchEvent(new Event('input', { bubbles: true }));
    const main = document.querySelector('main');
    main.scrollTop = main.scrollHeight;
    return document.getElementById('save-state').textContent === 'Unsaved changes' &&
      !document.getElementById('save-btn').disabled &&
      document.getElementById('save-btn').getBoundingClientRect().bottom <= main.getBoundingClientRect().bottom &&
      !document.getElementById('auto-configure').disabled;
  })()`);
  await painted();
  await fs.writeFile(path.join(directory, 'compact-settings-bottom.png'), (await window.webContents.capturePage()).toPNG());
  await window.webContents.executeJavaScript(`showTab('dashboard'); document.getElementById('minimize-btn').click();`);
  await new Promise(resolve => setTimeout(resolve, 100));
  checks.minimizeControlHides = !window.isVisible();
  const minimized = new Promise(resolve => {
    const timeout = setTimeout(() => resolve(false), 1500);
    window.once('minimize', () => {
      clearTimeout(timeout);
      setTimeout(() => resolve(!window.isVisible()), 100);
    });
  });
  window.minimize();
  checks.nativeMinimizeHides = await minimized;
  return { checks, traits, layout, screenshotsUseSimulatedConnection: true };
}

module.exports = { verifyCompactUi };
