const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { compactWindowOptions, hideToTray, showFromTray, bindTrayLifecycle } = require('../window-policy');

function fixture() {
  const window = new EventEmitter();
  const calls = [];
  const controller = { setVisible: visible => calls.push(['visible', visible]) };
  Object.assign(window, {
    isDestroyed: () => false,
    isMinimized: () => false,
    setSkipTaskbar: skip => calls.push(['taskbar', skip]),
    hide: () => { calls.push(['hide']); window.emit('hide'); },
    show: () => { calls.push(['show']); window.emit('show'); },
    restore: () => calls.push(['restore']),
    focus: () => calls.push(['focus'])
  });
  return { window, controller, calls };
}

test('compact window has no native maximize button, resizing, or fullscreen', () => {
  const options = compactWindowOptions({ width: 1920, height: 1080 });
  assert.equal(options.width, 440);
  assert.equal(options.height, 740);
  for (const key of ['frame', 'resizable', 'maximizable', 'fullscreenable']) assert.equal(options[key], false);
  assert.equal(options.skipTaskbar, true);
});

test('compact window fits short and narrow work areas', () => {
  const options = compactWindowOptions({ width: 400, height: 600 });
  assert.equal(options.width, 368);
  assert.equal(options.height, 568);
});

test('native minimize hides to tray and stops visible-only sampling', () => {
  const { window, controller, calls } = fixture();
  bindTrayLifecycle(window, controller, () => false);
  let prevented = false;
  window.emit('minimize', { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.ok(calls.some(call => call[0] === 'hide'));
  assert.equal(calls.filter(call => call[0] === 'taskbar').every(call => call[1]), true);
  assert.deepEqual(calls.at(-1), ['visible', false]);
});

test('tray Open restores taskbar presence and focuses the existing window', () => {
  const { window, controller, calls } = fixture();
  window.isMinimized = () => true;
  showFromTray(window, controller);
  assert.deepEqual(calls, [['restore'], ['taskbar', false], ['show'], ['focus'], ['visible', true]]);
});

test('close hides to tray, but explicit Quit is not prevented', () => {
  const { window, controller, calls } = fixture();
  let quitting = false;
  let prevented = 0;
  bindTrayLifecycle(window, controller, () => quitting);
  window.emit('close', { preventDefault: () => prevented++ });
  assert.equal(prevented, 1);
  assert.ok(calls.some(call => call[0] === 'hide'));
  calls.length = 0;
  quitting = true;
  window.emit('close', { preventDefault: () => prevented++ });
  assert.equal(prevented, 1);
  assert.deepEqual(calls, []);
});

test('hiding a destroyed window is safe', () => {
  const { window, controller, calls } = fixture();
  window.isDestroyed = () => true;
  hideToTray(window, controller);
  showFromTray(window, controller);
  assert.deepEqual(calls, []);
});
