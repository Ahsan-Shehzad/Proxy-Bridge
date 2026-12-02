function compactWindowOptions(workArea) {
  return {
    width: Math.min(440, Math.max(1, workArea.width - 32)),
    height: Math.min(740, Math.max(1, workArea.height - 32)),
    frame: false,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    autoHideMenuBar: true
  };
}

function hideToTray(window, controller) {
  if (!window || window.isDestroyed()) return;
  window.setSkipTaskbar(true);
  window.hide();
  controller?.setVisible(false);
}

function showFromTray(window, controller) {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.setSkipTaskbar(false);
  window.show();
  window.focus();
  controller?.setVisible(true);
}

function bindTrayLifecycle(window, controller, isQuitting) {
  window.on('close', event => {
    if (!isQuitting()) {
      event.preventDefault();
      hideToTray(window, controller);
    }
  });
  window.on('minimize', event => {
    event.preventDefault();
    hideToTray(window, controller);
  });
  window.on('hide', () => {
    window.setSkipTaskbar(true);
    controller?.setVisible(false);
  });
  window.on('show', () => {
    window.setSkipTaskbar(false);
    controller?.setVisible(true);
  });
}

module.exports = { compactWindowOptions, hideToTray, showFromTray, bindTrayLifecycle };
