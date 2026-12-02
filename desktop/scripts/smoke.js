const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const { windowsProxy } = require('../../host/proxy');

async function run(executable, index) {
  const filename = path.resolve(__dirname, '..', 'test-output', `package-${index}-diagnostics.json`);
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.NODE_OPTIONS;
  environment.PATH = [process.env.SystemRoot, path.join(process.env.SystemRoot, 'System32'),
    path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0')].join(';');
  await new Promise((resolve, reject) => {
    const child = spawn(path.resolve(executable), [`--diagnostics=${filename}`],
      { cwd: path.dirname(path.resolve(executable)), env: environment, windowsHide: true, stdio: 'ignore' });
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Packaged diagnostics timed out.')); }, 45000);
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('exit', code => {
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(new Error(`Packaged diagnostics exited with ${code}. See ${filename}`));
    });
  });
  const report = JSON.parse(await fs.readFile(filename, 'utf8'));
  assert.equal(report.passed, true);
  assert.equal(report.packaged, true);
  assert.equal(report.version, require('../package.json').version);
  assert.equal(report.electron, '45.0.0');
  console.log(`PASS ${path.resolve(executable)}: compact sandboxed UI, tray, DPAPI, and telemetry; no Node.js on PATH.`);
  return { executable: path.resolve(executable), ...report };
}

async function main() {
  const executables = process.argv.slice(2);
  if (!executables.length) throw new Error('Pass the packaged executable paths to verify.');
  const before = await windowsProxy('status');
  const reports = [];
  for (const [index, executable] of executables.entries()) reports.push(await run(executable, index));
  const after = await windowsProxy('status');
  assert.deepEqual(after, before, 'Read-only diagnostics must not change Windows proxy settings.');
  const output = path.resolve(__dirname, '..', 'test-output', 'package-smoke-results.json');
  await fs.writeFile(output, JSON.stringify({ windowsUnchanged: true, reports }, null, 2));
  console.log('PASS Windows proxy settings unchanged before/after package diagnostics.');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
