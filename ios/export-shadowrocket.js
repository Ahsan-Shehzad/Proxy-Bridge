#!/usr/bin/env node
'use strict';

const path = require('node:path');
const os = require('node:os');
const { Catalog, checkCancelled } = require('./lib/catalog');
const { buildProfile, credentialField } = require('./lib/profile');
const { atomicWrite } = require('./lib/files');
const { readTerminalLine } = require('./lib/prompt');

function defaultDirectory() {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'LocalProxyBridgeIOS');
}

function parseArguments(args) {
  const root = defaultDirectory();
  const options = { template: false, help: false, cacheDirectory: root, output: null };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--template') options.template = true;
    else if (flag === '--help' || flag === '-h') options.help = true;
    else if (flag === '--output' || flag === '--cache-dir') {
      if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Missing path after --output or --cache-dir.');
      options[flag === '--output' ? 'output' : 'cacheDirectory'] = path.resolve(args[++index]);
    } else throw new Error('Unknown option. Use --help. Credentials are accepted only at the interactive prompts.');
  }
  options.output ||= path.join(root, 'exports', options.template ? 'VPNAC-Shadowrocket.template.conf' : 'VPNAC-Shadowrocket.conf');
  if (path.extname(options.output).toLowerCase() !== '.conf') throw new Error('The output filename must end in .conf.');
  return options;
}

async function exportProfile({ catalog, output, getCredentials, template = false, signal, progress, profileBuilder = buildProfile }) {
  if (path.resolve(output).toLowerCase() === catalog.filename.toLowerCase()) throw new Error('Export and cache paths must differ.');
  await catalog.load();
  await catalog.refresh(signal);
  let entries;
  try { entries = await catalog.resolveAll({ signal, progress }); }
  finally {
    // Persist successful public endpoint resolutions even if some locations fail.
    // No credential has been requested yet, so it cannot enter the cache.
    try { await catalog.persist(); }
    catch { catalog.warnings.push('Could not save the public catalogue cache; offline reuse may be unavailable.'); }
  }
  checkCancelled(signal);
  let credentials;
  let profile;
  try {
    credentials = template ? null : await getCredentials();
    checkCancelled(signal);
    profile = profileBuilder(entries, credentials, { template });
    await atomicWrite(output, profile.text);
    return { output: path.resolve(output), count: profile.count, selected: profile.selected,
      warnings: [...catalog.warnings], template };
  } finally {
    // JS strings cannot be reliably zeroed; do not retain them after the write.
    if (credentials) credentials.password = '';
    if (profile) profile.text = '';
  }
}

async function main(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  if (options.help) {
    console.log('VPN.AC -> Shadowrocket exporter (Node.js 22+)\n\n' +
      '  node export-shadowrocket.js [--output <file.conf>] [--cache-dir <folder>]\n' +
      '  node export-shadowrocket.js --template [--output <file.conf>]\n\n' +
      'Normal export prompts locally for VPN service credentials; password input is hidden.\n' +
      'No password flags, environment variables, or desktop credential imports are used.\n' +
      'The private .conf contains credentials. Keep it private and delete transfer copies.\n' +
      'Template mode uses placeholders and cannot connect until they are replaced.');
    return;
  }
  if (!options.template && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    throw new Error('Open an interactive terminal or double-click export-shadowrocket.bat. Use --template for a credential-free preview.');
  }
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    console.log('Resolving all current VPN.AC locations over verified HTTPS...');
    const result = await exportProfile({ catalog: new Catalog(options.cacheDirectory),
      output: options.output, template: options.template, signal: abort.signal,
      progress: (done, total) => { if (done === total || done % 10 === 0) console.log(`Processed ${done}/${total} location requests.`); },
      getCredentials: async () => {
        console.log('\nThe export contains your credentials in plaintext. Transfer it privately.\nUse your VPN SERVICE login, not your billing login.');
        const username = await readTerminalLine('VPN service username: ', { signal: abort.signal });
        credentialField(username, 'username');
        const password = await readTerminalLine('VPN service password (hidden): ', { secret: true, signal: abort.signal });
        credentialField(password, 'password');
        return { username, password };
      }
    });
    for (const warning of result.warnings) console.log(`Warning: ${warning}`);
    console.log(`\n${result.template ? 'TEMPLATE' : 'PRIVATE EXPORT'}: ${result.count} HTTPS locations. Initial selection: ${result.selected}.`);
    console.log(`Saved to: ${result.output}`);
    console.log('Import this file in Shadowrocket, activate it, and set Global Routing to Config.');
    console.log(`Guide: ${path.join(__dirname, 'README.md')}`);
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

if (require.main === module) main().catch(error => {
  console.error(`\nExport failed: ${error.message}`);
  process.exitCode = 1;
});

module.exports = { defaultDirectory, parseArguments, exportProfile, main };
