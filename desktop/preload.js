const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, value) {
  const response = await ipcRenderer.invoke(channel, value);
  if (!response.ok) throw new Error(response.error);
  return response.data;
}

function subscribe(channel, listener) {
  const callback = (event, value) => listener(value);
  ipcRenderer.on(channel, callback);
  return () => ipcRenderer.removeListener(channel, callback);
}

contextBridge.exposeInMainWorld('bridge', Object.freeze({
  getState: () => invoke('bridge:state'),
  saveSettings: settings => invoke('bridge:save', settings),
  chooseExcludedApp: () => invoke('bridge:choose-excluded-app'),
  setAutoConfigure: enabled => invoke('bridge:auto', enabled),
  setWinhttpAutoConfigure: enabled => invoke('bridge:winhttp-auto', enabled),
  refreshWinhttp: () => invoke('bridge:winhttp-refresh'),
  resetWinhttp: () => invoke('bridge:winhttp-reset'),
  connect: () => invoke('bridge:connect'), disconnect: () => invoke('bridge:disconnect'),
  check: () => invoke('bridge:check'), refreshLocations: () => invoke('bridge:locations'),
  getExportState: () => invoke('bridge:export-state'),
  exportConfiguration: format => invoke('bridge:export', { format }),
  cancelExport: () => invoke('bridge:export-cancel'),
  revealExport: format => invoke('bridge:export-reveal', { format }),
  getServerState: () => invoke('bridge:server-state'),
  checkServers: alias => invoke('bridge:server-check', alias === undefined ? undefined : { alias }),
  cancelServerChecks: () => invoke('bridge:server-cancel'),
  selectServer: alias => invoke('bridge:server-select', { alias }),
  hide: () => invoke('bridge:hide'), quit: () => invoke('bridge:quit'),
  onStatus: listener => subscribe('bridge:status', listener), onTraffic: listener => subscribe('bridge:traffic', listener),
  onExportStatus: listener => subscribe('bridge:export-status', listener),
  onServerStatus: listener => subscribe('bridge:server-status', listener)
}));
